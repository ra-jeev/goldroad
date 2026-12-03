import { beforeEach, expect, test, vi } from 'vitest';
import { clearRoute, loadRoute, nextStamp, saveRoute } from './savedRoute';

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
  saveRoute('walker', '2026-12-02', 'classic', { path: [1, 2], started: true, by: 'd1', seq: 5 });
  expect(loadRoute('walker', '2026-12-02', 'classic')).toEqual({ path: [1, 2], started: true, by: 'd1', seq: 5 });
  expect(loadRoute('walker', '2026-12-02', 'expedition')).toBeNull();
  clearRoute('walker', '2026-12-02', 'classic');
  expect(loadRoute('walker', '2026-12-02', 'classic')).toBeNull();
});

test('each account has its own walks', () => {
  saveRoute('walker', '2026-12-02', 'classic', { path: [1, 2], started: true, by: 'd1', seq: 5 });
  expect(loadRoute('other', '2026-12-02', 'classic')).toBeNull();
  expect(loadRoute('guest', '2026-12-02', 'classic')).toBeNull();
});

test('walks of roads more than two weeks old are dropped', () => {
  saveRoute('walker', '2026-11-01', 'classic', { path: [1], started: true, by: 'd1', seq: 5 });
  saveRoute('walker', '2026-11-25', 'expedition', { path: [1], started: true, by: 'd1', seq: 5 });
  localStorage.setItem('goldroad-other', 'kept');
  saveRoute('walker', '2026-12-02', 'classic', { path: [1], started: true, by: 'd1', seq: 5 });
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
  expect(() => saveRoute('walker', '2026-12-02', 'classic', { path: [1], started: true, by: 'd1', seq: 5 })).not.toThrow();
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
