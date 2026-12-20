import test from 'node:test';
import assert from 'node:assert/strict';

import { areaOf, boardsToAsk, groupOf, metroTrips, settleFromBoard, trainsOnMap } from '../src/metro.js';
import { METRO_AREAS } from '../src/metro-areas.js';
import { fromStockholm } from '../src/time.js';
import { boardFromSl } from '../src/providers/sl-data.js';

const NOW = Date.UTC(2026, 11, 21, 7, 0, 0);
const minutes = (count) => NOW + count * 60000;
const areaNamed = (name) => Object.keys(METRO_AREAS).find((area) => METRO_AREAS[area].name === name);
const stopId = (name, point = 1) => `9022001${areaNamed(name).padStart(6, '0')}00${point}`;
// A feed trip calling at the named stations, two minutes apart, the first in `first` minutes.
const trip = (tripId, names, first = 2) => ({ tripId, stops: names.map((name, index) => ({ stopId: stopId(name), departure: minutes(first + index * 2), arrival: null })) });

test('areaOf: the station in a feed stop id', () => {
  assert.equal(areaOf('9022001001051003'), '1051');
  assert.equal(METRO_AREAS[areaOf('9022001001051003')].name, 'T-Centralen');
  assert.equal(areaOf('9022001010123001'), '10123');
  assert.equal(areaOf('nonsense'), '');
});

test('metroTrips: metro trains are the trips that call at metro stations; buses and nameless trips are left out', () => {
  const found = metroTrips([
    trip('a', ['Gullmarsplan', 'Skärmarbrink', 'Hammarbyhöjden', 'Skarpnäck']),
    { tripId: 'bus', stops: [{ stopId: '9022001010123001', departure: minutes(3) }] },
    { tripId: '', stops: [{ stopId: stopId('Slussen'), departure: minutes(3) }] },
  ]);
  assert.equal(found.length, 1);
  assert.equal(found[0].tripId, 'a');
  assert.deepEqual(found[0].candidates, ['17']);
  assert.equal(METRO_AREAS[found[0].end].name, 'Skarpnäck');
});

test('metroTrips: on the shared middle of the green line the stations alone do not give the line', () => {
  const [north] = metroTrips([trip('n', ['Slussen', 'Gamla stan', 'T-Centralen', 'Hötorget', 'Odenplan', 'Alvik'])]);
  assert.deepEqual(north.candidates, ['17', '18', '19']);
  const [blue] = metroTrips([trip('b', ['Fridhemsplan', 'Rådhuset', 'T-Centralen', 'Kungsträdgården'])]);
  assert.deepEqual(blue.candidates, ['10', '11']);
  assert.equal(groupOf(north.candidates), 'green');
  assert.equal(groupOf(['13', '17']), '');
});

test('boardsToAsk: the station most unsettled trains leave from soon, never the one a train ends at', () => {
  const unsettled = metroTrips([
    trip('n1', ['Slussen', 'Gamla stan', 'T-Centralen', 'Hötorget'], 2),
    trip('n2', ['Gamla stan', 'T-Centralen', 'Hötorget', 'Rådmansgatan'], 4),
    trip('b1', ['Rådhuset', 'T-Centralen', 'Kungsträdgården'], 3),
    trip('far', ['Alvik', 'Kristineberg'], 50),
  ]);
  const boards = boardsToAsk(unsettled, NOW, { max: 3 });
  assert.equal(METRO_AREAS[boards[0]].name, 'T-Centralen');
  assert.equal(boards.length, 1); // one board covers all three; the fourth leaves too far ahead to be on any
  assert.deepEqual(boardsToAsk(metroTrips([trip('end', ['T-Centralen', 'Kungsträdgården'], 0)]), NOW), []);
});

test('settleFromBoard: the departure at the train\'s time, to where the train is going, names its line', () => {
  const unsettled = metroTrips([
    trip('n1', ['T-Centralen', 'Hötorget', 'Odenplan', 'Alvik', 'Vällingby'], 4),
    trip('n2', ['T-Centralen', 'Hötorget', 'Odenplan', 'Alvik', 'Vällingby', 'Hässelby strand'], 7),
    trip('s1', ['T-Centralen', 'Gamla stan', 'Slussen'], 4),
  ]);
  const board = [
    { line: '18', destination: 'Vällingby', time: minutes(4) + 20000 },
    { line: '19', destination: 'Hässelby strand', time: minutes(7) - 10000 },
    { line: '17', destination: 'Skarpnäck', time: minutes(4) + 5000 }, // the other way at the same minute
    { line: '13', destination: 'Ropsten', time: minutes(4) },
  ];
  const settled = settleFromBoard(unsettled, areaNamed('T-Centralen'), board);
  assert.equal(settled.get('n1'), '18');
  assert.equal(settled.get('n2'), '19');
  assert.equal(settled.has('s1'), false); // ends at Slussen, which no entry says, and three lines leave at that minute
  assert.equal(settleFromBoard(unsettled, areaNamed('T-Centralen'), []).size, 0);
});

test('settleFromBoard: two lines at the same moment to the same place leave the train unsettled', () => {
  const unsettled = metroTrips([trip('n', ['T-Centralen', 'Hötorget', 'Vällingby'], 4)]);
  const board = [{ line: '17', destination: 'Vällingby', time: minutes(4) + 5000 }, { line: '18', destination: 'Vällingby', time: minutes(4) - 8000 }];
  assert.equal(settleFromBoard(unsettled, areaNamed('T-Centralen'), board).size, 0);
});

test('trainsOnMap: one marker a train, the newest position, your own ride and silent trains left out', () => {
  const trips = new Map(metroTrips([
    trip('a', ['Gullmarsplan', 'Skarpnäck']),
    trip('n', ['T-Centralen', 'Hötorget']),
    trip('mine', ['Slussen', 'Gamla stan']),
    trip('old', ['Kista', 'Akalla']),
  ]).map((one) => [one.tripId, one]));
  const vehicles = [
    { tripId: 'a', lat: 59.29, lon: 18.08, time: NOW - 20000 },
    { tripId: 'a', lat: 59.3, lon: 18.09, time: NOW - 5000 },
    { tripId: 'n', lat: 59.33, lon: 18.06, time: NOW - 5000 },
    { tripId: 'mine', lat: 59.32, lon: 18.07, time: NOW },
    { tripId: 'old', lat: 59.4, lon: 17.9, time: NOW - 10 * 60000 },
    { tripId: 'bus', lat: 59.3, lon: 18.0, time: NOW },
    { tripId: 'n', lat: null, lon: null, time: NOW },
  ];
  const trains = trainsOnMap(vehicles, trips, new Map([['n', '19']]), ['mine'], NOW);
  assert.deepEqual(trains, [
    { id: 'a', lat: 59.3, lon: 18.09, line: '17', group: 'green', towards: 'Skarpnäck' },
    { id: 'n', lat: 59.33, lon: 18.06, line: '19', group: 'green', towards: 'Hötorget' },
  ]);
  assert.equal(trainsOnMap(vehicles, trips, new Map(), ['mine'], NOW)[1].line, '');
});

test('fromStockholm and boardFromSl: SL\'s board writes Stockholm clock times', () => {
  assert.equal(fromStockholm('2026-12-20T23:46:24'), Date.UTC(2026, 11, 20, 22, 46, 24));
  assert.equal(fromStockholm('2026-07-01T08:00:00'), Date.UTC(2026, 6, 1, 6, 0, 0));
  assert.equal(fromStockholm('soon'), null);
  const board = boardFromSl({ departures: [
    { destination: 'Skarpnäck', scheduled: '2026-12-20T23:45:42', expected: '2026-12-20T23:46:24', line: { designation: '17' } },
    { destination: 'Alvik', scheduled: '2026-12-20T23:50:00', line: { designation: '18' } },
    { destination: 'Nowhere' },
  ] });
  assert.deepEqual(board, [
    { line: '17', destination: 'Skarpnäck', time: Date.UTC(2026, 11, 20, 22, 46, 24) },
    { line: '18', destination: 'Alvik', time: Date.UTC(2026, 11, 20, 22, 50, 0) },
  ]);
});
