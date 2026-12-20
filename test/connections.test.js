import test from 'node:test';
import assert from 'node:assert/strict';

import { allChanges, changeBoard, joinTrips, patternOf, takeOnward, waitMinutes } from '../src/connections.js';

// A small timetable: buses from home to the change stop, trains on from it. Times as minutes past 08:00 UTC.
const at = (minutes) => Date.UTC(2026, 11, 21, 8, 0) + minutes * 60000;
const ride = (line, mode, from, to, dep, arr) => ({ kind: 'ride', line, mode, lineName: '', tripId: `${line}-${dep}`, from: { name: from, area: `area-${from}` }, to: { name: to, area: `area-${to}` }, dep: at(dep), depPlanned: at(dep), arr: at(arr), arrPlanned: at(arr), notices: [], cancelled: false, stops: [] });
const walk = (from, to, dep, minutes) => ({ kind: 'walk', from: { name: from }, to: { name: to }, dep: at(dep), depPlanned: at(dep), arr: at(dep + minutes), arrPlanned: at(dep + minutes), seconds: minutes * 60, metres: minutes * 70, path: [] });
const piece = (legs) => ({ id: legs.map((leg) => leg.tripId || 'w').join('+'), dep: legs[0].dep, depPlanned: legs[0].depPlanned, arr: legs[legs.length - 1].arr, arrPlanned: legs[legs.length - 1].arrPlanned, legs });

const BUSES = [[26, 59], [30, 61], [33, 64], [37, 69], [44, 76], [59, 91]].map(([dep, arr], index) => piece([walk('Hemma', 'Torget', dep - 4, 4), ride(index === 1 ? '425' : '474', 'bus', 'Torget', 'Slussen', dep, arr)]));
const TRAINS = [56, 58, 60, 63, 65, 68, 70, 72, 75, 77, 79, 81, 83, 86].map((dep, index) => piece([ride(['19', '17', '18'][index % 3], 'metro', 'Slussen T', 'Odenplan', dep, dep + 8)]));
// The planner's own trip: the bus that arrives 09:04, eight minutes' walk, the 09:15 train.
const SL_TRIP = piece([walk('Hemma', 'Torget', 29, 4), ride('474', 'bus', 'Torget', 'Slussen', 33, 64), walk('Slussen', 'Slussen T', 67, 8), ride('18', 'metro', 'Slussen T', 'Odenplan', 75, 83)]);

// Like the planner: three direct rides a call, the next three from a time or the last three before one.
const calls = [];
const whenAt = (mode, moment) => ({ mode, moment });
const direct = async ({ from, to, when }) => {
  calls.push(`${from.ref || 'home'}>${to.ref || 'goal'} ${when.mode}`);
  const list = from.ref ? TRAINS : BUSES;
  const minute = Math.floor(when.moment / 60000) * 60000;
  if (when.mode === 'arr') return list.filter((one) => one.arr < minute + 60000).slice(-3);
  return list.filter((one) => one.dep >= minute).slice(0, 3);
};

test('patternOf: where a trip changes, and the walk SL counts on there', () => {
  const pattern = patternOf(SL_TRIP);
  assert.equal(pattern.key, 'area-Torget>area-Slussen|area-Slussen T>area-Odenplan');
  assert.equal(pattern.walks.length, 1);
  assert.equal(pattern.walks[0].seconds, 480);
  assert.equal(patternOf(BUSES[0]), null);
});

test('waitMinutes: the wait as two clocks show it', () => {
  assert.equal(waitMinutes(at(76), at(77)), 1);
  assert.equal(waitMinutes(at(76) + 50000, at(77) + 5000), 1);
  assert.equal(waitMinutes(at(76) + 5000, at(76) + 50000), 0);
});

test('allChanges, there by 09:30: every bus with the first train it reaches, the one-minute changes too', async () => {
  calls.length = 0;
  const trips = await allChanges({ pattern: patternOf(SL_TRIP), from: { lat: 1, lon: 1 }, to: { lat: 2, lon: 2 }, when: { mode: 'arr' }, moment: at(90), direct, whenAt });
  const rows = trips.sort((a, b) => b.dep - a.dep).map((trip) => {
    const rides = trip.legs.filter((leg) => leg.kind === 'ride');
    return `${rides[0].line} ${(rides[0].dep - at(0)) / 60000}>${(rides[0].arr - at(0)) / 60000} wait ${trip.tight.changes[0].wait} ${rides[1].line} ${(rides[1].dep - at(0)) / 60000} there ${(trip.arr - at(0)) / 60000}${trip.tight.changes[0].tight ? ' tight' : ''}`;
  });
  assert.deepEqual(rows, [
    '474 44>76 wait 1 19 77 there 85 tight',
    '474 37>69 wait 1 19 70 there 78 tight',
    '474 33>64 wait 1 17 65 there 73 tight',
    '425 30>61 wait 2 19 63 there 71 tight',
    '474 26>59 wait 1 18 60 there 68 tight',
  ]);
  // The bus that arrives 09:31 is too late for any train that is there by 09:30 and is not offered.
  assert.equal(trips.some((trip) => trip.legs.some((leg) => leg.kind === 'ride' && leg.dep === at(59))), false);
  // The walk at the start comes with the bus, SL's walk at the change is kept between the rides.
  const latest = trips[0];
  assert.deepEqual(latest.legs.map((leg) => leg.kind), ['walk', 'ride', 'walk', 'ride']);
  assert.equal(latest.dep, at(40));
  assert.equal(latest.tight.changes[0].slWalk, 8);
  assert.equal(latest.tight.changes[0].stop, 'Slussen T');
  assert.equal(latest.tight.alternatives[0].length, 3);
  assert.equal(latest.changes, 1);
  assert.ok(calls.length <= 9, `asked the planner ${calls.length} times`);
});

test('allChanges, leaving now: the next buses, each with its first train', async () => {
  const trips = await allChanges({ pattern: patternOf(SL_TRIP), from: { lat: 1, lon: 1 }, to: { lat: 2, lon: 2 }, when: { mode: 'now' }, moment: at(28), direct, whenAt });
  // Out of the door at 08:28: the 08:30 bus is gone (four minutes' walk), and the last bus reaches no train.
  assert.deepEqual(trips.map((trip) => (trip.dep - at(0)) / 60000), [29, 33, 40]);
  assert.equal(trips[0].tight.deadline, null);
});

test('takeOnward: aiming for a later train moves the arrival and the wait', async () => {
  const [trip] = (await allChanges({ pattern: patternOf(SL_TRIP), from: {}, to: {}, when: { mode: 'arr' }, moment: at(90), direct, whenAt })).sort((a, b) => b.dep - a.dep);
  const later = await takeOnward(trip, 0, trip.tight.alternatives[0][2], async () => []);
  assert.equal(later.tight.changes[0].wait, 5);
  assert.equal(later.arr, at(89));
  assert.equal(later.dep, trip.dep);
  assert.equal(later.tight.changes[0].tight, true);
  assert.notEqual(later.id, trip.id);
});

test('changeBoard: the change by itself, everyone arriving and leaving in time order', async () => {
  const trips = await allChanges({ pattern: patternOf(SL_TRIP), from: {}, to: {}, when: { mode: 'arr' }, moment: at(90), direct, whenAt });
  const board = changeBoard(trips, 0).map((row) => `${row.kind === 'arrive' ? 'B' : 'T'}${(row.at - at(0)) / 60000}${row.kind === 'leave' ? `+${row.wait}` : ''}`);
  assert.deepEqual(board, ['B59', 'T60+1', 'B61', 'T63+2', 'B64', 'T65+1', 'T68+4', 'B69', 'T70+1', 'T72+3', 'T75+6', 'B76', 'T77+1', 'T79+3', 'T81+5']);
  // A train is joined to the latest bus before it.
  const train = changeBoard(trips, 0).find((row) => row.kind === 'leave' && row.at === at(72));
  assert.equal(train.from.legs.find((leg) => leg.kind === 'ride').arr, at(69));
});

test('joinTrips: a change SL names no walk for is never called tight', () => {
  const pattern = { key: 'k', parts: [{}, {}], walks: [null] };
  const trip = joinTrips([BUSES[4], TRAINS[9]], pattern, [[TRAINS[9]]], null);
  assert.deepEqual(trip.tight.changes, [{ stop: 'Slussen T', wait: 1, slWalk: null, tight: false }]);
  assert.deepEqual(trip.legs.map((leg) => leg.kind), ['walk', 'ride', 'ride']);
});
