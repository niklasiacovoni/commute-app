import test from 'node:test';
import assert from 'node:assert/strict';

import { readFeed } from '../src/gtfs-rt.js';

/* A tiny protobuf writer, only for building feeds to read back. */
const varint = (value) => {
  const out = [];
  let rest = value;
  while (rest >= 128) {
    out.push((rest % 128) + 128);
    rest = Math.floor(rest / 128);
  }
  out.push(rest);
  return out;
};
const tag = (number, wire) => varint(number * 8 + wire);
const bytesField = (number, bytes) => [...tag(number, 2), ...varint(bytes.length), ...bytes];
const stringField = (number, string) => bytesField(number, [...new TextEncoder().encode(string)]);
const numberField = (number, value) => [...tag(number, 0), ...varint(value)];
const floatField = (number, value) => {
  const buffer = new ArrayBuffer(4);
  new DataView(buffer).setFloat32(0, value, true);
  return [...tag(number, 5), ...new Uint8Array(buffer)];
};
const doubleField = (number, value) => {
  const buffer = new ArrayBuffer(8);
  new DataView(buffer).setFloat64(0, value, true);
  return [...tag(number, 1), ...new Uint8Array(buffer)];
};
const feed = (...entities) => new Uint8Array([
  ...bytesField(1, [...stringField(1, '2.0'), ...numberField(3, 1797800000)]),
  ...entities.flatMap((entity) => bytesField(2, entity)),
]);

test('readFeed: a vehicle position as SL sends it (trip id, vehicle id, position, time)', () => {
  const vehicle = [
    ...bytesField(1, [...stringField(1, '14010000640016551'), ...numberField(4, 0)]),
    ...bytesField(2, [...floatField(1, 59.2439766), ...floatField(2, 17.8141823), ...floatField(3, 93), ...doubleField(4, 1234.5), ...floatField(5, 7.5)]),
    ...numberField(5, 1696408482),
    ...bytesField(8, stringField(1, '9031001001003679')),
  ];
  const { time, vehicles, trips } = readFeed(feed([...stringField(1, 'e1'), ...bytesField(4, vehicle)]));
  assert.equal(time, 1797800000000);
  assert.equal(trips.length, 0);
  assert.equal(vehicles.length, 1);
  const [found] = vehicles;
  assert.equal(found.tripId, '14010000640016551');
  assert.equal(found.vehicleId, '9031001001003679');
  assert.equal(found.routeId, '');
  assert.ok(Math.abs(found.lat - 59.2439766) < 1e-5);
  assert.ok(Math.abs(found.lon - 17.8141823) < 1e-5);
  assert.equal(found.bearing, 93);
  assert.equal(found.speed, 7.5);
  assert.equal(found.time, 1696408482000);
});

test('readFeed: a vehicle without a trip (a depot run) is still read', () => {
  const vehicle = [...bytesField(2, [...floatField(1, 59.3), ...floatField(2, 18.0)]), ...bytesField(8, stringField(1, 'v9'))];
  const { vehicles } = readFeed(feed(bytesField(4, vehicle)));
  assert.equal(vehicles[0].tripId, '');
  assert.equal(vehicles[0].vehicleId, 'v9');
});

test('readFeed: a trip update with its stops and times', () => {
  const stop = (sequence, id, arrival, departure) => bytesField(2, [
    ...numberField(1, sequence),
    ...(arrival ? bytesField(2, [...numberField(1, 60), ...numberField(2, arrival)]) : []),
    ...(departure ? bytesField(3, [...numberField(2, departure), ...numberField(3, 30)]) : []),
    ...stringField(4, id),
  ]);
  const update = [
    ...bytesField(1, [...stringField(1, '14010000708094162'), ...stringField(3, '20261220'), ...stringField(5, '9011001001900000')]),
    ...stop(1, '9022001001121002', 0, 1797800400),
    ...stop(2, '9022001001111002', 1797800490, 1797800520),
    ...bytesField(3, stringField(1, '9031001001003679')),
    ...numberField(4, 1797800395),
  ];
  const { trips, vehicles } = readFeed(feed([...stringField(1, 'e2'), ...bytesField(3, update)]));
  assert.equal(vehicles.length, 0);
  assert.deepEqual(trips, [{
    tripId: '14010000708094162',
    routeId: '9011001001900000',
    startDate: '20261220',
    vehicleId: '9031001001003679',
    stops: [
      { stopId: '9022001001121002', sequence: 1, arrival: null, departure: 1797800400000 },
      { stopId: '9022001001111002', sequence: 2, arrival: 1797800490000, departure: 1797800520000 },
    ],
  }]);
});

test('readFeed: an empty feed and a cut-off one do not throw', () => {
  assert.deepEqual(readFeed(new Uint8Array([])), { time: null, vehicles: [], trips: [] });
  const whole = feed([...stringField(1, 'e1'), ...bytesField(4, bytesField(8, stringField(1, 'v1')))]);
  assert.doesNotThrow(() => readFeed(whole.subarray(0, whole.length - 3)));
});
