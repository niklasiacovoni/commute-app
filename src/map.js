// The Google map. Everything Google-specific lives in this file, so the map can be swapped later.
//
// Cost: one "map load" is counted each time a map is created, i.e. once per opening of the app.
// Moving and zooming the map costs nothing. No other Google service is used.

import { settings } from './store.js';
import { turnTowards } from './heading.js';
import { bearingBetween, headingAlong, shapeSvg, vehicleShape } from './shapes.js';

/** A Maps Demo Key allows 100 map loads a day; at the limit the map pauses until the next day. */
export const MAP_LOADS_A_DAY = 100;

const KEY_NAME = 'googleKey';
const LOADS_NAME = 'mapLoads';

export const getKey = () => (settings.get(KEY_NAME, '') || '').trim();
export const setKey = (key) => (key ? settings.set(KEY_NAME, key.trim()) : settings.remove(KEY_NAME));

// Google's day turns over at midnight Pacific time.
function googleDay() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());
}

export function mapLoadsToday() {
  const saved = settings.get(LOADS_NAME, null);
  return saved && saved.day === googleDay() ? saved.count : 0;
}

function countMapLoad() {
  settings.set(LOADS_NAME, { day: googleDay(), count: mapLoadsToday() + 1 });
}

// The vehicle's glide between two positions (see setVehicle).
const GLIDE_USUAL = 10000; // ms, when the vehicle's own times are not known: about how often positions come
const GLIDE_SHORTEST = 1000;
const GLIDE_LONGEST = 15000;
const GLIDE_FURTHEST = 1500; // metres: further than this is jumped
/** How close the map comes when it follows the vehicle: street level. */
export const FOLLOW_ZOOM = 16;
/** Following a metro train the map stays further out, so the stations round it show: about 1.7 km across. */
export const FOLLOW_METRO_ZOOM = 14;
/** Station names show from this zoom in. */
const STATION_NAMES_FROM = 13;

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

// Metres between two points: flat-earth, plenty for a few hundred metres.
function glideDistance(a, b) {
  const dy = (b.lat - a.lat) * 111320;
  const dx = (b.lon - a.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(dx, dy);
}

let loading = null;
const authFailed = new Set();

/** Called if Google refuses the key (wrong key, not allowed on this address, or the day's limit is used up). */
export function onAuthFailure(callback) {
  authFailed.add(callback);
}

function loadGoogle(key) {
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      window.gm_authFailure = () => authFailed.forEach((callback) => callback());
      window.__pendlaMapsReady = () => resolve(window.google.maps);
      const script = document.createElement('script');
      const query = new URLSearchParams({
        key,
        v: 'weekly',
        loading: 'async',
        language: 'sv',
        region: 'SE',
        callback: '__pendlaMapsReady',
      });
      script.src = `https://maps.googleapis.com/maps/api/js?${query}`;
      script.async = true;
      script.onerror = () => reject(new Error('Kartan kunde inte laddas'));
      document.head.appendChild(script);
    });
  }
  return loading;
}

export function markerClass(maps) {
  // A plain HTML element pinned to a point on the map. Needs no Map ID and no marker library.
  return class HtmlMarker extends maps.OverlayView {
    constructor(lat, lon, element) {
      super();
      this.position = new maps.LatLng(lat, lon);
      this.element = element;
      element.style.position = 'absolute';
    }
    onAdd() {
      this.getPanes().overlayMouseTarget.appendChild(this.element);
    }
    draw() {
      const projection = this.getProjection();
      if (!projection) return;
      const point = projection.fromLatLngToDivPixel(this.position);
      if (!point) return;
      this.element.style.left = `${point.x}px`;
      this.element.style.top = `${point.y}px`;
    }
    onRemove() {
      this.element.remove();
    }
    moveTo(lat, lon) {
      this.position = new maps.LatLng(lat, lon);
      this.draw();
    }
  };
}

/**
 * Creates the map in `element`. Rejects if the script cannot be loaded.
 * Returns { setUser, setHeading, drawTrip, setVehicle, followVehicle, setLine, setStops, setRoute, show, panTo, onUserDrag }.
 */
export async function createMap(element, { lat, lon, zoom = 15 }) {
  const key = getKey();
  if (!key) throw new Error('Ingen nyckel');

  const maps = await loadGoogle(key);
  const { Map, Polyline } = await maps.importLibrary('maps');
  await maps.importLibrary('core');
  const HtmlMarker = markerClass(maps);

  const map = new Map(element, {
    center: { lat, lng: lon },
    zoom,
    disableDefaultUI: true,
    gestureHandling: 'greedy',
    clickableIcons: false,
    keyboardShortcuts: false,
  });
  countMapLoad();

  let userMarker = null;
  let beam = null;
  let heading = null; // the latest compass reading, kept so a dot created later gets it at once
  let beamTurn = 0;
  let stopMarkers = [];
  let routeLine = null;
  let tripLines = [];
  let tripDots = [];
  let vehicleMarker = null;
  let glide = null; // the vehicle on its way between two positions: { from, to, start, duration }
  let glideFrame = 0;
  let following = false; // the map keeps the vehicle in its middle
  let lineTrack = null; // the whole line of the metro train you follow, and its stations
  let stationMarkers = [];
  // `Map` is Google's map in here, so the plain kind is asked for by its full name.
  const dragListeners = new Set();
  map.addListener('dragstart', () => dragListeners.forEach((callback) => callback()));
  // The vehicle's shape is a symbol far out and its real size close in: drawn again when the zoom changes.
  map.addListener('zoom_changed', () => {
    if (vehicleMarker) drawShape();
    showStationNames();
  });
  // Station names only when the map is close enough for them to fit.
  const showStationNames = () => element.classList.toggle('station-names', map.getZoom() >= STATION_NAMES_FROM);

  // The vehicle's shape, at the map's zoom, turned the way it goes. Its number stays upright beside it.
  function drawShape() {
    const look = vehicleMarker.look;
    const here = vehicleMarker.position;
    const zoom = map.getZoom();
    const key = `${look.mode}|${look.colour}|${zoom}`;
    const body = vehicleMarker.element.firstChild;
    if (body.dataset.key !== key) {
      const shape = vehicleShape(look.mode, zoom, here.lat());
      body.innerHTML = shapeSvg(shape, look.colour);
      body.dataset.key = key;
      body.dataset.real = String(shape.real);
      const svg = body.firstChild;
      body.style.left = `${-svg.getAttribute('width') / 2}px`;
      body.style.top = `${-svg.getAttribute('height') / 2}px`;
    }
    body.style.transform = `rotate(${Math.round((vehicleMarker.heading - 90) * 10) / 10}deg)`;
  }

  // Which way the vehicle faces at a point: along its path when it is on it, else the way the feed says it
  // goes, else the way it moved; failing all, as it was.
  function turn(lat, lon, movedFrom) {
    const look = vehicleMarker.look;
    const point = { lat, lon };
    const heading = headingAlong(look.path, point)
      ?? (typeof look.bearing === 'number' ? look.bearing : null)
      ?? (movedFrom ? bearingBetween(movedFrom, point) : null);
    if (heading !== null) vehicleMarker.heading = heading;
    drawShape();
  }

  return {
    setUser(userLat, userLon) {
      if (userMarker) {
        userMarker.moveTo(userLat, userLon);
        return;
      }
      const dot = document.createElement('div');
      dot.className = 'me';
      dot.setAttribute('aria-label', 'Din plats');
      beam = document.createElement('span');
      beam.className = 'me-beam';
      beam.hidden = true;
      dot.appendChild(beam);
      userMarker = new HtmlMarker(userLat, userLon, dot);
      userMarker.setMap(map);
      if (heading !== null) this.setHeading(heading);
    },

    /** Turns the beam on the dot to where the phone points: degrees clockwise from north, or null for none. */
    setHeading(degrees) {
      heading = degrees;
      if (!beam) return;
      if (degrees === null) {
        beam.hidden = true;
        return;
      }
      beamTurn = turnTowards(beamTurn, degrees);
      beam.style.transform = `rotate(${beamTurn.toFixed(1)}deg)`;
      beam.hidden = false;
    },

    /** stops: [{ id, lat, lon, letter, name }]. onPick(id) when one is tapped. */
    setStops(stops, selectedId, onPick) {
      stopMarkers.forEach((marker) => marker.setMap(null));
      stopMarkers = stops.map((stop) => {
        const pin = document.createElement('button');
        pin.type = 'button';
        pin.className = stop.id === selectedId ? 'pin on' : 'pin';
        pin.textContent = stop.letter;
        pin.setAttribute('aria-label', stop.name);
        pin.addEventListener('click', () => onPick(stop.id));
        const marker = new HtmlMarker(stop.lat, stop.lon, pin);
        marker.setMap(map);
        return marker;
      });
    },

    /**
     * Draws a whole trip and removes the one drawn before.
     * lines: [{ path: [{ lat, lon }], colour, walk }]   a walk is dotted, a ride is a solid line
     * dots:  [{ lat, lon, kind: 'end' | 'change' | 'stop', colour, label }]
     */
    drawTrip(lines, dots) {
      tripLines.forEach((line) => line.setMap(null));
      tripDots.forEach((dot) => dot.setMap(null));
      tripLines = lines
        .filter((line) => line.path && line.path.length > 1)
        .map((line) => {
          const path = line.path.map((step) => ({ lat: step.lat, lng: step.lon }));
          if (!line.walk) {
            return new Polyline({ map, path, strokeColor: line.colour, strokeOpacity: 1, strokeWeight: 5, clickable: false, zIndex: 2 });
          }
          return new Polyline({
            map,
            path,
            strokeOpacity: 0,
            clickable: false,
            icons: [{
              icon: { path: maps.SymbolPath.CIRCLE, fillColor: line.colour, fillOpacity: 1, strokeOpacity: 0, scale: 3 },
              offset: '0',
              repeat: '11px',
            }],
          });
        });
      tripDots = dots
        .filter((dot) => typeof dot.lat === 'number' && typeof dot.lon === 'number')
        .map((dot) => {
          const node = document.createElement('div');
          node.className = `dot ${dot.kind}`;
          if (dot.colour) node.style.borderColor = dot.colour;
          if (dot.label) node.setAttribute('aria-label', dot.label);
          const marker = new HtmlMarker(dot.lat, dot.lon, node);
          marker.setMap(map);
          return marker;
        });
    },

    /**
     * Shows where a vehicle is, moves it, or removes it with null.
     * vehicle: { lat, lon, time, mode, colour, line, label, path (the ride's line, [{ lat, lon }]), bearing }
     * It is drawn as its own shape (see shapes.js), turned the way it goes, with its number beside it.
     * A new position is not jumped to: the vehicle glides there at an even pace, taking about as long as
     * the vehicle itself took between its last two positions, so it is still moving when the next one comes.
     */
    setVehicle(vehicle) {
      if (!vehicle) {
        cancelAnimationFrame(glideFrame);
        glide = null;
        if (vehicleMarker) vehicleMarker.setMap(null);
        vehicleMarker = null;
        return;
      }
      let fresh = false;
      if (!vehicleMarker) {
        const node = document.createElement('div');
        node.className = 'vehicle';
        node.setAttribute('role', 'img');
        const body = document.createElement('span');
        body.className = 'vehicle-body';
        const tag = document.createElement('span');
        tag.className = 'vehicle-tag';
        node.append(body, tag);
        vehicleMarker = new HtmlMarker(vehicle.lat, vehicle.lon, node);
        vehicleMarker.setMap(map);
        vehicleMarker.time = vehicle.time || 0;
        vehicleMarker.target = { lat: vehicle.lat, lon: vehicle.lon };
        vehicleMarker.heading = 90;
        fresh = true;
      }
      const node = vehicleMarker.element;
      vehicleMarker.look = { mode: vehicle.mode, colour: vehicle.colour, path: vehicle.path, bearing: vehicle.bearing };
      const tag = node.lastChild;
      if (tag.textContent !== vehicle.line) tag.textContent = vehicle.line;
      tag.style.background = vehicle.colour;
      node.setAttribute('aria-label', vehicle.label);
      if (fresh) turn(vehicle.lat, vehicle.lon, null);
      const target = vehicleMarker.target;
      if (target.lat === vehicle.lat && target.lon === vehicle.lon) {
        if (following && !glide) map.setCenter({ lat: target.lat, lng: target.lon });
        if (!glide) drawShape();
        return;
      }
      const here = vehicleMarker.position;
      const from = { lat: here.lat(), lon: here.lng() };
      const took = vehicle.time && vehicleMarker.time ? vehicle.time - vehicleMarker.time : 0;
      vehicleMarker.time = vehicle.time || 0;
      vehicleMarker.target = { lat: vehicle.lat, lon: vehicle.lon };
      // A long way off (another trip, a gap in the feed) or motion turned down on the phone: straight there.
      if (glideDistance(from, vehicleMarker.target) > GLIDE_FURTHEST || reducedMotion()) {
        cancelAnimationFrame(glideFrame);
        glide = null;
        vehicleMarker.moveTo(vehicle.lat, vehicle.lon);
        turn(vehicle.lat, vehicle.lon, from);
        if (following) map.setCenter({ lat: vehicle.lat, lng: vehicle.lon });
        return;
      }
      const duration = Math.min(GLIDE_LONGEST, Math.max(GLIDE_SHORTEST, took || GLIDE_USUAL));
      glide = { from, to: vehicleMarker.target, start: performance.now(), duration };
      cancelAnimationFrame(glideFrame);
      const step = (now) => {
        if (!glide || !vehicleMarker) return;
        const share = Math.min(1, (now - glide.start) / glide.duration);
        const lat = glide.from.lat + (glide.to.lat - glide.from.lat) * share;
        const lon = glide.from.lon + (glide.to.lon - glide.from.lon) * share;
        vehicleMarker.moveTo(lat, lon);
        turn(lat, lon, glide.from);
        if (following) map.setCenter({ lat, lng: lon });
        if (share < 1) glideFrame = requestAnimationFrame(step);
        else glide = null;
      };
      glideFrame = requestAnimationFrame(step);
    },

    /** Keeps the vehicle in the middle of the map at `zoom`, or stops doing so. */
    followVehicle(on, zoom = FOLLOW_ZOOM) {
      following = on;
      if (!on || !vehicleMarker) return;
      const here = vehicleMarker.position;
      map.setCenter(here);
      if (map.getZoom() !== zoom) map.setZoom(zoom);
    },

    /**
     * Draws a whole metro line under the trip, with every station and its name, or removes it with null.
     * branch: { path, stations: [{ name, lat, lon }] } (see metro-net.js).
     */
    setLine(branch, colour) {
      if (lineTrack) lineTrack.setMap(null);
      lineTrack = null;
      stationMarkers.forEach((marker) => marker.setMap(null));
      stationMarkers = [];
      if (!branch) return;
      lineTrack = new Polyline({
        map,
        path: branch.path.map((step) => ({ lat: step.lat, lng: step.lon })),
        strokeColor: colour,
        strokeOpacity: 1,
        strokeWeight: 6,
        clickable: false,
        zIndex: 1,
      });
      stationMarkers = branch.stations.map((station) => {
        const node = document.createElement('div');
        node.className = 'station';
        const dot = document.createElement('span');
        dot.className = 'station-dot';
        const name = document.createElement('span');
        name.className = 'station-name';
        name.textContent = station.name;
        node.append(dot, name);
        const marker = new HtmlMarker(station.lat, station.lon, node);
        marker.setMap(map);
        return marker;
      });
      showStationNames();
    },

    /** Draws a route as a line, or removes it with null. path: [{ lat, lon }]. */
    setRoute(path, colour) {
      if (routeLine) routeLine.setMap(null);
      routeLine = null;
      if (!path || path.length < 2) return;
      routeLine = new Polyline({
        map,
        path: path.map((step) => ({ lat: step.lat, lng: step.lon })),
        strokeColor: colour,
        strokeOpacity: 1,
        strokeWeight: 5,
        clickable: false,
      });
    },

    /** Fits the given points in view, never closer than street level. */
    show(points) {
      if (points.length === 0) return;
      if (points.length === 1) {
        map.panTo({ lat: points[0].lat, lng: points[0].lon });
        return;
      }
      const bounds = new maps.LatLngBounds();
      points.forEach((point) => bounds.extend({ lat: point.lat, lng: point.lon }));
      map.fitBounds(bounds, { top: 36, right: 44, bottom: 40, left: 44 });
      maps.event.addListenerOnce(map, 'idle', () => {
        if (map.getZoom() > 17) map.setZoom(17);
      });
    },

    panTo(panLat, panLon) {
      map.panTo({ lat: panLat, lng: panLon });
    },

    onUserDrag(callback) {
      dragListeners.add(callback);
    },
  };
}
