// The Google map. Everything Google-specific lives in this file, so the map can be swapped later.
//
// Cost: one "map load" is counted each time a map is created, i.e. once per opening of the app.
// Moving and zooming the map costs nothing. No other Google service is used.

import { settings } from './store.js';
import { turnTowards } from './heading.js';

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
 * Returns { setUser, setHeading, drawTrip, setVehicle, setTrains, setStops, setRoute, show, panTo, onUserDrag }.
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
  // `Map` is Google's map in here, so the plain kind is asked for by its full name.
  const trainMarkers = new globalThis.Map(); // train id -> marker
  const dragListeners = new Set();
  map.addListener('dragstart', () => dragListeners.forEach((callback) => callback()));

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
            return new Polyline({ map, path, strokeColor: line.colour, strokeOpacity: 1, strokeWeight: 5, clickable: false });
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
     * vehicle: { lat, lon, colour, icon (SVG markup of the app's own), line, label }
     */
    setVehicle(vehicle) {
      if (!vehicle) {
        if (vehicleMarker) vehicleMarker.setMap(null);
        vehicleMarker = null;
        return;
      }
      if (!vehicleMarker) {
        const node = document.createElement('div');
        node.className = 'vehicle';
        vehicleMarker = new HtmlMarker(vehicle.lat, vehicle.lon, node);
        vehicleMarker.setMap(map);
      }
      const node = vehicleMarker.element;
      const holder = document.createElement('span');
      holder.innerHTML = vehicle.icon;
      const line = document.createElement('span');
      line.textContent = vehicle.line;
      node.replaceChildren(...holder.childNodes, line);
      node.style.background = vehicle.colour;
      node.setAttribute('aria-label', vehicle.label);
      vehicleMarker.moveTo(vehicle.lat, vehicle.lon);
    },

    /**
     * The other trains: a small badge each. trains: [{ id, lat, lon, text, colour, label }].
     * A train already on the map is moved, a new one is added, one no longer in the list is taken away.
     */
    setTrains(trains) {
      const seen = new Set();
      for (const train of trains) {
        seen.add(train.id);
        let marker = trainMarkers.get(train.id);
        if (!marker) {
          const node = document.createElement('div');
          node.className = 'train';
          marker = new HtmlMarker(train.lat, train.lon, node);
          marker.setMap(map);
          trainMarkers.set(train.id, marker);
        }
        const node = marker.element;
        if (node.textContent !== train.text) node.textContent = train.text;
        node.style.background = train.colour;
        node.setAttribute('aria-label', train.label);
        marker.moveTo(train.lat, train.lon);
      }
      for (const [id, marker] of trainMarkers) {
        if (seen.has(id)) continue;
        marker.setMap(null);
        trainMarkers.delete(id);
      }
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
