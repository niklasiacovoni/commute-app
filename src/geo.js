// Distances on the ground and how they are written out. No browser APIs here, so it runs in tests too.

const EARTH_RADIUS = 6371000;
const toRad = (degrees) => (degrees * Math.PI) / 180;

/** Metres between two points. Exact enough for city distances. */
export function distance(lat1, lon1, lat2, lon2) {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** "34 m", "220 m", "1,2 km", "14 km": Swedish decimal comma, rounder the further away. */
export function formatDistance(metres) {
  if (!Number.isFinite(metres) || metres < 0) return '';
  if (metres < 95) return `${Math.max(5, Math.round(metres / 5) * 5)} m`;
  if (metres < 995) return `${Math.round(metres / 10) * 10} m`;
  if (metres < 9950) return `${(metres / 1000).toFixed(1).replace('.', ',')} km`;
  return `${Math.round(metres / 1000)} km`;
}
