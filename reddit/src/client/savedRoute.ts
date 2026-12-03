// The route of the try in progress, kept on this device in localStorage, as
// the website keeps its progress, so closing the tab or the app continues the
// same try. A solve the server has not confirmed is kept the same way, so it
// can be sent again. Each Reddit account (and a logged-out player) has its
// own routes, so a second account on the device never takes over a walk.
//
// Devvit serves each app version from its own web address, so this storage
// starts empty after an update. The server keeps the walk too (/api/walk);
// the game falls back to that copy.
import type { RoadMode, WalkStamp } from '../shared/api';

/**
 * `by` and `seq` stamp the last change (see nextStamp). A reset is kept as a
 * walk of one tile, so it wins over an older, longer walk on the server.
 */
export type SavedRoute = { path: number[]; started: boolean } & WalkStamp;

const DEVICE_KEY = 'goldroad:device';
const SEQ_KEY = 'goldroad:seq';
let memoryDevice: string | null = null;
let memorySeq = 0;

/**
 * This device's id: random, kept in this app version's storage. With no
 * storage it lasts one page load, which is right: no walk is kept here then.
 */
export function deviceId(): string {
  try {
    const kept = localStorage.getItem(DEVICE_KEY);
    if (kept) return kept;
    const made = randomId();
    localStorage.setItem(DEVICE_KEY, made);
    return made;
  } catch {
    memoryDevice ??= randomId();
    return memoryDevice;
  }
}

/**
 * The stamp of a new walk change. The count goes up by one each time, on this
 * device, so changes are ordered also when the device clock is wrong.
 */
export function nextStamp(): WalkStamp {
  let seq = memorySeq + 1;
  try {
    seq = Math.max(seq, Number(localStorage.getItem(SEQ_KEY) ?? 0) + 1);
    localStorage.setItem(SEQ_KEY, String(seq));
  } catch {
    // See deviceId.
  }
  memorySeq = seq;
  return { by: deviceId(), seq };
}

function randomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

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
    return Array.isArray(saved.path) && typeof saved.by === 'string' && Number(saved.seq) > 0 ? saved : null;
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
