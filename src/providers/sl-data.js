// Turns SL's own answers into the app's stops. No network and no browser APIs, so it runs in tests.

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
