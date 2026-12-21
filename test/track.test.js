import test from 'node:test';
import assert from 'node:assert/strict';

import { locate, makeTrack, orient, placeCars, pointAt } from '../src/track.js';
import { carSvg, shapeSvg, vehicleShape } from '../src/shapes.js';

const LAT = 59.33;
const dLat = (m) => m / 111320;
const dLon = (m) => m / (111320 * Math.cos((LAT * Math.PI) / 180));
// 400 m east, then 400 m north: an L.
const L = [{ lat: LAT, lon: 18 }, { lat: LAT, lon: 18 + dLon(400) }, { lat: LAT + dLat(400), lon: 18 + dLon(400) }];

test('makeTrack: lengths along the line', () => {
  const track = makeTrack(L);
  assert.ok(Math.abs(track.length - 800) < 1);
  assert.equal(makeTrack([L[0]]), null);
  assert.equal(makeTrack([L[0], L[0]]), null);
});

test('locate and pointAt: a point beside the line is found along it and back', () => {
  const track = makeTrack(L);
  const found = locate(track, { lat: LAT + dLat(10), lon: 18 + dLon(150) });
  assert.ok(Math.abs(found.along - 150) < 1 && Math.abs(found.away - 10) < 1);
  const p = pointAt(track, 600);
  assert.ok(Math.abs(p.lat - (LAT + dLat(200))) < 1e-7 && Math.abs(p.lon - (18 + dLon(400))) < 1e-7);
  // Past the end it carries on north.
  assert.ok(pointAt(track, 900).lat > L[2].lat);
});

test('locate: a line that passes a place twice takes the pass nearest the last known place', () => {
  const there = { lat: LAT, lon: 18 + dLon(100) };
  const back = [...L, { lat: LAT + dLat(400), lon: 18 }, { lat: LAT, lon: 18 }, { lat: LAT, lon: 18 + dLon(200) }];
  const track = makeTrack(back);
  assert.ok(Math.abs(locate(track, there, 90).along - 100) < 1);
  assert.ok(Math.abs(locate(track, there, 1700).along - 1700) < 1);
});

test('placeCars: cars on a straight part face along it; through the corner they turn one by one', () => {
  const track = makeTrack(L);
  const straight = placeCars(track, 200, [40, 40, 40], 2);
  straight.forEach((car) => assert.equal(Math.round(car.heading), 90));
  // The middle car at the corner: the rear car still faces east, the front car north, the middle between.
  const corner = placeCars(track, 400, [40, 40, 40], 2);
  assert.equal(Math.round(corner[0].heading), 90);
  assert.equal(Math.round(corner[2].heading), 0);
  assert.ok(corner[1].heading > 5 && corner[1].heading < 85);
  // Moving a metre changes a car's angle by little: no jumps.
  const a = placeCars(track, 399, [40, 40, 40], 2)[1].heading;
  const b = placeCars(track, 400, [40, 40, 40], 2)[1].heading;
  assert.ok(Math.abs(a - b) < 3);
});

test('orient: a whole line is turned the way the ride goes', () => {
  const from = L[2];
  const to = L[0];
  assert.deepEqual(orient(L, L[0], L[2]), L);
  assert.deepEqual(orient(L, from, to), [...L].reverse());
});

test('carSvg: one car alone, the front one with its window', () => {
  const shape = vehicleShape('metro', 14, LAT);
  assert.equal(carSvg(shape, 0, '#148541').match(/<rect /g), null);
  assert.equal(carSvg(shape, 2, '#148541').match(/<rect /g).length, 1);
  assert.match(shapeSvg(shape, '#148541'), /width="79"/);
});
