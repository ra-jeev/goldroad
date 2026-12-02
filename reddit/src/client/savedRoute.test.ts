import { beforeEach, expect, test, vi } from 'vitest';
import { clearRoute, loadRoute, saveRoute } from './savedRoute';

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
  vi.stubGlobal('sessionStorage', new MemoryStorage());
});

test('a walk is kept in localStorage and cleared on request', () => {
  saveRoute('2026-12-02', 'classic', { path: [1, 2], started: true });
  expect(localStorage.getItem('goldroad:route:2026-12-02:classic')).not.toBeNull();
  expect(loadRoute('2026-12-02', 'classic')).toEqual({ path: [1, 2], started: true });
  expect(loadRoute('2026-12-02', 'expedition')).toBeNull();
  clearRoute('2026-12-02', 'classic');
  expect(loadRoute('2026-12-02', 'classic')).toBeNull();
});

test('a walk saved by an older version in sessionStorage moves to localStorage', () => {
  sessionStorage.setItem('goldroad:2026-12-02:classic', JSON.stringify({ path: [3], started: false }));
  expect(loadRoute('2026-12-02', 'classic')).toEqual({ path: [3], started: false });
  expect(sessionStorage.getItem('goldroad:2026-12-02:classic')).toBeNull();
  expect(localStorage.getItem('goldroad:route:2026-12-02:classic')).not.toBeNull();
});

test('walks of roads more than two weeks old are dropped', () => {
  saveRoute('2026-11-01', 'classic', { path: [1], started: true });
  saveRoute('2026-11-25', 'classic', { path: [1], started: true });
  localStorage.setItem('goldroad-other', 'kept');
  saveRoute('2026-12-02', 'classic', { path: [1], started: true });
  expect(loadRoute('2026-11-01', 'classic')).toBeNull();
  expect(loadRoute('2026-11-25', 'classic')).not.toBeNull();
  expect(localStorage.getItem('goldroad-other')).toBe('kept');
});
