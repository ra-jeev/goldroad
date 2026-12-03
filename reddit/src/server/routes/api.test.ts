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
  await api.request('/road?mode=classic');
  // Start: the clock runs and the full board comes.
  const opened = await api.request('/open', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'classic' }),
  });
  const { road: { board } } = (await opened.json()) as { road: { board: { start: number } } };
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

test('the walk checkpoint endpoint is no longer available', async () => {
  const response = await api.request('/walk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'classic', path: [0, 1] }),
  });
  expect(response.status).toBe(404);
});

test('finish still validates a route sent by an older client', async () => {
  const response = await api.request('/finish', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'classic', path: [99], stamp: { by: 'old-device', seq: 1 } }),
  });
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: 'Not a finished route' });
});
