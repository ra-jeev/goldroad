import { createDevvitTest } from '@devvit/test/server/vitest';
import { expect, vi } from 'vitest';
import { utcDay } from '../core/day';
import { redis } from '@devvit/web/server';
import { getRun } from '../core/runs';
import { remember } from '../core/userIndex';

// The test host gives no post. Give the routes one, and keep the rest of the
// real request context.
vi.mock('@devvit/web/server', async (importOriginal) => {
  const real = await importOriginal<typeof import('@devvit/web/server')>();
  const context = new Proxy(real.context, {
    get: (target, prop) => (prop === 'postId' ? 't3_route' : Reflect.get(target, prop)),
  });
  return { ...real, context };
});

const { api } = await import('./api');

const test = createDevvitTest();
const DAY = utcDay();

test('a signed-in player gets no Expedition board before solving Classic', async ({ userId }) => {
  const response = await api.request('/road?mode=expedition');
  expect(response.status).toBe(403);
  expect(JSON.stringify(await response.json())).not.toContain('tiles');
  expect(await getRun(userId, DAY, 'expedition')).toMatchObject({ attempts: 0 });
});

test('a returning player gets the Classic board, and the clock waits for Start', async ({ userId }) => {
  await remember(userId, `run:${userId}:2000-01-01:classic`);
  const response = await api.request('/road?mode=classic');
  expect(response.status).toBe(200);
  const body = (await response.json()) as { road: { board: { tiles: number[] } }; playedBefore: boolean; run: { started: boolean } };
  expect(body.road.board.tiles.length).toBeGreaterThan(0);
  expect(body.playedBefore).toBe(true);
  expect(body.run.started).toBe(false);
  expect(await redis.hGet(`run:${userId}:${DAY}:classic`, 'firstStartMs')).toBeUndefined();

  const open = await api.request('/open', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'classic' }),
  });
  expect(open.status).toBe(200);
  expect(await redis.hGet(`run:${userId}:${DAY}:classic`, 'firstStartMs')).toBeDefined();
  expect(await getRun(userId, DAY, 'classic')).toMatchObject({ started: true });
});

test('a new player gets the board, and the clock waits for the guide to close', async ({ userId }) => {
  const response = await api.request('/road?mode=classic');
  expect(response.status).toBe(200);
  expect(await redis.hGet(`run:${userId}:${DAY}:classic`, 'firstStartMs')).toBeUndefined();
});

test('the first hint works when the board shows no guide yet', async ({ userId }) => {
  const road = await api.request('/road?mode=classic');
  const { road: { board } } = (await road.json()) as { road: { board: { start: number } } };
  // The client sends the guide it shows. Before any hint, that is empty.
  const response = await api.request('/hint', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'classic', path: [board.start], guide: [] }),
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { hint: { kind: string } };
  expect(body.hint.kind).toBe('next-step');
  expect(await getRun(userId, DAY, 'classic')).toMatchObject({ hintsUsed: 1 });
});

test('the Classic board says when Expedition was left unfinished', async ({ userId }) => {
  await redis.hSet(`run:${userId}:${DAY}:classic`, { solvedAttempt: '1', attempts: '1' });
  const before = await api.request('/road?mode=classic');
  expect(((await before.json()) as { other: unknown }).other).toMatchObject({ solved: false, started: false });

  await api.request('/open', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'expedition' }),
  });
  const after = await api.request('/road?mode=classic');
  expect(((await after.json()) as { other: unknown }).other).toMatchObject({ solved: false, started: true });
});

const post = (path: string, body: unknown) =>
  api.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('before Start the board has no coin values; Start sends the full board', async ({ userId }) => {
  await remember(userId, `run:${userId}:2000-01-01:classic`);
  const sealed = (await (await api.request('/road?mode=classic')).json()) as {
    sealed: boolean;
    road: { board: { tiles: number[] } };
  };
  expect(sealed.sealed).toBe(true);
  expect(sealed.road.board.tiles.every((value) => value === 0)).toBe(true);

  const opened = (await (await post('/open', { mode: 'classic' })).json()) as {
    road: { board: { tiles: number[] } };
    run: { started: boolean };
  };
  expect(opened.road.board.tiles.some((value) => value > 0)).toBe(true);
  expect(opened.run.started).toBe(true);

  const again = (await (await api.request('/road?mode=classic')).json()) as { sealed: boolean };
  expect(again.sealed).toBe(false);
});

test('the walk in progress is kept on the server, and a walk of one tile clears it', async ({ userId }) => {
  const { board, short } = await openClassic();
  const next = short[1]!;
  const by = 'phone';
  expect((await post('/walk', { mode: 'classic', path: [board.start, next], stamp: { by, seq: 1 } })).status).toBe(200);
  expect(await getRun(userId, DAY, 'classic')).toMatchObject({ walk: [board.start, next], walkBy: by, walkSeq: 1 });

  expect((await post('/walk', { mode: 'classic', path: [board.start, 99], stamp: { by, seq: 2 } })).status).toBe(400);
  expect((await post('/walk', { mode: 'classic', path: [board.start, next] })).status).toBe(400);
  expect((await post('/walk', { mode: 'classic', path: [board.start], stamp: { by, seq: 3 } })).status).toBe(200);
  expect(await getRun(userId, DAY, 'classic')).toMatchObject({ walk: [], walkSeq: 3 });
});

async function openClassic() {
  const { startRun, moveTo } = await import('../../shared/run');
  const opened = (await (await post('/open', { mode: 'classic' })).json()) as {
    road: { board: Parameters<typeof startRun>[0]; target: number };
  };
  const { board, target } = opened.road;
  // Walk the first open tile each time until the walk ends.
  let state = startRun(board);
  while (!state.outcome) {
    const moved = moveTo(board, target, state, [...state.active][0]!);
    if (moved.kind === 'denied') throw new Error('no move');
    state = moved.state;
  }
  // A first step that does not end the walk: the server keeps only open walks.
  const start = startRun(board);
  const open = start.active.find((tile) => {
    const moved = moveTo(board, target, start, tile);
    return moved.kind === 'moved' && !moved.state.outcome;
  });
  if (open === undefined) throw new Error('every first step ends the walk');
  return { board, ended: state.path, before: state.path.slice(0, -1), short: [board.start, open] };
}

test('a late save from the same device never brings back an older walk', async ({ userId }) => {
  const { board, short } = await openClassic();
  const by = 'phone';
  // An undo (count 2), then the longer walk from before it (count 1) arrives late.
  await post('/walk', { mode: 'classic', path: [board.start], stamp: { by, seq: 2 } });
  await post('/walk', { mode: 'classic', path: short, stamp: { by, seq: 1 } });
  expect(await getRun(userId, DAY, 'classic')).toMatchObject({ walk: [], walkSeq: 2 });
  // A newer change wins again.
  await post('/walk', { mode: 'classic', path: short, stamp: { by, seq: 3 } });
  expect(await getRun(userId, DAY, 'classic')).toMatchObject({ walk: short, walkSeq: 3 });
});

test('between devices, the change that arrives last wins, whatever their clocks say', async ({ userId }) => {
  const { board, short } = await openClassic();
  // The tablet's count is far ahead of the phone's: counts of two devices are not compared.
  await post('/walk', { mode: 'classic', path: short, stamp: { by: 'tablet', seq: 900 } });
  await post('/walk', { mode: 'classic', path: [board.start], stamp: { by: 'phone', seq: 4 } });
  expect(await getRun(userId, DAY, 'classic')).toMatchObject({ walk: [], walkBy: 'phone', walkSeq: 4 });
});

test('saves that run at the same time never write over a newer one', async ({ userId }) => {
  const { board, short } = await openClassic();
  const by = 'phone';
  // Many saves at once, out of order. The highest count must win.
  const saves = [5, 2, 9, 1, 7, 3, 8, 4, 6].map((seq) =>
    post('/walk', { mode: 'classic', path: seq === 9 ? [board.start] : short, stamp: { by, seq } }),
  );
  await Promise.all(saves);
  expect(await getRun(userId, DAY, 'classic')).toMatchObject({ walk: [], walkSeq: 9 });
});

test('a late failed finish never clears a newer walk, and a late save never revives a finished one', async ({ userId }) => {
  const { ended, before, short } = await openClassic();
  const by = 'phone';
  await post('/start', { mode: 'classic' });

  // The finish (count 2) arrives after the next try's walk (count 3): the walk stays.
  await post('/walk', { mode: 'classic', path: short, stamp: { by, seq: 3 } });
  expect((await post('/finish', { mode: 'classic', path: ended, stamp: { by, seq: 2 } })).status).toBe(200);
  expect(await getRun(userId, DAY, 'classic')).toMatchObject({ walk: short, walkSeq: 3 });

  // A finish in order clears the walk, and the save before it, arriving late, is refused.
  expect((await post('/finish', { mode: 'classic', path: ended, stamp: { by, seq: 5 } })).status).toBe(200);
  await post('/walk', { mode: 'classic', path: before, stamp: { by, seq: 4 } });
  expect(await getRun(userId, DAY, 'classic')).toMatchObject({ walk: [], walkSeq: 5 });
});

test('a device keeps its highest count, so a change from another device never lets a late one back in', async ({ userId }) => {
  const { board, short } = await openClassic();
  await post('/walk', { mode: 'classic', path: short, stamp: { by: 'phone', seq: 2 } });
  await post('/walk', { mode: 'classic', path: [board.start], stamp: { by: 'tablet', seq: 1 } });
  // The phone's older save arrives last. The phone already had count 2.
  await post('/walk', { mode: 'classic', path: short, stamp: { by: 'phone', seq: 1 } });
  expect(await getRun(userId, DAY, 'classic')).toMatchObject({ walk: [], walkBy: 'tablet' });
});

test('a change takes its number and is written in one step, so the walk never moves back', async ({ userId }) => {
  const { board, short } = await openClassic();
  const key = `walks:${userId}:${DAY}:classic`;
  const seen: number[] = [];
  const note = async () => seen.push((await getRun(userId, DAY, 'classic')).walkRev);
  // The phone's reset (count 2) stops on its way. Meanwhile the tablet resets,
  // and an older phone save (count 1) arrives.
  await post('/walk', { mode: 'classic', path: [board.start], stamp: { by: 'tablet', seq: 1 } });
  await note();
  await post('/walk', { mode: 'classic', path: short, stamp: { by: 'phone', seq: 1 } });
  await note();
  // The stopped reset goes on: it takes the next slot, after the others.
  await post('/walk', { mode: 'classic', path: [board.start], stamp: { by: 'phone', seq: 2 } });
  await note();
  expect(seen).toEqual([1, 2, 3]);
  expect(await getRun(userId, DAY, 'classic')).toMatchObject({ walk: [], walkBy: 'phone', walkSeq: 2 });
  // Slots are only full, from 1 up, never with a gap.
  expect(Object.keys(await redis.hGetAll(key)).map(Number).sort((a, b) => a - b)).toEqual([1, 2, 3]);
});

test('when another change takes the free slot first, a change takes the next one', async ({ userId }) => {
  const { board, short } = await openClassic();
  const key = `walks:${userId}:${DAY}:classic`;
  await post('/walk', { mode: 'classic', path: short, stamp: { by: 'phone', seq: 1 } });
  const saves = [2, 3, 4, 5, 6].map((seq) =>
    post('/walk', { mode: 'classic', path: seq === 6 ? [board.start] : short, stamp: { by: 'phone', seq } }),
  );
  await Promise.all(saves);
  expect(Object.keys(await redis.hGetAll(key)).map(Number).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
  expect(await getRun(userId, DAY, 'classic')).toMatchObject({ walk: [], walkSeq: 6 });
});

test('a walk kept by app version 1.0.13 is resumed, and the next change replaces it', async ({ userId }) => {
  const { board, short } = await openClassic();
  await redis.hSet(`run:${userId}:${DAY}:classic`, { walk: JSON.stringify(short), walkAt: '123' });
  expect(await getRun(userId, DAY, 'classic')).toMatchObject({ walk: short, walkBy: null, walkRev: 0 });
  await post('/walk', { mode: 'classic', path: [board.start], stamp: { by: 'phone', seq: 1 } });
  expect(await getRun(userId, DAY, 'classic')).toMatchObject({ walk: [], walkBy: 'phone' });
  // The old walk is gone, so it does not come back when the log expires.
  await redis.del(`walks:${userId}:${DAY}:classic`);
  expect(await getRun(userId, DAY, 'classic')).toMatchObject({ walk: [], walkBy: null });
});

test('/walk says which change is now in force', async () => {
  const { short } = await openClassic();
  const saved = (await (await post('/walk', { mode: 'classic', path: short, stamp: { by: 'phone', seq: 1 } })).json()) as {
    walkBy: string;
    walkRev: number;
  };
  expect(saved).toEqual({ walkBy: 'phone', walkRev: expect.any(Number) });
  expect(saved.walkRev).toBeGreaterThan(0);
});
