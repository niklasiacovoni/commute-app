// Places a trip can start or end at, as the app sees them. Nothing SL-specific and no browser APIs.
//
// A place: { key, kind: 'here' | 'stop' | 'address' | 'place', name, town, lat, lon, modes, ref }
//   key   tells places apart (for the list of latest searches)
//   ref   what the provider needs to find it again (a stop id); places without one are found by position
// "Min plats" is { kind: 'here' }: its position is read when a trip is searched.

import { distance } from './geo.js';

export const HERE = Object.freeze({ key: 'here', kind: 'here', name: 'Min plats', town: '', modes: [] });

export const isHere = (place) => Boolean(place) && place.kind === 'here';

export const samePlace = (a, b) => Boolean(a) && Boolean(b) && a.key === b.key;

/**
 * Search hits in the order to show them: the best matches first, and among equally good matches the
 * nearest. SL lists "Sveavägen 44" in Danderyd before the one in Stockholm; this puts the near one on top.
 * `near` is { lat, lon } or null. Each hit gets `metres` when a position is known.
 */
export function rankPlaces(places, near) {
  const withDistance = places.map((place) => ({
    ...place,
    metres: near && typeof place.lat === 'number' ? distance(near.lat, near.lon, place.lat, place.lon) : null,
  }));
  // Matches within 25 points of each other count as equally good.
  const band = (place) => Math.round((place.quality || 0) / 25);
  return withDistance.sort((a, b) => {
    if (band(a) !== band(b)) return band(b) - band(a);
    if (a.metres !== null && b.metres !== null && a.metres !== b.metres) return a.metres - b.metres;
    return (b.quality || 0) - (a.quality || 0);
  });
}

/** The latest searches with `place` put first: no doubles, never "Min plats", at most `max`. */
export function rememberPlace(latest, place, max = 8) {
  if (!place || isHere(place)) return latest;
  const { metres, quality, ...kept } = place;
  return [kept, ...latest.filter((other) => other.key !== place.key)].slice(0, max);
}
