import { redis } from '@devvit/web/server';
import { HINTS_PER_ROAD_MODE } from '#game/lib/gameConstants';
import { calcMedalForAttempt } from '#game/lib/gameTiers';
import { computeHint, hintRevealsNewTile } from '#game/shared/utils/hints';
import type { HintResult } from '#game/shared/types/game';
import type { Medal, PlayerRun, PublicRoad, RoadMode, WalkStamp } from '../../shared/api';
import { replayRoute } from '../../shared/run';
import { dayEndMs } from './day';
import { recordFirstTry } from './trap';
import { recordSolve } from './standing';
import { remember } from './userIndex';

const runKey = (userId: string, day: string, mode: RoadMode) => `run:${userId}:${day}:${mode}`;

type StoredRun = {
  attempts?: string;
  fails?: string;
  hints?: string;
  guide?: string;
  firstStartMs?: string;
  solvedAttempt?: string;
  solveSeconds?: string;
  medal?: string;
  /** "1" when the solve came inside the post's day and went on the board. */
  counted?: string;
  /** The player's result comment, once posted. One per road and mode. */
  commentId?: string;
  /** "1" once the first finished try went into the trap counts. */
  walked?: string;
  /**
   * The walk in progress, as JSON, from app version 1.0.13 only. Newer
   * versions keep walk changes in their own log (see readWalk). Read only
   * while that log is empty.
   */
  walk?: string;
};

export class RunError extends Error {
  constructor(
    readonly status: 400 | 403 | 429,
    message: string,
  ) {
    super(message);
  }
}

async function read(userId: string, day: string, mode: RoadMode): Promise<StoredRun> {
  return (await redis.hGetAll(runKey(userId, day, mode))) as StoredRun;
}

async function write(userId: string, day: string, mode: RoadMode, fields: Record<string, string>) {
  const key = runKey(userId, day, mode);
  await redis.hSet(key, fields);
  await remember(userId, key);
}

/** The walk part of PlayerRun. */
type WalkView = Pick<PlayerRun, 'walk' | 'walkBy' | 'walkSeq' | 'walkRev'>;
const NO_WALK: WalkView = { walk: [], walkBy: null, walkSeq: 0, walkRev: 0 };

function toPublic(stored: StoredRun, walk: WalkView = NO_WALK): PlayerRun {
  const hintsUsed = Number(stored.hints ?? 0);
  return {
    attempts: Number(stored.attempts ?? 0),
    hintsUsed,
    hintsLeft: Math.max(0, HINTS_PER_ROAD_MODE - hintsUsed),
    guidePath: stored.guide ? (JSON.parse(stored.guide) as number[]) : [],
    solved: stored.solvedAttempt !== undefined,
    solvedAttempt: stored.solvedAttempt ? Number(stored.solvedAttempt) : null,
    medal: (stored.medal as Medal | undefined) ?? null,
    solveSeconds: stored.solveSeconds ? Number(stored.solveSeconds) : null,
    commented: stored.commentId !== undefined,
    started: stored.firstStartMs !== undefined,
    // A solved road keeps no walk.
    ...(stored.solvedAttempt === undefined ? walk : NO_WALK),
  };
}

/** The run with its walk, as the client sees it. */
async function publicRun(userId: string, day: string, mode: RoadMode, stored: StoredRun): Promise<PlayerRun> {
  return toPublic(stored, await readWalk(userId, day, mode, stored));
}

export async function getRun(userId: string, day: string, mode: RoadMode): Promise<PlayerRun> {
  return publicRun(userId, day, mode, await read(userId, day, mode));
}

/**
 * Keep one result comment per road and mode. Returns false when the player
 * has already posted one, so a double tap never posts twice.
 */
export async function claimComment(userId: string, day: string, mode: RoadMode): Promise<boolean> {
  const key = runKey(userId, day, mode);
  return (await redis.hSetNX(key, 'commentId', 'pending')) === 1;
}

export async function saveComment(userId: string, day: string, mode: RoadMode, commentId: string | null) {
  const key = runKey(userId, day, mode);
  if (commentId) await redis.hSet(key, { commentId });
  else await redis.hDel(key, ['commentId']);
}

/** True when the player's solve went on the board and the streak. */
export async function isCounted(userId: string, day: string, mode: RoadMode): Promise<boolean> {
  return (await read(userId, day, mode)).counted === '1';
}

/** Expedition opens once Classic is solved, as on the website. */
export async function assertModeOpen(userId: string, day: string, mode: RoadMode) {
  if (mode === 'classic') return;
  const classic = await read(userId, day, 'classic');
  if (classic.solvedAttempt === undefined) throw new RunError(403, 'Solve Classic first');
}

/**
 * The player pressed Start (or closed the guide) and the board is on the
 * screen. The clock starts here, not on the first step, so time spent
 * reading the board before the first move counts. Only the
 * first call sets it: a reload or a second open does not reset the clock.
 */
export async function openRoad(userId: string, day: string, mode: RoadMode): Promise<void> {
  await assertModeOpen(userId, day, mode);
  const stored = await read(userId, day, mode);
  if (stored.solvedAttempt !== undefined) return;
  const key = runKey(userId, day, mode);
  await redis.hSetNX(key, 'firstStartMs', String(Date.now()));
  await remember(userId, key);
}

/**
 * Walk changes are kept in a log, one entry per change, and the walk is read
 * from the log. A change takes the next free slot of the log, and its number
 * and its entry are written in the same single step (hSetNX), so the log
 * never has an empty slot and a reader never sees part of a change. The
 * log is read in slot order: the order the changes arrived. Two changes at
 * the same time, or a change that stops for a while on its way, can never
 * write over a newer change, and the walk never moves back.
 *
 * A change has a stamp: the device that made it, and that device's own count
 * of changes, which only goes up. When the log is read, a change is skipped
 * if its device already had a change with a higher count: that change came
 * late. The highest count of every device is kept, so a change from another
 * device in between never lets a late change back in. Between devices, the
 * change that arrived last wins: a player moves to another device only after
 * the last one stopped. Device clocks are never used.
 *
 * Keep this log for the lifetime of the run. Its slots are revisions that
 * clients can still refer to, so they must not be reused. Expiring the key
 * independently would also let an in-flight append recreate it at a stale
 * slot. The user data index removes the log together with the run.
 */
const walkLogKey = (userId: string, day: string, mode: RoadMode) => `walks:${userId}:${day}:${mode}`;
/** Far more than changes that can ever arrive together. */
const MAX_SLOT_TRIES = 1000;

/** One change: a new walk, or the end of the walk (`walk` absent). */
type WalkEntry = WalkStamp & { walk?: number[] };

async function addWalkChange(userId: string, day: string, mode: RoadMode, entry: WalkEntry): Promise<void> {
  const key = walkLogKey(userId, day, mode);
  const value = JSON.stringify(entry);
  await remember(userId, key);
  // The log has slots 1 to n, all full (each is written in one step), so
  // n + 1 is the first free slot. If another change takes it first, try
  // the next one.
  let slot = (await redis.hLen(key)) + 1;
  for (let tries = 0; !(await redis.hSetNX(key, String(slot), value)); tries += 1) {
    if (tries >= MAX_SLOT_TRIES) throw new Error('Walk log is full');
    slot += 1;
  }
  // After a successful append the log is authoritative. Retire the legacy
  // copy only once its replacement is visible.
  await redis.hDel(runKey(userId, day, mode), ['walk']);
}

/** The walk now: the log read in arrival order (see above). */
async function readWalk(userId: string, day: string, mode: RoadMode, stored: StoredRun): Promise<WalkView> {
  const log = await redis.hGetAll(walkLogKey(userId, day, mode));
  const entries = Object.entries(log)
    .map(([field, value]) => ({ rev: Number(field), ...(JSON.parse(value) as WalkEntry) }))
    .sort((a, b) => a.rev - b.rev);
  if (entries.length === 0) {
    // A walk kept by app version 1.0.13: no device, no count.
    return stored.walk ? { ...NO_WALK, walk: JSON.parse(stored.walk) as number[] } : NO_WALK;
  }
  const highest = new Map<string, number>();
  let view = NO_WALK;
  for (const entry of entries) {
    if (entry.seq <= (highest.get(entry.by) ?? 0)) continue;
    highest.set(entry.by, entry.seq);
    view = { walk: entry.walk ?? [], walkBy: entry.by, walkSeq: entry.seq, walkRev: entry.rev };
  }
  return view;
}

/**
 * Keep the walk in progress on the server. Only a legal walk that has not
 * failed is kept: a solve the server has not confirmed is kept too, so it can
 * be sent again from another app version or device. A solved road keeps none.
 *
 * Saves can arrive out of order (a slow request, a save sent as the page
 * closed): see walkLogKey for how a late save loses. A walk of one tile is a
 * reset: it is kept as no walk, with its stamp, so it wins over an older,
 * longer walk. Returns the walk now, so the device knows which server walk
 * its next change is based on.
 */
export async function saveWalk(
  userId: string,
  day: string,
  mode: RoadMode,
  road: PublicRoad,
  path: number[],
  stamp: WalkStamp,
): Promise<WalkView> {
  await assertModeOpen(userId, day, mode);
  const state = replayRoute(road.board, road.target, path);
  if (!state) throw new RunError(400, 'Not a legal route');
  const stored = await read(userId, day, mode);
  if (stored.solvedAttempt !== undefined) return NO_WALK;
  if (!state.outcome || state.outcome === 'solved') {
    await addWalkChange(userId, day, mode, { ...stamp, walk: path.length <= 1 ? [] : path });
  }
  return readWalk(userId, day, mode, stored);
}

/**
 * The first step of a try. Counts the try. It starts the clock only if the
 * open request was lost. A reload that keeps the route on the device does not call this,
 * so it neither costs a try nor gives a free one.
 */
export async function startTry(userId: string, day: string, mode: RoadMode): Promise<PlayerRun> {
  await assertModeOpen(userId, day, mode);
  const stored = await read(userId, day, mode);
  if (stored.solvedAttempt !== undefined) return publicRun(userId, day, mode, stored);

  // Count with one atomic step. Two starts can arrive together (a slow first
  // request, then the next try), and a read-then-write would count only one.
  const key = runKey(userId, day, mode);
  await redis.hIncrBy(key, 'attempts', 1);
  await redis.hSetNX(key, 'firstStartMs', String(Date.now()));
  await remember(userId, key);
  return getRun(userId, day, mode);
}

/**
 * The next hint for the route walked so far. Only a hint that shows a new
 * tile costs one of the five, as on the website.
 */
export async function useHint(
  userId: string,
  day: string,
  mode: RoadMode,
  road: PublicRoad,
  goldRoutes: number[][],
  path: number[],
): Promise<{ hint: HintResult; run: PlayerRun }> {
  await assertModeOpen(userId, day, mode);
  if (!replayRoute(road.board, road.target, path)) throw new RunError(400, 'Not a legal route');

  const stored = await read(userId, day, mode);
  const run = await publicRun(userId, day, mode, stored);
  const hint = computeHint(goldRoutes, path, run.guidePath);
  if (!hintRevealsNewTile(run.guidePath, hint.guidePath)) return { hint, run };
  if (run.hintsLeft === 0) throw new RunError(429, 'No hints left');

  const fields = { hints: String(run.hintsUsed + 1), guide: JSON.stringify(hint.guidePath) };
  await write(userId, day, mode, fields);
  return { hint, run: await publicRun(userId, day, mode, { ...stored, ...fields }) };
}

/** Hint for a logged-out player. Nothing is saved, so nothing is counted. */
export function guestHint(road: PublicRoad, goldRoutes: number[][], path: number[], guide: number[]): HintResult {
  if (!replayRoute(road.board, road.target, path)) throw new RunError(400, 'Not a legal route');
  return computeHint(goldRoutes, path, guide);
}

export type Player = { id: string; name: string };

/**
 * The end of a try. The server walks the route itself and decides the
 * result. A solve is kept once: later solves of the same road change nothing.
 * A solve inside the post's own day goes on the leaderboard and the streak.
 * A later one is kept, but as practice.
 */
export async function finishTry(
  player: Player | null,
  day: string,
  mode: RoadMode,
  road: PublicRoad,
  path: number[],
  stamp?: WalkStamp,
): Promise<{ outcome: 'solved' | 'wrong-exit' | 'dead-end'; score: number; run: PlayerRun | null }> {
  const state = replayRoute(road.board, road.target, path);
  if (!state || !state.outcome) throw new RunError(400, 'Not a finished route');
  const { outcome, score } = state;
  if (!player) return { outcome, score, run: null };
  const userId = player.id;

  await assertModeOpen(userId, day, mode);
  // The walk has ended: no walk is in progress now. The end goes in the walk
  // log with its stamp, so a save of this walk that arrives late loses, and a
  // failed finish that arrives late (the same device has walked on since)
  // leaves the newer walk alone. It still counts below: the walk did happen.
  // A solved road keeps no walk (see toPublic). A finish with no stamp comes
  // from an app version that keeps no server walk.
  if (stamp) await addWalkChange(userId, day, mode, { ...stamp });
  const { walk: _ended, ...stored } = await read(userId, day, mode);
  // The trap counts each player's first finished try, once.
  if (Number(stored.attempts ?? 0) <= 1 && (await redis.hSetNX(runKey(userId, day, mode), 'walked', '1'))) {
    await remember(userId, runKey(userId, day, mode));
    await recordFirstTry(day, mode, path);
  }
  if (outcome !== 'solved') {
    // Count the failed walk too. If its start request was lost, the solve
    // that follows still cannot claim fewer tries than the walks that failed.
    if (stored.solvedAttempt === undefined) {
      await redis.hIncrBy(runKey(userId, day, mode), 'fails', 1);
      await remember(userId, runKey(userId, day, mode));
    }
    return { outcome, score, run: await publicRun(userId, day, mode, stored) };
  }
  if (stored.solvedAttempt !== undefined) {
    // A retry of a saved solve. A failed request may have saved the solve but
    // not its rank and streak. recordSolve is safe to run again: it writes the
    // same rank, and a day already on the streak is not counted twice.
    if (stored.counted === '1') {
      await recordSolve(userId, player.name, day, mode, {
        attempts: Number(stored.solvedAttempt),
        hints: Number(stored.hints ?? 0),
        seconds: Number(stored.solveSeconds ?? 0),
      });
    }
    return { outcome, score, run: await publicRun(userId, day, mode, stored) };
  }
  // A solve with no recorded start (for example a lost request) still counts
  // as one try, never as zero, and never fewer than the failed walks plus one.
  const attempt = Math.max(1, Number(stored.attempts ?? 0), Number(stored.fails ?? 0) + 1);
  const now = Date.now();
  const started = Number(stored.firstStartMs ?? now);
  const seconds = Math.max(0, Math.round((now - started) / 1000));
  const counted = now < dayEndMs(day);
  const medal = calcMedalForAttempt(attempt, true);
  const fields: Record<string, string> = {
    attempts: String(attempt),
    solvedAttempt: String(attempt),
    solveSeconds: String(seconds),
    counted: counted ? '1' : '0',
  };
  if (medal) fields.medal = medal;
  await write(userId, day, mode, fields);
  if (counted) {
    const hints = Number(stored.hints ?? 0);
    await recordSolve(userId, player.name, day, mode, { attempts: attempt, hints, seconds });
  }
  return { outcome, score, run: await publicRun(userId, day, mode, { ...stored, ...fields }) };
}
