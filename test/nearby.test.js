import test from 'node:test';
import assert from 'node:assert/strict';

import { joinStops, mergeFromStops, sensibleTrips, sitesNear, stopsFromTrips, walkMinutes } from '../src/nearby.js';

// Around Nacka Forum. One degree of latitude is about 111 km; of longitude here about 57 km.
const HERE = { lat: 59.308, lon: 18.162 };
const site = (name, north, east) => ({ ref: `ref-${name}`, name, lat: HERE.lat + north / 111000, lon: HERE.lon + east / 57000 });

test('walkMinutes: a third longer than the crow flies, 75 metres a minute', () => {
  assert.equal(walkMinutes(0), 1);
  assert.equal(walkMinutes(220), 4);
  assert.equal(walkMinutes(865), 15);
  assert.equal(walkMinutes(900), 16);
});

test('sitesNear: the nearest first, none over a quarter of an hour away, a name only once, six at most', () => {
  const sites = [site('Långt bort', 2000, 0), site('Lillängen', 0, -400), site('Nacka Forum', 60, 200), site('Nacka Forum', 80, 260), site('Precis för långt', 0, 900), site('Precis inom', 0, 860),
    ...[1, 2, 3, 4, 5].map((n) => site(`Gata ${n}`, 300 + n * 20, 0))];
  const near = sitesNear(sites, HERE);
  assert.deepEqual(near.map((one) => one.name), ['Nacka Forum', 'Gata 1', 'Gata 2', 'Gata 3', 'Gata 4', 'Lillängen']);
  assert.equal(near[0].walk, 4);
  assert.ok(Math.abs(near[0].metres - 209) < 6);
  assert.deepEqual(sitesNear(sites, HERE, { max: 20 }).map((one) => one.name).slice(-1), ['Precis inom']);
  assert.deepEqual(sitesNear([site('Långt bort', 2000, 0)], HERE), []);
});

test('mergeFromStops: one list by departure, each trip once with its stop, no trip that starts by walking elsewhere', () => {
  const trip = (id, dep, first = 'ride') => ({ id, dep, arr: dep + 30, walkOnly: false, legs: [{ kind: first }, { kind: 'ride' }] });
  const stops = sitesNear([site('Nacka Forum', 60, 200), site('Lillängen', 0, -400)], HERE);
  const merged = mergeFromStops(stops, [[trip('a', 7), trip('b', 2), trip('walks', 1, 'walk')], [trip('c', 4), trip('a', 7), { id: 'w', dep: 0, arr: 9, walkOnly: true, legs: [{ kind: 'walk' }] }]]);
  assert.deepEqual(merged.map((one) => `${one.id}@${one.start.name}`), ['b@Nacka Forum', 'c@Lillängen', 'a@Nacka Forum']);
  assert.equal(merged[1].start.walk, 7);
});

test('stopsFromTrips and joinStops: the stops SL walks you to come first, with SL\'s walking time', () => {
  const ride = (name) => ({ kind: 'ride', from: { name, area: `area-${name}`, lat: 59.34, lon: 18.05 } });
  const trips = [
    { legs: [{ kind: 'walk', seconds: 330, metres: 400 }, ride('Odenplan')] },
    { legs: [{ kind: 'walk', seconds: 330, metres: 400 }, ride('Odenplan')] },
    { legs: [ride('Stadsbiblioteket')] },
    { legs: [{ kind: 'walk', seconds: 1300, metres: 1500 }, ride('Långt bort')] },
    { legs: [{ kind: 'walk', seconds: 600, metres: 700 }] },
  ];
  const own = stopsFromTrips(trips);
  assert.deepEqual(own.map((stop) => `${stop.name} ${stop.walk} ${stop.ref}`), ['Odenplan 6 area-Odenplan', 'Stadsbiblioteket 0 area-Stadsbiblioteket']);
  const joined = joinStops(own, [{ name: 'Odenplan', walk: 5 }, { name: 'Roslagstull', walk: 6 }], 3);
  assert.deepEqual(joined.map((stop) => `${stop.name} ${stop.walk}`), ['Odenplan 6', 'Stadsbiblioteket 0', 'Roslagstull 6']);
});

test('sensibleTrips: a detour of several times the quickest trip is not an alternative', () => {
  const trips = [5, 6, 12, 20, 21, 46].map((minutes) => ({ minutes }));
  assert.deepEqual(sensibleTrips(trips).map((trip) => trip.minutes), [5, 6, 12, 20]);
  assert.deepEqual(sensibleTrips([]), []);
});
