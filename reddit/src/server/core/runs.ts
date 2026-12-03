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
  /** The walk in progress, as JSON. Removed when a walk ends. */
  walk?: string;
  /** The device that made the newest walk change, and its count for it. */
  walkBy?: string;
  walkSeq?: string;
};

export class RunError extends Error {
  constructor(
    readonly status: 400 | 403 | 409 | 429,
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

function toPublic(stored: StoredRun): PlayerRun {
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
    walk: stored.walk && stored.solvedAttempt === undefined ? (JSON.parse(stored.walk) as number[]) : [],
    walkBy: stored.walkBy ?? null,
    walkSeq: Number(stored.walkSeq ?? 0),
  };
}

export async function getRun(userId: string, day: string, mode: RoadMode): Promise<PlayerRun> {
  return toPublic(await read(userId, day, mode));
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
 * A walk change that came late: the same device already sent a newer change.
 * Changes from one device are ordered by its own count, never by its clock.
 * Between devices, the change that reaches the server last wins: a player
 * moves to another device only after the last one stopped.
 */
function isStale(stored: StoredRun, stamp: WalkStamp): boolean {
  return stored.walkBy === stamp.by && stamp.seq <= Number(stored.walkSeq ?? 0);
}

type WalkChange = { set?: Record<string, string>; del?: string[] };

const LOCK_SECONDS = 5;
const LOCK_TRIES = 40;
const LOCK_WAIT_MS = 50;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * Read the run, decide the walk change, and write it, with no other walk
 * change between the read and the write. A short lock on the run does this:
 * an older save can never write over a newer one that came between. The
 * lock ends by itself after a few seconds if a request dies holding it.
 */
async function changeWalk(
  userId: string,
  day: string,
  mode: RoadMode,
  decide: (stored: StoredRun) => WalkChange | null,
): Promise<StoredRun> {
  const key = runKey(userId, day, mode);
  const lock = `lock:${key}`;
  const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  for (let round = 0; round < LOCK_TRIES; round += 1) {
    await redis.set(lock, token, { nx: true, expiration: new Date(Date.now() + LOCK_SECONDS * 1000) });
    // Read the lock back: the reply of a set with nx differs between clients.
    if ((await redis.get(lock)) === token) {
      try {
        const stored = await read(userId, day, mode);
        const change = decide(stored);
        if (!change) return stored;
        if (change.set) await redis.hSet(key, change.set);
        if (change.del?.length) await redis.hDel(key, change.del);
        await remember(userId, key);
        const next: StoredRun = { ...stored, ...change.set };
        for (const field of change.del ?? []) delete next[field as keyof StoredRun];
        return next;
      } finally {
        if ((await redis.get(lock)) === token) await redis.del(lock);
      }
    }
    await sleep(LOCK_WAIT_MS);
  }
  throw new RunError(409, 'The road is busy. Try again.');
}

/**
 * Keep the walk in progress on the server. Only a legal walk that has not
 * failed is kept: a solve the server has not confirmed is kept too, so it can
 * be sent again from another app version or device. A solved road keeps none.
 *
 * Saves can arrive out of order (a slow request, a save sent as the page
 * closed), so a late save is refused (see isStale). A walk of one tile is a
 * reset: it is kept as no walk, with its stamp, so it wins over an older,
 * longer walk.
 */
export async function saveWalk(
  userId: string,
  day: string,
  mode: RoadMode,
  road: PublicRoad,
  path: number[],
  stamp: WalkStamp,
): Promise<void> {
  await assertModeOpen(userId, day, mode);
  const state = replayRoute(road.board, road.target, path);
  if (!state) throw new RunError(400, 'Not a legal route');
  if (state.outcome && state.outcome !== 'solved') return;
  await changeWalk(userId, day, mode, (stored) => {
    if (stored.solvedAttempt !== undefined || isStale(stored, stamp)) return null;
    const walk = JSON.stringify(path.length <= 1 ? [] : path);
    return { set: { walk, walkBy: stamp.by, walkSeq: String(stamp.seq) } };
  });
}

/**
 * The first step of a try. Counts the try. It starts the clock only if the
 * open request was lost. A reload that keeps the route on the device does not call this,
 * so it neither costs a try nor gives a free one.
 */
export async function startTry(userId: string, day: string, mode: RoadMode): Promise<PlayerRun> {
  await assertModeOpen(userId, day, mode);
  const stored = await read(userId, day, mode);
  if (stored.solvedAttempt !== undefined) return toPublic(stored);

  // Count with one atomic step. Two starts can arrive together (a slow first
  // request, then the next try), and a read-then-write would count only one.
  const key = runKey(userId, day, mode);
  await redis.hIncrBy(key, 'attempts', 1);
  await redis.hSetNX(key, 'firstStartMs', String(Date.now()));
  await remember(userId, key);
  return toPublic(await read(userId, day, mode));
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
  const run = toPublic(stored);
  const hint = computeHint(goldRoutes, path, run.guidePath);
  if (!hintRevealsNewTile(run.guidePath, hint.guidePath)) return { hint, run };
  if (run.hintsLeft === 0) throw new RunError(429, 'No hints left');

  const fields = { hints: String(run.hintsUsed + 1), guide: JSON.stringify(hint.guidePath) };
  await write(userId, day, mode, fields);
  return { hint, run: toPublic({ ...stored, ...fields }) };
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
  // The walk has ended: no walk is in progress now. The end keeps its stamp,
  // so a save of this walk that arrives late is refused. A failed finish
  // that arrives late (the same device has walked on since) leaves the newer
  // walk alone; it still counts below, because the walk did happen. A solve
  // always clears the walk: a solved road keeps none.
  const { walk: _ended, ...stored } = await changeWalk(userId, day, mode, (now) => {
    if (outcome !== 'solved' && stamp && isStale(now, stamp)) return null;
    return {
      del: ['walk'],
      ...(stamp && !isStale(now, stamp) ? { set: { walkBy: stamp.by, walkSeq: String(stamp.seq) } } : {}),
    };
  });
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
    return { outcome, score, run: toPublic(stored) };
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
    return { outcome, score, run: toPublic(stored) };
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
  return { outcome, score, run: toPublic({ ...stored, ...fields }) };
}
