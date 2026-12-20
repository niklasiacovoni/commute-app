// Pendla. The map, where you are, the stops to walk to with what runs there, and the walk to the one you tap.

import { distance, formatDistance } from './src/geo.js';
import { describeModes, nearestStops } from './src/stops.js';
import { settings } from './src/store.js';
import { sl } from './src/providers/sl.js';
import { MAP_LOADS_A_DAY, createMap, getKey, mapLoadsToday, onAuthFailure, setKey } from './src/map.js';
import { hasCompassEvents, mustAsk, watchHeading } from './src/heading.js';

export const VERSION = '0.4';

const NEAR_COUNT = 3;
const MOVED_METRES = 20; // the list is worked out again once you have moved this far
const WALK_AGAIN_METRES = 75; // a shown walking route is asked for again once you have moved this far
const WALK_METRES_A_MINUTE = 75; // only used when SL has no route and the walk is estimated
const STOCKHOLM = { lat: 59.3293, lon: 18.0686 };

const $ = (id) => document.getElementById(id);
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const state = {
  stops: null,
  stopsInfo: null,
  stopsFailed: false,
  position: null,
  positionProblem: null, // 'denied' | 'unavailable' | 'unsupported'
  near: [],
  nearAt: null,
  shown: '',
  entered: false,
  selected: null,
  follow: true,
  map: null,
  watch: null,
  walk: null, // { stopId, from, status: 'loading' | 'ok' | 'approx', metres, seconds, path }
  walkToken: 0,
  heading: 'off', // 'off' | 'asking' | 'on' | 'denied' | 'unsupported'
  headingSeen: false,
};

/* ---------- The list ---------- */

const LETTERS = { metro: 'T', train: 'J', tram: 'S', bus: 'B', ship: '≈', ferry: '≈' };
const WAVES = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9c2 0 2 1.5 4.5 1.5S10 9 12 9s2 1.5 4.5 1.5S19 9 21 9M3 15c2 0 2 1.5 4.5 1.5S10 15 12 15s2 1.5 4.5 1.5S19 15 21 15"/></svg>';

const letterFor = (stop) => LETTERS[stop.modes[0]] || '·';

function badgeFor(stop) {
  const badge = el('span', 'badge');
  badge.setAttribute('aria-hidden', 'true');
  const mode = stop.modes[0];
  if (mode === 'ship' || mode === 'ferry') badge.innerHTML = WAVES;
  else badge.textContent = letterFor(stop);
  return badge;
}

function status(text, actionLabel, action) {
  const box = el('div', 'status');
  box.append(el('p', '', text));
  if (actionLabel) {
    const button = el('button', 'button', actionLabel);
    button.type = 'button';
    button.addEventListener('click', action);
    box.append(button);
  }
  return box;
}

function renderNear() {
  const box = $('near');
  let signature;
  let content;

  if (!state.position && state.positionProblem === 'denied') {
    signature = 'denied';
    content = () => status('Appen får inte läsa din plats. Tillåt plats för Pendla i iPhonens inställningar.', 'Försök igen', startLocation);
  } else if (!state.position && state.positionProblem === 'unsupported') {
    signature = 'unsupported';
    content = () => status('Den här webbläsaren kan inte läsa platsen.');
  } else if (!state.position && state.positionProblem === 'unavailable') {
    signature = 'unavailable';
    content = () => status('Platsen gick inte att läsa just nu.', 'Försök igen', startLocation);
  } else if (!state.position) {
    signature = 'locating';
    content = () => status('Söker din plats…');
  } else if (!state.stops && state.stopsFailed) {
    signature = 'stops-failed';
    content = () => status('Hållplatserna kunde inte hämtas. Kontrollera nätet.', 'Försök igen', loadStops);
  } else if (!state.stops) {
    signature = 'stops-loading';
    content = () => status('Hämtar hållplatser…');
  } else if (state.near.length === 0) {
    signature = 'none';
    content = () => status('Inga hållplatser hittades.');
  } else {
    const stale = state.stopsInfo && state.stopsInfo.stale;
    const walk = state.walk;
    const walkShown = walk ? `${walk.status}:${walk.seconds ? formatMinutes(walk.seconds) : ''}:${walk.metres ? formatDistance(walk.metres) : ''}` : '';
    signature = `${state.selected}|${stale}|${walkShown}|${state.near.map((stop) => `${stop.id}:${formatDistance(stop.metres)}`).join(',')}`;
    content = () => {
      const fragment = document.createDocumentFragment();
      state.near.forEach((stop, index) => {
        const row = el('button', stop.id === state.selected ? 'stop on' : 'stop');
        row.type = 'button';
        row.style.setProperty('--i', index);
        row.setAttribute('aria-pressed', String(stop.id === state.selected));
        const text = el('span', 'stop-text');
        text.append(el('span', 'stop-name', stop.name));
        const walking = stop.id === state.selected && walk && walk.stopId === stop.id ? walk : null;
        // The picked stop tells how long the walk is; the others tell what runs there.
        let line = describeModes(stop.modes);
        let far = formatDistance(stop.metres);
        if (walking && walking.status === 'loading') line = 'Räknar ut vägen…';
        if (walking && walking.seconds) {
          line = `${walking.status === 'approx' ? 'ca ' : ''}${formatMinutes(walking.seconds)} att gå`;
          far = formatDistance(walking.metres);
        }
        if (line) text.append(el('span', 'stop-modes', line));
        row.append(badgeFor(stop), text, el('span', 'stop-far', far));
        row.addEventListener('click', () => pickStop(stop.id));
        fragment.append(row);
        if (stop.id === state.selected) {
          // Turn-by-turn directions are Google Maps' job: a plain link, which costs nothing.
          const link = el('a', 'walk-link', 'Vägbeskrivning i Google Maps');
          link.href = `https://www.google.com/maps/dir/?api=1&destination=${stop.lat},${stop.lon}&travelmode=walking`;
          link.target = '_blank';
          link.rel = 'noopener';
          fragment.append(link);
        }
      });
      if (stale) {
        fragment.append(el('p', 'stale', `Listan är från ${formatDay(state.stopsInfo.fetchedAt)}. Den uppdateras när nätet är tillbaka.`));
      }
      return fragment;
    };
  }

  if (signature === state.shown) return; // nothing a person would see has changed
  state.shown = signature;

  const isList = state.near.length > 0 && state.stops && state.position;
  // Arrive once, when the list first shows. Later updates just change in place.
  box.classList.toggle('enter', isList && !state.entered);
  if (isList) state.entered = true;
  box.replaceChildren(content());
}

function workOutNear() {
  if (!state.stops || !state.position) return false;
  const { lat, lon } = state.position;
  if (state.nearAt && state.near.length && distance(lat, lon, state.nearAt.lat, state.nearAt.lon) < MOVED_METRES) return false;
  state.near = nearestStops(state.stops, lat, lon, NEAR_COUNT);
  state.nearAt = { lat, lon };
  if (state.selected && !state.near.some((stop) => stop.id === state.selected)) {
    state.selected = null;
    clearWalk();
  }
  return true;
}

function pickStop(id) {
  state.selected = state.selected === id ? null : id;
  state.follow = false;
  $('b-locate').classList.remove('on');
  clearWalk();
  renderNear();
  syncMap(false);
  const stop = state.near.find((candidate) => candidate.id === state.selected);
  if (!stop) return;
  if (state.map) state.map.panTo(stop.lat, stop.lon);
  loadWalk();
}

/* ---------- The walk to a picked stop ---------- */

const formatMinutes = (seconds) => `${Math.max(1, Math.round(seconds / 60))} min`;
const themeColour = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function showWalk(fit) {
  if (!state.map) return;
  const path = state.walk && state.walk.path ? state.walk.path : null;
  state.map.setRoute(path, themeColour('--accent'));
  if (fit && path) state.map.show(path);
}

function clearWalk() {
  state.walk = null;
  state.walkToken += 1; // an answer still on its way is ignored when it arrives
  if (state.map) state.map.setRoute(null);
}

async function loadWalk() {
  const stop = state.near.find((candidate) => candidate.id === state.selected);
  if (!stop || !state.position) return;
  const from = { ...state.position };
  const token = ++state.walkToken;
  if (!state.walk || state.walk.stopId !== stop.id) {
    state.walk = { stopId: stop.id, from, status: 'loading' };
    renderNear();
  }

  let route = null;
  try {
    route = await sl.walk(from, stop);
  } catch {}
  if (token !== state.walkToken) return;

  if (route) {
    state.walk = { stopId: stop.id, from, status: 'ok', ...route };
  } else {
    // No route from SL (or no network): a straight line and a careful guess, marked "ca".
    const metres = stop.metres * 1.3;
    state.walk = {
      stopId: stop.id,
      from,
      status: 'approx',
      metres,
      seconds: (metres / WALK_METRES_A_MINUTE) * 60,
      path: [from, { lat: stop.lat, lon: stop.lon }],
    };
  }
  renderNear();
  showWalk(true);
}

/* ---------- Stops ---------- */

async function loadStops(options) {
  state.stopsFailed = false;
  renderNear();
  try {
    state.stopsInfo = await sl.stops(options);
    state.stops = state.stopsInfo.stops;
  } catch {
    state.stopsFailed = !state.stops;
  }
  state.nearAt = null;
  workOutNear();
  renderNear();
  syncMap(true);
  showStopFacts();
}

/* ---------- Where you are ---------- */

function onPosition(position) {
  const { latitude: lat, longitude: lon } = position.coords;
  state.position = { lat, lon };
  state.positionProblem = null;
  settings.set('lastPosition', { lat: Number(lat.toFixed(4)), lon: Number(lon.toFixed(4)) });
  const changed = workOutNear();
  renderNear();
  if (state.map) state.map.setUser(lat, lon);
  if (changed) syncMap(true);
  const walk = state.walk;
  if (walk && state.selected && distance(lat, lon, walk.from.lat, walk.from.lon) > WALK_AGAIN_METRES) loadWalk();
}

function onPositionProblem(error) {
  if (error.code === 1) state.positionProblem = 'denied';
  else if (!state.position) state.positionProblem = 'unavailable';
  renderNear();
}

function stopLocation() {
  if (state.watch !== null) navigator.geolocation.clearWatch(state.watch);
  state.watch = null;
}

function startLocation() {
  if (!('geolocation' in navigator)) {
    state.positionProblem = 'unsupported';
    renderNear();
    return;
  }
  stopLocation();
  state.positionProblem = null;
  renderNear();
  state.watch = navigator.geolocation.watchPosition(onPosition, onPositionProblem, {
    enableHighAccuracy: true,
    maximumAge: 5000,
    timeout: 20000,
  });
}

/* ---------- Which way you face ---------- */

function showHeadingFact() {
  const texts = {
    off: mustAsk() ? 'Av. Tryck på platsknappen på kartan.' : 'Av',
    asking: 'Frågar…',
    on: state.headingSeen ? 'På' : 'På, väntar på kompassen',
    denied: 'Nekad. Stäng appen helt och öppna den igen för att bli tillfrågad på nytt.',
    unsupported: 'Stöds inte här',
  };
  $('f-heading').textContent = texts[state.heading];
}

// On an iPhone the question can only be asked straight from a tap, so this runs from the locate button.
async function startHeading() {
  if (state.heading !== 'off') return;
  state.heading = 'asking';
  const { status } = await watchHeading((degrees) => {
    if (!state.headingSeen) {
      state.headingSeen = true;
      showHeadingFact();
    }
    if (state.map) state.map.setHeading(degrees);
  });
  state.heading = status;
  showHeadingFact();
}

/* ---------- The map ---------- */

function mapNote(text, actionLabel, action) {
  $('map-note-text').textContent = text;
  const button = $('map-note-action');
  button.hidden = !actionLabel;
  button.textContent = actionLabel || '';
  button.onclick = action || null;
  $('map-note').hidden = false;
  $('b-locate').hidden = true;
}

function syncMap(fit) {
  if (!state.map) return;
  if (state.position) state.map.setUser(state.position.lat, state.position.lon);
  state.map.setStops(
    state.near.map((stop) => ({ id: stop.id, lat: stop.lat, lon: stop.lon, name: stop.name, letter: letterFor(stop) })),
    state.selected,
    pickStop,
  );
  if (fit && state.follow) showAround();
}

function showAround() {
  if (!state.map || !state.position) return;
  state.map.show([state.position, ...state.near]);
}

async function startMap() {
  if (state.map) return;
  if (!getKey()) {
    mapNote('Ingen karta än. Lägg in din Google-nyckel i inställningarna.', 'Öppna inställningar', openSettings);
    return;
  }
  // The app holds itself to the daily limit too, so the count can never run past it.
  if (mapLoadsToday() >= MAP_LOADS_A_DAY) {
    mapNote(`Dagens ${MAP_LOADS_A_DAY} kartladdningar är slut. Kartan är tillbaka i morgon. Hållplatserna fungerar som vanligt.`);
    return;
  }
  if (!navigator.onLine) {
    mapNote('Ingen anslutning. Kartan visas när nätet är tillbaka.');
    return;
  }
  try {
    const centre = state.position || settings.get('lastPosition', null) || STOCKHOLM;
    state.map = await createMap($('map'), centre);
    $('map-note').hidden = true;
    $('b-locate').hidden = false;
    $('b-locate').classList.toggle('on', state.follow);
    state.map.onUserDrag(() => {
      state.follow = false;
      $('b-locate').classList.remove('on');
    });
    syncMap(true);
    showWalk(false);
    showLoads();
  } catch {
    mapNote('Kartan kunde inte laddas.', 'Försök igen', () => location.reload());
  }
}

onAuthFailure(() => {
  state.map = null;
  mapNote('Google godkände inte nyckeln, eller så är dagens kartladdningar slut.', 'Öppna inställningar', openSettings);
});

/* ---------- Settings ---------- */

const formatDay = (time) => new Intl.DateTimeFormat('sv-SE', { day: 'numeric', month: 'short' }).format(new Date(time));
const formatDateTime = (time) => new Intl.DateTimeFormat('sv-SE', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(time));
const formatCount = (count) => new Intl.NumberFormat('sv-SE').format(count);

function showLoads() {
  $('f-loads').textContent = `${mapLoadsToday()} av ${MAP_LOADS_A_DAY}`;
}

function showStopFacts() {
  $('f-stops').textContent = state.stops ? formatCount(state.stops.length) : 'Inga än';
  $('f-stops-date').textContent = state.stopsInfo ? formatDateTime(state.stopsInfo.fetchedAt) : '–';
}

function keyError(text) {
  $('key-error').textContent = text || '';
  $('key-error').hidden = !text;
}

function openSettings() {
  const input = $('i-key');
  input.value = getKey();
  input.type = 'password';
  $('b-key-show').textContent = 'Visa';
  $('b-key-show').setAttribute('aria-pressed', 'false');
  $('b-key-remove').hidden = !getKey();
  keyError('');
  showLoads();
  showStopFacts();
  showHeadingFact();
  const dialog = $('settings');
  if (!dialog.open) dialog.showModal();
}

function saveKey() {
  const value = $('i-key').value.trim();
  if (!value) {
    keyError('Skriv in en nyckel först.');
    return;
  }
  if (/\s/.test(value) || value.length < 20) {
    keyError('Det ser inte ut som en hel nyckel. Kontrollera att allt kom med.');
    return;
  }
  setKey(value);
  location.reload(); // Google's script can only be started once per opening, so the page starts over with the new key
}

function isInstalled() {
  return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
}

// Kept on the phone from the very first opening, to see whether iOS ever clears a home-screen app's data.
function firstOpened() {
  let value = settings.get('firstOpened', null);
  if (!value) {
    // Step 1 saved this as a plain string.
    try {
      value = localStorage.getItem('firstOpened');
    } catch {}
    if (!value || value.startsWith('"')) value = new Date().toISOString();
    if (!settings.set('firstOpened', value)) return null;
  }
  return value;
}

// The service worker keeps a copy of the app's own files, so it opens without a network.
function keepOfflineCopy() {
  const out = $('f-offline');
  if (!('serviceWorker' in navigator)) {
    out.textContent = 'Nej, stöds inte här';
    return;
  }
  navigator.serviceWorker
    .register('sw.js')
    .then(() => navigator.serviceWorker.ready)
    .then(() => {
      out.textContent = 'Ja';
    })
    .catch(() => {
      out.textContent = 'Nej, kopian kunde inte sparas';
    });
}

function startSettings() {
  $('b-settings').addEventListener('click', openSettings);
  $('b-close').addEventListener('click', () => $('settings').close());
  $('b-key-save').addEventListener('click', saveKey);
  $('i-key').addEventListener('input', () => keyError(''));
  $('i-key').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') saveKey();
  });
  $('b-key-show').addEventListener('click', () => {
    const input = $('i-key');
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    $('b-key-show').textContent = show ? 'Dölj' : 'Visa';
    $('b-key-show').setAttribute('aria-pressed', String(show));
  });
  $('b-key-remove').addEventListener('click', () => {
    setKey('');
    location.reload();
  });
  $('b-stops').addEventListener('click', async () => {
    const button = $('b-stops');
    button.disabled = true;
    button.textContent = 'Hämtar…';
    await loadStops({ force: true });
    button.disabled = false;
    button.textContent = state.stopsInfo && state.stopsInfo.stale ? 'Gick inte, försök igen' : 'Hämta igen';
  });

  $('f-version').textContent = VERSION;
  $('f-installed').textContent = isInstalled() ? 'Ja' : 'Nej, öppnad i webbläsaren';
  const first = firstOpened();
  $('f-first').textContent = first ? formatDateTime(first) : 'Kan inte spara på den här enheten';
}

/* ---------- Start ---------- */

function start() {
  startSettings();
  renderNear();

  $('b-locate').addEventListener('click', () => {
    startHeading();
    state.follow = true;
    $('b-locate').classList.add('on');
    if (state.selected) {
      state.selected = null;
      clearWalk();
      renderNear();
      syncMap(false);
    }
    showAround();
  });

  startMap();
  loadStops();
  startLocation();
  keepOfflineCopy();
  if (!hasCompassEvents()) state.heading = 'unsupported';
  else if (!mustAsk()) startHeading(); // phones that need no question start at once

  // Nothing is fetched or tracked while the app is in the background.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopLocation();
    else startLocation();
  });

  window.addEventListener('online', () => {
    startMap();
    if (!state.stops || (state.stopsInfo && state.stopsInfo.stale)) loadStops();
  });
}

start();
