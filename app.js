// Pendla. Start screen with From and To, search as you type, when to travel, and the trips found.
// The map comes back with trip details (src/map.js, src/heading.js and the walk in src/providers/sl.js wait for it).

import { formatDistance } from './src/geo.js';
import { describeModes } from './src/stops.js';
import { settings } from './src/store.js';
import { sl } from './src/providers/sl.js';
import { HERE, isHere, rankPlaces, rememberPlace, samePlace } from './src/places.js';
import { clock, formatDuration, sameMinute, stockholm, whenLabel } from './src/time.js';
import { lineColour } from './src/lines.js';
import { icon } from './src/icons.js';
import { MAP_LOADS_A_DAY, getKey, mapLoadsToday, setKey } from './src/map.js';

export const VERSION = '0.5';

const HITS_SHOWN = 8;
const TYPING_PAUSE = 250; // ms without a keystroke before a search is sent
const REFRESH_EVERY = 60000; // an open list of trips "now" is fetched again this often
const LONGEST_WALK_SHOWN = 30; // minutes: a way on foot longer than this is not offered as a trip
const POSITION_FRESH = 30000;

const $ = (id) => document.getElementById(id);
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const iconEl = (name, size, label) => {
  const holder = document.createElement('span');
  holder.innerHTML = icon(name, size, label);
  return holder.firstChild;
};

const state = {
  screen: 'start',
  from: HERE,
  to: null,
  when: { mode: 'now' },
  editing: 'to', // which end the search screen is filling in
  placeFrom: 'start', // the screen the search screen was opened from
  latest: settings.get('latestPlaces', []),
  position: null, // { lat, lon, at }
  trips: [],
  tripsState: 'idle', // 'idle' | 'loading' | 'ok' | 'none' | 'error' | 'nolocation' | 'same'
  searchToken: 0,
  paged: false, // earlier or later trips have been added, so the list is no longer just "now"
  loadingMore: null, // 'earlier' | 'later'
  refreshTimer: null,
  typeTimer: null,
  typeToken: 0,
};

/* ---------- Getting around ---------- */

const SCREENS = ['start', 'place', 'when', 'results'];

function show(screen, animate = true) {
  state.screen = screen;
  for (const name of SCREENS) {
    const node = $(`s-${name}`);
    node.hidden = name !== screen;
    node.classList.toggle('enter', animate && name === screen);
  }
  window.scrollTo(0, 0);
  if (screen === 'start') renderStart();
  if (screen === 'results') renderResultsHead();
  if (screen !== 'results') stopRefreshing();
}

function go(screen) {
  history.pushState({ screen }, '');
  show(screen);
}

// The screen on top of the pile is swapped for another: Back then skips the one that was replaced.
function swapTo(screen) {
  history.replaceState({ screen }, '');
  show(screen);
}

window.addEventListener('popstate', (event) => {
  const screen = (event.state && event.state.screen) || 'start';
  show(SCREENS.includes(screen) ? screen : 'start', false);
  if (screen === 'results') ensureTrips();
});

/* ---------- Where you are ---------- */

function readPosition() {
  if (state.position && Date.now() - state.position.at < POSITION_FRESH) return Promise.resolve(state.position);
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) {
      reject(Object.assign(new Error('unsupported'), { noLocation: true }));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (found) => {
        state.position = { lat: found.coords.latitude, lon: found.coords.longitude, at: Date.now() };
        resolve(state.position);
      },
      (problem) => reject(Object.assign(new Error('no position'), { noLocation: true, denied: problem.code === 1 })),
      { enableHighAccuracy: true, maximumAge: POSITION_FRESH, timeout: 12000 },
    );
  });
}

/* ---------- From and To ---------- */

function ftRow(label, place, placeholder, end) {
  const row = el('button', 'ft-row');
  row.type = 'button';
  row.append(el('span', 'ft-label', label));
  const text = el('span', 'ft-text');
  text.append(el('span', place ? 'ft-name' : 'ft-name empty', place ? place.name : placeholder));
  if (place && place.town) text.append(el('span', 'ft-town', place.town));
  row.append(text);
  row.setAttribute('aria-label', `${label}: ${place ? place.name : placeholder}. Ändra`);
  row.addEventListener('click', () => openPlace(end));
  return row;
}

function renderFt(container) {
  const swap = el('button', 'round ft-swap');
  swap.type = 'button';
  swap.setAttribute('aria-label', 'Byt plats på Från och Till');
  swap.append(iconEl('swap', 22));
  swap.addEventListener('click', swapEnds);
  container.replaceChildren(
    ftRow('Från', state.from, 'Varifrån?', 'from'),
    ftRow('Till', state.to, 'Vart ska du?', 'to'),
    swap,
  );
}

function swapEnds() {
  [state.from, state.to] = [state.to, state.from];
  if (state.screen === 'results') {
    renderResultsHead();
    searchTrips();
  } else {
    renderStart();
  }
}

const today = () => stockholm(Date.now()).date;

function whenButton(button) {
  button.replaceChildren(iconEl('clock', 20), document.createTextNode(whenLabel(state.when, today())));
}

function renderStart() {
  renderFt($('ft-start'));
  whenButton($('b-when-start'));
  $('b-go').hidden = !(state.from && state.to);
}

function renderResultsHead() {
  renderFt($('ft-results'));
  whenButton($('b-when-results'));
}

/* ---------- Typing a place ---------- */

function placeRow(place) {
  const row = el('button', 'place');
  row.type = 'button';
  const mode = place.modes && place.modes[0];
  const badge = el('span', !isHere(place) && mode ? 'place-icon filled' : 'place-icon');
  badge.append(iconEl(isHere(place) ? 'here' : mode || 'pin', 22));
  const text = el('span', 'place-text');
  text.append(el('span', 'place-name', place.name));
  const kind = place.kind === 'stop' ? describeModes(place.modes || []) : place.kind === 'address' ? 'Adress' : place.kind === 'place' ? 'Plats' : '';
  // The town first: it is what tells two stops with the same name apart, so it must never be the part cut off.
  const sub = isHere(place) ? 'Där du är just nu' : [place.town, kind].filter(Boolean).join(' · ');
  if (sub) text.append(el('span', 'place-sub', sub));
  row.append(badge, text);
  if (typeof place.metres === 'number') row.append(el('span', 'place-far', formatDistance(place.metres)));
  row.addEventListener('click', () => pickPlace(place));
  return row;
}

function placeList(places) {
  const list = el('div', 'card places');
  places.forEach((place) => list.append(placeRow(place)));
  return list;
}

function statusBox(text, actionLabel, action) {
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

// Nothing typed yet: "Min plats" and the latest searches.
function renderPlaceStart() {
  const other = state.editing === 'from' ? state.to : state.from;
  const parts = [];
  if (!isHere(other)) parts.push(placeList([HERE]));
  const latest = state.latest.filter((place) => !samePlace(place, other));
  if (latest.length) parts.push(el('h2', 'list-title', 'Senaste'), placeList(latest));
  if (parts.length === 0) parts.push(el('p', 'hint', 'Skriv namnet på en hållplats, en station eller en adress.'));
  $('place-list').replaceChildren(...parts);
}

async function searchPlaces(text) {
  const token = ++state.typeToken;
  try {
    const found = await sl.places(text);
    if (token !== state.typeToken) return; // more has been typed since
    const ranked = rankPlaces(found, state.position).slice(0, HITS_SHOWN);
    $('place-list').replaceChildren(ranked.length ? placeList(ranked) : statusBox(`Inga träffar på "${text}".`));
  } catch {
    if (token !== state.typeToken) return;
    $('place-list').replaceChildren(statusBox('Sökningen gick inte. Kontrollera nätet.', 'Försök igen', () => searchPlaces(text)));
  }
}

function onPlaceTyped() {
  clearTimeout(state.typeTimer);
  const text = $('i-place').value.trim();
  if (text.length < 2) {
    state.typeToken += 1;
    renderPlaceStart();
    return;
  }
  state.typeTimer = setTimeout(() => searchPlaces(text), TYPING_PAUSE);
}

function openPlace(end) {
  state.editing = end;
  state.placeFrom = state.screen;
  $('place-title').textContent = end === 'from' ? 'Från' : 'Till';
  const input = $('i-place');
  input.value = '';
  renderPlaceStart();
  go('place');
  input.focus(); // straight from the tap, so the iPhone keyboard comes up
}

function pickPlace(place) {
  const { metres, quality, ...kept } = place;
  const chosen = isHere(place) ? HERE : kept;
  const cameFromResults = state.placeFrom === 'results';
  if (state.editing === 'from') state.from = chosen;
  else state.to = chosen;
  // Picking for one end what the other end already is swaps them rather than leaving both the same.
  const otherEnd = state.editing === 'from' ? 'to' : 'from';
  if (samePlace(state[otherEnd], chosen)) state[otherEnd] = null;

  state.latest = rememberPlace(state.latest, chosen);
  settings.set('latestPlaces', state.latest);
  clearTimeout(state.typeTimer);
  state.typeToken += 1;

  if (cameFromResults) {
    history.back(); // the results screen searches again when it comes back
  } else if (state.from && state.to) {
    swapTo('results');
    searchTrips();
  } else {
    history.back();
  }
}

/* ---------- When ---------- */

let whenDraft = { mode: 'now' };

function renderWhen() {
  document.querySelectorAll('[data-when]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.when === whenDraft.mode));
  });
  const timed = whenDraft.mode !== 'now';
  $('when-fields').hidden = !timed;
  if (timed) {
    $('i-date').value = whenDraft.date;
    $('i-time').value = whenDraft.time;
    $('when-time-name').textContent = whenDraft.mode === 'arr' ? 'Framme senast' : 'Åker tidigast';
  }
  $('when-hint').textContent = {
    now: 'Resor som går härnäst.',
    dep: 'Resor som går tidigast den här tiden.',
    arr: 'Resor som är framme senast den här tiden.',
  }[whenDraft.mode];
}

function openWhen() {
  whenDraft = { ...state.when };
  renderWhen();
  go('when');
}

function pickWhenMode(mode) {
  if (mode === 'now') {
    whenDraft = { mode };
  } else {
    const now = stockholm(Date.now());
    whenDraft = { mode, date: whenDraft.date || now.date, time: whenDraft.time || now.time };
  }
  renderWhen();
}

function whenDone() {
  if (whenDraft.mode !== 'now') {
    const now = stockholm(Date.now());
    whenDraft.date = $('i-date').value || now.date;
    whenDraft.time = $('i-time').value || now.time;
  }
  const changed = JSON.stringify(whenDraft) !== JSON.stringify(state.when);
  state.when = { ...whenDraft };
  if (changed) state.tripsState = 'idle'; // the list on the results screen is for another time now
  history.back();
}

/* ---------- Trips ---------- */

function clockCell(live, planned) {
  const cell = el('span', 'clock');
  cell.append(el('b', '', clock(live)));
  if (planned && !sameMinute(live, planned)) {
    const old = el('s', '', clock(planned));
    old.setAttribute('aria-label', `ordinarie tid ${clock(planned)}`);
    cell.append(old);
  }
  return cell;
}

function tripRow(trip) {
  const row = el('div', 'trip');

  const times = el('div', 'trip-times');
  const clocks = el('span', 'trip-clock');
  clocks.append(clockCell(trip.dep, trip.depPlanned), iconEl('forward', 20), clockCell(trip.arr, trip.arrPlanned));
  times.append(clocks, el('span', 'trip-total', formatDuration(trip.minutes)));

  const legs = el('div', 'trip-legs');
  trip.legs.forEach((leg, index) => {
    if (index > 0) legs.append(el('span', 'leg-dot'));
    if (leg.kind === 'walk') {
      const walk = el('span', 'leg-walk');
      const minutes = Math.max(1, Math.round(leg.seconds / 60));
      walk.append(iconEl('walk', 20, 'Gå'), document.createTextNode(trip.walkOnly ? `Gå hela vägen · ${formatDistance(leg.metres)}` : `${minutes} min`));
      legs.append(walk);
    } else {
      const ride = el('span', 'leg-ride');
      const mode = el('span', 'mode');
      mode.append(iconEl(leg.mode, 20, describeModes([leg.mode])));
      const badge = el('span', 'badge', leg.line || '–');
      badge.style.background = lineColour(leg.mode, leg.line, leg.lineName);
      ride.append(mode, badge);
      legs.append(ride);
    }
  });
  if (trip.cancelled) legs.append(el('span', 'cancelled', 'Inställd'));
  else if (trip.warning) {
    const warning = el('span', 'warn');
    warning.append(iconEl('warning', 26, 'Störning på resan'));
    legs.append(warning);
  }

  row.append(times, legs);
  return row;
}

function moreButton(direction) {
  const button = el('button', 'more');
  button.type = 'button';
  const busy = state.loadingMore === direction;
  button.disabled = Boolean(state.loadingMore);
  button.append(iconEl(direction === 'earlier' ? 'up' : 'down', 20), document.createTextNode(busy ? 'Hämtar…' : direction === 'earlier' ? 'Tidigare resor' : 'Senare resor'));
  button.addEventListener('click', () => loadMore(direction));
  return button;
}

function renderTrips() {
  const box = $('trips');
  const messages = {
    loading: ['Söker resor…'],
    none: ['Inga resor hittades mellan de här platserna vid den här tiden.'],
    error: ['Det gick inte att söka. Kontrollera nätet.', 'Försök igen', () => searchTrips()],
    nolocation: ['Appen kunde inte läsa din plats. Tillåt plats för Pendla, eller välj en annan start.', 'Välj start', () => openPlace('from')],
    same: ['Start och mål är samma plats. Välj ett annat mål.', 'Välj mål', () => openPlace('to')],
    idle: ['Välj start och mål för att se resor.'],
  };
  if (state.tripsState !== 'ok') {
    box.replaceChildren(statusBox(...messages[state.tripsState]));
    return;
  }
  box.replaceChildren(moreButton('earlier'), ...state.trips.map(tripRow), moreButton('later'));
}

const tripsToShow = (trips) => trips.filter((trip) => !trip.walkOnly || trip.minutes <= LONGEST_WALK_SHOWN);

async function resolveEnd(place) {
  if (!isHere(place)) return place;
  const position = await readPosition();
  return { lat: position.lat, lon: position.lon, ref: null };
}

async function searchTrips({ quiet = false } = {}) {
  if (!state.from || !state.to) {
    state.tripsState = 'idle';
    renderTrips();
    return;
  }
  const token = ++state.searchToken;
  stopRefreshing();
  if (!quiet) {
    state.tripsState = 'loading';
    state.trips = [];
    state.paged = false;
    renderTrips();
  }
  state.searchedFor = searchKey();
  try {
    const [from, to] = await Promise.all([resolveEnd(state.from), resolveEnd(state.to)]);
    const trips = tripsToShow(await sl.trips({ from, to, when: state.when }));
    if (token !== state.searchToken) return;
    state.trips = trips;
    state.tripsState = trips.length ? 'ok' : 'none';
  } catch (problem) {
    if (token !== state.searchToken) return;
    if (quiet) {
      keepRefreshing(); // a missed refresh keeps the list that is there
      return;
    }
    state.tripsState = problem.noLocation ? 'nolocation' : problem.noTrips ? 'none' : 'error';
  }
  renderTrips();
  keepRefreshing();
}

const searchKey = () => JSON.stringify([state.from && state.from.key, state.to && state.to.key, state.when]);

// Coming back to the results screen: search again only if something was changed meanwhile.
function ensureTrips() {
  renderResultsHead();
  if (state.searchedFor !== searchKey() || state.tripsState === 'idle') searchTrips();
  else {
    renderTrips();
    keepRefreshing();
  }
}

async function loadMore(direction) {
  if (state.loadingMore || state.trips.length === 0) return;
  const timed = state.trips.filter((trip) => !trip.walkOnly);
  const edge = timed.length ? timed : state.trips;
  const when = direction === 'later'
    ? sl.whenAt('dep', edge[edge.length - 1].dep + 60000)
    : sl.whenAt('arr', edge[0].arr - 60000);
  const token = state.searchToken;
  state.loadingMore = direction;
  state.paged = true;
  stopRefreshing();
  renderTrips();
  try {
    const [from, to] = await Promise.all([resolveEnd(state.from), resolveEnd(state.to)]);
    const more = (await sl.trips({ from, to, when })).filter((trip) => !trip.walkOnly);
    if (token !== state.searchToken) return;
    const known = new Set(state.trips.map((trip) => trip.id));
    state.trips = [...state.trips, ...more.filter((trip) => !known.has(trip.id))].sort((a, b) => a.dep - b.dep);
  } catch {
    // The list stays as it is; the button can be pressed again.
  }
  if (token !== state.searchToken) return;
  state.loadingMore = null;
  renderTrips();
}

function stopRefreshing() {
  clearTimeout(state.refreshTimer);
  state.refreshTimer = null;
}

// Fair use: one request a minute, only for "now", only while the list is on screen and unchanged by hand.
function keepRefreshing() {
  stopRefreshing();
  if (state.screen !== 'results' || document.hidden || state.when.mode !== 'now' || state.paged || state.tripsState !== 'ok') return;
  state.refreshTimer = setTimeout(() => searchTrips({ quiet: true }), REFRESH_EVERY);
}

/* ---------- Settings ---------- */

const formatDateTime = (moment) => new Intl.DateTimeFormat('sv-SE', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(moment));

function keyError(text) {
  $('key-error').textContent = text || '';
  $('key-error').hidden = !text;
}

function showSettingsFacts() {
  $('f-loads').textContent = `${mapLoadsToday()} av ${MAP_LOADS_A_DAY}`;
  $('f-latest').textContent = String(state.latest.length);
  $('b-latest-clear').hidden = state.latest.length === 0;
}

function openSettings() {
  const input = $('i-key');
  input.value = getKey();
  input.type = 'password';
  $('b-key-show').textContent = 'Visa';
  $('b-key-show').setAttribute('aria-pressed', 'false');
  $('b-key-remove').hidden = !getKey();
  keyError('');
  showSettingsFacts();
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
  $('b-key-remove').hidden = false;
  $('settings').close();
}

function isInstalled() {
  return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
}

// Kept on the phone from the very first opening, to see whether iOS ever clears a home-screen app's data.
function firstOpened() {
  let value = settings.get('firstOpened', null);
  if (!value) {
    // The very first version saved this as plain text.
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
  $('b-settings').append(iconEl('settings', 22));
  $('b-settings').addEventListener('click', openSettings);
  $('b-close').addEventListener('click', () => $('settings').close());
  $('b-key-save').addEventListener('click', saveKey);
  $('i-key').addEventListener('input', () => keyError(''));
  $('i-key').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') saveKey();
  });
  $('b-key-show').addEventListener('click', () => {
    const input = $('i-key');
    const reveal = input.type === 'password';
    input.type = reveal ? 'text' : 'password';
    $('b-key-show').textContent = reveal ? 'Dölj' : 'Visa';
    $('b-key-show').setAttribute('aria-pressed', String(reveal));
  });
  $('b-key-remove').addEventListener('click', () => {
    setKey('');
    $('i-key').value = '';
    $('b-key-remove').hidden = true;
  });
  $('b-latest-clear').addEventListener('click', () => {
    state.latest = [];
    settings.set('latestPlaces', []);
    showSettingsFacts();
  });

  $('f-version').textContent = VERSION;
  $('f-installed').textContent = isInstalled() ? 'Ja' : 'Nej, öppnad i webbläsaren';
  const first = firstOpened();
  $('f-first').textContent = first ? formatDateTime(first) : 'Kan inte spara på den här enheten';
}

/* ---------- Start ---------- */

function start() {
  document.querySelectorAll('[data-back]').forEach((button) => {
    button.append(iconEl('back', 24));
    button.addEventListener('click', () => history.back());
  });
  $('place-search-icon').append(iconEl('search', 22));
  $('when-day-icon').append(iconEl('calendar', 20));
  $('when-time-icon').append(iconEl('clock', 20));

  startSettings();

  $('b-when-start').addEventListener('click', openWhen);
  $('b-when-results').addEventListener('click', openWhen);
  $('b-go').addEventListener('click', () => {
    go('results');
    searchTrips();
  });
  $('i-place').addEventListener('input', onPlaceTyped);
  $('i-place').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      const first = document.querySelector('#place-list .place');
      if (first && $('i-place').value.trim().length >= 2) first.click();
    }
  });
  document.querySelectorAll('[data-when]').forEach((button) => {
    button.addEventListener('click', () => pickWhenMode(button.dataset.when));
  });
  $('i-date').addEventListener('change', () => { whenDraft.date = $('i-date').value; });
  $('i-time').addEventListener('change', () => { whenDraft.time = $('i-time').value; });
  $('b-when-done').addEventListener('click', whenDone);

  history.replaceState({ screen: 'start' }, '');
  show('start', false);
  keepOfflineCopy();

  // Asked for once at the start, so "Min plats" and nearest-first search are ready. Failing is fine here.
  readPosition().catch(() => {});

  // Nothing is fetched while the app is in the background.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopRefreshing();
    else if (state.screen === 'results' && state.tripsState === 'ok' && state.when.mode === 'now' && !state.paged) searchTrips({ quiet: true });
  });
}

start();
