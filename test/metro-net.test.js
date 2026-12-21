import test from 'node:test';
import assert from 'node:assert/strict';

import { BRANCHES, branchFromSl, branchOf, simplify } from '../src/metro-net.js';

const leg = (line, extra = {}) => ({
  transportation: { disassembledName: line, product: { class: 2, name: 'Tunnelbana' } },
  coords: [[59.30, 18.00], [59.305, 18.00], [59.31, 18.00], [59.31, 18.01]],
  stopSequence: [
    { coord: [59.30, 18.00], parent: { id: 'A', disassembledName: 'Ett' } },
    { coord: [59.31, 18.00], parent: { id: 'B', disassembledName: 'Två' } },
    { coord: [59.31, 18.01], parent: { id: 'C', disassembledName: 'Tre' } },
  ],
  ...extra,
});

test('branchOf: the seven metro lines, nothing else', () => {
  assert.equal(BRANCHES.length, 7);
  assert.deepEqual(branchOf('19'), { line: '19', from: 'Hässelby strand', to: 'Hagsätra' });
  assert.equal(branchOf(19).line, '19');
  assert.equal(branchOf('471'), null);
});

test('simplify: a straight run keeps its ends, a corner is kept, nothing strays past the tolerance', () => {
  const straight = Array.from({ length: 50 }, (_, i) => ({ lat: 59.3 + i * 0.0001, lon: 18 }));
  assert.equal(simplify(straight).length, 2);
  const corner = [...straight, { lat: 59.3049, lon: 18.002 }, { lat: 59.3049, lon: 18.004 }];
  const kept = simplify(corner);
  assert.ok(kept.some((p) => p.lon === 18 && p.lat > 59.304), 'the corner stays');
  assert.equal(simplify([{ lat: 1, lon: 1 }]).length, 1);
});

test('branchFromSl: the line, its track and its stations from the planner', () => {
  const branch = branchFromSl({ journeys: [{ legs: [leg('19')] }] }, '19');
  assert.equal(branch.line, '19');
  assert.deepEqual(branch.stations.map((s) => s.name), ['Ett', 'Två', 'Tre']);
  assert.deepEqual(branch.path.at(-1), { lat: 59.31, lon: 18.01 });
  assert.ok(branch.path.length >= 3 && branch.path.length <= 4);
});

test('branchFromSl: another line, a bus or a trip with a change is not the line', () => {
  assert.equal(branchFromSl({ journeys: [{ legs: [leg('17')] }] }, '19'), null);
  assert.equal(branchFromSl({ journeys: [{ legs: [leg('19', { transportation: { disassembledName: '19', product: { class: 5, name: 'Buss' } } })] }] }, '19'), null);
  assert.equal(branchFromSl({ journeys: [{ legs: [leg('19'), leg('13')] }] }, '19'), null);
  assert.equal(branchFromSl({}, '19'), null);
  // A walk before the ride is fine.
  assert.equal(branchFromSl({ journeys: [{ legs: [{ coords: [] }, leg('19')] }] }, '19').line, '19');
});
