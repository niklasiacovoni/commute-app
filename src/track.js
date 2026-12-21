// A vehicle on its track: where it is along the line, and where each car sits so a train bends through a
// curve the way a real one does. No browser APIs, so it runs in tests too.
//
// A car rests on the track at its front and its rear: its middle is halfway between those two points and it
// points from the rear to the front. Placing every car that way makes a train follow the line smoothly, with
// no sudden turns where the line's drawn points meet.

import { bearingBetween } from './shapes.js';

const M_PER_DEG = 111320;

/** A line ready to be measured along: its points, the distance to each from the start (metres), its length. */
export function makeTrack(path) {
  if (!Array.isArray(path) || path.length < 2) return null;
  const points = path.map((p) => ({ lat: p.lat, lon: p.lon }));
  const cos = Math.cos((points[0].lat * Math.PI) / 180);
  const cum = [0];
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    cum.push(cum[i - 1] + Math.hypot((b.lon - a.lon) * cos * M_PER_DEG, (b.lat - a.lat) * M_PER_DEG));
  }
  if (cum[cum.length - 1] === 0) return null;
  return { points, cum, length: cum[cum.length - 1], cos };
}

/**
 * Where a point is along the track: { along (metres from the start), away (metres off the line) }.
 * `hint`, the last known `along`, settles a line that passes the same place twice: of the parts nearly as
 * near as the nearest, the one closest to the hint wins.
 */
export function locate(track, point, hint = null) {
  const { points, cum, cos } = track;
  const candidates = [];
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    const ax = (point.lon - a.lon) * cos * M_PER_DEG;
    const ay = (point.lat - a.lat) * M_PER_DEG;
    const bx = (b.lon - a.lon) * cos * M_PER_DEG;
    const by = (b.lat - a.lat) * M_PER_DEG;
    const span = bx * bx + by * by;
    const share = span === 0 ? 0 : Math.max(0, Math.min(1, (ax * bx + ay * by) / span));
    const away = Math.hypot(ax - bx * share, ay - by * share);
    candidates.push({ along: cum[i - 1] + (cum[i] - cum[i - 1]) * share, away });
  }
  let best = candidates[0];
  for (const c of candidates) if (c.away < best.away) best = c;
  if (hint !== null && Number.isFinite(hint)) {
    for (const c of candidates) {
      if (c.away <= best.away + 20 && Math.abs(c.along - hint) < Math.abs(best.along - hint)) best = c;
    }
  }
  return best;
}

/** The point at `along` metres from the start. Past either end it carries on in the direction of the end part. */
export function pointAt(track, along) {
  const { points, cum, length } = track;
  let i = 1;
  if (along <= 0) i = 1;
  else if (along >= length) i = points.length - 1;
  else {
    let lo = 1;
    let hi = points.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] < along) lo = mid + 1;
      else hi = mid;
    }
    i = lo;
  }
  const a = points[i - 1];
  const b = points[i];
  const span = cum[i] - cum[i - 1];
  const share = span === 0 ? 0 : (along - cum[i - 1]) / span;
  return { lat: a.lat + (b.lat - a.lat) * share, lon: a.lon + (b.lon - a.lon) * share };
}

/**
 * Each car's middle and the way it faces, for a vehicle whose middle is at `along`.
 * cars: each car's length in metres, front car last (as shapes.js draws them); gap: metres between cars.
 * Returns [{ lat, lon, heading }] in the same order. heading is null where the car has no length.
 */
export function placeCars(track, along, cars, gap = 0) {
  const total = cars.reduce((sum, car) => sum + car, 0) + gap * (cars.length - 1);
  let rear = along - total / 2;
  return cars.map((car) => {
    const back = pointAt(track, rear);
    const front = pointAt(track, rear + car);
    rear += car + gap;
    return { lat: (back.lat + front.lat) / 2, lon: (back.lon + front.lon) / 2, heading: bearingBetween(back, front) };
  });
}

/**
 * The path the way the ride goes: a whole line is drawn from one end, so it is turned round when the ride
 * gets on further along it than it gets off.
 */
export function orient(path, from, to) {
  const track = makeTrack(path);
  if (!track || !from || !to) return path;
  return locate(track, from).along <= locate(track, to).along ? path : [...path].reverse();
}
