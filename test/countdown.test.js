import test from 'node:test';
import assert from 'node:assert/strict';

import { countdown } from '../src/countdown.js';

const at = (text) => Date.parse(`2026-12-21T${text}Z`); // Stockholm is one hour ahead in winter
const trip = (first) => ({ legs: [{ kind: first }], dep: at('07:04:00'), arr: at('07:57:00') });

test('countdown: minutes until you leave, by foot or by ride', () => {
  assert.deepEqual(countdown(trip('walk'), at('07:00:10')), { label: 'Gå om', number: '4', unit: 'min' });
  assert.deepEqual(countdown(trip('ride'), at('07:00:10')), { label: 'Går om', number: '4', unit: 'min' });
});

test('countdown: "nu" in the last half minute, the clock time an hour or more ahead', () => {
  assert.deepEqual(countdown(trip('walk'), at('07:03:40')), { label: 'Gå', number: 'nu', unit: '' });
  assert.deepEqual(countdown(trip('ride'), at('05:30:00')), { label: 'Går', number: '08:04', unit: '' });
});

test('countdown: once the trip has started it counts down to the arrival, then says when you got there', () => {
  assert.deepEqual(countdown(trip('walk'), at('07:45:00')), { label: 'Framme om', number: '12', unit: 'min' });
  assert.deepEqual(countdown(trip('walk'), at('07:56:50')), { label: 'Framme om', number: '1', unit: 'min' });
  assert.deepEqual(countdown(trip('walk'), at('08:10:00')), { label: 'Framme', number: '08:57', unit: '' });
});
