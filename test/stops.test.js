import test from 'node:test';
import assert from 'node:assert/strict';

import { distance, formatDistance } from '../src/geo.js';
import { describeModes, nearestStops, packStop, unpackStop } from '../src/stops.js';
import { stopsFromSl, walkFromSl } from '../src/providers/sl-data.js';

test('distance: Odenplan to T-Centralen is about 1.5 km', () => {
  const metres = distance(59.3429, 18.0491, 59.3314, 18.0597);
  assert.ok(metres > 1350 && metres < 1500, `got ${metres}`);
});

test('distance: same point is zero', () => {
  assert.equal(distance(59.3, 18.0, 59.3, 18.0), 0);
});

test('formatDistance rounds more the further away', () => {
  assert.equal(formatDistance(2), '5 m');
  assert.equal(formatDistance(34), '35 m');
  assert.equal(formatDistance(96), '100 m');
  assert.equal(formatDistance(223), '220 m');
  assert.equal(formatDistance(996), '1,0 km');
  assert.equal(formatDistance(1240), '1,2 km');
  assert.equal(formatDistance(14400), '14 km');
  assert.equal(formatDistance(NaN), '');
});

test('describeModes: fixed order, only the first word capitalised', () => {
  assert.equal(describeModes(['bus', 'train', 'metro']), 'Tunnelbana, pendeltåg, buss');
  assert.equal(describeModes(['bus']), 'Buss');
  assert.equal(describeModes([]), '');
});

test('a stop survives being packed and unpacked', () => {
  const stop = { id: 'sl:9117', name: 'Odenplan', lat: 59.3429, lon: 18.0491, modes: ['metro', 'train', 'bus'] };
  assert.deepEqual(unpackStop(packStop(stop)), stop);
});

const SITES = [
  { id: 9117, name: 'Odenplan', lat: 59.3429034, lon: 18.0491023, stop_areas: [1131, 10151, 5320] },
  { id: 1030, name: 'Stadsbiblioteket', lat: 59.3443, lon: 18.0548, stop_areas: [10300] },
  { id: 308, name: 'Barnängsbryggan', lat: 59.3051, lon: 18.0937, stop_areas: [308] },
  { id: 1303, name: 'Barnängsbryggan', lat: 59.3049, lon: 18.0932, stop_areas: [13030] },
  { id: 6829, name: 'Ropsten', lat: 59.9019, lon: 18.5698, stop_areas: [68290] },
  { id: 9220, name: 'Ropsten', lat: 59.358, lon: 18.1034, stop_areas: [2200, 2201] },
  { id: 1, name: 'Ingenstans', stop_areas: [] },
  { id: 2, name: 'Okänd sort', lat: 59.4, lon: 18.0, stop_areas: [999] },
];
const POINTS = [
  { stop_area: { id: 1131, type: 'METROSTN' } },
  { stop_area: { id: 10151, type: 'BUSTERM' } },
  { stop_area: { id: 5320, type: 'RAILWSTN' } },
  { stop_area: { id: 10300, type: 'BUSTERM' } },
  { stop_area: { id: 308, type: 'SHIPBER' } },
  { stop_area: { id: 13030, type: 'BUSTERM' } },
  { stop_area: { id: 68290, type: 'BUSTERM' } },
  { stop_area: { id: 2200, type: 'METROSTN' } },
  { stop_area: { id: 2201, type: 'TRAMSTN' } },
  { stop_area: null },
];

test('stopsFromSl: modes come from the stop areas, stops without a position are left out', () => {
  const stops = stopsFromSl(SITES, POINTS);
  assert.equal(stops.length, 7);
  const odenplan = stops.find((stop) => stop.id === 'sl:9117');
  assert.deepEqual(odenplan.modes.sort(), ['bus', 'metro', 'train']);
  assert.equal(odenplan.lat, 59.3429);
  assert.deepEqual(stops.find((stop) => stop.name === 'Okänd sort').modes, []);
});

test('stopsFromSl: a station listed under a neighbouring stop counts only for its own stop', () => {
  const sites = [
    { id: 1031, name: 'Handelshögskolan', lat: 59.342, lon: 18.058, stop_areas: [1141, 10311] },
    { id: 9118, name: 'Rådmansgatan', lat: 59.3405, lon: 18.0588, stop_areas: [10311, 1141] },
    { id: 9117, name: 'Odenplan', lat: 59.3429, lon: 18.0491, stop_areas: [1131, 5320] },
  ];
  const points = [
    { stop_area: { id: 1141, name: 'Rådmansgatan', type: 'METROSTN' } },
    { stop_area: { id: 10311, name: 'Handelshögskolan', type: 'BUSTERM' } },
    { stop_area: { id: 1131, name: 'Odenplan', type: 'METROSTN' } },
    // Named differently from its stop and listed nowhere else: still counts.
    { stop_area: { id: 5320, name: 'Stockholm Odenplan', type: 'RAILWSTN' } },
  ];
  const stops = stopsFromSl(sites, points);
  const modes = (name) => stops.find((stop) => stop.name === name).modes.sort();
  assert.deepEqual(modes('Handelshögskolan'), ['bus']);
  assert.deepEqual(modes('Rådmansgatan'), ['metro']);
  assert.deepEqual(modes('Odenplan'), ['metro', 'train']);
});

test('nearestStops: nearest first, with metres', () => {
  const stops = stopsFromSl(SITES, POINTS);
  const near = nearestStops(stops, 59.3446, 18.0553, 2);
  assert.deepEqual(near.map((stop) => stop.name), ['Stadsbiblioteket', 'Odenplan']);
  assert.ok(near[0].metres < 60);
  assert.deepEqual(near[1].modes, ['metro', 'train', 'bus']);
});

test('nearestStops: a quay and a bus stop with the same name become one place', () => {
  const stops = stopsFromSl(SITES, POINTS);
  const near = nearestStops(stops, 59.305, 18.0935, 3);
  const quay = near.filter((stop) => stop.name === 'Barnängsbryggan');
  assert.equal(quay.length, 1);
  assert.deepEqual(quay[0].modes, ['bus', 'ship']);
  assert.equal(quay[0].ids.length, 2);
});

test('nearestStops: a merge still happens when the twin is just past the last one shown', () => {
  const stops = stopsFromSl(SITES, POINTS);
  const near = nearestStops(stops, 59.305, 18.0935, 1);
  assert.equal(near.length, 1);
  assert.deepEqual(near[0].modes, ['bus', 'ship']);
});

test('nearestStops: same name far apart stays two places', () => {
  const stops = stopsFromSl(SITES, POINTS);
  const near = nearestStops(stops, 59.358, 18.1034, 8);
  assert.equal(near.filter((stop) => stop.name === 'Ropsten').length, 2);
  assert.deepEqual(near[0].modes, ['metro', 'tram']);
});

const at = (name, metresNorth, modes) => ({ id: `x:${name}`, name, lat: 59.3 + metresNorth / 111195, lon: 18.0, modes });

test('nearestStops: the nearest stop, then the nearest metro and train, ahead of more bus stops', () => {
  const stops = [
    at('Buss A', 30, ['bus']),
    at('Buss B', 100, ['bus']),
    at('Buss C', 150, ['bus']),
    at('Tunnelbanan', 400, ['metro', 'bus']),
    at('Andra tunnelbanan', 600, ['metro']),
    at('Pendeln', 900, ['train']),
  ];
  const near = nearestStops(stops, 59.3, 18.0, 3);
  assert.deepEqual(near.map((stop) => stop.name), ['Buss A', 'Tunnelbanan', 'Pendeln']);
});

test('nearestStops: rail too far away does not push nearer stops out', () => {
  const stops = [at('Buss A', 30, ['bus']), at('Buss B', 100, ['bus']), at('Buss C', 150, ['bus']), at('Långt bort', 3000, ['metro'])];
  const near = nearestStops(stops, 59.3, 18.0, 3);
  assert.deepEqual(near.map((stop) => stop.name), ['Buss A', 'Buss B', 'Buss C']);
});

test('nearestStops: a boat quay gets no place ahead of nearer stops', () => {
  const stops = [at('Buss A', 30, ['bus']), at('Buss B', 100, ['bus']), at('Buss C', 150, ['bus']), at('Kajen', 300, ['ship'])];
  const near = nearestStops(stops, 59.3, 18.0, 3);
  assert.deepEqual(near.map((stop) => stop.name), ['Buss A', 'Buss B', 'Buss C']);
});

test('nearestStops: fewer stops than asked for is fine', () => {
  assert.deepEqual(nearestStops([], 59.3, 18.0, 3), []);
});

const foot = (cls, duration, distance, coords) => ({ duration, distance, coords, transportation: { product: { class: cls, name: 'footpath' } } });
const ride = (duration, coords) => ({ duration, coords, transportation: { product: { class: 2, name: 'Tunnelbana' } } });

test('walkFromSl: picks the journey that is on foot all the way, not the one with a ride in it', () => {
  const answer = {
    journeys: [
      { legs: [foot(100, 360, 402, [[59.3446, 18.0553], [59.3432, 18.0498]]), ride(60, [[59.343, 18.0487], [59.341, 18.0584]]), foot(100, 60, 98, [[59.3404, 18.0588], [59.3405, 18.0588]])] },
      { legs: [foot(100, 549, 543, [[59.3446, 18.0553], [59.3446, 18.0553], [59.3442, 18.0556], [59.3405, 18.0588]])] },
    ],
  };
  const walk = walkFromSl(answer);
  assert.equal(walk.metres, 543);
  assert.equal(walk.seconds, 549);
  assert.deepEqual(walk.path, [{ lat: 59.3446, lon: 18.0553 }, { lat: 59.3442, lon: 18.0556 }, { lat: 59.3405, lon: 18.0588 }]);
});

test('walkFromSl: several footpath legs are joined into one walk', () => {
  const walk = walkFromSl({ journeys: [{ legs: [foot(100, 120, 130, [[59.1, 18.1], [59.2, 18.2]]), foot(99, 60, undefined, [[59.2, 18.2], [59.3, 18.3]])] }] });
  assert.equal(walk.metres, 130);
  assert.equal(walk.seconds, 180);
  assert.equal(walk.path.length, 3);
});

test('walkFromSl: no walking-only journey, or an empty answer, gives null', () => {
  assert.equal(walkFromSl({ journeys: [{ legs: [foot(100, 60, 80, [[59.1, 18.1], [59.2, 18.2]]), ride(60, [])] }] }), null);
  assert.equal(walkFromSl({ journeys: [] }), null);
  assert.equal(walkFromSl({}), null);
  assert.equal(walkFromSl(null), null);
  assert.equal(walkFromSl({ journeys: [{ legs: [foot(100, 60, 80, [[59.1, 18.1]])] }] }), null);
});
