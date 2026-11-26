import { redis } from '@devvit/web/server';
import { createDevvitTest } from '@devvit/test/server/vitest';
import { expect } from 'vitest';
import { getGoldRoutes, getOrCreateRoad, getOrCreateRoadNo } from './road';

const test = createDevvitTest();

test('first requests at the same time agree on one number', async () => {
  const numbers = await Promise.all(Array.from({ length: 6 }, () => getOrCreateRoadNo('2026-11-26')));
  expect(new Set(numbers)).toEqual(new Set([1]));
});

test('a slow request can never give a day a second number', async () => {
  const first = await getOrCreateRoadNo('2026-11-26');
  // Other days are numbered while the slow request waits.
  await Promise.all(['2026-11-27', '2026-11-28'].map((day) => getOrCreateRoadNo(day)));
  expect(await getOrCreateRoadNo('2026-11-26')).toBe(first);
  expect(await getOrCreateRoadNo('2026-11-28')).toBe(3);
});

test('days that start at the same time get numbers with no gaps', async () => {
  await getOrCreateRoadNo('2026-11-25');
  const days = ['2026-11-26', '2026-11-27', '2026-11-28'];
  const numbers = await Promise.all([...days, ...days].map((day) => getOrCreateRoadNo(day)));
  expect(numbers).toEqual([2, 3, 4, 2, 3, 4]);
});

test('a day with no road keeps its number unused', async () => {
  expect(await getOrCreateRoadNo('2026-11-26')).toBe(1);
  expect(await getOrCreateRoadNo('2026-11-29')).toBe(4);
});

test('an install from the old counter goes on from its numbers', async () => {
  await redis.set('roadno:2026-11-25', '1');
  await redis.set('roadno:2026-11-26', '2');
  await redis.set('roadno:count', '2');
  expect(await getOrCreateRoadNo('2026-11-26')).toBe(2);
  expect(await getOrCreateRoadNo('2026-11-27')).toBe(3);
  expect(await getOrCreateRoadNo('2026-11-28')).toBe(4);
  expect(await redis.get('roadno:first')).toBe('2026-11-25');
});

test('a day missed at the change keeps its number unused', async () => {
  await redis.set('roadno:2026-11-25', '1');
  await redis.set('roadno:2026-11-26', '2');
  await redis.set('roadno:count', '2');
  expect(await getOrCreateRoadNo('2026-11-28')).toBe(4);
  expect(await redis.get('roadno:first')).toBe('2026-11-25');
});

test('a number the old counter skipped is never given twice', async () => {
  await redis.set('roadno:2026-11-25', '1');
  await redis.set('roadno:2026-11-26', '3');
  await redis.set('roadno:count', '3');
  expect(await getOrCreateRoadNo('2026-11-27')).toBe(4);
  expect(await getOrCreateRoadNo('2026-11-25')).toBe(1);
});

test('a test road keeps number 0', async () => {
  await redis.set('roadno:2000-01-02', '0');
  expect(await getOrCreateRoadNo('2000-01-02')).toBe(0);
});

test('first calls for a road at the same time all get one board and its routes', async () => {
  const roads = await Promise.all(Array.from({ length: 4 }, () => getOrCreateRoad('2026-11-26', 'classic')));
  for (const road of roads) expect(road.board).toEqual(roads[0]!.board);
  expect((await getGoldRoutes('2026-11-26', 'classic'))?.length).toBeGreaterThan(0);
}, 60_000);

test('a road stored before route ids still finds its routes', async () => {
  await redis.set('road:2026-11-20:classic', JSON.stringify({ board: {}, target: 1 }));
  await redis.set('gold:2026-11-20:classic', JSON.stringify([[0, 1]]));
  expect(await getGoldRoutes('2026-11-20', 'classic')).toEqual([[0, 1]]);
});

test('an old counter too far back still never repeats a number', async () => {
  await redis.set('roadno:2025-10-21', '5');
  await redis.set('roadno:count', '5');
  // 401 days later, past the lookback.
  expect(await getOrCreateRoadNo('2026-11-26')).toBe(6);
  expect(await getOrCreateRoadNo('2026-11-27')).toBe(7);
});
