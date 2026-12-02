// The route of the try in progress, kept on this device in localStorage, as
// the website keeps its progress, so closing the tab or the app continues the
// same try. A solve the server has not confirmed is kept the same way, so it
// can be sent again. The server never relies on it: it replays every route
// it is sent.
import type { RoadMode } from '../shared/api';

type SavedRoute = { path: number[]; started: boolean };

const PREFIX = 'goldroad:route:';
const key = (day: string, mode: RoadMode) => `${PREFIX}${day}:${mode}`;
/** Before 1.0.11 the route lived in sessionStorage under this key. */
const oldKey = (day: string, mode: RoadMode) => `goldroad:${day}:${mode}`;

/** Routes of roads older than this are dropped, so storage does not grow. */
const KEEP_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

function parse(raw: string | null): SavedRoute | null {
  if (!raw) return null;
  const saved = JSON.parse(raw) as SavedRoute;
  return Array.isArray(saved.path) ? saved : null;
}

export function loadRoute(day: string, mode: RoadMode): SavedRoute | null {
  try {
    const saved = parse(localStorage.getItem(key(day, mode)));
    if (saved) return saved;
  } catch {
    // Storage can be blocked. Try the old place, then start over.
  }
  try {
    const old = parse(sessionStorage.getItem(oldKey(day, mode)));
    if (old) {
      sessionStorage.removeItem(oldKey(day, mode));
      saveRoute(day, mode, old);
    }
    return old;
  } catch {
    return null;
  }
}

export function saveRoute(day: string, mode: RoadMode, route: SavedRoute): void {
  try {
    localStorage.setItem(key(day, mode), JSON.stringify(route));
    dropOldRoutes(day);
  } catch {
    // Storage can be blocked. The game still works; a reload starts over.
  }
}

export function clearRoute(day: string, mode: RoadMode): void {
  try {
    localStorage.removeItem(key(day, mode));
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
    const saved = Date.parse(`${name.slice(PREFIX.length, PREFIX.length + 10)}T00:00:00Z`);
    if (Number.isNaN(saved) || saved < cutoff) localStorage.removeItem(name);
  }
}
