import test from 'node:test';
import assert from 'node:assert/strict';

import { TIME_SLACK, feedArea, findVehicle, matchRide, newerPosition, rideToFollow } from '../src/vehicles.js';

const T0 = Date.parse('2026-12-20T21:00:00Z');
const min = (n) => T0 + n * 60000;
// Real ids are 16 digits: 9021 or 9022, the authority (001), the stop area (six digits), then three more.
const six = (area) => area.padStart(6, '0');
const call = (area, local, minute) => ({ stopId: `9022001${six(area)}${local}`, sequence: 1, arrival: min(minute), departure: min(minute) });
const planner = (area) => `9021001${six(area)}000`;

// A ride Odenplan (01131) → Rådmansgatan (01121) → Hötorget (01111), on the minute 3, 4.5 and 6.
const RIDE = { stops: [{ area: planner('01131'), time: min(3) }, { area: planner('01121'), time: min(4.5) }, { area: planner('01111'), time: min(6) }] };

test('feedArea: the planner stop area becomes the first 13 digits of the feed stop id', () => {
  assert.equal(feedArea('9021001001121000'), '9022001001121');
  assert.equal(feedArea(''), null);
  assert.equal(feedArea(undefined), null);
});

test('matchRide: the trip that calls at the ride stops at the ride times is found', () => {
  const trips = [
    { tripId: 'other-line-same-track', stops: [call('01131', '002', 8), call('01121', '002', 9.5), call('01111', '002', 11)] },
    { tripId: 'ours', stops: [call('01151', '002', 1), call('01131', '002', 3.4), call('01121', '002', 4.6), call('01111', '002', 6.9)] },
    { tripId: 'other-way', stops: [call('01111', '001', 3), call('01121', '001', 4.5), call('01131', '001', 9)] },
    { tripId: 'elsewhere', stops: [call('07611', '002', 3), call('07612', '002', 4.5)] },
  ];
  assert.deepEqual(matchRide(RIDE, trips), { tripIds: ['ours'], known: 3 });
});

test('matchRide: times alone are not enough, and one stop by chance is not a match', () => {
  const sameTimesOtherStops = [{ tripId: 'x', stops: [call('05001', '001', 3), call('05002', '001', 4.5), call('05003', '001', 6)] }];
  assert.deepEqual(matchRide(RIDE, sameTimesOtherStops), { tripIds: [], known: 0 });
  const oneStop = [{ tripId: 'y', stops: [call('01131', '003', 3), call('09999', '001', 4.5)] }];
  assert.deepEqual(matchRide(RIDE, oneStop), { tripIds: [], known: 1 });
});

test('matchRide: a trip that has not started is told apart from stops the feed does not know', () => {
  const laterTrip = [{ tripId: 'later', stops: [call('01131', '002', 20), call('01121', '002', 21.5)] }];
  const notStarted = matchRide(RIDE, laterTrip);
  assert.deepEqual(notStarted.tripIds, []);
  assert.equal(notStarted.known, 2);
  assert.deepEqual(matchRide(RIDE, []), { tripIds: [], known: 0 });
});

test('matchRide: the slack on times, a ride with one stop, and two trips that fit equally well', () => {
  const edge = [{ tripId: 'edge', stops: [{ ...call('01131', '002', 3), departure: min(3) + TIME_SLACK }, { ...call('01121', '002', 4.5), departure: min(4.5) - TIME_SLACK }] }];
  assert.deepEqual(matchRide(RIDE, edge).tripIds, ['edge']);
  const tooFar = [{ tripId: 'far', stops: [{ ...call('01131', '002', 3), departure: min(3) + TIME_SLACK + 1000 }, { ...call('01121', '002', 4.5), departure: min(4.5) + TIME_SLACK + 1000 }] }];
  assert.deepEqual(matchRide(RIDE, tooFar).tripIds, []);

  const oneStopRide = { stops: [{ area: planner('01131'), time: min(3) }] };
  assert.deepEqual(matchRide(oneStopRide, [{ tripId: 'only', stops: [call('01131', '002', 3)] }]).tripIds, ['only']);

  const twins = [
    { tripId: 'a', stops: [call('01131', '002', 3), call('01121', '002', 4.5)] },
    { tripId: 'b', stops: [call('01131', '002', 3), call('01121', '002', 4.5)] },
  ];
  assert.deepEqual(matchRide(RIDE, twins).tripIds, ['a', 'b']);
});

test('matchRide: a stop with only an arrival time, and stops without time or id, are handled', () => {
  const trips = [{ tripId: 'arr', stops: [{ stopId: '9022001001131002', arrival: min(3), departure: null }, { stopId: '9022001001121002', arrival: null, departure: null }, { stopId: '', arrival: min(4.5), departure: min(4.5) }, call('01111', '002', 6)] }];
  assert.deepEqual(matchRide(RIDE, trips), { tripIds: ['arr'], known: 2 });
});

test('findVehicle: the first trip with a vehicle that has a position', () => {
  const vehicles = [{ tripId: 'b', lat: null, lon: null }, { tripId: 'c', lat: 59.3, lon: 18.0 }, { tripId: '', lat: 59.1, lon: 18.1 }];
  assert.equal(findVehicle(vehicles, ['a', 'b', 'c']).tripId, 'c');
  assert.equal(findVehicle(vehicles, ['a', 'b']), null);
  assert.equal(findVehicle(vehicles, []), null);
});

test('findVehicle: a trip listed twice gives its newest position, whatever the order', () => {
  const old = { tripId: 'a', lat: 59.30, lon: 18.10, time: min(1) };
  const now = { tripId: 'a', lat: 59.31, lon: 18.11, time: min(2) };
  assert.equal(findVehicle([old, now], ['a']), now);
  assert.equal(findVehicle([now, old], ['a']), now);
});

test('newerPosition: an older answer never replaces a newer position of the same trip', () => {
  const older = { tripId: 'a', lat: 1, lon: 1, time: min(1) };
  const newer = { tripId: 'a', lat: 2, lon: 2, time: min(2) };
  assert.equal(newerPosition(newer, older), newer);
  assert.equal(newerPosition(older, newer), newer);
  assert.equal(newerPosition(null, older), older);
  assert.equal(newerPosition(newer, null), null);
  const otherTrip = { tripId: 'b', lat: 3, lon: 3, time: min(0) };
  assert.equal(newerPosition(newer, otherTrip), otherTrip);
});

test('rideToFollow: the first ride that has not arrived, skipping walks, finished and cancelled rides', () => {
  const trip = { legs: [
    { kind: 'walk', arr: min(2) },
    { kind: 'ride', arr: min(10), line: '17' },
    { kind: 'walk', arr: min(13) },
    { kind: 'ride', arr: min(30), line: '474', cancelled: true },
    { kind: 'ride', arr: min(50), line: '475' },
  ] };
  assert.equal(rideToFollow(trip, min(0)).ride.line, '17');
  assert.equal(rideToFollow(trip, min(0)).index, 1);
  assert.equal(rideToFollow(trip, min(11)).ride.line, '475');
  assert.equal(rideToFollow(trip, min(60)), null);
});
