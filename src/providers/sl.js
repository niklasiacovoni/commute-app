// SL (Stockholm). Its open APIs need no key. Fair use: the stop lists are fetched once a week at most.
//
// Every operator is a provider with the same shape, so the screens never talk to an API themselves:
//   id, name
//   stops({ force })  ->  { stops, fetchedAt, stale }
// Trips, departures, disruptions and vehicles are added to this shape in later steps.

import { big } from '../store.js';
import { packStop, unpackStop } from '../stops.js';
import { stopsFromSl } from './sl-data.js';

const TRANSPORT = 'https://transport.integration.sl.se/v1';
const WEEK = 7 * 24 * 60 * 60 * 1000;
const CACHE_KEY = 'stops:sl';
const CACHE_VERSION = 2;

let memo = null;

async function getJson(url) {
  const response = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`SL svarade ${response.status}`);
  return response.json();
}

async function fetchStops() {
  const [sites, stopPoints] = await Promise.all([
    getJson(`${TRANSPORT}/sites?expand=true`),
    getJson(`${TRANSPORT}/stop-points`),
  ]);
  return stopsFromSl(sites, stopPoints);
}

export const sl = {
  id: 'sl',
  name: 'SL',

  async stops({ force = false } = {}) {
    if (memo && !force && Date.now() - memo.fetchedAt < WEEK) return memo;

    const saved = await big.get(CACHE_KEY);
    const usable = saved && saved.version === CACHE_VERSION && Array.isArray(saved.rows) && saved.rows.length > 0;
    if (usable && !force && Date.now() - saved.fetchedAt < WEEK) {
      memo = { stops: saved.rows.map(unpackStop), fetchedAt: saved.fetchedAt, stale: false };
      return memo;
    }

    try {
      const stops = await fetchStops();
      if (stops.length === 0) throw new Error('SL skickade en tom lista');
      const fetchedAt = Date.now();
      await big.set(CACHE_KEY, { version: CACHE_VERSION, fetchedAt, rows: stops.map(packStop) });
      memo = { stops, fetchedAt, stale: false };
      return memo;
    } catch (error) {
      // An old list is better than none: stops rarely move.
      if (usable) {
        memo = { stops: saved.rows.map(unpackStop), fetchedAt: saved.fetchedAt, stale: true };
        return memo;
      }
      throw error;
    }
  },
};
