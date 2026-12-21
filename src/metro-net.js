// The metro line you ride, for the map while you follow its train: the whole line and every station on it.
// No browser APIs, so it runs in tests too.
//
// SL has no API for a line's shape, but its journey planner gives a ride's track and stations. So a line is
// asked for end to end, without changes: one question (tried 2026-12-21 for all seven, 10 to 19).
// See sl.metroLine for the asking and the keeping.

/** Each branch, end to end. Lines 10 and 11, 13 and 14, 17 to 19 share their middle parts. */
export const BRANCHES = [
  { line: '10', from: 'Kungsträdgården', to: 'Hjulsta' },
  { line: '11', from: 'Kungsträdgården', to: 'Akalla' },
  { line: '13', from: 'Norsborg', to: 'Ropsten' },
  { line: '14', from: 'Fruängen', to: 'Mörby centrum' },
  { line: '17', from: 'Åkeshov', to: 'Skarpnäck' },
  { line: '18', from: 'Alvik', to: 'Farsta strand' },
  { line: '19', from: 'Hässelby strand', to: 'Hagsätra' },
];

/** The track is kept to within this many metres of SL's: enough for the map, a fraction of the points. */
export const TRACK_TOLERANCE = 6;

const metres = (a, b, cos) => Math.hypot((b.lon - a.lon) * cos * 111320, (b.lat - a.lat) * 111320);

/** Fewer points on a line, none of the dropped ones further than `tolerance` metres from it (Douglas–Peucker). */
export function simplify(path, tolerance = TRACK_TOLERANCE) {
  if (path.length < 3) return path.slice();
  const cos = Math.cos((path[0].lat * Math.PI) / 180);
  const keep = new Uint8Array(path.length);
  keep[0] = 1;
  keep[path.length - 1] = 1;
  const stack = [[0, path.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop();
    const a = path[first];
    const b = path[last];
    const span = metres(a, b, cos);
    let furthest = -1;
    let far = 0;
    for (let i = first + 1; i < last; i += 1) {
      const p = path[i];
      let away;
      if (span === 0) away = metres(a, p, cos);
      else {
        // Distance from p to the line a–b, in metres on a flat piece of the earth.
        const ax = (p.lon - a.lon) * cos * 111320;
        const ay = (p.lat - a.lat) * 111320;
        const bx = (b.lon - a.lon) * cos * 111320;
        const by = (b.lat - a.lat) * 111320;
        away = Math.abs(ax * by - ay * bx) / span;
      }
      if (away > far) { far = away; furthest = i; }
    }
    if (furthest !== -1 && far > tolerance) {
      keep[furthest] = 1;
      stack.push([first, furthest], [furthest, last]);
    }
  }
  return path.filter((_, i) => keep[i]);
}

const coord = (value) => (Array.isArray(value) && value.length >= 2 && Number.isFinite(+value[0]) && Number.isFinite(+value[1]) ? { lat: +value[0], lon: +value[1] } : null);

/**
 * One branch from the planner's answer for it: { line, path, stations: [{ id, name, lat, lon }] }, or null
 * when the answer holds no metro ride of that line without a change.
 */
export function branchFromSl(answer, line) {
  for (const journey of (answer && answer.journeys) || []) {
    const rides = (journey.legs || []).filter((leg) => leg.transportation);
    if (rides.length !== 1) continue;
    const leg = rides[0];
    const product = leg.transportation.product || {};
    const number = String(leg.transportation.disassembledName || '');
    if (number !== line || !(product.class === 2 || /tunnelbana/i.test(product.name || ''))) continue;
    const path = (leg.coords || []).map(coord).filter(Boolean);
    const stations = (leg.stopSequence || []).map((stop) => {
      const at = coord(stop.coord);
      const parent = stop.parent || {};
      return at && { id: parent.id || stop.id || '', name: parent.disassembledName || stop.disassembledName || stop.name || '', ...at };
    }).filter(Boolean);
    if (path.length < 2 || stations.length < 2) continue;
    return { line, path: simplify(path), stations };
  }
  return null;
}

/** The branch to ask for a line, or null when it is not a metro line. */
export const branchOf = (line) => BRANCHES.find((branch) => branch.line === String(line)) || null;
