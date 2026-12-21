// Walks through a trip's map with a live vehicle in a hidden Edge, without any real key: Google's map is a
// stand-in and the Trafiklab feeds are made up from SL's real trips (each ride gets a vehicle that drives along
// its real route from its first stop, about 50 m every 8 seconds, listed twice with an older position, in
// turns first and last). Checks following from the start, the pill, the glide, that the vehicle never moves
// back and its cars never jump, and for the metro the faded map with the whole line and its stations.
// node tools/check-vehicle.mjs <url> <folder for pictures> [light|dark] [where to, default slussen: a metro ride]
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { locate, makeTrack } from '../src/track.js';

const [url = 'http://localhost:8810/', out = join(tmpdir(), 'pendla-vehicle'), scheme = 'light', to = 'slussen'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const port = 9500 + Math.floor(Math.random() * 300);
const child = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'vehicle-'))}`, '--no-first-run', '--disable-extensions', '--window-size=390,844', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Runs in the page before the app. Nothing here reaches Google or Trafiklab.
function stubs() {
  localStorage.setItem('googleKey', JSON.stringify('stand-in-not-a-key'));
  localStorage.setItem('trafiklabKey', JSON.stringify('stand-in-not-a-real-key'));
  localStorage.setItem('countWalking', 'true');

  // ---- Google's map, just what src/map.js uses ----
  class LatLng {
    constructor(lat, lng) { this._lat = typeof lat === 'object' ? lat.lat : lat; this._lng = typeof lat === 'object' ? lat.lng : lng; }
    lat() { return this._lat; }
    lng() { return this._lng; }
  }
  const listeners = {};
  class FakeMap {
    constructor(element, options) { this.center = new LatLng(options.center); this.zoom = options.zoom; window.__map = this; }
    setCenter(point) { this.center = point instanceof LatLng ? point : new LatLng(point); window.__redraw && window.__redraw(); (listeners.bounds_changed || []).forEach((callback) => callback()); }
    panTo(point) { this.setCenter(point); }
    getZoom() { return this.zoom; }
    setZoom(zoom) { this.zoom = zoom; (listeners.zoom_changed || []).forEach((callback) => callback()); window.__redraw && window.__redraw(); }
    fitBounds() { this.setZoom(13); }
    // The view's corners from its centre, zoom and size (Web Mercator), as Google gives them.
    getBounds() {
      const box = document.getElementById('map');
      const s = 256 * 2 ** this.zoom;
      const r = (this.center.lat() * Math.PI) / 180;
      const cx = ((this.center.lng() + 180) / 360) * s;
      const cy = (0.5 - Math.log((1 + Math.sin(r)) / (1 - Math.sin(r))) / (4 * Math.PI)) * s;
      const back = (x, y) => new LatLng((Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / s))) * 180) / Math.PI, (x / s) * 360 - 180);
      const ne = back(cx + box.clientWidth / 2, cy - box.clientHeight / 2);
      const sw = back(cx - box.clientWidth / 2, cy + box.clientHeight / 2);
      return { getNorthEast: () => ne, getSouthWest: () => sw };
    }
    addListener(name, callback) { (listeners[name] ||= []).push(callback); }
  }
  const overlays = new Set();
  window.__redraw = () => overlays.forEach((overlay) => overlay.draw());
  window.__drag = () => (listeners.dragstart || []).forEach((callback) => callback());
  class OverlayView {
    setMap(map) { const had = this.map; this.map = map; if (map && !had) { this.onAdd(); this.draw(); overlays.add(this); } if (!map && had) { this.onRemove(); overlays.delete(this); } }
    getPanes() { return { overlayMouseTarget: document.getElementById('map') }; }
    getMap() { return this.map; }
    // Positions are kept on the element too, so the check can read them exactly.
    // Google's projection (Web Mercator) round the map's centre, so pictures show things where they are.
    getProjection() {
      if (!this.map) return null;
      const map = this.map;
      const world = (lat, lon) => { const s = 256 * 2 ** map.zoom; const r = (lat * Math.PI) / 180; return { x: ((lon + 180) / 360) * s, y: (0.5 - Math.log((1 + Math.sin(r)) / (1 - Math.sin(r))) / (4 * Math.PI)) * s }; };
      return { fromLatLngToDivPixel: (p) => {
        if (p === this.position) { this.element.dataset.lat = p.lat(); this.element.dataset.lon = p.lng(); } // the marker's own point, not a car's
        const box = document.getElementById('map');
        const a = world(p.lat(), p.lng()); const c = world(map.center.lat(), map.center.lng());
        return { x: a.x - c.x + box.clientWidth / 2, y: a.y - c.y + box.clientHeight / 2 };
      } };
    }
  }
  const maps = {
    LatLng, OverlayView,
    LatLngBounds: class { extend() {} },
    Polyline: class { setMap() {} },
    SymbolPath: { CIRCLE: 0 },
    event: { addListenerOnce() {} },
    importLibrary: async (name) => (name === 'maps' ? { Map: FakeMap, Polyline: maps.Polyline } : {}),
  };
  window.google = { maps };
  const append = Node.prototype.appendChild;
  Node.prototype.appendChild = function (node) {
    if (node.tagName === 'SCRIPT' && String(node.src).includes('maps.googleapis.com')) { setTimeout(() => window.__pendlaMapsReady(), 0); return node; }
    return append.call(this, node);
  };

  // ---- Trafiklab: feeds made from SL's real trips ----
  const rides = [];
  const T0 = Date.now();
  const varint = (n) => { const bytes = []; n = Math.floor(n); while (n >= 128) { bytes.push((n % 128) | 128); n = Math.floor(n / 128); } bytes.push(n); return bytes; };
  const tag = (number, wire) => varint(number * 8 + wire);
  const bytesField = (number, bytes) => [...tag(number, 2), ...varint(bytes.length), ...bytes];
  const textField = (number, value) => bytesField(number, [...new TextEncoder().encode(value)]);
  const intField = (number, value) => [...tag(number, 0), ...varint(value)];
  const floatField = (number, value) => { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, value, true); return [...tag(number, 5), ...b]; };
  const header = () => bytesField(1, [...textField(1, '2.0'), ...intField(3, Date.now() / 1000)]);
  const time = (stop) => Date.parse(stop.departureTimeEstimated || stop.arrivalTimeEstimated || stop.departureTimePlanned || stop.arrivalTimePlanned || '');
  function tripUpdates() {
    const entities = rides.map((ride) => bytesField(2, [...textField(1, ride.id), ...bytesField(3, [
      ...bytesField(1, textField(1, ride.id)),
      ...ride.stops.flatMap((stop, index) => bytesField(2, [...intField(1, index + 1), ...bytesField(3, intField(2, stop.time / 1000)), ...textField(4, stop.feedId)])),
    ])]));
    return new Uint8Array([...header(), ...entities.flat()]);
  }
  // The point `metres` along a ride's route (SL's own line for it), carrying on past its end.
  function alongRoute(ride, metres) {
    const path = ride.path;
    const cos = Math.cos((path[0].lat * Math.PI) / 180);
    let left = metres;
    for (let i = 1; i < path.length; i += 1) {
      const a = path[i - 1];
      const b = path[i];
      const span = Math.hypot((b.lon - a.lon) * cos * 111320, (b.lat - a.lat) * 111320);
      if (left <= span || i === path.length - 1) {
        const share = span ? Math.min(1, left / span) : 0;
        return { lat: a.lat + (b.lat - a.lat) * share, lon: a.lon + (b.lon - a.lon) * share };
      }
      left -= span;
    }
    return path[0];
  }
  window.__rides = rides;
  function vehiclePositions() {
    const step = Math.floor((Date.now() - T0) / 8000);
    const one = (ride, k, when) => bytesField(2, [...textField(1, `${ride.id}-${k}`), ...bytesField(4, [
      ...bytesField(1, textField(1, ride.id)),
      ...bytesField(2, (() => { const p = alongRoute(ride, k * 50); return [...floatField(1, p.lat), ...floatField(2, p.lon)]; })()),
      ...intField(5, when / 1000),
    ])]);
    // The same trip twice, an older position with it, first in every other answer: the app must take the newer one.
    const entities = rides.flatMap((ride) => {
      const pair = [one(ride, Math.max(0, step - 1), Date.now() - 8000), one(ride, step, Date.now())];
      return step % 2 ? pair.reverse() : pair;
    });
    window.__fed = { step, at: Date.now() };
    return new Uint8Array([...header(), ...entities.flat()]);
  }
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const address = String(input && input.url ? input.url : input);
    if (address.includes('opendata.samtrafiken.se/gtfs-rt/')) {
      const body = address.includes('TripUpdates') ? tripUpdates() : vehiclePositions();
      return new Response(body, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
    }
    const response = await realFetch(input, init);
    if (address.includes('journeyplanner') && address.includes('/trips')) {
      response.clone().json().then((answer) => {
        for (const journey of answer.journeys || []) {
          for (const leg of journey.legs || []) {
            const stops = (leg.stopSequence || []).filter((stop) => stop.parent && stop.parent.id && time(stop));
            const path = (leg.coords || []).map((c) => ({ lat: +c[0], lon: +c[1] }));
            if (!leg.transportation || stops.length < 2 || !Array.isArray(stops[0].coord) || path.length < 2) continue;
            const key = stops.map((stop) => stop.parent.id + time(stop)).join('|');
            if (rides.some((ride) => ride.key === key)) continue;
            rides.push({
              key,
              id: `stand-in-${rides.length + 1}`,
              path,
              stops: stops.map((stop) => ({ time: time(stop), feedId: `9022${stop.parent.id.slice(4, 13)}002` })),
            });
          }
        }
      }).catch(() => {});
    }
    return response;
  };
}

let failed = true;
try {
  let wsUrl;
  for (let i = 0; i < 40 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); wsUrl = l.find((t) => t.type === 'page')?.webSocketDebuggerUrl; } catch {} if (!wsUrl) await sleep(250); }
  if (!wsUrl) throw new Error('Edge did not start');
  const ws = new WebSocket(wsUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const pending = new Map(); const errors = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors.push(m.params.entry.text + ' ' + (m.params.entry.url || '')); };
  const send = (method, params = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const run = async (expression) => { const r = await send('Runtime.evaluate', { expression: `(async () => { ${expression} })()`, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'eval failed'); return r.result?.result?.value; };
  const shot = async (name) => { const s = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(out, `${name}.png`), Buffer.from(s.result.data, 'base64')); };
  const checks = [];
  const check = (name, ok, seen) => { checks.push({ name, ok: Boolean(ok) }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `  (saw ${JSON.stringify(seen)})`}`); };

  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${stubs})()` });
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
  await send('Browser.grantPermissions', { permissions: ['geolocation'] });
  await send('Emulation.setGeolocationOverride', { latitude: 59.3446, longitude: 18.0553, accuracy: 12 });
  await send('Page.navigate', { url }); await sleep(2500);

  // Min plats (by Odenplan) → Slussen, the first trip.
  await run(`document.querySelectorAll('#ft-start .ft-row')[1].click(); const i = document.getElementById('i-place'); i.value = ${JSON.stringify(to)}; i.dispatchEvent(new Event('input')); await new Promise(r => setTimeout(r, 1800)); document.querySelector('#place-list .place').click(); await new Promise(r => setTimeout(r, 4500));`);
  await run(`document.querySelector('#trips .trip').click();`);
  const state = () => run(`const b = document.getElementById('b-follow'); const v = document.querySelector('#map .vehicle'); const m = window.__map; const veil = document.querySelector('#map .veil'); return { pill: b.hidden ? null : b.textContent, pressed: b.getAttribute('aria-pressed'), on: b.classList.contains('on'), locateOn: document.getElementById('b-locate').classList.contains('on'), bus: v ? { lat: +v.dataset.lat, lon: +v.dataset.lon } : null, shape: v ? { real: v.querySelector('.vehicle-cars').dataset.real, cars: v.querySelectorAll('.vehicle-car').length, turns: [...v.querySelectorAll('.vehicle-car')].map((c) => +((c.style.transform.match(/rotate\\((-?[\\d.]+)deg/) || [])[1])), tag: v.querySelector('.vehicle-tag').textContent } : null, centre: m ? { lat: m.center.lat(), lon: m.center.lng() } : null, zoom: m ? m.zoom : null, stations: document.querySelectorAll('#map .station').length, names: document.getElementById('map').classList.contains('station-names') && document.querySelector('#map .station-name') ? getComputedStyle(document.querySelector('#map .station-name')).display : 'none', veil: veil ? +getComputedStyle(veil.querySelector('.veil-wash')).opacity : null, veilLine: veil ? veil.querySelector('path').getAttribute('d').length : 0, mapHeight: document.querySelector('.mapbox').offsetHeight, metro: /Tunnelbana/.test(document.getElementById('trip-legs').innerText) }`);
  const angle = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

  // Opening a trip goes straight to following its vehicle.
  let seen = null;
  for (let i = 0; i < 30; i++) { await sleep(500); seen = await state(); if (seen.pill && seen.bus && seen.pressed === 'true') break; }
  check('the map is taller (38% of the screen, at least 240 px)', seen.mapHeight >= 240 && seen.mapHeight >= 844 * 0.37, seen.mapHeight);
  check('opened: it follows the vehicle at once, "Följer …"', seen.bus && /^Följer (bussen|tåget|vagnen|båten|färjan)/.test(seen.pill || '') && seen.pressed === 'true' && seen.on, seen);
  check('opened: the locate button is not on', !seen.locateOn, seen);
  const kind = (seen.pill || '').split(' ')[1];
  check('the vehicle has its cars, each turned, its number beside it', seen.shape && seen.shape.cars >= 1 && seen.shape.turns.every(Number.isFinite) && seen.shape.tag.length > 0, seen.shape);
  // At street level a pendeltåg (107 m) is longer than its symbol, a bus (12 m) is not. A metro train is
  // followed from further out (zoom 14), where it is a symbol, with the map faded behind its whole line.
  if (seen.metro) {
    for (let i = 0; i < 20 && !(seen.stations && seen.veil > 0.85); i++) { await sleep(500); seen = await state(); }
    check('a metro train: followed from zoom 14, three cars as a symbol', seen.zoom === 14 && seen.shape.real === 'false' && seen.shape.cars === 3, seen);
    check('a metro train: the map fades away behind its whole line', seen.veil > 0.85 && seen.veilLine > 100, { veil: seen.veil, line: seen.veilLine });
    check('a metro train: its stations, names showing', seen.stations >= 10 && seen.names === 'block', { stations: seen.stations, names: seen.names });
  } else {
    if (kind === 'tåget') check('close in, the train is drawn at its real length', seen.shape.real === 'true', seen.shape);
    if (kind === 'bussen') check('close in, a bus is still its symbol', seen.shape.real === 'false', seen.shape);
    check('not a metro train: no line, no fading', seen.stations === 0 && seen.veil === null, seen);
  }
  check('the map is close in on the vehicle', seen.zoom >= (seen.metro ? 14 : 16) && Math.abs(seen.centre.lat - seen.bus.lat) < 1e-6 && Math.abs(seen.centre.lon - seen.bus.lon) < 1e-6, seen);
  await shot('1-following');

  // Over the next 20 seconds the vehicle gets new positions. Sample it often.
  const samples = [];
  for (let i = 0; i < 80; i++) { await sleep(250); samples.push(await state()); }
  const routes = (await run('return window.__rides.map((ride) => ride.path)')).map(makeTrack).filter(Boolean);
  const first = samples[0].bus;
  const route = routes.reduce((best, track) => { const found = locate(track, first); return !best || found.away < best.away ? { track, away: found.away } : best; }, null).track;
  let hint = null;
  const along = samples.map((sample) => { hint = locate(route, sample.bus, hint).along; return hint; });
  const distinct = new Set(samples.map((sample) => `${sample.bus.lat.toFixed(7)},${sample.bus.lon.toFixed(7)}`)).size;
  const backwards = along.some((a, i) => i > 0 && a < along[i - 1] - 1);
  const offCentre = samples.filter((sample) => Math.abs(sample.centre.lat - sample.bus.lat) > 1e-6).length;
  // A car never turns more than a few degrees between two looks a quarter of a second apart: no jumps.
  let biggestTurn = 0;
  for (let i = 1; i < samples.length; i += 1) {
    const before = samples[i - 1].shape.turns;
    const now = samples[i].shape.turns;
    if (before.length === now.length) now.forEach((turn, c) => { biggestTurn = Math.max(biggestTurn, angle(turn, before[c])); });
  }
  // The cars of a train together: never more than a gentle bend from one car to the next.
  const bend = Math.max(0, ...samples.flatMap((sample) => sample.shape.turns.slice(1).map((turn, c) => angle(turn, sample.shape.turns[c]))));
  check('the vehicle glides: many in-between positions, not a few jumps', distinct > 20, { distinct });
  check('the vehicle never moves back along its route (the older duplicate is ignored)', !backwards, along.map(Math.round));
  check('the map stays on the vehicle the whole time', offCentre === 0, { offCentre });
  check('it moved on over the 20 seconds', along.at(-1) > along[0] + 40, { from: Math.round(along[0]), to: Math.round(along.at(-1)) });
  check('its cars never jump round: under 15° in a quarter second', biggestTurn < 15, { biggestTurn: Math.round(biggestTurn) });
  check('a train bends gently from car to car', bend < 45, { bend: Math.round(bend) });

  // Moving the map by hand stops following; for the metro the line stays.
  await run(`window.__drag();`);
  seen = await state();
  check('dragging the map turns following off', /^Följ /.test(seen.pill || '') && seen.pressed === 'false' && !seen.on, seen);
  if (seen.metro) check('moving the map keeps the line, the stations and the fading', seen.stations >= 10 && seen.veil > 0.85, seen);
  const parked = seen.centre.lat;
  await sleep(11000);
  seen = await state();
  check('after that the map stays put', seen.centre.lat === parked, seen);

  // On again, then the × on the pill: off, the whole trip shown again and the map back.
  await run(`document.getElementById('b-follow').click();`);
  await sleep(200);
  await run(`document.getElementById('b-follow').click();`);
  await sleep(900);
  seen = await state();
  check('the pill tapped again: off, and the locate button is on (the whole trip)', /^Följ /.test(seen.pill || '') && !seen.on && seen.locateOn, seen);
  check('…the line, stations and fading are gone', seen.stations === 0 && seen.veil === null, seen);

  // Leaving the trip and opening it again: it follows again from the start.
  await run(`history.back(); await new Promise(r => setTimeout(r, 800)); document.querySelector('#trips .trip').click();`);
  for (let i = 0; i < 20; i++) { await sleep(500); seen = await state(); if (seen.pressed === 'true') break; }
  check('a trip opened again follows its vehicle again', seen.pressed === 'true' && seen.on, seen);
  await shot('2-reopened');

  check('no errors in the page', errors.length === 0, errors);
  failed = checks.some((c) => !c.ok);
  console.log(failed ? 'some checks failed' : `${checks.length} checks pass`);
  ws.close();
} catch (problem) {
  console.log('failed:', problem.message);
} finally {
  child.kill();
  process.exitCode = failed ? 1 : 0;
}
