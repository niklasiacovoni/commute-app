import test from 'node:test';
import assert from 'node:assert/strict';

import { tripTrouble } from '../src/trouble.js';

const at = (text) => Date.parse(`2026-12-21T${text}Z`); // Stockholm is one hour ahead in winter
const ride = (line, from, dep, arr, extra = {}) => ({ kind: 'ride', line, from: { name: from }, dep: at(dep), arr: at(arr), ...extra });
const walk = (dep, arr) => ({ kind: 'walk', dep: at(dep), arr: at(arr) });
const trip = (legs, arr, arrPlanned) => ({ legs, arr: at(arr), arrPlanned: at(arrPlanned) });

test('tripTrouble: nothing to say about a trip on time, or one or two minutes late', () => {
  assert.equal(tripTrouble(trip([walk('07:00:00', '07:05:00'), ride('17', 'Odenplan', '07:05:00', '07:15:00')], '07:15:00', '07:15:00')), null);
  assert.equal(tripTrouble(trip([ride('17', 'Odenplan', '07:07:00', '07:17:00')], '07:17:00', '07:15:00')), null);
});

test('tripTrouble: late running says by how much and the new arrival', () => {
  const trouble = tripTrouble(trip([ride('17', 'Odenplan', '07:11:00', '07:21:00')], '07:21:00', '07:15:00'));
  assert.deepEqual(trouble, { kind: 'late', text: 'Resan är 6 min sen. Du är framme 08:21 i stället för 08:15.' });
});

test('tripTrouble: a change that can no longer be made is said before late running', () => {
  const legs = [ride('17', 'Odenplan', '07:05:00', '07:22:00'), walk('07:22:00', '07:24:00'), ride('474', 'Slussen', '07:20:00', '07:50:00')];
  assert.deepEqual(tripTrouble(trip(legs, '07:50:00', '07:40:00')), { kind: 'missed', text: 'Bytet till linje 474 vid Slussen hinns inte.' });
});

test('tripTrouble: a cancelled ride comes first of all', () => {
  const legs = [ride('17', 'Odenplan', '07:05:00', '07:15:00'), ride('474', 'Slussen', '07:10:00', '07:40:00', { cancelled: true })];
  assert.deepEqual(tripTrouble(trip(legs, '07:50:00', '07:40:00')), { kind: 'cancelled', text: 'Linje 474 från Slussen är inställd.' });
});
