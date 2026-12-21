// SL (Stockholm). Its open APIs need no key. Fair use: the stop lists are fetched once a week at most.
//
// Every operator is a provider with the same shape, so the screens never talk to an API themselves:
//   id, name
//   stops({ force })  ->  { stops, fetchedAt, stale }
//   walk(from, to)    ->  { metres, seconds, path } or null when no walking route is known
//   places(text)      ->  [place]   stops, addresses and places matching what was typed
//   trips({ from, to, when })  ->  [trip]   see sl-data.js for what a trip holds
// Departures, disruptions and vehicles are added to this shape in later steps.

import { big } from '../store.js';
import { packStop, unpackStop } from '../stops.js';
import { placesFromSl, stopsFromSl, tripsFromSl, walkFromSl } from './sl-data.js';
import { stockholm } from '../time.js';
import { branchFromSl, branchOf } from '../metro-net.js';

const TRANSPORT = 'https://transport.integration.sl.se/v1';
const PLANNER = 'https://journeyplanner.integration.sl.se/v2';
const WEEK = 7 * 24 * 60 * 60 * 1000;
const CACHE_KEY = 'stops:sl';
const CACHE_VERSION = 2;
const SITES_KEY = 'sites:sl';
const SITES_VERSION = 1;
let sitesMemo = null;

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

// SL writes a point as longitude:latitude.
const MONTH = 30 * 24 * 60 * 60 * 1000;
const LINE_VERSION = 1;

// A stop's id in the planner, by its name: what a trip search takes as its start or end.
async function stopRef(name) {
  const query = new URLSearchParams({ name_sf: name, type_sf: 'any', any_obj_filter_sf: '2' });
  const answer = await getJson(`${PLANNER}/stop-finder?${query}`);
  const hit = (answer.locations || []).find((place) => place.type === 'stop');
  if (!hit) throw new Error(`SL hittade inte ${name}`);
  return hit.id;
}

const point = ({ lat, lon }) => `${lon.toFixed(5)}:${lat.toFixed(5)}:WGS84[dd.ddddd]`;

export const sl = {
  id: 'sl',
  name: 'SL',

  /**
   * Every stop with its position: [{ ref, name, lat, lon }]. `ref` is what a trip search takes as a start.
   * One file of about 1.6 MB, fetched once a week at most and kept on the phone. Used to find the stops
   * near you; an old list is better than none.
   */
  async sites() {
    if (sitesMemo && Date.now() - sitesMemo.fetchedAt < WEEK) return sitesMemo.sites;
    const unpack = (rows) => rows.map(([ref, name, lat, lon]) => ({ ref, name, lat, lon }));
    const saved = await big.get(SITES_KEY);
    const usable = saved && saved.version === SITES_VERSION && Array.isArray(saved.rows) && saved.rows.length > 0;
    if (usable && Date.now() - saved.fetchedAt < WEEK) {
      sitesMemo = { sites: unpack(saved.rows), fetchedAt: saved.fetchedAt };
      return sitesMemo.sites;
    }
    try {
      const rows = (await getJson(`${TRANSPORT}/sites?expand=true`))
        .filter((site) => site.gid && site.name && typeof site.lat === 'number' && typeof site.lon === 'number')
        .map((site) => [String(site.gid), site.name, Math.round(site.lat * 1e5) / 1e5, Math.round(site.lon * 1e5) / 1e5]);
      if (rows.length === 0) throw new Error('SL skickade en tom lista');
      const fetchedAt = Date.now();
      await big.set(SITES_KEY, { version: SITES_VERSION, fetchedAt, rows });
      sitesMemo = { sites: unpack(rows), fetchedAt };
      return sitesMemo.sites;
    } catch (error) {
      if (usable) {
        sitesMemo = { sites: unpack(saved.rows), fetchedAt: Date.now() - WEEK + 3600000 }; // try again in an hour
        return sitesMemo.sites;
      }
      throw error;
    }
  },

  /**
   * A metro line end to end, its track and stations ({ line, path, stations }, see metro-net.js), or null for
   * a line that is not the metro. Three questions to SL (two stops and one trip, tomorrow at noon so the line
   * runs), kept on the phone for a month; an old copy is better than none.
   */
  async metroLine(line) {
    const branch = branchOf(line);
    if (!branch) return null;
    const key = `metro-line:${branch.line}`;
    const saved = await big.get(key);
    const usable = saved && saved.version === LINE_VERSION && saved.branch;
    if (usable && Date.now() - saved.fetchedAt < MONTH) return saved.branch;
    try {
      const [from, to] = await Promise.all([stopRef(branch.from), stopRef(branch.to)]);
      const query = new URLSearchParams({
        type_origin: 'any',
        name_origin: from,
        type_destination: 'any',
        name_destination: to,
        calc_number_of_trips: '3',
        max_changes: '0',
        itd_date: stockholm(Date.now() + 24 * 60 * 60 * 1000).date.replaceAll('-', ''),
        itd_time: '1200',
        itd_trip_date_time_dep_arr: 'dep',
        language: 'sv',
      });
      const found = branchFromSl(await getJson(`${PLANNER}/trips?${query}`), branch.line);
      if (!found) throw new Error(`SL gav ingen linje ${branch.line}`);
      await big.set(key, { version: LINE_VERSION, fetchedAt: Date.now(), branch: found });
      return found;
    } catch (error) {
      if (usable) return saved.branch;
      throw error;
    }
  },

  /** Stops, addresses and places matching what was typed. */
  async places(text) {
    const query = new URLSearchParams({ name_sf: text, type_sf: 'any', any_obj_filter_sf: '46' });
    return placesFromSl(await getJson(`${PLANNER}/stop-finder?${query}`));
  },

  /**
   * Trips between two places. A place is found by its stop id when it has one, else by its position.
   * `when` is { mode: 'now' } or { mode: 'dep' | 'arr', date: '2026-12-21', time: '07:30' } in Stockholm time.
   * SL gives three trips a call, plus the way on foot when asked for it.
   * The time parameters (itd_…) are not in Trafiklab's description of the API but work (tried 2026-12-20).
   * `direct`: only rides without a change (max_changes=0, tried 2026-12-21), and [] instead of an error when
   * there are none. This is what the trips with every change are put together from, see connections.js.
   */
  async trips({ from, to, when, direct = false }) {
    const end = (place) => (place.ref ? ['any', place.ref] : ['coord', point(place)]);
    const [originType, origin] = end(from);
    const [destinationType, destination] = end(to);
    const query = new URLSearchParams({
      type_origin: originType,
      name_origin: origin,
      type_destination: destinationType,
      name_destination: destination,
      calc_number_of_trips: '3',
      // Without this SL adds one trip on the wrong side of the asked time (arriving after an "arrive by").
      calc_one_direction: 'true',
      compute_monomodal_trip_pedestrian: 'true',
      language: 'sv',
    });
    if (direct) query.set('max_changes', '0');
    if (when && when.mode !== 'now') {
      query.set('itd_date', when.date.replaceAll('-', ''));
      query.set('itd_time', when.time.replace(':', ''));
      query.set('itd_trip_date_time_dep_arr', when.mode === 'arr' ? 'arr' : 'dep');
    }
    const answer = await getJson(`${PLANNER}/trips?${query}`);
    const trips = tripsFromSl(answer);
    if (direct) return trips.filter((trip) => !trip.walkOnly);
    if (trips.length === 0) {
      const problem = (answer.systemMessages || []).find((message) => message.type === 'error');
      if (problem) {
        const error = new Error(problem.text || 'no trips');
        error.noTrips = true;
        throw error;
      }
    }
    return trips;
  },

  /** The moment a trip search for "later" or "earlier" should ask for, as a `when`. */
  whenAt(mode, moment) {
    return { mode, ...stockholm(moment) };
  },

  /**
   * A walking route between two points, from SL's journey planner.
   * `compute_monomodal_trip_pedestrian` is not in Trafiklab's description of the API but works (tried
   * 2026-12-20): without it the planner answers a five-minute walk with a metro ride.
   */
  async walk(from, to) {
    const query = new URLSearchParams({
      type_origin: 'coord',
      name_origin: point(from),
      type_destination: 'coord',
      name_destination: point(to),
      calc_number_of_trips: '1',
      compute_monomodal_trip_pedestrian: 'true',
      language: 'sv',
    });
    return walkFromSl(await getJson(`${PLANNER}/trips?${query}`));
  },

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
