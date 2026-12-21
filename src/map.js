// The Google map. Everything Google-specific lives in this file, so the map can be swapped later.
//
// Cost: one "map load" is counted each time a map is created, i.e. once per opening of the app.
// Moving and zooming the map costs nothing. No other Google service is used.

import { settings } from './store.js';
import { turnTowards } from './heading.js';
import { bearingBetween, carSvg, metresPerPixel, vehicleShape } from './shapes.js';
import { locate, makeTrack, placeCars, pointAt } from './track.js';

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
const ON_TRACK = 80; // metres: a position nearer its line than this is on it
const NEVER_BACK = 300; // metres: a position this little behind the last one is an old one, and ignored
const TURN_TIME = 350; // ms: how quickly a vehicle off its line turns towards where it is going
const FADE_TIME = 600; // ms: the map fading away behind a metro line, and back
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
  let motion = null; // the vehicle on its way between two positions, see setVehicle
  let frame = 0;
  let lastFrame = 0;
  let following = false; // the map keeps the vehicle in its middle
  let veil = null; // the map faded away behind the whole line of the metro train you follow
  let stationMarkers = [];
  // `Map` is Google's map in here, so the plain kind is asked for by its full name.
  const dragListeners = new Set();
  map.addListener('dragstart', () => dragListeners.forEach((callback) => callback()));
  // The vehicle's shape is a symbol far out and its real size close in: drawn again when the zoom changes.
  map.addListener('zoom_changed', () => {
    if (vehicleMarker) wake();
    showStationNames();
  });
  map.addListener('bounds_changed', () => { if (veil) veil.keepUp(); });
  // Station names only when the map is close enough for them to fit.
  const showStationNames = () => element.classList.toggle('station-names', map.getZoom() >= STATION_NAMES_FROM);

  /* ---- The vehicle ----
   * The marker sits on the vehicle's middle and carries its number. Each car is drawn on its own: on its line
   * a car rests at its front and rear on the track (track.js), so a train bends through a curve; off its line
   * the vehicle is one stiff body that turns smoothly towards where it is going. The marker also keeps:
   * look { mode, colour }, track and trackSource (the path it was made from), along (metres along the
   * track; null off it), heading and aim (degrees, off the track), target and time (the last position). */

  function tick(now) {
    frame = 0;
    const v = vehicleMarker;
    if (!v) return;
    const dt = lastFrame ? Math.min(100, now - lastFrame) : 16;
    lastFrame = now;
    let moving = false;
    if (motion) {
      const share = Math.min(1, (now - motion.start) / motion.duration);
      if (motion.kind === 'track') {
        v.along = motion.from + (motion.to - motion.from) * share;
        const p = pointAt(v.track, v.along);
        v.moveTo(p.lat, p.lon);
      } else {
        v.moveTo(motion.from.lat + (motion.to.lat - motion.from.lat) * share, motion.from.lon + (motion.to.lon - motion.from.lon) * share);
      }
      if (share >= 1) {
        const then = motion.then;
        motion = null;
        if (then) then();
      } else moving = true;
    }
    if (following) map.setCenter(v.position);
    const turning = drawCars(dt);
    if (moving || turning) frame = requestAnimationFrame(tick);
    else lastFrame = 0;
  }
  const wake = () => { if (!frame) frame = requestAnimationFrame(tick); };

  // The cars as elements, made again when the kind, colour or zoom changes (a symbol far out, real size close).
  function buildCars() {
    const v = vehicleMarker;
    const zoom = map.getZoom();
    const key = `${v.look.mode}|${v.look.colour}|${zoom}`;
    if (v.carsKey === key) return;
    v.carsKey = key;
    v.shape = vehicleShape(v.look.mode, zoom, v.position.lat());
    const holder = v.element.firstChild;
    holder.dataset.real = String(v.shape.real);
    holder.replaceChildren(...v.shape.cars.map((car, index) => {
      const element = document.createElement('span');
      element.className = 'vehicle-car';
      element.innerHTML = carSvg(v.shape, index, v.look.colour);
      return element;
    }));
  }

  // Puts every car in place round the marker. True while the vehicle is still turning (off its line).
  function drawCars(dt) {
    const v = vehicleMarker;
    buildCars();
    const projection = v.getProjection();
    if (!projection) return true;
    const shape = v.shape;
    const here = v.position;
    const anchor = projection.fromLatLngToDivPixel(here);
    let turning = false;
    let places;
    if (v.track && v.along !== null) {
      const mpp = metresPerPixel(map.getZoom(), here.lat());
      const spots = placeCars(v.track, v.along, shape.cars.map((car) => car * mpp), shape.gap * mpp);
      const front = spots[spots.length - 1].heading;
      if (front !== null) {
        v.heading = front;
        v.aim = front;
      }
      places = spots.map((spot) => {
        const p = projection.fromLatLngToDivPixel(new maps.LatLng(spot.lat, spot.lon));
        return { x: p.x - anchor.x, y: p.y - anchor.y, heading: spot.heading ?? v.heading };
      });
    } else {
      const diff = ((v.aim - v.heading + 540) % 360) - 180;
      if (Math.abs(diff) > 0.3) {
        v.heading = (v.heading + diff * (1 - Math.exp(-dt / TURN_TIME)) + 360) % 360;
        turning = true;
      } else v.heading = v.aim;
      const rad = (v.heading * Math.PI) / 180;
      let rear = -shape.length / 2;
      places = shape.cars.map((car) => {
        const middle = rear + car / 2;
        rear += car + shape.gap;
        return { x: Math.sin(rad) * middle, y: -Math.cos(rad) * middle, heading: v.heading };
      });
    }
    const cars = v.element.firstChild.children;
    places.forEach((place, index) => {
      const x = place.x - shape.cars[index] / 2 - 2;
      const y = place.y - shape.width / 2 - 2;
      cars[index].style.transform = `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) rotate(${(place.heading - 90).toFixed(2)}deg)`;
    });
    return turning;
  }

  /* ---- The map faded away behind a metro line ----
   * A wash over Google's map with the line drawn on it, under the stations, the vehicle and you. It covers
   * three times the view, so panning needs no redrawing until the view leaves it. */
  class Veil extends maps.OverlayView {
    constructor(path, colour) {
      super();
      this.path = path;
      this.element = document.createElement('div');
      this.element.className = 'veil';
      const wash = document.createElement('div');
      wash.className = 'veil-wash';
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'veil-line');
      svg.setAttribute('aria-hidden', 'true');
      this.line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      this.line.setAttribute('fill', 'none');
      this.line.setAttribute('stroke', colour);
      this.line.setAttribute('stroke-width', '6');
      this.line.setAttribute('stroke-linecap', 'round');
      this.line.setAttribute('stroke-linejoin', 'round');
      svg.append(this.line);
      this.svg = svg;
      this.element.append(wash, svg);
      this.drawn = null;
    }
    onAdd() {
      this.getPanes().overlayMouseTarget.prepend(this.element);
    }
    draw() {
      const projection = this.getProjection();
      const bounds = map.getBounds();
      if (!projection || !bounds) return;
      const ne = projection.fromLatLngToDivPixel(bounds.getNorthEast());
      const sw = projection.fromLatLngToDivPixel(bounds.getSouthWest());
      const w = Math.abs(ne.x - sw.x);
      const h = Math.abs(sw.y - ne.y);
      const left = Math.min(ne.x, sw.x) - w;
      const top = Math.min(ne.y, sw.y) - h;
      Object.assign(this.element.style, { left: `${left}px`, top: `${top}px`, width: `${3 * w}px`, height: `${3 * h}px` });
      this.svg.setAttribute('width', String(3 * w));
      this.svg.setAttribute('height', String(3 * h));
      this.line.setAttribute('d', this.path.map((step, index) => {
        const p = projection.fromLatLngToDivPixel(new maps.LatLng(step.lat, step.lon));
        return `${index ? 'L' : 'M'}${(p.x - left).toFixed(1)} ${(p.y - top).toFixed(1)}`;
      }).join(''));
      this.drawn = { left, top, w, h, zoom: map.getZoom() };
    }
    // Drawn again only when the zoom changed or the view has moved out of what was drawn.
    keepUp() {
      const projection = this.getProjection();
      const bounds = map.getBounds();
      if (!projection || !bounds || !this.drawn) return;
      if (this.drawn.zoom !== map.getZoom()) return this.draw();
      const ne = projection.fromLatLngToDivPixel(bounds.getNorthEast());
      const sw = projection.fromLatLngToDivPixel(bounds.getSouthWest());
      const d = this.drawn;
      const inside = Math.min(ne.x, sw.x) >= d.left && Math.max(ne.x, sw.x) <= d.left + 3 * d.w
        && Math.min(ne.y, sw.y) >= d.top && Math.max(ne.y, sw.y) <= d.top + 3 * d.h;
      if (!inside) this.draw();
    }
    onRemove() {
      this.element.remove();
    }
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
     * vehicle: { lat, lon, time, mode, colour, line, label, track (its line the way it goes: [{ lat, lon }]), bearing }
     * A new position is not jumped to: the vehicle glides there at an even pace, along its line when it is
     * on it, taking about as long as the vehicle took between its last two positions. It never goes back.
     */
    setVehicle(vehicle) {
      if (!vehicle) {
        cancelAnimationFrame(frame);
        frame = 0;
        motion = null;
        if (vehicleMarker) vehicleMarker.setMap(null);
        vehicleMarker = null;
        return;
      }
      const fresh = !vehicleMarker;
      if (fresh) {
        const node = document.createElement('div');
        node.className = 'vehicle';
        node.setAttribute('role', 'img');
        const cars = document.createElement('span');
        cars.className = 'vehicle-cars';
        const tag = document.createElement('span');
        tag.className = 'vehicle-tag';
        node.append(cars, tag);
        vehicleMarker = new HtmlMarker(vehicle.lat, vehicle.lon, node);
        vehicleMarker.setMap(map);
        vehicleMarker.heading = typeof vehicle.bearing === 'number' ? vehicle.bearing : 90;
        vehicleMarker.aim = vehicleMarker.heading;
        vehicleMarker.along = null;
      }
      const v = vehicleMarker;
      v.look = { mode: vehicle.mode, colour: vehicle.colour };
      const tag = v.element.lastChild;
      if (tag.textContent !== vehicle.line) tag.textContent = vehicle.line;
      tag.style.background = vehicle.colour;
      v.element.setAttribute('aria-label', vehicle.label);
      if (vehicle.track !== v.trackSource) {
        v.trackSource = vehicle.track;
        v.track = makeTrack(vehicle.track);
        if (v.along !== null && v.track) v.along = locate(v.track, { lat: v.position.lat(), lon: v.position.lng() }).along;
        else v.along = null;
        if (motion && motion.kind === 'track') motion = null;
      }
      const target = { lat: vehicle.lat, lon: vehicle.lon };
      if (!fresh && v.target && v.target.lat === target.lat && v.target.lon === target.lon) {
        wake();
        return;
      }
      const took = vehicle.time && v.time ? vehicle.time - v.time : 0;
      v.time = vehicle.time || 0;
      v.target = target;
      const here = { lat: v.position.lat(), lon: v.position.lng() };
      const found = v.track ? locate(v.track, target, v.along) : null;
      const onTrack = Boolean(found && found.away <= ON_TRACK);
      const aimAt = (to) => {
        if (typeof vehicle.bearing === 'number') v.aim = vehicle.bearing;
        else {
          const towards = bearingBetween(here, to);
          if (towards !== null) v.aim = towards;
        }
      };
      // The first position, a long way off (a gap in the feed) or motion turned down on the phone: straight there.
      if (fresh || glideDistance(here, target) > GLIDE_FURTHEST || reducedMotion()) {
        motion = null;
        if (onTrack) {
          v.along = found.along;
          const p = pointAt(v.track, v.along);
          v.moveTo(p.lat, p.lon);
        } else {
          v.along = null;
          if (!fresh) aimAt(target);
          v.heading = v.aim;
          v.moveTo(target.lat, target.lon);
        }
        wake();
        return;
      }
      const duration = Math.min(GLIDE_LONGEST, Math.max(GLIDE_SHORTEST, took || GLIDE_USUAL));
      const start = performance.now();
      if (onTrack && v.along !== null) {
        let to = found.along;
        if (to < v.along && v.along - to < NEVER_BACK) to = v.along;
        motion = { kind: 'track', from: v.along, to, start, duration };
      } else {
        // Off its line, or joining it: straight there, and on the line from then on.
        const end = onTrack ? pointAt(v.track, found.along) : target;
        v.along = null;
        aimAt(end);
        motion = { kind: 'free', from: here, to: end, start, duration, then: onTrack ? () => { v.along = found.along; } : null };
      }
      wake();
    },

    /** Keeps the vehicle in the middle of the map at `zoom`, or stops doing so. */
    followVehicle(on, zoom = FOLLOW_ZOOM) {
      following = on;
      if (!on || !vehicleMarker) return;
      if (map.getZoom() !== zoom) map.setZoom(zoom);
      map.panTo(vehicleMarker.position);
      wake();
    },

    /**
     * Fades the map away and draws a whole metro line with every station and its name over it, or brings the
     * map back with null.
     * branch: { path, stations: [{ name, lat, lon }] } (see metro-net.js).
     */
    setLine(branch, colour) {
      stationMarkers.forEach((marker) => marker.setMap(null));
      stationMarkers = [];
      if (veil) {
        const old = veil;
        veil = null;
        old.element.classList.remove('on');
        setTimeout(() => old.setMap(null), reducedMotion() ? 0 : FADE_TIME);
      }
      if (!branch) return;
      veil = new Veil(branch.path, colour);
      veil.setMap(map);
      const shown = veil;
      setTimeout(() => shown.element.classList.add('on'), 30); // a moment later, so the fade runs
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
