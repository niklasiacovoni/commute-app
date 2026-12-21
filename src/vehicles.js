// Finding the vehicle that runs a ride. No network and no browser APIs, so it runs in tests too.
//
// The planner and the live feed name a trip differently, and the feed's vehicles carry no line number.
// What they share is the stops and the times: the feed's trip that calls at the ride's stops at the
// ride's times is the ride. Times alone are not enough (stops are a minute or two apart everywhere, so
// dozens of trips fit); a stop and its time together nearly always point at one trip.

/** A stop's time in the feed may differ this much from the planner's and still be the same call. */
export const TIME_SLACK = 90000;

/**
 * The feed's name for a stop, from the planner's stop area id.
 * Planner: 9021 001 01121 000 (a stop area). Feed: 9022 001 01121 002 (a stop point in it).
 * The first 13 digits of the feed's id say which area the point belongs to.
 */
export function feedArea(plannerArea) {
  return typeof plannerArea === 'string' && plannerArea.length >= 13 ? `9022${plannerArea.slice(4, 13)}` : null;
}

/**
 * @param ride   a ride leg with `stops: [{ area, time }]` (see sl-data.js)
 * @param trips  the feed's trip updates (see gtfs-rt.js)
 * @returns { tripIds, known }
 *   tripIds  the feed's ids for this ride, best first; usually one, empty when nothing fits
 *   known    how many of the ride's stops the feed knows at all. 0 means the feed cannot be asked
 *            about this ride; more than 0 with no trip means the vehicle has not started the trip yet.
 */
export function matchRide(ride, trips) {
  const calls = new Map();
  trips.forEach((trip, index) => {
    for (const stop of trip.stops) {
      const time = stop.departure || stop.arrival;
      if (!time || !stop.stopId) continue;
      const area = stop.stopId.slice(0, 13);
      if (!calls.has(area)) calls.set(area, []);
      calls.get(area).push({ index, time });
    }
  });

  const votes = new Map();
  let known = 0;
  for (const stop of ride.stops || []) {
    const list = calls.get(feedArea(stop.area));
    if (!list || !stop.time) continue;
    known += 1;
    const fits = new Set();
    for (const call of list) {
      if (Math.abs(call.time - stop.time) <= TIME_SLACK) fits.add(call.index);
    }
    fits.forEach((index) => votes.set(index, (votes.get(index) || 0) + 1));
  }

  const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]);
  // One stop that fits can be chance. Two or more, or the only stop the ride has, is the trip.
  const needed = Math.min(2, (ride.stops || []).length);
  if (ranked.length === 0 || ranked[0][1] < needed) return { tripIds: [], known };
  const best = ranked[0][1];
  return { tripIds: ranked.filter(([, count]) => count === best).map(([index]) => trips[index].tripId), known };
}

/**
 * The first of the given trips that has a vehicle with a position. The feed can list the same trip more
 * than once, with positions of different ages: the newest is taken, so the vehicle never seems to jump back.
 */
export function findVehicle(vehicles, tripIds) {
  for (const tripId of tripIds) {
    let newest = null;
    for (const candidate of vehicles) {
      if (candidate.tripId !== tripId || typeof candidate.lat !== 'number' || typeof candidate.lon !== 'number') continue;
      if (!newest || (candidate.time || 0) > (newest.time || 0)) newest = candidate;
    }
    if (newest) return newest;
  }
  return null;
}

/**
 * The position to show: the one just found, unless it is older than the one already shown for the same
 * trip (a list fetched a moment earlier can answer after a newer one).
 */
export function newerPosition(shown, found) {
  if (!shown || !found || shown.tripId !== found.tripId) return found;
  return (found.time || 0) >= (shown.time || 0) ? found : shown;
}

/** The ride to follow in a trip: the first one that has not arrived yet. */
export function rideToFollow(trip, now) {
  const index = trip.legs.findIndex((leg) => leg.kind === 'ride' && !leg.cancelled && leg.arr > now);
  return index === -1 ? null : { index, ride: trip.legs[index] };
}
