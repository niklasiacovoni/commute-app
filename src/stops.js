// The app's own idea of a stop, and finding the ones nearest a point.
// No browser APIs and nothing SL-specific here: providers turn their data into these stops.
//
// A stop: { id: 'sl:9117', name: 'Odenplan', lat, lon, modes: ['metro', 'train', 'bus'] }

import { distance } from './geo.js';

/** Kinds of traffic, in the order they are shown. */
export const MODES = ['metro', 'train', 'tram', 'bus', 'ship', 'ferry'];

export const MODE_NAMES = {
  metro: 'Tunnelbana',
  train: 'Pendeltåg',
  tram: 'Spårväg',
  bus: 'Buss',
  ship: 'Båt',
  ferry: 'Färja',
};

export function sortModes(modes) {
  return MODES.filter((mode) => modes.includes(mode));
}

/** "Tunnelbana, pendeltåg, buss" */
export function describeModes(modes) {
  const names = sortModes(modes).map((mode) => MODE_NAMES[mode]);
  return names.map((name, index) => (index === 0 ? name : name.toLowerCase())).join(', ');
}

// Stops are stored as rows [id, name, lat, lon, modeBits] to keep the saved list small.
export function packStop(stop) {
  const bits = MODES.reduce((sum, mode, index) => (stop.modes.includes(mode) ? sum | (1 << index) : sum), 0);
  return [stop.id, stop.name, stop.lat, stop.lon, bits];
}

export function unpackStop(row) {
  const [id, name, lat, lon, bits] = row;
  return { id, name, lat, lon, modes: MODES.filter((_, index) => bits & (1 << index)) };
}

/** Two stops with the same name this close together are shown as one place. */
export const SAME_PLACE_METRES = 400;

/** How far away a metro, train or tram stop may be and still take a place in the list. */
export const RAIL_REACH_METRES = 1000;

const RAIL = ['metro', 'train', 'tram'];

/**
 * The `count` stops to show for a point, nearest first, each with `metres`.
 *
 * In town the nearest stops are nearly always bus stops, so the plain nearest three would hide the metro
 * 300 m away. The list is therefore: the nearest stop, then the nearest stops that add a kind of rail
 * traffic (metro, train, tram) not yet in the list, then the next nearest to fill up.
 *
 * Same-named stops close to each other (a quay and a bus stop, say) become one entry:
 * the nearest one's position, everything that runs at either.
 */
export function nearestStops(stops, lat, lon, count = 3) {
  const ranked = stops
    .map((stop) => ({ stop, metres: distance(lat, lon, stop.lat, stop.lon) }))
    .sort((a, b) => a.metres - b.metres);

  const places = [];
  for (const { stop, metres } of ranked) {
    if (places.length >= count && metres > RAIL_REACH_METRES + SAME_PLACE_METRES) break;
    const twin = places.find(
      (found) => found.name === stop.name && distance(found.lat, found.lon, stop.lat, stop.lon) <= SAME_PLACE_METRES,
    );
    if (twin) {
      twin.modes = sortModes([...twin.modes, ...stop.modes]);
      twin.ids.push(stop.id);
      continue;
    }
    places.push({ ...stop, modes: sortModes(stop.modes), ids: [stop.id], metres });
  }

  const picked = places.slice(0, Math.min(1, count));
  const covered = new Set(picked.flatMap((place) => place.modes));
  for (const place of places.slice(1)) {
    if (picked.length >= count || place.metres > RAIL_REACH_METRES) break;
    if (place.modes.some((mode) => RAIL.includes(mode) && !covered.has(mode))) {
      picked.push(place);
      place.modes.forEach((mode) => covered.add(mode));
    }
  }
  for (const place of places) {
    if (picked.length >= count) break;
    if (!picked.includes(place)) picked.push(place);
  }
  return picked.sort((a, b) => a.metres - b.metres);
}
