// Every metro train on the map. No network and no browser APIs, so it runs in tests too.
//
// The live feed says where each vehicle is and which stops its trip has left, but not what line it is.
// A trip that calls at metro stations is a metro train. Its line is the one line that calls at all of its
// remaining stations; where several do (17, 18 and 19 share the middle of the green line) SL's departure
// board at one of those stations settles it: the departure there at the trip's time is the trip.

import { METRO_AREAS } from './metro-areas.js';

/** A board's time may differ this much from the feed's and still be the same train. */
export const BOARD_SLACK = 90000;
/** A position older than this is a train that has stopped reporting: it is not drawn. */
export const POSITION_FRESH = 3 * 60000;

const GROUPS = { 10: 'blue', 11: 'blue', 13: 'red', 14: 'red', 17: 'green', 18: 'green', 19: 'green' };

/** The stop area in a feed stop id: 9022001 001051 003 -> "1051". */
export const areaOf = (stopId) => (typeof stopId === 'string' && /^9022\d{12}$/.test(stopId) ? String(Number(stopId.slice(7, 13))) : '');

/** "green", "red" or "blue" when all the given lines are on the same one, else "". */
export function groupOf(lines) {
  const groups = new Set(lines.map((line) => GROUPS[line] || ''));
  return groups.size === 1 ? [...groups][0] : '';
}

/**
 * The metro trains among the feed's trips.
 * @returns [{ tripId, calls: [{ area, time }], end, candidates }]
 *   calls       the metro stations it has left to call at, in order
 *   end         the last of them: where it is going
 *   candidates  the lines that call at every one of them; one line means the line is known
 */
export function metroTrips(trips) {
  const found = [];
  for (const trip of trips) {
    if (!trip.tripId) continue;
    const calls = [];
    for (const stop of trip.stops) {
      const area = areaOf(stop.stopId);
      if (METRO_AREAS[area]) calls.push({ area, time: stop.departure || stop.arrival || null });
    }
    if (calls.length === 0) continue;
    let candidates = [...METRO_AREAS[calls[0].area].lines];
    for (const call of calls) candidates = candidates.filter((line) => METRO_AREAS[call.area].lines.includes(line));
    found.push({ tripId: trip.tripId, calls, end: calls[calls.length - 1].area, candidates });
  }
  return found;
}

/**
 * Which stations' departure boards to ask, to settle as many trains as possible with few questions.
 * A train is on a station's board when it leaves there within `ahead` and does not end there.
 * @returns up to `max` stop areas, the one most trains will call at first
 */
export function boardsToAsk(unsettled, now, { max = 3, ahead = 20 * 60000 } = {}) {
  const left = new Set(unsettled.map((trip) => trip.tripId));
  const picked = [];
  while (picked.length < max && left.size) {
    const onBoard = new Map();
    for (const trip of unsettled) {
      if (!left.has(trip.tripId)) continue;
      for (const call of trip.calls) {
        if (call.area === trip.end || !call.time || call.time < now + 30000 || call.time > now + ahead) continue;
        if (!METRO_AREAS[call.area].site || picked.includes(call.area)) continue;
        if (!onBoard.has(call.area)) onBoard.set(call.area, []);
        onBoard.get(call.area).push(trip.tripId);
      }
    }
    const best = [...onBoard.entries()].sort((a, b) => b[1].length - a[1].length)[0];
    if (!best) break;
    picked.push(best[0]);
    best[1].forEach((tripId) => left.delete(tripId));
  }
  return picked;
}

const plain = (text) => String(text || '').trim().toLowerCase();

/**
 * Settles trains from one station's board.
 * @param departures  [{ line, destination, time }] from that board
 * @returns Map tripId -> line, for the trains the board is clear about
 */
export function settleFromBoard(unsettled, area, departures) {
  const settled = new Map();
  for (const trip of unsettled) {
    const call = trip.calls.find((one) => one.area === area);
    if (!call || !call.time) continue;
    const near = departures
      .filter((departure) => departure.time && Math.abs(departure.time - call.time) <= BOARD_SLACK)
      .filter((departure) => trip.candidates.length === 0 || trip.candidates.includes(departure.line));
    const end = plain(METRO_AREAS[trip.end].name);
    const sameEnd = near.filter((departure) => plain(departure.destination) === end);
    const fits = (sameEnd.length ? sameEnd : near).sort((a, b) => Math.abs(a.time - call.time) - Math.abs(b.time - call.time));
    if (fits.length === 0) continue;
    // Two different lines equally near in time: the board cannot tell which this train is.
    const rival = fits.find((other) => other.line !== fits[0].line);
    if (rival && Math.abs(rival.time - call.time) - Math.abs(fits[0].time - call.time) < 20000) continue;
    settled.set(trip.tripId, fits[0].line);
  }
  return settled;
}

/**
 * What to draw: one marker for each metro train that reports where it is.
 * @param vehicles  the feed's vehicle positions
 * @param trips     Map tripId -> metro trip (from metroTrips)
 * @param lines     Map tripId -> line, for trains settled by a board
 * @param skip      trip ids not to draw (your own ride has its own, bigger marker)
 * @returns [{ id, lat, lon, line, group, towards }]  line is "" while it is not known
 */
export function trainsOnMap(vehicles, trips, lines, skip, now) {
  const latest = new Map();
  for (const vehicle of vehicles) {
    if (!trips.has(vehicle.tripId) || skip.includes(vehicle.tripId)) continue;
    if (typeof vehicle.lat !== 'number' || typeof vehicle.lon !== 'number') continue;
    if (vehicle.time && now - vehicle.time > POSITION_FRESH) continue;
    const had = latest.get(vehicle.tripId);
    if (!had || (vehicle.time || 0) > (had.time || 0)) latest.set(vehicle.tripId, vehicle);
  }
  return [...latest.values()].map((vehicle) => {
    const trip = trips.get(vehicle.tripId);
    const line = lines.get(vehicle.tripId) || (trip.candidates.length === 1 ? trip.candidates[0] : '');
    return { id: vehicle.tripId, lat: vehicle.lat, lon: vehicle.lon, line, group: groupOf(line ? [line] : trip.candidates), towards: METRO_AREAS[trip.end].name };
  });
}
