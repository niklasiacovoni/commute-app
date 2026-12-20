// Every change, also the tight ones. No network of its own and no browser APIs, so it runs in tests too.
//
// SL's planner leaves out a trip when it finds the change too short (it counts eight minutes for the walk
// at Slussen) and cannot be told otherwise. So the trips are put together here instead: the planner's own
// trips say where the changes are, then every direct ride on each part is asked for, and each first ride
// is joined to the first onward ride that leaves at or after it arrives, however short the wait.
// Whether a change is realistic is for the traveller to say.

/** How many first rides are looked at: two answers from the planner, three rides each. */
const ROUNDS = 2;

const rideOf = (piece) => piece.legs.find((leg) => leg.kind === 'ride');
const clockMinutes = (moment) => Math.floor(moment / 60000);

/** The wait at a change as a clock shows it: off the bus 09:16, train 09:17, is 1. */
export const waitMinutes = (arrive, leave) => clockMinutes(leave) - clockMinutes(arrive);

/**
 * Where a trip changes: for each of its rides, the stop area it is boarded at and the one it is left at.
 * @returns null for a trip without a change, else
 *   { key, parts: [{ from, to, fromName, toName }], walks: [walk leg or null] }
 *   walks[i] is SL's own walk between ride i and ride i + 1: what SL counts on for the change.
 */
export function patternOf(trip) {
  const rides = trip.legs.filter((leg) => leg.kind === 'ride');
  if (rides.length < 2) return null;
  const parts = rides.map((ride) => ({ from: ride.from.area, to: ride.to.area, fromName: ride.from.name, toName: ride.to.name }));
  if (parts.some((part) => !part.from || !part.to)) return null;
  const walks = [];
  let ride = -1;
  for (const leg of trip.legs) {
    if (leg.kind === 'ride') {
      ride += 1;
      if (ride < rides.length - 1) walks[ride] = null;
    } else if (ride >= 0 && ride < rides.length - 1) {
      walks[ride] = leg;
    }
  }
  return { key: parts.map((part) => `${part.from}>${part.to}`).join('|'), parts, walks };
}

/**
 * One trip out of direct rides that follow each other.
 * @param pieces        one of the planner's direct trips for each part, in order
 * @param alternatives  alternatives[i]: the onward trips to choose from at change i (the chosen one included)
 * @param deadline      when you must be there at the latest (milliseconds), or null
 * The trip is shaped like the planner's own, and carries `tight`:
 *   { key, pattern, pieces, alternatives, deadline, changes: [{ stop, wait, slWalk, tight }] }
 *   wait    minutes between getting off and the next ride leaving
 *   slWalk  the minutes SL counts on for the walk there, or null when SL names no walk
 *   tight   the wait is shorter than that
 */
export function joinTrips(pieces, pattern, alternatives, deadline) {
  const legs = [];
  const changes = [];
  pieces.forEach((piece, index) => {
    const at = piece.legs.findIndex((leg) => leg.kind === 'ride');
    const ride = piece.legs[at];
    if (index === 0) legs.push(...piece.legs.slice(0, at));
    else {
      const before = rideOf(pieces[index - 1]);
      const walk = pattern.walks[index - 1];
      // SL's walk between the two rides is kept for the map and for its length; its times are the real gap.
      if (walk) legs.push({ ...walk, dep: before.arr, depPlanned: before.arrPlanned, arr: ride.dep, arrPlanned: ride.depPlanned });
      const slWalk = walk ? Math.max(1, Math.round(walk.seconds / 60)) : null;
      const wait = waitMinutes(before.arr, ride.dep);
      changes.push({ stop: ride.from.name, wait, slWalk, tight: slWalk !== null && wait < slWalk });
    }
    legs.push(ride);
    if (index === pieces.length - 1) legs.push(...piece.legs.slice(at + 1));
  });

  const rides = legs.filter((leg) => leg.kind === 'ride');
  const first = pieces[0];
  const last = pieces[pieces.length - 1];
  return {
    id: `tight:${rides.map((leg) => `${leg.tripId || leg.line}@${leg.depPlanned}`).join('+')}`,
    dep: first.dep,
    depPlanned: first.depPlanned,
    arr: last.arr,
    arrPlanned: last.arrPlanned,
    minutes: Math.max(1, Math.round((last.arr - first.dep) / 60000)),
    changes: rides.length - 1,
    legs,
    walkOnly: false,
    warning: rides.some((leg) => leg.notices.length > 0 || leg.cancelled),
    cancelled: rides.some((leg) => leg.cancelled),
    tight: { key: pattern.key, pattern, pieces, alternatives, deadline, changes },
  };
}

/**
 * Every trip along a pattern: one for each first ride, each with the first onward ride it can reach.
 * @param direct({ from, to, when })  asks the planner for direct rides; resolves to its trips (three a call)
 * @param whenAt(mode, moment)        turns a moment into a `when` for `direct`
 * @param from, to                    the trip's own ends, as the planner takes them
 * @param when                        { mode: 'now' | 'dep' | 'arr' }
 * @param moment                      now, or the time asked for, in milliseconds
 * @returns the trips, in no particular order; [] when the planner has nothing
 */
export async function allChanges({ pattern, from, to, when, moment, direct, whenAt }) {
  const count = pattern.parts.length;
  const ends = (index) => ({
    from: index === 0 ? from : { ref: pattern.parts[index].from },
    to: index === count - 1 ? to : { ref: pattern.parts[index].to },
  });
  const ask = async (index, mode, at) => {
    try {
      return (await direct({ ...ends(index), when: whenAt(mode, at) })).filter((piece) => piece.legs.filter((leg) => leg.kind === 'ride').length === 1);
    } catch {
      return [];
    }
  };

  // 1. The first rides to start from.
  const deadline = when.mode === 'arr' ? moment : null;
  let firsts = [];
  if (deadline !== null) {
    // Backwards from the end: the latest each part may leave and still be there in time.
    let limit = deadline;
    for (let index = count - 1; index >= 1; index -= 1) {
      const inTime = (await ask(index, 'arr', limit)).filter((piece) => (index === count - 1 ? piece.arr : rideOf(piece).arr) <= limit + 59999);
      if (inTime.length === 0) return [];
      limit = Math.max(...inTime.map((piece) => rideOf(piece).dep));
    }
    let edge = limit;
    for (let round = 0; round < ROUNDS; round += 1) {
      const more = (await ask(0, 'arr', edge)).filter((piece) => rideOf(piece).arr <= limit);
      if (more.length === 0) break;
      firsts.push(...more);
      edge = Math.min(...more.map((piece) => rideOf(piece).arr)) - 60000;
    }
  } else {
    let edge = moment;
    for (let round = 0; round < ROUNDS; round += 1) {
      const more = await ask(0, when.mode === 'dep' || round > 0 ? 'dep' : 'now', edge);
      if (more.length === 0) break;
      firsts.push(...more);
      edge = Math.max(...more.map((piece) => piece.dep)) + 60000;
    }
  }
  const seen = new Set();
  firsts = firsts.filter((piece) => {
    const id = `${rideOf(piece).tripId || rideOf(piece).line}@${rideOf(piece).depPlanned}`;
    return !seen.has(id) && seen.add(id);
  });

  // 2. From each first ride, the first onward ride at every change. Two rides arriving in the same
  //    minute share one question to the planner.
  const asked = new Map();
  const onward = (index, after) => {
    const id = `${index}@${clockMinutes(after)}`;
    if (!asked.has(id)) asked.set(id, ask(index, 'dep', after));
    return asked.get(id).then((list) => list.filter((piece) => rideOf(piece).dep >= after).sort((a, b) => rideOf(a).dep - rideOf(b).dep));
  };
  const trips = [];
  for (const first of firsts) {
    const pieces = [first];
    const alternatives = [];
    for (let index = 1; index < count; index += 1) {
      const list = await onward(index, rideOf(pieces[index - 1]).arr);
      if (list.length === 0) break;
      alternatives.push(list);
      pieces.push(list[0]);
    }
    if (pieces.length === count) trips.push(joinTrips(pieces, pattern, alternatives, deadline));
  }
  return trips;
}

/**
 * The same trip with another onward ride at one change. The changes after it are worked out again.
 * @param change  which change, counted from 0
 * @param piece   the onward trip to take there (one of the alternatives, or any later direct ride)
 * @param onward(index, after)  resolves to the direct rides of part `index` leaving at or after `after`
 */
export async function takeOnward(trip, change, piece, onward) {
  const { pattern, deadline } = trip.tight;
  const pieces = [...trip.tight.pieces.slice(0, change + 1), piece];
  const alternatives = trip.tight.alternatives.slice(0, change + 1);
  for (let index = change + 2; index < pattern.parts.length; index += 1) {
    const list = (await onward(index, rideOf(pieces[index - 1]).arr)).filter((one) => rideOf(one).dep >= rideOf(pieces[index - 1]).arr).sort((a, b) => rideOf(a).dep - rideOf(b).dep);
    if (list.length === 0) return null;
    alternatives.push(list);
    pieces.push(list[0]);
  }
  return joinTrips(pieces, pattern, alternatives, deadline);
}

/**
 * One change seen by itself, across every trip of the same pattern: who arrives and who leaves, in time order.
 * @returns [{ kind: 'arrive', at, ride, trip } | { kind: 'leave', at, ride, piece, wait, from }]
 *   For a departure, `from` is the latest arrival before it (the trip it would be joined to) and `wait`
 *   the minutes between. Departures before the first arrival are left out.
 */
export function changeBoard(trips, change) {
  const arrivals = new Map();
  const departures = new Map();
  for (const trip of trips) {
    const ride = rideOf(trip.tight.pieces[change]);
    const id = `${ride.tripId || ride.line}@${ride.depPlanned}`;
    if (!arrivals.has(id)) arrivals.set(id, { kind: 'arrive', at: ride.arr, ride, trip });
    for (const piece of trip.tight.alternatives[change] || []) {
      const onward = rideOf(piece);
      const key = `${onward.tripId || onward.line}@${onward.depPlanned}`;
      if (!departures.has(key)) departures.set(key, { kind: 'leave', at: onward.dep, ride: onward, piece });
    }
  }
  // At the same moment the arrival comes first: you can step off one and onto the other.
  const rows = [...arrivals.values(), ...departures.values()].sort((a, b) => a.at - b.at || (a.kind === 'arrive' ? -1 : 1));
  const board = [];
  let latest = null;
  for (const row of rows) {
    if (row.kind === 'arrive') {
      latest = row;
      board.push(row);
    } else if (latest) {
      board.push({ ...row, from: latest.trip, wait: waitMinutes(latest.at, row.at) });
    }
  }
  return board;
}
