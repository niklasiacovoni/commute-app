import test from 'node:test';
import assert from 'node:assert/strict';

import { NARROWEST, bearingBetween, headingAlong, metresPerPixel, shapeSvg, vehicleShape } from '../src/shapes.js';

const LAT = 59.33; // Stockholm

test('metresPerPixel: Google zoom 16 in Stockholm is about 1.2 m a pixel, each zoom halves it', () => {
  assert.ok(Math.abs(metresPerPixel(16, LAT) - 1.2) < 0.03);
  assert.ok(Math.abs(metresPerPixel(17, LAT) * 2 - metresPerPixel(16, LAT)) < 1e-9);
});

test('vehicleShape: a symbol far out, the real size close in', () => {
  const far = vehicleShape('metro', 14, LAT);
  assert.equal(far.real, false);
  assert.equal(far.cars.length, 3);
  const near = vehicleShape('metro', 16, LAT);
  assert.equal(near.real, true);
  assert.ok(Math.abs(near.length * metresPerPixel(16, LAT) - 141.9) < 3, 'a metro train is about 140 m');
  assert.equal(near.width, NARROWEST, 'never thinner than it can be seen');
  // A bus is short: a symbol until zoom 18, where 12 m is longer than the symbol.
  assert.equal(vehicleShape('bus', 17, LAT).real, false);
  assert.equal(vehicleShape('bus', 18, LAT).real, true);
});

test('vehicleShape: each kind its own number of cars; anything unknown is a bus', () => {
  assert.equal(vehicleShape('bus', 15, LAT).cars.length, 1);
  assert.equal(vehicleShape('tram', 15, LAT).cars.length, 3);
  assert.equal(vehicleShape('train', 15, LAT).cars.length, 4);
  assert.equal(vehicleShape('train', 18, LAT).cars.length, 6);
  assert.equal(vehicleShape('ferry', 15, LAT).cars.length, 1);
  assert.deepEqual(vehicleShape('hovercraft', 15, LAT), vehicleShape('bus', 15, LAT));
});

test('shapeSvg: one body a car, a window in the front one, sized to the shape', () => {
  const svg = shapeSvg(vehicleShape('metro', 14, LAT), '#148541');
  assert.equal(svg.match(/<path /g).length, 3);
  assert.equal(svg.match(/<rect /g).length, 1);
  assert.match(svg, /fill="#148541"/);
  assert.match(svg, /width="79"/); // 3 × 23 + 2 × 3 + 2 × 2
});

test('bearingBetween: north 0, east 90, south 180, west 270; no move is null', () => {
  const at = { lat: LAT, lon: 18 };
  assert.equal(Math.round(bearingBetween(at, { lat: LAT + 0.001, lon: 18 })), 0);
  assert.equal(Math.round(bearingBetween(at, { lat: LAT, lon: 18.001 })), 90);
  assert.equal(Math.round(bearingBetween(at, { lat: LAT - 0.001, lon: 18 })), 180);
  assert.equal(Math.round(bearingBetween(at, { lat: LAT, lon: 17.999 })), 270);
  assert.equal(bearingBetween(at, at), null);
});

test('headingAlong: the way the nearest part of the path runs; null off the path', () => {
  // East along a street, then north.
  const path = [{ lat: LAT, lon: 18.000 }, { lat: LAT, lon: 18.004 }, { lat: LAT + 0.004, lon: 18.004 }];
  assert.equal(Math.round(headingAlong(path, { lat: LAT + 0.0001, lon: 18.002 })), 90);
  assert.equal(Math.round(headingAlong(path, { lat: LAT + 0.002, lon: 18.0041 })), 0);
  assert.equal(headingAlong(path, { lat: LAT + 0.01, lon: 18.002 }), null, 'a kilometre away is not on it');
  assert.equal(headingAlong([], { lat: LAT, lon: 18 }), null);
  assert.equal(headingAlong(undefined, { lat: LAT, lon: 18 }), null);
});
