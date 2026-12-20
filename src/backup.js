// The file that carries your saved commutes (and, if you ask for it, your keys) to another phone.
// No browser APIs, so it runs in tests. Everything read from a file is checked and trimmed before it is used:
// the file may have been edited by hand, or not be ours at all.

export const BACKUP_KIND = 'pendla-backup';
export const BACKUP_VERSION = 1;

const MAX_SAVED = 50;
const MAX_LATEST = 30;
const KINDS = ['here', 'stop', 'address', 'place'];
const MODES = ['metro', 'train', 'tram', 'bus', 'ship', 'ferry'];

const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
const number = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** A place as the app keeps it, or null when it is not one. */
function cleanPlace(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const kind = KINDS.includes(raw.kind) ? raw.kind : null;
  const name = text(raw.name, 120);
  const key = text(raw.key, 120);
  if (!kind || !name || !key) return null;
  if (kind === 'here') return { key: 'here', kind: 'here', name: 'Min plats', town: '', modes: [] };
  const lat = number(raw.lat);
  const lon = number(raw.lon);
  if (lat === null || lon === null) return null;
  return {
    key,
    kind,
    name,
    town: text(raw.town, 120),
    lat,
    lon,
    modes: Array.isArray(raw.modes) ? raw.modes.filter((mode) => MODES.includes(mode)) : [],
    ref: typeof raw.ref === 'string' ? raw.ref.slice(0, 40) : null,
  };
}

function cleanSaved(raw, index) {
  if (!raw || typeof raw !== 'object') return null;
  const from = cleanPlace(raw.from);
  const to = cleanPlace(raw.to);
  if (!from || !to) return null;
  const saved = { id: text(raw.id, 40) || `file-${index}`, name: text(raw.name, 40).trim() || `${from.name} → ${to.name}`, from, to };
  // More starts than one, and whether it is shown as a board of departures on the start screen.
  const more = (Array.isArray(raw.more) ? raw.more : []).map(cleanPlace).filter(Boolean).slice(0, 5);
  if (more.length) saved.more = more;
  if (raw.board === true) saved.board = true;
  return saved;
}

/** What goes in the file. The keys are left out unless `withKeys` is true. */
export function makeBackup({ saved, latest, googleKey, trafiklabKey, withKeys, madeAt, appVersion }) {
  const file = { kind: BACKUP_KIND, version: BACKUP_VERSION, made: new Date(madeAt).toISOString(), app: appVersion, savedTrips: saved, latestPlaces: latest };
  if (withKeys) file.keys = { google: googleKey || '', trafiklab: trafiklabKey || '' };
  return file;
}

/**
 * Reads a file's text.
 * @returns { ok: true, saved, latest, keys: { google, trafiklab } } with only what could be understood, or
 *          { ok: false, problem: 'notjson' | 'notpendla' | 'newer' }
 */
export function readBackup(fileText) {
  let file;
  try {
    file = JSON.parse(fileText);
  } catch {
    return { ok: false, problem: 'notjson' };
  }
  if (!file || typeof file !== 'object' || file.kind !== BACKUP_KIND) return { ok: false, problem: 'notpendla' };
  if (typeof file.version !== 'number' || file.version > BACKUP_VERSION) return { ok: false, problem: 'newer' };

  const saved = (Array.isArray(file.savedTrips) ? file.savedTrips : []).map(cleanSaved).filter(Boolean).slice(0, MAX_SAVED);
  const seen = new Set();
  const latest = (Array.isArray(file.latestPlaces) ? file.latestPlaces : [])
    .map(cleanPlace)
    .filter((place) => place && place.kind !== 'here' && !seen.has(place.key) && seen.add(place.key))
    .slice(0, MAX_LATEST);
  const keys = file.keys && typeof file.keys === 'object' ? file.keys : {};
  return { ok: true, saved, latest, keys: { google: text(keys.google, 200).trim(), trafiklab: text(keys.trafiklab, 200).trim() } };
}

/** "3 sparade resor, 5 senaste platser och 2 nycklar" */
export function describeBackup(backup) {
  const keys = [backup.keys.google, backup.keys.trafiklab].filter(Boolean).length;
  const parts = [
    `${backup.saved.length} ${backup.saved.length === 1 ? 'sparad resa' : 'sparade resor'}`,
    `${backup.latest.length} ${backup.latest.length === 1 ? 'senaste plats' : 'senaste platser'}`,
    keys === 0 ? 'inga nycklar' : keys === 1 ? '1 nyckel' : '2 nycklar',
  ];
  return `${parts[0]}, ${parts[1]} och ${parts[2]}`;
}
