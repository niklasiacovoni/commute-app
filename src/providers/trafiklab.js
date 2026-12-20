// Trafiklab's GTFS Regional realtime feeds: where vehicles are, and which trips are running.
//
// Free key (Bronze): 50 calls a minute, 30,000 a month. Over the limit Trafiklab answers 429; it never bills.
// The app keeps its own daily ceiling well under that and counts every call it makes.
// The key is typed into the app's settings and kept on the phone; it is never in the published code.

import { settings } from '../store.js';
import { readFeed } from '../gtfs-rt.js';

const BASE = 'https://opendata.samtrafiken.se/gtfs-rt';
const KEY_NAME = 'trafiklabKey';
const CALLS_NAME = 'trafiklabCalls';

/** 900 a day is 27,000 in a 30-day month, under the 30,000 the key allows. */
export const CALLS_A_DAY = 900;

export const getTrafiklabKey = () => (settings.get(KEY_NAME, '') || '').trim();
export const setTrafiklabKey = (key) => (key ? settings.set(KEY_NAME, key.trim()) : settings.remove(KEY_NAME));

const today = () => new Date().toISOString().slice(0, 10);

export function callsToday() {
  const saved = settings.get(CALLS_NAME, null);
  return saved && saved.day === today() ? saved.count : 0;
}

function problem(kind) {
  return Object.assign(new Error(kind), { [kind]: true });
}

const latest = new Map(); // feed -> { at, answer }: the last answer, shared by everything that asks

// `maxAge`: an answer this fresh is used again instead of fetching. Two parts of the app following
// vehicles at the same time then cost one call, not two.
function feed(operator, name, maxAge = 0) {
  const id = `${operator}/${name}`;
  const had = latest.get(id);
  if (had && Date.now() - had.at <= maxAge) return had.answer;
  const key = getTrafiklabKey();
  if (!key) return Promise.reject(problem('noKey'));
  if (callsToday() >= CALLS_A_DAY) return Promise.reject(problem('limit'));
  settings.set(CALLS_NAME, { day: today(), count: callsToday() + 1 });

  const answer = (async () => {
    const response = await fetch(`${BASE}/${operator}/${name}.pb?key=${encodeURIComponent(key)}`);
    if (response.status === 429) throw problem('limit');
    if (response.status === 401 || response.status === 403) throw problem('badKey');
    if (!response.ok) throw new Error(`Trafiklab svarade ${response.status}`);
    return readFeed(new Uint8Array(await response.arrayBuffer()));
  })();
  latest.set(id, { at: Date.now(), answer });
  answer.catch(() => { if (latest.get(id) && latest.get(id).answer === answer) latest.delete(id); });
  return answer;
}

export const trafiklab = {
  /** Every vehicle with a position right now: [{ tripId, vehicleId, lat, lon, bearing, speed, time }]. About 13 to 60 KB. */
  async vehicles({ maxAge = 0, operator = 'sl' } = {}) {
    return (await feed(operator, 'VehiclePositions', maxAge)).vehicles;
  },

  /** Every trip that is running, with its stops and times. Bigger (100 KB and up): asked for only to find a ride's trip. */
  async tripUpdates({ maxAge = 0, operator = 'sl' } = {}) {
    return (await feed(operator, 'TripUpdates', maxAge)).trips;
  },
};
