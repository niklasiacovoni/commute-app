// The vehicle's own shape on the map: a symbol when the map is far out, its real size when you are close in.
// No browser APIs, so it runs in tests too.
//
// A bus is one rounded body, a metro train three cars, a commuter train six (drawn as four when a symbol),
// a tram short sections, a boat a hull. The front is to the right before turning: the front car has a
// rounded nose and a window. The feed does not say whether a bus is articulated or a train one unit or two,
// so every bus is 12 m and every commuter train one unit.

// SL's real sizes in metres: each car's length, the width, the gap between cars and the corners.
const REAL = {
  bus: { cars: [12], width: 2.55, gap: 0, round: 0.6 },
  metro: { cars: [46.5, 46.5, 46.5], width: 2.9, gap: 1.2, round: 0.5 }, // C20: three cars, 140 m
  tram: { cars: [10.5, 9, 10.5], width: 2.65, gap: 0.5, round: 0.8 }, // A35 on Spårväg City, 30 m
  train: { cars: [18.5, 17.5, 17.5, 17.5, 17.5, 18.5], width: 3.3, gap: 0.8, round: 0.5 }, // X60: six cars, 107 m
  ship: { cars: [30], width: 7, gap: 0, round: 2 },
};
REAL.ferry = REAL.ship;

// The symbols, in screen pixels: the same size at every zoom.
const SYMBOL = {
  bus: { cars: [36], width: 15, gap: 0, round: 5 },
  metro: { cars: [23, 23, 23], width: 14, gap: 3, round: 3 },
  tram: { cars: [16, 11, 16], width: 14, gap: 2, round: 6 },
  train: { cars: [19, 18, 18, 19], width: 15, gap: 3, round: 3 },
  ship: { cars: [38], width: 15, gap: 0, round: 5 },
};
SYMBOL.ferry = SYMBOL.ship;

/** Drawn at its real size, a vehicle is never narrower than this, or it vanishes into the 5 px line it runs on. */
export const NARROWEST = 10;

const lengthOf = (shape) => shape.cars.reduce((sum, car) => sum + car, 0) + shape.gap * (shape.cars.length - 1);

/** Metres in one screen pixel of Google's map, at a zoom and a latitude. */
export function metresPerPixel(zoom, lat) {
  return (156543.03392 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;
}

/**
 * The shape to draw, in screen pixels: { cars, width, gap, round, length, real }.
 * `real` is true when the vehicle is drawn to scale: when its real length is longer than its symbol.
 */
export function vehicleShape(mode, zoom, lat) {
  const kind = REAL[mode] ? mode : 'bus';
  const symbol = SYMBOL[kind];
  const real = REAL[kind];
  const scale = 1 / metresPerPixel(zoom, lat);
  if (lengthOf(real) * scale <= lengthOf(symbol)) return { ...symbol, length: lengthOf(symbol), real: false };
  const shape = {
    cars: real.cars.map((car) => car * scale),
    width: Math.max(NARROWEST, real.width * scale),
    gap: Math.max(2, real.gap * scale),
    round: Math.max(2, real.round * scale),
  };
  return { ...shape, length: lengthOf(shape), real: true };
}

const n = (value) => Math.round(value * 10) / 10;

// One car's outline at x, its front to the right: a rounded nose and a window on the front car.
function carParts(x, y0, car, w, round, front) {
  const r = Math.min(round, w / 2, car / 2);
  const nose = front ? Math.min(w / 2, car / 3) : r;
  const body = `<path d="M${n(x + r)} ${n(y0)}H${n(x + car - nose)}Q${n(x + car)} ${n(y0)} ${n(x + car)} ${n(y0 + nose)}V${n(y0 + w - nose)}Q${n(x + car)} ${n(y0 + w)} ${n(x + car - nose)} ${n(y0 + w)}H${n(x + r)}Q${n(x)} ${n(y0 + w)} ${n(x)} ${n(y0 + w - r)}V${n(y0 + r)}Q${n(x)} ${n(y0)} ${n(x + r)} ${n(y0)}Z"/>`;
  const window = front && car > 6
    ? `<rect x="${n(x + car - Math.max(2, w * 0.55))}" y="${n(y0 + w * 0.22)}" width="${n(Math.max(1, w * 0.22))}" height="${n(w * 0.56)}" rx="${n(w * 0.1)}" fill="#ffffff" fill-opacity="0.85" stroke="none"/>`
    : '';
  return body + window;
}

const svgOf = (width, height, colour, inner) => `<svg width="${n(width)}" height="${n(height)}" viewBox="0 0 ${n(width)} ${n(height)}" aria-hidden="true"><g fill="${colour}" stroke="#ffffff" stroke-width="2" stroke-linejoin="round">${inner}</g></svg>`;

/** SVG markup of a whole shape, its front to the right; `pad` pixels round it for the white edge. */
export function shapeSvg(shape, colour, pad = 2) {
  let x = pad;
  const parts = shape.cars.map((car, index) => {
    const part = carParts(x, pad, car, shape.width, shape.round, index === shape.cars.length - 1);
    x += car + shape.gap;
    return part;
  });
  return svgOf(shape.length + pad * 2, shape.width + pad * 2, colour, parts.join(''));
}

/** SVG markup of one car of a shape (index counts from the rear), for drawing each car on its own. */
export function carSvg(shape, index, colour, pad = 2) {
  const car = shape.cars[index];
  return svgOf(car + pad * 2, shape.width + pad * 2, colour, carParts(pad, pad, car, shape.width, shape.round, index === shape.cars.length - 1));
}

/** The compass direction from a to b, in degrees clockwise from north. */
export function bearingBetween(a, b) {
  const dx = (b.lon - a.lon) * Math.cos((a.lat * Math.PI) / 180);
  const dy = b.lat - a.lat;
  if (dx === 0 && dy === 0) return null;
  return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
}

/** A path nearer the vehicle than this is the one it runs on. */
export const ON_PATH = 80;

/**
 * Which way the vehicle faces at `point`: the direction of the part of its path nearest to it (the path runs
 * the way the vehicle goes). null when there is no path, or the vehicle is not near it.
 */
export function headingAlong(path, point) {
  if (!Array.isArray(path) || path.length < 2 || !point) return null;
  const cos = Math.cos((point.lat * Math.PI) / 180);
  const toXY = (p) => ({ x: (p.lon - point.lon) * cos * 111320, y: (p.lat - point.lat) * 111320 });
  let best = null;
  for (let i = 1; i < path.length; i += 1) {
    const a = toXY(path[i - 1]);
    const b = toXY(path[i]);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const span = dx * dx + dy * dy;
    if (span === 0) continue;
    const share = Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / span));
    const distance = Math.hypot(a.x + dx * share, a.y + dy * share);
    if (!best || distance < best.distance) best = { distance, from: path[i - 1], to: path[i] };
  }
  if (!best || best.distance > ON_PATH) return null;
  return bearingBetween(best.from, best.to);
}
