import { beforeEach, expect, test, vi } from 'vitest';
import { clearRoute, loadRoute, nextStamp, pickWalk, saveRoute } from './savedRoute';

class MemoryStorage {
  private items = new Map<string, string>();
  get length() {
    return this.items.size;
  }
  key(index: number) {
    return [...this.items.keys()][index] ?? null;
  }
  getItem(name: string) {
    return this.items.get(name) ?? null;
  }
  setItem(name: string, value: string) {
    this.items.set(name, value);
  }
  removeItem(name: string) {
    this.items.delete(name);
  }
}

beforeEach(() => {
  vi.stubGlobal('localStorage', new MemoryStorage());
});

test('a walk is kept in localStorage and cleared on request', () => {
  saveRoute('walker', '2026-12-02', 'classic', { path: [1, 2], started: true, by: 'd1', seq: 5, base: 0 });
  expect(loadRoute('walker', '2026-12-02', 'classic')).toEqual({ path: [1, 2], started: true, by: 'd1', seq: 5, base: 0 });
  expect(loadRoute('walker', '2026-12-02', 'expedition')).toBeNull();
  clearRoute('walker', '2026-12-02', 'classic');
  expect(loadRoute('walker', '2026-12-02', 'classic')).toBeNull();
});

test('each account has its own walks', () => {
  saveRoute('walker', '2026-12-02', 'classic', { path: [1, 2], started: true, by: 'd1', seq: 5, base: 0 });
  expect(loadRoute('other', '2026-12-02', 'classic')).toBeNull();
  expect(loadRoute('guest', '2026-12-02', 'classic')).toBeNull();
});

test('walks of roads more than two weeks old are dropped', () => {
  saveRoute('walker', '2026-11-01', 'classic', { path: [1], started: true, by: 'd1', seq: 5, base: 0 });
  saveRoute('walker', '2026-11-25', 'expedition', { path: [1], started: true, by: 'd1', seq: 5, base: 0 });
  localStorage.setItem('goldroad-other', 'kept');
  saveRoute('walker', '2026-12-02', 'classic', { path: [1], started: true, by: 'd1', seq: 5, base: 0 });
  expect(loadRoute('walker', '2026-11-01', 'classic')).toBeNull();
  expect(loadRoute('walker', '2026-11-25', 'expedition')).not.toBeNull();
  expect(localStorage.getItem('goldroad-other')).toBe('kept');
});

test('a full or blocked storage never throws', () => {
  vi.stubGlobal('localStorage', {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
    removeItem: () => {
      throw new Error('blocked');
    },
  });
  expect(() => saveRoute('walker', '2026-12-02', 'classic', { path: [1], started: true, by: 'd1', seq: 5, base: 0 })).not.toThrow();
  expect(loadRoute('walker', '2026-12-02', 'classic')).toBeNull();
  expect(() => clearRoute('walker', '2026-12-02', 'classic')).not.toThrow();
});

test('each walk change gets a higher count from the same device', () => {
  const first = nextStamp();
  const second = nextStamp();
  expect(second.by).toBe(first.by);
  expect(second.seq).toBeGreaterThan(first.seq);
  // The count is kept, so it keeps going up after a reload.
  expect(localStorage.getItem('goldroad:seq')).toBe(String(second.seq));
});

const server = (walk: number[], walkBy: string | null, walkSeq: number, walkRev: number) => ({ walk, walkBy, walkSeq, walkRev });
const local = (path: number[], by: string, seq: number, base: number) => ({ path, started: true, by, seq, base });

test('a walk kept by app version 1.0.13 is resumed on the new version', () => {
  expect(pickWalk(null, server([1, 2, 3], null, 0, 0))?.path).toEqual([1, 2, 3]);
});

test('an undo not yet sent, made after resuming another device’s walk, is kept', () => {
  // The phone resumed the tablet's walk (server number 7), undid a step, then closed.
  expect(pickWalk(local([1, 2], 'phone', 4, 7), server([1, 2, 3], 'tablet', 9, 7))?.path).toEqual([1, 2]);
});

test('a newer walk from another device wins over this device’s copy', () => {
  expect(pickWalk(local([1, 2], 'phone', 4, 7), server([1, 2, 3, 4], 'tablet', 10, 8))?.path).toEqual([1, 2, 3, 4]);
  // A reset there starts the walk afresh here.
  expect(pickWalk(local([1, 2], 'phone', 4, 7), server([], 'tablet', 11, 9))).toBeNull();
});

test('between two copies from this device, the higher count wins', () => {
  expect(pickWalk(local([1], 'phone', 5, 3), server([1, 2], 'phone', 4, 3))?.path).toEqual([1]);
  expect(pickWalk(local([1], 'phone', 3, 3), server([1, 2], 'phone', 4, 4))?.path).toEqual([1, 2]);
});

test('a logged-out player has only this device’s copy', () => {
  expect(pickWalk(local([1, 2], 'guest-device', 1, 0), null)?.path).toEqual([1, 2]);
});
