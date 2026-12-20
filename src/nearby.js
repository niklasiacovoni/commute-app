// The stops within walking distance of a position. No network and no browser APIs, so it runs in tests too.
//
// SL's planner picks the stop to walk to itself and offers three trips. To offer every bus you could take,
// the app asks from each stop near you instead. How long the walk is, is worked out here from the distance
// as the crow flies: streets make it about a third longer, and a minute covers about 75 metres.

import { distance } from './geo.js';

/** A stop further away than this on foot is not one of yours. */
export const WALK_LIMIT_MINUTES = 15;
/** Asking from every stop costs a question each: the nearest few are enough. */
export const STOPS_ASKED = 6;

const DETOUR = 1.3;
const METRES_A_MINUTE = 75;

/** Minutes on foot for a distance as the crow flies, never less than 1. */
export const walkMinutes = (metres) => Math.max(1, Math.ceil((metres * DETOUR) / METRES_A_MINUTE));

/**
 * The stops to ask from: the nearest first, none further than the limit, one for each name.
 * @param sites     [{ ref, name, lat, lon }]
 * @param position  { lat, lon }
 * @returns [{ ref, name, lat, lon, metres, walk }]  metres as the crow flies, walk in minutes
 */
export function sitesNear(sites, position, { minutes = WALK_LIMIT_MINUTES, max = STOPS_ASKED } = {}) {
  const names = new Set();
  return sites
    .map((site) => ({ ...site, metres: Math.round(distance(position.lat, position.lon, site.lat, site.lon)) }))
    .filter((site) => walkMinutes(site.metres) <= minutes)
    .sort((a, b) => a.metres - b.metres)
    .filter((site) => !names.has(site.name) && names.add(site.name))
    .slice(0, max)
    .map((site) => ({ ...site, walk: walkMinutes(site.metres) }));
}

/**
 * The stops SL itself would walk you to, read from its own trips from your position. They come with SL's
 * real walking time, and they are the ones that matter most: a metro station a little further off is
 * easily not among the nearest few stops on the list.
 * @returns [{ ref, name, lat, lon, metres, walk }]
 */
export function stopsFromTrips(trips, { minutes = WALK_LIMIT_MINUTES } = {}) {
  const names = new Set();
  const stops = [];
  for (const trip of trips) {
    const ride = trip.legs.find((leg) => leg.kind === 'ride');
    if (!ride || !ride.from.area) continue;
    const walk = trip.legs[0].kind === 'walk' ? Math.max(1, Math.round(trip.legs[0].seconds / 60)) : 0;
    if (walk > minutes || names.has(ride.from.name)) continue;
    names.add(ride.from.name);
    stops.push({ ref: ride.from.area, name: ride.from.name, lat: ride.from.lat, lon: ride.from.lon, metres: trip.legs[0].kind === 'walk' ? trip.legs[0].metres || 0 : 0, walk });
  }
  return stops;
}

/** SL's own stops first, then the nearest others, each name once. */
export function joinStops(first, more, max = STOPS_ASKED + 2) {
  const names = new Set(first.map((stop) => stop.name));
  return [...first, ...more.filter((stop) => !names.has(stop.name))].slice(0, max);
}

/**
 * Without the trips nobody would take: one that takes more than twice as long as the quickest, and ten
 * minutes on top, is a detour the planner found from some stop, not an alternative.
 */
export function sensibleTrips(trips) {
  if (trips.length === 0) return trips;
  const quickest = Math.min(...trips.map((trip) => trip.minutes));
  return trips.filter((trip) => trip.minutes <= quickest * 2 + 10);
}

/**
 * Trips asked for from several stops, as one list: each trip once, with the stop it starts from.
 * @param lists  lists[i]: the planner's trips from stops[i]
 * A trip that begins with a walk to yet another stop is left out: that stop is asked by itself if it is near.
 */
export function mergeFromStops(stops, lists) {
  const seen = new Set();
  const all = [];
  stops.forEach((stop, index) => {
    for (const trip of lists[index] || []) {
      if (trip.walkOnly || trip.legs[0].kind === 'walk' || seen.has(trip.id)) continue;
      seen.add(trip.id);
      all.push({ ...trip, start: { ref: stop.ref, name: stop.name, lat: stop.lat, lon: stop.lon, metres: stop.metres, walk: stop.walk } });
    }
  });
  return all.sort((a, b) => a.dep - b.dep || a.arr - b.arr);
}
