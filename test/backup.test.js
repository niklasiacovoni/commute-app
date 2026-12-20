import test from 'node:test';
import assert from 'node:assert/strict';

import { describeBackup, makeBackup, readBackup } from '../src/backup.js';

const HERE = { key: 'here', kind: 'here', name: 'Min plats', town: '', modes: [] };
const slussen = { key: 'sl:9192', kind: 'stop', name: 'Slussen', town: 'Stockholm', lat: 59.3195, lon: 18.0722, modes: ['metro', 'bus'], ref: '9192' };
const home = { key: 'address:59.34000,18.05000', kind: 'address', name: 'Sveavägen 44', town: 'Stockholm', lat: 59.34, lon: 18.05, modes: [], ref: null };
const saved = [{ id: '1', name: 'Jobbet', from: HERE, to: slussen }, { id: '2', name: 'Hem', from: slussen, to: home }];
const make = (withKeys) => makeBackup({ saved, latest: [slussen, home], googleKey: 'google-test-key', trafiklabKey: 'trafiklab-test-key', withKeys, madeAt: Date.UTC(2026, 11, 20, 22, 0), appVersion: '0.13' });

test('backup: what is written comes back the same, with the keys only when asked for', () => {
  const without = readBackup(JSON.stringify(make(false)));
  assert.equal(without.ok, true);
  assert.deepEqual(without.saved, saved);
  assert.deepEqual(without.latest, [slussen, home]);
  assert.deepEqual(without.keys, { google: '', trafiklab: '' });
  assert.equal(JSON.stringify(make(false)).includes('test-key'), false);

  const withKeys = readBackup(JSON.stringify(make(true)));
  assert.deepEqual(withKeys.keys, { google: 'google-test-key', trafiklab: 'trafiklab-test-key' });
});

test('backup: a file that is not ours, or from a newer app, is refused', () => {
  assert.deepEqual(readBackup('not json at all'), { ok: false, problem: 'notjson' });
  assert.deepEqual(readBackup('{"savedTrips":[]}'), { ok: false, problem: 'notpendla' });
  assert.deepEqual(readBackup('[1,2]'), { ok: false, problem: 'notpendla' });
  assert.deepEqual(readBackup(JSON.stringify({ ...make(false), version: 2 })), { ok: false, problem: 'newer' });
});

test('backup: what cannot be understood in an edited file is dropped, the rest is kept', () => {
  const file = make(false);
  file.savedTrips = [
    saved[0],
    { id: '3', name: 'No end', from: slussen },
    { id: '4', name: '', from: slussen, to: { ...home, lat: 'north' } },
    { id: 5, name: '   ', from: slussen, to: { ...home, extra: '<img onerror=x>', modes: ['rocket', 'bus'] } },
    'junk',
  ];
  file.latestPlaces = [slussen, slussen, HERE, { name: 'No key' }, null];
  file.keys = 'nope';
  const read = readBackup(JSON.stringify(file));
  assert.equal(read.saved.length, 2);
  assert.deepEqual(read.saved[1], { id: 'file-3', name: 'Slussen → Sveavägen 44', from: slussen, to: { ...home, modes: ['bus'] } });
  assert.deepEqual(read.latest, [slussen]);
  assert.deepEqual(read.keys, { google: '', trafiklab: '' });
});

test('describeBackup: says what the file holds', () => {
  assert.equal(describeBackup(readBackup(JSON.stringify(make(true)))), '2 sparade resor, 2 senaste platser och 2 nycklar');
  assert.equal(describeBackup({ saved: [saved[0]], latest: [slussen], keys: { google: 'x', trafiklab: '' } }), '1 sparad resa, 1 senaste plats och 1 nyckel');
  assert.equal(describeBackup({ saved: [], latest: [], keys: { google: '', trafiklab: '' } }), '0 sparade resor, 0 senaste platser och inga nycklar');
});

test('backup: a commute keeps its extra starts and that it is shown as a board', () => {
  const board = { id: '9', name: 'Till jobbet', from: slussen, to: home, more: [{ ...slussen, key: 'sl:1', name: 'Lillängen' }, 'junk'], board: true };
  const read = readBackup(JSON.stringify(makeBackup({ saved: [board, saved[0]], latest: [], withKeys: false, madeAt: 0, appVersion: '0.16' })));
  assert.deepEqual(read.saved[0].more.map((place) => place.name), ['Lillängen']);
  assert.equal(read.saved[0].board, true);
  assert.equal('board' in read.saved[1], false);
  assert.equal('more' in read.saved[1], false);
});
