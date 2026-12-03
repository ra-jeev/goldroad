// The route of the try in progress, kept on this device in localStorage, as
// the website keeps its progress, so closing the tab or the app continues the
// same try. A solve the server has not confirmed is kept the same way, so it
// can be sent again. Each Reddit account (and a logged-out player) has its
// own routes, so a second account on the device never takes over a walk.
//
// Devvit serves each app version from its own web address, so this storage
// starts empty after an update. The server keeps the walk too (/api/walk);
// the game falls back to that copy.
import type { RoadMode } from '../shared/api';

/**
 * `at` is the device time of the last change. The newer of this copy and the
 * server copy wins. A reset is kept as a walk of one tile, so it wins over
 * an older, longer walk on the server.
 */
export type SavedRoute = { path: number[]; started: boolean; at: number };

const PREFIX = 'goldroad:route:';
const key = (who: string, day: string, mode: RoadMode) => `${PREFIX}${who}:${day}:${mode}`;
/** The day in a key: the second-last part. */
const DAY_IN_KEY = /:(\d{4}-\d{2}-\d{2}):[a-z]+$/;

/** Routes of roads older than this are dropped, so storage does not grow. */
const KEEP_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

export function loadRoute(who: string, day: string, mode: RoadMode): SavedRoute | null {
  try {
    const raw = localStorage.getItem(key(who, day, mode));
    if (!raw) return null;
    const saved = JSON.parse(raw) as SavedRoute;
    return Array.isArray(saved.path) ? { ...saved, at: Number(saved.at) || 0 } : null;
  } catch {
    return null;
  }
}

export function saveRoute(who: string, day: string, mode: RoadMode, route: SavedRoute): void {
  try {
    localStorage.setItem(key(who, day, mode), JSON.stringify(route));
    dropOldRoutes(day);
  } catch {
    // Storage can be blocked or full. The server keeps the walk too.
  }
}

export function clearRoute(who: string, day: string, mode: RoadMode): void {
  try {
    localStorage.removeItem(key(who, day, mode));
  } catch {
    // See saveRoute.
  }
}

/** Remove saved routes of roads more than KEEP_DAYS before `day`. */
function dropOldRoutes(day: string): void {
  const cutoff = Date.parse(`${day}T00:00:00Z`) - KEEP_DAYS * DAY_MS;
  for (let index = localStorage.length - 1; index >= 0; index -= 1) {
    const name = localStorage.key(index);
    if (!name?.startsWith(PREFIX)) continue;
    const match = DAY_IN_KEY.exec(name);
    const saved = match ? Date.parse(`${match[1]}T00:00:00Z`) : Number.NaN;
    if (Number.isNaN(saved) || saved < cutoff) localStorage.removeItem(name);
  }
}
