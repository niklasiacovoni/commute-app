// Turns SL's own answers into the app's stops. No network and no browser APIs, so it runs in tests.

import { fromStockholm } from '../time.js';

const AREA_MODES = {
  METROSTN: 'metro',
  RAILWSTN: 'train',
  TRAMSTN: 'tram',
  BUSTERM: 'bus',
  SHIPBER: 'ship',
  FERRYBER: 'ferry',
};

/**
 * @param sites       SL Transport /sites?expand=true
 * @param stopPoints  SL Transport /stop-points (says what kind of stop each stop area is)
 *
 * SL lists a station under every stop near it: Rådmansgatan's metro is also listed under the bus stop
 * Handelshögskolan. So a stop area that several stops list counts only for the stop that carries its
 * own name, when there is one. Otherwise the bus stop would claim the metro.
 */
export function stopsFromSl(sites, stopPoints) {
  const areas = new Map();
  for (const point of stopPoints) {
    const area = point.stop_area;
    if (area && AREA_MODES[area.type]) areas.set(area.id, { mode: AREA_MODES[area.type], name: area.name });
  }

  const usable = sites.filter((site) => typeof site.lat === 'number' && typeof site.lon === 'number' && site.name);

  const listedUnder = new Map();
  for (const site of usable) {
    for (const areaId of site.stop_areas || []) {
      if (!listedUnder.has(areaId)) listedUnder.set(areaId, new Set());
      listedUnder.get(areaId).add(site.name);
    }
  }

  return usable.map((site) => {
    const modes = new Set();
    for (const areaId of site.stop_areas || []) {
      const area = areas.get(areaId);
      if (!area) continue;
      const names = listedUnder.get(areaId);
      const belongsElsewhere = names.size > 1 && names.has(area.name) && site.name !== area.name;
      if (!belongsElsewhere) modes.add(area.mode);
    }
    return {
      id: `sl:${site.id}`,
      name: site.name,
      lat: Number(site.lat.toFixed(5)),
      lon: Number(site.lon.toFixed(5)),
      modes: [...modes],
    };
  });
}

const WALK_CLASSES = [99, 100]; // SL's two kinds of footpath leg

/**
 * The walking-only way out of an SL Journey-planner answer, or null if there is none.
 * Returns { metres, seconds, path: [{ lat, lon }] }.
 */
export function walkFromSl(answer) {
  const journeys = (answer && answer.journeys) || [];
  const onFoot = journeys.find((journey) => {
    const legs = journey.legs || [];
    return legs.length > 0 && legs.every((leg) => WALK_CLASSES.includes(leg.transportation?.product?.class));
  });
  if (!onFoot) return null;

  const path = [];
  let metres = 0;
  let seconds = 0;
  for (const leg of onFoot.legs) {
    metres += Number(leg.distance) || 0;
    seconds += Number(leg.duration) || 0;
    for (const coord of leg.coords || []) {
      if (!Array.isArray(coord) || typeof coord[0] !== 'number' || typeof coord[1] !== 'number') continue;
      const last = path[path.length - 1];
      if (!last || last.lat !== coord[0] || last.lon !== coord[1]) path.push({ lat: coord[0], lon: coord[1] });
    }
  }
  if (path.length < 2 || seconds <= 0) return null;
  return { metres, seconds, path };
}

/* ---------- Places (the stop finder) ---------- */

// SL's numbers for kinds of traffic, in the stop finder and on a trip's legs.
const CLASS_MODES = { 0: 'train', 2: 'metro', 4: 'tram', 5: 'bus', 9: 'ship', 10: 'bus', 14: 'train', 19: 'bus' };
const MODE_ORDER = ['metro', 'train', 'tram', 'bus', 'ship', 'ferry'];

const KINDS = { stop: 'stop', street: 'address', singlehouse: 'address', address: 'address' };

/** Search hits from SL Journey-planner /stop-finder as the app's places (see src/places.js). */
export function placesFromSl(answer) {
  const places = [];
  for (const hit of (answer && answer.locations) || []) {
    const coord = Array.isArray(hit.coord) ? hit.coord : [];
    if (typeof coord[0] !== 'number' || typeof coord[1] !== 'number' || !hit.name) continue;
    const kind = KINDS[hit.type] || 'place';
    const town = (hit.parent && hit.parent.name) || '';
    // "Stockholm, Odenplan" -> "Odenplan"; places of interest have no short name.
    const name = hit.disassembledName || hit.name.replace(new RegExp(`^${town.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')},\\s*`), '');
    const modes = MODE_ORDER.filter((mode) => (hit.productClasses || []).some((number) => CLASS_MODES[number] === mode));
    const stop = kind === 'stop' && hit.id;
    places.push({
      key: stop ? `sl:${hit.id}` : `${kind}:${coord[0].toFixed(5)},${coord[1].toFixed(5)}`,
      kind,
      name,
      town,
      lat: coord[0],
      lon: coord[1],
      modes,
      ref: stop ? String(hit.id) : null,
      quality: Number(hit.matchQuality) || 0,
    });
  }
  return places;
}

/* ---------- A station's departure board ---------- */

/** [{ line, destination, time }] from the Transport API's departures; `time` is the expected one. */
export function boardFromSl(answer) {
  const board = [];
  for (const departure of (answer && answer.departures) || []) {
    const line = departure.line && departure.line.designation;
    const time = fromStockholm(departure.expected || departure.scheduled);
    if (line && time) board.push({ line: String(line), destination: departure.destination || '', time });
  }
  return board;
}

/* ---------- Trips ---------- */

const time = (text) => (text ? Date.parse(text) : null);
const shortName = (point) => (point && ((point.parent && point.parent.disassembledName) || point.disassembledName || point.name)) || '';
const spot = (coord) => (Array.isArray(coord) && typeof coord[0] === 'number' && typeof coord[1] === 'number' ? { lat: coord[0], lon: coord[1] } : null);

// The line a leg follows on the map, without points repeated one after the other.
function pathFromSl(coords) {
  const path = [];
  for (const coord of coords || []) {
    const point = spot(coord);
    const last = path[path.length - 1];
    if (point && (!last || last.lat !== point.lat || last.lon !== point.lon)) path.push(point);
  }
  return path;
}

// Every stop a ride calls at, the first and the last included, each with the best time known for it.
function stopsFromSequence(sequence) {
  return (sequence || [])
    .map((stop) => ({
      name: shortName(stop),
      // The stop area's id (9021…): what the live vehicle feed knows the stop by, see src/vehicles.js.
      area: (stop.parent && stop.parent.id) || '',
      ...(spot(stop.coord) || {}),
      time: time(stop.departureTimeEstimated) || time(stop.arrivalTimeEstimated) || time(stop.departureTimePlanned) || time(stop.arrivalTimePlanned),
    }))
    .filter((stop) => stop.name);
}

// What SL has to say about a leg, in words. A notice about the stop is not a disruption of the trip.
function noticesFromSl(infos) {
  const notices = [];
  for (const info of infos || []) {
    const text = ((info.infoLinks && info.infoLinks[0] && info.infoLinks[0].title) || info.title || info.subtitle || '').trim();
    if (text && !notices.some((notice) => notice.text === text)) notices.push({ text, disruption: info.type !== 'stopInfo' });
  }
  return notices;
}

function legFromSl(leg) {
  const product = (leg.transportation && leg.transportation.product) || {};
  const origin = leg.origin || {};
  const destination = leg.destination || {};
  const depPlanned = time(origin.departureTimePlanned);
  const arrPlanned = time(destination.arrivalTimePlanned);
  const base = {
    depPlanned,
    dep: time(origin.departureTimeEstimated) || depPlanned,
    arrPlanned,
    arr: time(destination.arrivalTimeEstimated) || arrPlanned,
    seconds: Number(leg.duration) || 0,
    // `area` is the stop area's id (9021…): what the planner takes to search from or to exactly this stop.
    from: { name: shortName(origin), area: (origin.parent && origin.parent.id) || '', ...(spot(origin.coord) || {}) },
    to: { name: shortName(destination), area: (destination.parent && destination.parent.id) || '', ...(spot(destination.coord) || {}) },
    path: pathFromSl(leg.coords),
  };

  if (WALK_CLASSES.includes(product.class)) {
    // The walk outdoors ends at the station's entrance; the walk inside goes on to the platform.
    return { ...base, kind: 'walk', metres: Number(leg.distance) || 0, door: product.class === 100 ? spot(destination.coord) : null };
  }

  const transport = leg.transportation || {};
  const properties = transport.properties || {};
  const originProperties = origin.properties || {};
  const status = [].concat(leg.realtimeStatus || []).map(String);
  return {
    ...base,
    kind: 'ride',
    mode: CLASS_MODES[product.class] || 'bus',
    line: transport.disassembledName || '',
    lineName: transport.number || '',
    direction: (transport.destination && transport.destination.name) || '',
    // On a platform the short name is the track or the stand ("2", "D").
    platform: origin.type === 'platform' ? originProperties.platformName || origin.disassembledName || '' : '',
    live: leg.isRealtimeControlled === true,
    cancelled: status.some((word) => word.toUpperCase().includes('CANCEL')),
    shortTrain: properties.shortTrain === true,
    // How full SL expects it to be when you board: 'MANY_SEATS', 'FEW_SEATS', 'STANDING_ONLY'… or ''.
    crowding: originProperties.occupancy || '',
    tripId: properties.RealtimeTripId || properties.AVMSTripID || '',
    // A notice about the stop ("buses leave from the new terminal") is not a disruption of this trip.
    disrupted: (leg.infos || []).some((info) => info.type !== 'stopInfo'),
    notices: noticesFromSl(leg.infos),
    stops: stopsFromSequence(leg.stopSequence),
  };
}

/**
 * Trips from SL Journey-planner /trips as the app's trips, earliest departure first.
 *
 * A trip: { id, dep, depPlanned, arr, arrPlanned, minutes, changes, legs, walkOnly, warning, cancelled }
 * Times are milliseconds; `dep` and `arr` are the live ones, the planned ones differ when it runs late.
 * Walking legs that follow each other (to the station, then down to the platform) are one walk.
 */
export function tripsFromSl(answer) {
  const trips = [];
  for (const journey of (answer && answer.journeys) || []) {
    const legs = [];
    for (const raw of journey.legs || []) {
      const leg = legFromSl(raw);
      const last = legs[legs.length - 1];
      if (leg.kind === 'walk' && last && last.kind === 'walk') {
        last.seconds += leg.seconds;
        last.metres += leg.metres;
        last.arr = leg.arr;
        last.arrPlanned = leg.arrPlanned;
        last.to = leg.to;
        last.door = last.door || leg.door;
        last.path = [...last.path, ...leg.path];
      } else {
        legs.push(leg);
      }
    }
    // A walk of a few seconds is SL saying "you are already there".
    const kept = legs.filter((leg) => leg.kind !== 'walk' || leg.seconds >= 30);
    if (kept.length === 0 || kept[0].dep === null || kept[kept.length - 1].arr === null) continue;

    const rides = kept.filter((leg) => leg.kind === 'ride');
    const first = kept[0];
    const last = kept[kept.length - 1];
    // A walk has no timetable of its own: it is as late as the ride it leads to or comes from.
    const startDelay = rides.length ? rides[0].dep - rides[0].depPlanned : 0;
    const endDelay = rides.length ? rides[rides.length - 1].arr - rides[rides.length - 1].arrPlanned : 0;
    const dep = first.dep;
    const arr = last.arr;
    trips.push({
      // The planned time keeps the id the same when the trip runs late, so an open trip can be found again.
      id: `${rides.map((leg) => leg.tripId || leg.line).join('+') || 'walk'}@${rides.length ? rides[0].depPlanned : dep}`,
      dep,
      depPlanned: first.kind === 'walk' ? dep - startDelay : first.depPlanned,
      arr,
      arrPlanned: last.kind === 'walk' ? arr - endDelay : last.arrPlanned,
      minutes: Math.max(1, Math.round((arr - dep) / 60000)),
      changes: Math.max(0, rides.length - 1),
      legs: kept,
      walkOnly: rides.length === 0,
      // The SL app puts its warning sign on a ride for anything SL says about it, notices about the stop too.
      warning: rides.some((leg) => leg.notices.length > 0 || leg.cancelled),
      cancelled: rides.some((leg) => leg.cancelled),
    });
  }
  return trips.sort((a, b) => a.dep - b.dep);
}
