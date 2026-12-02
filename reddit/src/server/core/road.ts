import { redis } from '@devvit/web/server';
import { generatePuzzle } from '#game/server/utils/puzzleGenerator';
import type { Board } from '#game/shared/types/game';
import type { PublicRoad, RoadMode } from '../../shared/api';
import { communityPick, shapeFor } from './community';
import { DAY_MS } from './day';

/** Public board and target. Safe to send to any client. */
const roadKey = (day: string, mode: RoadMode) => `road:${day}:${mode}`;
/**
 * Gold routes. Server only, never returned by an /api/ endpoint. Each made
 * board writes its routes under its own id; the stored road names the id.
 * Roads stored before ids have their routes under the plain key.
 */
const goldKey = (day: string, mode: RoadMode, id?: string) => (id ? `gold:${day}:${mode}:${id}` : `gold:${day}:${mode}`);
/** Day → road number, kept from the old counter (and '0' for test roads). */
const roadNoKey = (day: string) => `roadno:${day}`;
/** The old running count of road days. Read once, to carry its numbers on. */
const ROAD_COUNT_KEY = 'roadno:count';
/** The day of road #1. Written once, and never changed. */
const FIRST_DAY_KEY = 'roadno:first';

type StoredRoad = { board: Board; target: number; goldId?: string };

export class RoadGenerationError extends Error {}

/**
 * Return the road for a day and mode. Generate and store it on first use.
 *
 * Two parallel first calls can both generate; `nx` makes the first write win
 * and the loser reads the winner's road back, so every player sees one board.
 */
export async function getOrCreateRoad(day: string, mode: RoadMode): Promise<PublicRoad> {
  const roadNo = await getOrCreateRoadNo(day);
  return toPublic(day, roadNo, mode, await ensureRoad(day, mode));
}

/**
 * Make and store a day's road before its day starts, so the 00:00 post only
 * reads it. A board can take seconds to make. The road number is not taken
 * here: it is given when the road is first shown, so numbers stay in order.
 */
export async function prepareRoad(day: string, mode: RoadMode): Promise<void> {
  await ensureRoad(day, mode);
}

async function ensureRoad(day: string, mode: RoadMode): Promise<StoredRoad> {
  const stored = await redis.get(roadKey(day, mode));
  if (stored) return JSON.parse(stored) as StoredRoad;

  // A Sunday road takes the shape the community voted for.
  const shape = shapeFor(await communityPick(day));
  const puzzle =
    generatePuzzle(mode, shape.rows, shape.cols, shape.blockedEdges, undefined, shape.tileRange) ??
    generatePuzzle(mode);
  if (!puzzle) throw new RoadGenerationError(`No ${mode} road for ${day}`);

  // The routes go first, under this board's own id. Then one nx write makes
  // the board live, naming those routes, so a live board always has its
  // routes. The first caller wins; a later one drops its own routes and
  // reads the winner's road back.
  const goldId = crypto.randomUUID();
  await redis.set(goldKey(day, mode, goldId), JSON.stringify(puzzle.optimalPaths));
  const road: StoredRoad = { board: puzzle.board, target: puzzle.maxScore, goldId };
  if (await redis.set(roadKey(day, mode), JSON.stringify(road), { nx: true })) return road;
  await redis.del(goldKey(day, mode, goldId));
  const winner = await redis.get(roadKey(day, mode));
  if (!winner) throw new RoadGenerationError(`Lost road write for ${day}`);
  return JSON.parse(winner) as StoredRoad;
}

export async function getGoldRoutes(day: string, mode: RoadMode): Promise<number[][] | null> {
  const road = await redis.get(roadKey(day, mode));
  const goldId = road ? (JSON.parse(road) as StoredRoad).goldId : undefined;
  const stored = await redis.get(goldKey(day, mode, goldId));
  return stored ? (JSON.parse(stored) as number[][]) : null;
}

/**
 * The day's public road number: the days since road #1, plus one. It comes
 * from the date alone, so two requests always agree, and nothing is counted
 * that a slow or failed request could leave out of step. The only stored
 * value is the day of road #1, set once with nx. A day with no road (for
 * example while the app was not installed) keeps its number unused.
 */
export async function getOrCreateRoadNo(day: string): Promise<number> {
  const stored = await redis.get(roadNoKey(day));
  if (stored) return Number(stored);
  const first = await firstRoadDay(day);
  return Math.max(1, Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / DAY_MS) + 1);
}

/** How far back a migration looks for a day the old counter numbered. */
const MIGRATION_LOOKBACK_DAYS = 400;

/**
 * The day of road #1. A new install starts at the first day it shows. An
 * install that numbered days with the old counter anchors on the latest day
 * that counter numbered, so every old number stays, a day missed at the
 * change keeps its number unused, and no new day can repeat an old number.
 * If that day is past the lookback, today takes the counter's next number.
 */
async function firstRoadDay(day: string): Promise<string> {
  const known = await redis.get(FIRST_DAY_KEY);
  if (known) return known;
  const count = Number((await redis.get(ROAD_COUNT_KEY)) ?? 0);
  const anchor = count > 0 ? await latestNumberedDay(day) : null;
  // Old numbers too far back to find: go on after the counter's last number.
  const first = anchor ? shiftDay(anchor.day, 1 - anchor.roadNo) : shiftDay(day, -count);
  await redis.set(FIRST_DAY_KEY, first, { nx: true });
  return (await redis.get(FIRST_DAY_KEY)) ?? first;
}

/** The latest day before `day` with a number from the old counter. */
async function latestNumberedDay(day: string): Promise<{ day: string; roadNo: number } | null> {
  const BATCH = 50;
  for (let back = 1; back <= MIGRATION_LOOKBACK_DAYS; back += BATCH) {
    const days = Array.from({ length: BATCH }, (_, i) => shiftDay(day, -(back + i)));
    const numbers = await redis.mGet(days.map(roadNoKey));
    const found = numbers.findIndex((value) => Number(value ?? 0) > 0);
    if (found >= 0) return { day: days[found]!, roadNo: Number(numbers[found]) };
  }
  return null;
}

function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The board's shape only: no coin values, no toll or bonus lanes and no
 * walls. It goes out while a player's clock has not started, so no one can
 * work on the road before their time runs.
 */
export function sealRoad(road: PublicRoad): PublicRoad {
  const { board } = road;
  return {
    ...road,
    board: { ...board, tiles: board.tiles.map(() => 0), missingEdges: [], tollEdges: [], bonusEdges: [] },
  };
}

function toPublic(day: string, roadNo: number, mode: RoadMode, road: StoredRoad): PublicRoad {
  return { day, roadNo, mode, board: road.board, target: road.target };
}
