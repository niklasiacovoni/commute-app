// Pendla. Start screen with From and To, search as you type, when to travel, the trips found,
// and one trip in detail with its map. The map is loaded only when a trip is opened.

import { distance, formatDistance } from './src/geo.js';
import { describeModes } from './src/stops.js';
import { settings } from './src/store.js';
import { sl } from './src/providers/sl.js';
import { HERE, isHere, rankPlaces, rememberPlace, samePlace } from './src/places.js';
import { clock, formatDuration, fromStockholm, sameMinute, stockholm, whenLabel } from './src/time.js';
import { kindWord, lineColour } from './src/lines.js';
import { icon } from './src/icons.js';
import { FOLLOW_METRO_ZOOM, FOLLOW_ZOOM, MAP_LOADS_A_DAY, createMap, getKey, mapLoadsToday, onAuthFailure, setKey } from './src/map.js';
import { hasCompassEvents, mustAsk, watchHeading } from './src/heading.js';
import { CALLS_A_DAY, callsToday, getTrafiklabKey, setTrafiklabKey, trafiklab } from './src/providers/trafiklab.js';
import { findVehicle, matchRide, newerPosition, rideToFollow } from './src/vehicles.js';
import { branchOf } from './src/metro-net.js';
import { orient } from './src/track.js';
import { tripTrouble } from './src/trouble.js';
import { countdown } from './src/countdown.js';
import { describeBackup, makeBackup, readBackup } from './src/backup.js';
import { allChanges, changeBoard, joinTrips, patternOf, takeOnward, waitMinutes } from './src/connections.js';
import { WALK_LIMIT_MINUTES, joinStops, mergeFromStops, sensibleTrips, sitesNear, stopsFromTrips } from './src/nearby.js';

export const VERSION = '0.22';

const HITS_SHOWN = 8;
const TYPING_PAUSE = 250; // ms without a keystroke before a search is sent
const REFRESH_EVERY = 60000; // an open list of trips "now" is fetched again this often
const LONGEST_WALK_SHOWN = 30; // minutes: a way on foot longer than this is not offered as a trip
const POSITION_FRESH = 30000;
const STOCKHOLM = { lat: 59.3293, lon: 18.0686 };
const SAVED_WITH_NEXT = 4; // this many saved commutes show their next departure on the start screen
const VEHICLE_EVERY = 10000; // how often the vehicle's position is fetched while its trip is open
const MATCH_EVERY = 90000; // how often the feed is asked which trip a ride is, until it is found
const VEHICLE_FROM = 45 * 60000; // a ride further away than this is not looked for yet
const BOARD_EVERY = 120000; // how often a board of departures on the start screen is fetched again
const BOARD_ROWS = 6; // rows on a board before "Visa fler"
const TIGHT_EVERY = 120000; // how often the trips with every change are put together again while the list is open
const FEED_FRESH = 9500; // a list of positions this new is used again, so two followers cost one call
const VEHICLE_IN_VIEW = 12000; // metres: a vehicle nearer the trip than this is brought into the map's view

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

// A cross, for taking something away (the icon set's "close" is a chevron).
const crossEl = (size) => {
  const holder = document.createElement('span');
  holder.innerHTML = `<svg class="icon" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>`;
  return holder.firstChild;
};
// "Lillängen (på Värmdövägen)" is "Lillängen" where room is short.
const shortStop = (name) => name.replace(/\s*\([^)]*\)\s*$/, '') || name;

const state = {
  screen: 'start',
  from: HERE,
  to: null,
  when: { mode: 'now' },
  editing: 'to', // which end the search screen is filling in
  placeFrom: 'start', // the screen the search screen was opened from
  latest: settings.get('latestPlaces', []),
  saved: settings.get('savedTrips', []), // [{ id, name, from, to }]
  savedNext: new Map(), // id -> { at, trip } or { at, problem }: the next departure shown on a saved card
  savedTimer: null,
  boards: new Map(), // id -> { status, trips, at }: the departures of a saved commute shown as a board
  boardsOpen: new Set(), // boards showing more rows
  boardToken: 0,
  boardTimer: null,
  boardTick: null,
  editingSaved: null, // the saved commute a start is being added to
  removed: null, // the saved commute taken away last, for Undo
  position: null, // { lat, lon, at }
  trips: [],
  walking: settings.get('countWalking', false), // times from your door (true) or the ride's own (false)
  allChanges: settings.get('allChanges', false), // the list shows every change, also the ones SL finds too short
  tight: { key: '', status: 'idle', trips: [], at: 0 }, // the trips put together for that, see connections.js
  tightToken: 0,
  change: null, // { index }: which change of the open trip the change screen shows
  tripsState: 'idle', // 'idle' | 'loading' | 'ok' | 'none' | 'error' | 'nolocation' | 'same'
  searchToken: 0,
  paged: false, // earlier or later trips have been added, so the list is no longer just "now"
  loadingMore: null, // 'earlier' | 'later'
  refreshTimer: null,
  typeTimer: null,
  typeToken: 0,
  trip: null, // the trip that is open
  openStops: new Set(), // rides whose stops are folded out, by their place in the trip
  tripTimer: null,
  heroTimer: null,
  map: null,
  mapStarting: false,
  mapBroken: false, // Google refused the key: a new one needs the page to start over
  watch: null,
  follow: true,
  heading: 'off', // 'off' | 'asking' | 'on' | 'denied' | 'unsupported'
  headingSeen: false,
  vehicle: null, // what is known about the vehicle of the ride being followed, see followVehicle
  vehicleRun: 0,
  vehicleTimer: null,
  vehicleShown: '',
  followVehicle: false, // the map keeps the vehicle in its middle (the "Följ bussen" pill)
  lineWanted: false, // the whole metro line is drawn: from "Följ tåget" until the locate button or leaving the trip
  lineShown: null, // the metro line on the map now
  autoFollow: false, // an opened trip follows its vehicle as soon as it is found
  metroLines: new Map(), // metro line -> its whole line from SL (metro-net.js), asked for once
  metroAsked: new Set(),
};

/* ---------- Getting around ---------- */

const SCREENS = ['start', 'place', 'when', 'results', 'trip', 'change', 'saved'];

function show(screen, animate = true) {
  state.screen = screen;
  for (const name of SCREENS) {
    const node = $(`s-${name}`);
    node.hidden = name !== screen;
    node.classList.toggle('enter', animate && name === screen);
  }
  window.scrollTo(0, 0);
  if (screen === 'start') renderStart();
  else {
    stopSavedRefresh();
    stopBoards();
  }
  if (screen === 'saved') renderSavedEdit();
  if (screen === 'change') renderChange();
  if (screen === 'results') renderResultsHead();
  if (screen !== 'results') stopRefreshing();
  if (screen === 'trip') enterTrip();
  else leaveTrip();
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
  let screen = (event.state && event.state.screen) || 'start';
  if (!SCREENS.includes(screen) || (screen === 'trip' && !state.trip)) screen = 'start';
  if (screen === 'change' && !(state.trip && state.trip.tight && state.change)) screen = state.trip ? 'trip' : 'start';
  show(screen, false);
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

// On the trip list the two ends share one line: just the names, an arrow between.
function ftShort(label, place, placeholder, end) {
  const row = el('button', 'ft-row');
  row.type = 'button';
  row.append(el('span', place ? 'ft-name' : 'ft-name empty', place ? place.name : placeholder));
  row.setAttribute('aria-label', `${label}: ${place ? place.name : placeholder}. Ändra`);
  row.addEventListener('click', () => openPlace(end));
  return row;
}

function renderFt(container) {
  const swap = el('button', 'round ft-swap');
  swap.type = 'button';
  swap.setAttribute('aria-label', 'Byt plats på Från och Till');
  swap.append(iconEl('swap', 20));
  swap.addEventListener('click', swapEnds);
  if (container.classList.contains('compact')) {
    container.replaceChildren(ftShort('Från', state.from, 'Varifrån?', 'from'), iconEl('forward', 17), ftShort('Till', state.to, 'Vart?', 'to'), swap);
    return;
  }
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
  const fold = iconEl('open', 18);
  fold.classList.add('quiet');
  button.replaceChildren(iconEl('clock', 19), document.createTextNode(whenLabel(state.when, today())), fold);
}

function renderStart() {
  renderFt($('ft-start'));
  whenButton($('b-when-start'));
  renderSaved();
  loadSavedNext();
  renderBoards();
  loadBoards();
}

function renderResultsHead() {
  renderFt($('ft-results'));
  whenButton($('b-when-results'));
  renderSaveButton();
}

/* ---------- Saved commutes ---------- */

// "Min plats" is saved as itself: a commute from here starts wherever you are when you open it.
const asPlace = (place) => (place && place.kind === 'here' ? HERE : place);
const storeSaved = () => settings.set('savedTrips', state.saved);
const startsOf = (item) => [item.from, ...(item.more || [])];
const routeOf = (item) => `${startsOf(item).map((place) => place.name).join(' / ')} → ${item.to.name}`;
const savedNow = () => state.saved.find((item) => state.from && state.to && item.from.key === state.from.key && item.to.key === state.to.key);

function renderSaveButton() {
  const button = $('b-save');
  button.hidden = !(state.from && state.to);
  button.replaceChildren(iconEl('star', 19), document.createTextNode(savedNow() ? 'Sparad' : 'Spara resan'));
  button.setAttribute('aria-label', savedNow() ? 'Resan är sparad. Visa sparade resor' : 'Spara resan');
}

function saveTrip() {
  if (!state.from || !state.to) return;
  if (savedNow()) {
    go('saved');
    return;
  }
  state.saved = [...state.saved, { id: String(Date.now()), name: `${state.from.name} → ${state.to.name}`, from: state.from, to: state.to }];
  storeSaved();
  renderSaveButton();
}

function openSaved(item) {
  state.from = asPlace(item.from);
  state.to = asPlace(item.to);
  state.when = { mode: 'now' };
  go('results');
  searchTrips();
}

const ridesOf = (trip) => trip.legs.filter((leg) => leg.kind === 'ride');

// The times a trip is shown with. With walking time left out they are the rides' own: when the first one
// leaves and when the last one is there.
function timesOf(trip) {
  const rides = ridesOf(trip);
  if (state.walking || rides.length === 0) return { dep: trip.dep, depPlanned: trip.depPlanned, arr: trip.arr, arrPlanned: trip.arrPlanned, minutes: trip.minutes };
  const first = rides[0];
  const last = rides[rides.length - 1];
  return { dep: first.dep, depPlanned: first.depPlanned, arr: last.arr, arrPlanned: last.arrPlanned, minutes: Math.max(1, Math.round((last.arr - first.dep) / 60000)) };
}

// The big number and what it counts: "Gå om" 4 "min", and on a saved commute when you are there.
// With walking time left out it counts to the ride: "Går om".
function countBox(trip, withArrival, withLive = true) {
  const times = timesOf(trip);
  const count = countdown(state.walking || trip.walkOnly ? trip : { legs: ridesOf(trip), dep: times.dep, arr: times.arr }, Date.now());
  const box = el('span', 'count');
  const label = el('span', 'count-label');
  if (withLive && trip.legs.some((leg) => leg.live)) label.append(el('i', 'live-dot'));
  label.append(document.createTextNode(count.label));
  const number = el('span', count.unit ? 'count-number' : 'count-number plain', count.number);
  if (count.unit) number.append(el('small', '', count.unit));
  box.append(label, number);
  if (withArrival) box.append(el('span', 'count-foot', `framme ${clock(times.arr)}`));
  return box;
}

// A saved commute: its name and what to take on the left, the minutes until you leave on the right.
function savedCard(item, index) {
  const card = el('button', 'saved-card');
  card.type = 'button';
  card.dataset.id = item.id;
  const text = el('span', 'saved-text');
  text.append(el('span', 'saved-name', item.name));
  if (item.name !== routeOf(item)) text.append(el('span', 'saved-route', routeOf(item)));
  card.append(text);
  if (index < SAVED_WITH_NEXT) {
    const next = state.savedNext.get(item.id);
    if (!next) {
      text.append(el('span', 'saved-note', 'Hämtar nästa avgång…'));
    } else if (next.problem) {
      text.append(el('span', 'saved-note', next.problem === 'nolocation' ? 'Din plats behövs för den här resan.' : next.problem === 'none' ? 'Ingen resa just nu.' : 'Nästa avgång kunde inte hämtas.'));
    } else {
      text.append(legParts(next.trip.legs.filter((leg) => leg.kind === 'ride')));
      card.append(countBox(next.trip, true));
    }
  }
  card.addEventListener('click', () => openSaved(item));
  return card;
}

// A commute shown as a board of departures has its own section on top, not a row in the list.
function renderSaved() {
  const listed = state.saved.filter((item) => !item.board);
  $('saved').hidden = listed.length === 0 && state.saved.length > 0;
  $('saved-empty').hidden = state.saved.length > 0;
  $('b-saved-edit').hidden = state.saved.length === 0;
  $('saved-list').replaceChildren(...listed.map(savedCard));
}

/* ---------- A board of departures: every ride from a commute's starts, the next to leave on top ---------- */

const ONWARD_WORD = { metro: 'tåg', train: 'tåg', tram: 'spårvagn', bus: 'buss', ship: 'båt', ferry: 'färja' };

function stopBoards() {
  clearTimeout(state.boardTimer);
  clearInterval(state.boardTick);
  state.boardTimer = null;
  state.boardTick = null;
  state.boardToken += 1;
}

// One departure: when it leaves, the line, the stop and how long until it goes; under it, for a trip with
// a change, when it is at the change, the minutes of the next rides from there and the earliest arrival.
function boardRow(item, trip) {
  const rides = ridesOf(trip);
  const ride = rides[0];
  const row = el('button', 'board-row');
  row.type = 'button';
  const minutes = Math.round((ride.dep - Date.now()) / 60000);
  const soon = el('span', 'board-in');
  if (ride.live) soon.append(el('i', 'live-dot'));
  soon.append(document.createTextNode(minutes < 1 ? 'nu' : minutes < 60 ? `om ${minutes} min` : clock(ride.dep)));
  const line = el('span', 'board-line');
  line.append(el('span', 'board-dep', clock(ride.dep)), lineBadge(ride), el('span', 'board-stop', shortStop(ride.from.name)), soon);
  const on = el('span', 'board-on');
  if (trip.tight) {
    const onward = trip.tight.alternatives[0].slice(0, 3).map((piece) => `:${clock(rideIn(piece).dep).slice(3)}`).join(' ');
    on.append(el('span', '', `${shortStop(ride.to.name)} ${clock(ride.arr)} · ${ONWARD_WORD[rides[1].mode] || 'vidare'} ${onward}`), el('span', '', `tidigast ${clock(rides[rides.length - 1].arr)}`));
  } else {
    on.append(el('span', '', `${rides[rides.length - 1].to.name} ${clock(rides[rides.length - 1].arr)}`), el('span', '', trip.changes ? `${trip.changes} byte${trip.changes > 1 ? 'n' : ''}` : ''));
  }
  row.append(line, on);
  row.addEventListener('click', () => openBoardTrip(item, trip));
  return row;
}

function boardSection(item) {
  const box = el('section', 'board-box');
  const head = el('div', 'sheet-head');
  const edit = el('button', 'button small', 'Ändra');
  edit.type = 'button';
  edit.addEventListener('click', () => go('saved'));
  head.append(el('h2', '', item.name !== routeOf(item) && item.name !== `${item.from.name} → ${item.to.name}` ? item.name : `Till ${item.to.name}`), edit);
  box.append(head, el('p', 'board-sub', `Från ${startsOf(item).map((place) => shortStop(place.name)).join(' eller ')}.`));

  const board = state.boards.get(item.id);
  const upcoming = board ? board.trips.filter((trip) => ridesOf(trip)[0].dep > Date.now() - 30000) : [];
  if (!board || (board.status === 'loading' && upcoming.length === 0)) box.append(statusBox('Hämtar avgångar…'));
  else if (board.status === 'error' && upcoming.length === 0) box.append(statusBox('Avgångarna kunde inte hämtas.', 'Försök igen', () => { state.boards.delete(item.id); loadBoards(); }));
  else if (upcoming.length === 0) box.append(statusBox('Inga avgångar just nu.'));
  else {
    const open = state.boardsOpen.has(item.id);
    const colHead = el('div', 'col-head');
    colHead.append(el('span', '', 'Går'), el('span', '', `Klockan är ${clock(Date.now())}`));
    box.append(colHead, ...upcoming.slice(0, open ? BOARD_ROWS * 3 : BOARD_ROWS).map((trip) => boardRow(item, trip)));
    if (upcoming.length > BOARD_ROWS) {
      const more = el('button', 'more');
      more.type = 'button';
      more.append(document.createTextNode(open ? 'Visa färre' : 'Visa fler'), iconEl(open ? 'close' : 'open', 20));
      more.addEventListener('click', () => {
        if (open) state.boardsOpen.delete(item.id);
        else state.boardsOpen.add(item.id);
        renderBoards();
      });
      box.append(more);
    }
  }
  return box;
}

function renderBoards() {
  $('boards').replaceChildren(...state.saved.filter((item) => item.board).map(boardSection));
}

// Every ride from one start: SL's own trips say which way they go, then every ride along the ways with
// the fewest changes is listed (see connections.js). From a stop, a trip that begins by walking to
// another stop is not one of that stop's rides.
async function ridesFromStart(start, to) {
  const from = await resolveEnd(asPlace(start));
  const when = { mode: 'now' };
  const own = (await sl.trips({ from, to, when }).catch(() => [])).filter((trip) => !trip.walkOnly && (!from.ref || trip.legs[0].kind !== 'walk'));
  if (own.length === 0) return [];
  const fewest = Math.min(...own.map((trip) => trip.changes));
  const origin = from.ref ? { ref: from.ref, name: start.name, lat: from.lat, lon: from.lon, metres: 0, walk: 0 } : null;
  let found = [];
  if (fewest === 0) {
    // Direct rides: the next three, and the three after them.
    const first = await directRides({ from, to, when: sl.whenAt('now', Date.now()) }).catch(() => []);
    const later = first.length ? await directRides({ from, to, when: sl.whenAt('dep', Math.max(...first.map((trip) => trip.dep)) + 60000) }).catch(() => []) : [];
    found = [...first, ...later];
    if (found.length === 0) found = own.filter((trip) => trip.changes === 0);
  } else {
    const ways = new Map();
    own.filter((trip) => trip.changes === fewest).forEach((trip) => {
      const pattern = patternOf(trip);
      if (pattern && !ways.has(pattern.key)) ways.set(pattern.key, pattern);
    });
    for (const pattern of [...ways.values()].slice(0, 2)) {
      found.push(...await allChanges({ pattern, from: from.ref ? { ref: pattern.parts[0].from } : from, to, when, moment: Date.now(), direct: directRides, whenAt: sl.whenAt }));
    }
    if (found.length === 0) found = own;
  }
  return origin ? found.map((trip) => ({ ...trip, start: origin })) : found;
}

// Fair use: a board is fetched when the start screen opens and then every two minutes while it is in
// front; the minutes on it are counted down from what is already there.
async function loadBoards() {
  clearTimeout(state.boardTimer);
  state.boardTimer = null;
  if (state.screen !== 'start' || document.hidden) return;
  const items = state.saved.filter((item) => item.board);
  if (items.length === 0) return;
  if (!state.boardTick) state.boardTick = setInterval(renderBoards, 30000);
  const token = ++state.boardToken;
  for (const item of items) {
    const had = state.boards.get(item.id);
    if (had && Date.now() - had.at < BOARD_EVERY - 5000) continue;
    if (!had) {
      state.boards.set(item.id, { status: 'loading', trips: [], at: 0 });
      renderBoards();
    }
    try {
      const to = await resolveEnd(asPlace(item.to));
      const all = [];
      for (const start of startsOf(item)) {
        all.push(...await ridesFromStart(start, to));
        if (token !== state.boardToken) return;
      }
      const seen = new Set();
      const trips = all.filter((trip) => !seen.has(trip.id) && seen.add(trip.id)).sort((a, b) => ridesOf(a)[0].dep - ridesOf(b)[0].dep);
      state.boards.set(item.id, { status: 'ok', trips, at: Date.now() });
    } catch {
      if (token !== state.boardToken) return;
      state.boards.set(item.id, { status: had && had.trips.length ? 'ok' : 'error', trips: had ? had.trips : [], at: Date.now() - BOARD_EVERY + 30000 });
    }
    if (state.screen === 'start') renderBoards();
  }
  if (state.screen === 'start' && !document.hidden) state.boardTimer = setTimeout(loadBoards, BOARD_EVERY);
}

// A row on a board opens that trip, from that stop, with the board's other trips at hand for the change screen.
function openBoardTrip(item, trip) {
  const start = startsOf(item).find((place) => trip.start && place.name === trip.start.name) || item.from;
  state.from = asPlace(start);
  state.to = asPlace(item.to);
  state.when = { mode: 'now' };
  state.trips = [];
  state.tripsState = 'idle';
  state.searchedFor = '';
  const board = state.boards.get(item.id);
  state.tight = { key: searchKey(), status: 'ok', trips: board ? board.trips.filter((other) => other.tight) : [], at: Date.now() };
  openTrip(trip);
}

function stopSavedRefresh() {
  clearTimeout(state.savedTimer);
  state.savedTimer = null;
}

// Fair use: one request a minute for each of the first few saved commutes, only while the start screen is in front.
async function loadSavedNext() {
  stopSavedRefresh();
  if (state.screen !== 'start' || document.hidden) return;
  const shown = state.saved.filter((item) => !item.board).slice(0, SAVED_WITH_NEXT);
  await Promise.all(shown.map(async (item) => {
    const had = state.savedNext.get(item.id);
    if (had && Date.now() - had.at < REFRESH_EVERY - 5000) return;
    let next;
    try {
      const [from, to] = await Promise.all([resolveEnd(asPlace(item.from)), resolveEnd(asPlace(item.to))]);
      const trips = await sl.trips({ from, to, when: { mode: 'now' } });
      const trip = trips.find((candidate) => !candidate.walkOnly && !candidate.cancelled) || null;
      next = trip ? { at: Date.now(), trip } : { at: Date.now(), problem: 'none' };
    } catch (problem) {
      next = { at: Date.now(), problem: problem.noLocation ? 'nolocation' : problem.noTrips ? 'none' : 'error' };
    }
    state.savedNext.set(item.id, next);
  }));
  if (state.screen !== 'start') return;
  renderSaved();
  if (shown.length) state.savedTimer = setTimeout(loadSavedNext, REFRESH_EVERY);
}

function renderSavedEdit() {
  const rows = state.saved.map((item, index) => {
    const row = el('div', 'edit-row');

    const moves = el('div', 'edit-moves');
    const up = el('button', 'icon-button');
    up.type = 'button';
    up.disabled = index === 0;
    up.setAttribute('aria-label', `Flytta upp ${item.name}`);
    up.append(iconEl('up', 20));
    up.addEventListener('click', () => moveSaved(index, -1));
    const down = el('button', 'icon-button');
    down.type = 'button';
    down.disabled = index === state.saved.length - 1;
    down.setAttribute('aria-label', `Flytta ner ${item.name}`);
    down.append(iconEl('down', 20));
    down.addEventListener('click', () => moveSaved(index, 1));
    moves.append(up, down);

    const text = el('div', 'edit-text');
    const input = document.createElement('input');
    input.type = 'text';
    input.value = item.name;
    input.maxLength = 40;
    input.setAttribute('aria-label', `Namn på resan ${item.name}`);
    input.addEventListener('change', () => {
      item.name = input.value.trim() || routeOf(item);
      input.value = item.name;
      storeSaved();
    });
    text.append(input, el('span', 'edit-route', routeOf(item)));

    // More starts ("from Nacka Forum or Lillängen"), and whether it is a board on the start screen.
    const extra = el('div', 'edit-extra');
    (item.more || []).forEach((place) => {
      const chip = el('span', 'start-chip', place.name);
      const drop = el('button');
      drop.type = 'button';
      drop.setAttribute('aria-label', `Ta bort starten ${place.name}`);
      drop.append(crossEl(16));
      drop.addEventListener('click', () => {
        item.more = item.more.filter((other) => other !== place);
        storeSaved();
        state.boards.delete(item.id);
        renderSavedEdit();
      });
      chip.append(drop);
      extra.append(chip);
    });
    const add = el('button', 'button small', 'Lägg till en start');
    add.type = 'button';
    add.addEventListener('click', () => {
      state.editingSaved = item.id;
      openPlace('start');
    });
    extra.append(add);
    const board = el('label', 'check');
    const tick = document.createElement('input');
    tick.type = 'checkbox';
    tick.checked = item.board === true;
    tick.addEventListener('change', () => {
      item.board = tick.checked;
      storeSaved();
    });
    board.append(tick, el('span', '', 'Visa alla avgångar på startsidan'));
    text.append(extra, board);

    const remove = el('button', 'icon-button danger');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Ta bort ${item.name}`);
    remove.append(iconEl('delete', 22));
    remove.addEventListener('click', () => {
      state.removed = { item, index };
      state.saved = state.saved.filter((other) => other !== item);
      storeSaved();
      renderSavedEdit();
    });

    row.append(moves, text, remove);
    return row;
  });
  $('saved-edit').replaceChildren(...rows);
  $('saved-hint').textContent = state.saved.length
    ? 'Skriv i fältet för att byta namn. Pilarna flyttar resan upp eller ner.'
    : 'Inga sparade resor. Sök en resa och tryck på Spara resan.';
  $('b-saved-undo').hidden = !state.removed;
}

function moveSaved(index, step) {
  const to = index + step;
  if (to < 0 || to >= state.saved.length) return;
  const list = [...state.saved];
  [list[index], list[to]] = [list[to], list[index]];
  state.saved = list;
  storeSaved();
  renderSavedEdit();
}

function undoRemove() {
  if (!state.removed) return;
  const list = [...state.saved];
  list.splice(Math.min(state.removed.index, list.length), 0, state.removed.item);
  state.saved = list;
  state.removed = null;
  storeSaved();
  renderSavedEdit();
}

/* ---------- Typing a place ---------- */

function placeRow(place) {
  const row = el('button', 'place');
  row.type = 'button';
  const mode = place.modes && place.modes[0];
  const badge = el('span', !isHere(place) && mode ? 'place-icon filled' : 'place-icon');
  badge.append(iconEl(isHere(place) ? 'here' : mode || 'pin', 19));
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
  const list = el('div', 'places');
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
  const other = state.editing === 'start' ? null : state.editing === 'from' ? state.to : state.from;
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
  $('place-title').textContent = end === 'from' ? 'Från' : end === 'start' ? 'Start till' : 'Till';
  const input = $('i-place');
  input.value = '';
  renderPlaceStart();
  go('place');
  input.focus(); // straight from the tap, so the iPhone keyboard comes up
}

function pickPlace(place) {
  const { metres, quality, ...kept } = place;
  const chosen = isHere(place) ? HERE : kept;
  if (state.editing === 'start') {
    // One more start for a saved commute.
    const item = state.saved.find((other) => other.id === state.editingSaved);
    if (item && !startsOf(item).some((other) => samePlace(other, chosen))) {
      item.more = [...(item.more || []), chosen];
      storeSaved();
      state.boards.delete(item.id);
    }
    clearTimeout(state.typeTimer);
    state.typeToken += 1;
    history.back();
    return;
  }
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

// A line's badge: its own colour when it has one, else dark on light (an ordinary bus).
// A ride's badge in one piece: the kind's icon on no fill, then the line's number in the line's colour, a hairline
// round the whole badge. The metro's tunnel icon is drawn bigger so it reads apart from a train. Read out as
// one: "Buss 471".
function lineBadge(leg) {
  const badge = el('span', 'kind-badge');
  badge.setAttribute('role', 'img');
  badge.setAttribute('aria-label', `${kindWord(leg.mode, leg.line)} ${leg.line || ''}`.trim());
  const kind = el('span', 'kind-part');
  kind.append(iconEl(leg.mode, leg.mode === 'metro' ? 22 : 18));
  const number = el('span', 'badge', leg.line || '–');
  const colour = lineColour(leg.mode, leg.line, leg.lineName);
  if (colour) number.style.background = colour;
  else number.classList.add('plain');
  badge.append(kind, number);
  return badge;
}

function modeSquare(name, label) {
  const square = el('span', 'mode');
  square.append(iconEl(name, 18, label));
  return square;
}

const walkMinutes = (leg) => Math.max(1, Math.round(leg.seconds / 60));
const walkLength = (leg) => (leg.metres > 0 ? formatDistance(leg.metres) : `${walkMinutes(leg)} min`);

// The parts of a trip in a row: a tile and the distance for a walk, a tile and the line's badge for a ride.
function legParts(legs) {
  const row = el('span', 'trip-legs');
  legs.forEach((leg, index) => {
    if (index > 0) row.append(el('span', 'leg-dot'));
    const part = el('span', 'leg-part');
    if (leg.kind === 'walk') {
      part.append(modeSquare('walk', 'Gå'), el('span', 'walk-box', walkLength(leg)));
    } else {
      part.append(lineBadge(leg));
      if (leg.cancelled) part.append(el('span', 'cancelled', 'Inställd'));
      else if (leg.notices.length) {
        const warning = el('span', 'warn');
        warning.append(iconEl('warning', 20, 'Meddelande om resan'));
        part.append(warning);
      }
    }
    row.append(part);
  });
  return row;
}

// The times in big type and the total, where the first ride leaves from, then each part.
function tripRow(trip) {
  const row = el('button', 'trip');
  row.type = 'button';
  row.addEventListener('click', () => openTrip(trip));

  const times = el('span', 'trip-times');
  const clocks = el('span', 'trip-clock');
  const shownTimes = timesOf(trip);
  clocks.append(clockCell(shownTimes.dep, shownTimes.depPlanned), iconEl('forward', 20), clockCell(shownTimes.arr, shownTimes.arrPlanned));
  times.append(clocks, el('span', 'trip-total', formatDuration(shownTimes.minutes)));
  row.append(times);

  const firstRide = trip.legs.find((leg) => leg.kind === 'ride');
  if (firstRide && state.walking) row.append(el('span', 'trip-from', `${clock(firstRide.dep)} från ${firstRide.from.name}`));
  else if (firstRide) {
    // Walking time left out: the stop, and quietly how far it is.
    const walk = trip.start ? trip.start.walk : trip.legs[0].kind === 'walk' ? walkMinutes(trip.legs[0]) : 0;
    row.append(el('span', 'trip-from', walk ? `${firstRide.from.name} · ${walk} min gång dit` : `Från ${firstRide.from.name}`));
  }

  // In a trip put together here the walk SL counts on at a change is not the wait: the lines under say both.
  // With walking time left out the walks at the ends are not parts of the trip either.
  const edge = (index) => index === 0 || index === trip.legs.length - 1;
  const shown = trip.legs.filter((leg, index) => leg.kind === 'ride' || (edge(index) ? state.walking : !trip.tight));
  row.append(legParts(shown));
  if (trip.tight) row.append(changeLines(trip));
  return row;
}

const rideIn = (piece) => piece.legs.find((leg) => leg.kind === 'ride');

// Under a trip put together here: how long each change is, what SL counts on, and what leaves after it.
function changeLines(trip) {
  const box = el('span', 'trip-changes');
  const last = trip.tight.changes.length - 1;
  trip.tight.changes.forEach((change, index) => {
    const line = el('span', 'trip-change');
    if (change.tight) line.append(iconEl('warning', 18, 'Snävt byte'));
    line.append(el('b', '', `Byte ${change.wait} min vid ${change.stop}`));
    if (change.slWalk !== null) line.append(el('span', 'quiet', `SL räknar med ${change.slWalk}`));
    box.append(line);
    const later = trip.tight.alternatives[index].slice(1, 3).map((piece) => (index === last ? `${clock(rideIn(piece).dep)} → ${clock(piece.arr)}` : clock(rideIn(piece).dep)));
    if (later.length) box.append(el('span', 'trip-later', `Senare avgångar: ${later.join(' · ')}`));
  });
  return box;
}

function moreButton(direction) {
  const button = el('button', 'more');
  button.type = 'button';
  const busy = state.loadingMore === direction;
  button.disabled = Boolean(state.loadingMore);
  button.append(iconEl(direction === 'earlier' ? 'up' : 'down', 18), document.createTextNode(busy ? 'Hämtar…' : direction === 'earlier' ? 'Tidigare resor' : 'Senare resor'));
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
  renderChangesPick();
  if (state.tripsState !== 'ok') {
    box.replaceChildren(statusBox(...messages[state.tripsState]));
    return;
  }
  const head = el('div', 'col-head');
  head.append(el('span', '', state.walking ? 'Tiderna är från dörr till mål' : 'Tiderna är bussens och tågets'), el('span', '', state.when.mode === 'arr' ? `Framme senast ${state.when.time}` : ''));
  if (!state.allChanges) {
    // Asked for from several stops, earlier and later would have to be asked from each: left out for now.
    const paging = !state.trips.some((trip) => trip.start);
    box.replaceChildren(head, ...(paging ? [moreButton('earlier')] : []), ...state.trips.map(tripRow), ...(paging ? [moreButton('later')] : []));
    return;
  }
  // Every change: the list is put together here. Until it is ready SL's own trips stand in.
  const ready = state.tight.status === 'ok' && state.tight.key === searchKey();
  const top = [];
  if (!ready && state.tight.status === 'error') top.push(statusBox('Alla byten kunde inte hämtas. SL:s förslag visas så länge.', 'Försök igen', () => loadAllChanges()));
  else if (!ready) top.push(statusBox('Sätter ihop alla byten…'));
  box.replaceChildren(head, ...top, ...tripsListed().map(tripRow));
}

/* ---------- Every change, also the tight ones ---------- */

const whenMoment = () => (state.when.mode === 'now' ? Date.now() : fromStockholm(`${state.when.date}T${state.when.time}:00`));
// Direct rides between two places. The same question within a minute and a half gets the same answer,
// so two buses reaching a change in the same minute, or two stops sharing the way on, cost one question.
const directAsked = new Map();
function directRides(question) {
  const end = (place) => place.ref || `${place.lat},${place.lon}`;
  const key = `${end(question.from)}>${end(question.to)}@${question.when.mode}${question.when.date || ''}${question.when.time || ''}`;
  const had = directAsked.get(key);
  if (had && Date.now() - had.at < 90000) return had.answer;
  if (directAsked.size > 400) directAsked.clear();
  const answer = sl.trips({ ...question, direct: true });
  directAsked.set(key, { at: Date.now(), answer });
  answer.catch(() => directAsked.delete(key));
  return answer;
}

// A trip whose walk to the first stop is longer than a quarter of an hour is not offered.
const firstWalkOk = (trip) => trip.walkOnly || trip.legs[0].kind !== 'walk' || trip.legs[0].seconds <= WALK_LIMIT_MINUTES * 60 + 30;

/**
 * The trips for a search. With walking time left out and a start that is not a stop (your position, an
 * address), the trips are asked for from every stop within a quarter of an hour's walk instead of letting
 * SL pick one: every bus you could take, also one you would have to run for.
 */
async function tripsFrom(from, to, when) {
  const own = sl.trips({ from, to, when }).then((trips) => tripsToShow(trips).filter(firstWalkOk));
  if (!state.walking && !from.ref) {
    // The stops SL itself would walk you to (with its real walking times), then the nearest others.
    const [chosen, near] = await Promise.all([
      own.then((trips) => stopsFromTrips(trips), () => []),
      sl.sites().then((sites) => sitesNear(sites, from), () => []),
    ]);
    const stops = joinStops(chosen, near);
    if (stops.length) {
      const lists = await Promise.all(stops.map((stop) => sl.trips({ from: stop, to, when }).catch(() => [])));
      const merged = sensibleTrips(mergeFromStops(stops, lists));
      if (merged.length) return merged;
    }
  }
  return own;
}

// What the list shows: SL's trips, or with every change the trips put together here plus SL's direct ones.
function tripsListed() {
  if (!(state.allChanges && state.tight.status === 'ok' && state.tight.key === searchKey())) return state.trips;
  const made = new Set(state.tight.trips.map((trip) => trip.tight.key));
  // A trip of SL's with a change stays only when nothing could be put together along its way.
  const kept = state.trips.filter((trip) => {
    const pattern = patternOf(trip);
    return !pattern || !made.has(pattern.key);
  });
  const all = [...kept, ...state.tight.trips];
  return state.when.mode === 'arr' ? all.sort((a, b) => b.dep - a.dep || a.arr - b.arr) : all.sort((a, b) => a.arr - b.arr || a.dep - b.dep);
}

// The switch shows when it has something to offer: a trip with a change, or when it is already on.
function renderChangesPick() {
  const useful = state.tripsState === 'ok' && (state.allChanges || state.trips.some((trip) => trip.changes > 0));
  $('changes-pick').hidden = !useful;
  document.querySelectorAll('[data-changes]').forEach((button) => {
    button.setAttribute('aria-pressed', String((button.dataset.changes === 'all') === state.allChanges));
  });
  document.querySelectorAll('[data-walking]').forEach((button) => {
    button.setAttribute('aria-pressed', String((button.dataset.walking === 'on') === state.walking));
  });
}

// Walking time counted in or left out: the search is made again, since it is asked for differently.
function pickWalking(mode) {
  state.walking = mode === 'on';
  settings.set('countWalking', state.walking);
  state.tight = { key: '', status: 'idle', trips: [], at: 0 };
  searchTrips();
}

function pickChanges(mode) {
  state.allChanges = mode === 'all';
  settings.set('allChanges', state.allChanges);
  if (state.allChanges) loadAllChanges();
  else {
    state.tightToken += 1;
    renderTrips();
    keepRefreshing();
  }
}

/**
 * Puts together every trip along the ways SL's own trips take: a handful of questions to SL's planner
 * for each way (see connections.js). Asked for when the switch is on, and again at most every two minutes.
 */
async function loadAllChanges({ quiet = false } = {}) {
  const key = searchKey();
  const token = ++state.tightToken;
  // The ways SL's own trips take, the ones with the fewest changes first. Four ways at most: each costs
  // a handful of questions.
  const ways = new Map();
  [...state.trips].sort((a, b) => a.changes - b.changes).forEach((trip) => {
    const pattern = patternOf(trip);
    if (pattern && !ways.has(pattern.key)) ways.set(pattern.key, { pattern, start: trip.start || null });
  });
  const patterns = [...ways.values()].slice(0, 4);
  if (!quiet || state.tight.key !== key) {
    state.tight = { key, status: 'loading', trips: [], at: 0 };
    renderTrips();
  }
  try {
    const [from, to] = await Promise.all([resolveEnd(state.from), resolveEnd(state.to)]);
    const found = [];
    for (const { pattern, start } of patterns) {
      // With walking time left out each way starts at its own first stop, not at your door.
      const origin = state.walking ? from : { ref: pattern.parts[0].from };
      const made = await allChanges({ pattern, from: origin, to, when: state.when, moment: whenMoment(), direct: directRides, whenAt: sl.whenAt });
      if (token !== state.tightToken) return;
      found.push(...made.map((trip) => (start && !state.walking ? { ...trip, start } : trip)));
    }
    state.tight = { key, status: 'ok', trips: found, at: Date.now() };
  } catch {
    if (token !== state.tightToken) return;
    if (quiet && state.tight.status === 'ok') return; // a missed refresh keeps the list that is there
    state.tight = { key, status: 'error', trips: [], at: 0 };
  }
  if (state.screen === 'results') renderTrips();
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
    const trips = await tripsFrom(from, to, state.when);
    if (token !== state.searchToken) return;
    state.trips = trips;
    state.tripsState = trips.length ? 'ok' : 'none';
    // With every change shown, the trips are put together again for a new search, and for the same one
    // at most every two minutes (it takes several questions to SL).
    if (state.allChanges && trips.length && (state.tight.key !== searchKey() || Date.now() - state.tight.at >= TIGHT_EVERY)) loadAllChanges({ quiet });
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
  // Asked for from several stops a refresh is several questions: half as often.
  state.refreshTimer = setTimeout(() => searchTrips({ quiet: true }), state.trips.some((trip) => trip.start) ? REFRESH_EVERY * 2 : REFRESH_EVERY);
}

/* ---------- One trip ---------- */

const PLATFORM_WORD = { metro: 'Spår', train: 'Spår', tram: 'Spår', bus: 'Läge', ship: 'Brygga', ferry: 'Brygga' };
const RIDE_WORD = { metro: 'Tunnelbana', train: 'Pendeltåg', tram: 'Spårvagn', bus: 'Buss', ship: 'Båt', ferry: 'Färja' };
const CROWDING = { EMPTY: 'Nästan tomt', MANY_SEATS: 'Gott om sittplatser', FEW_SEATS: 'Få sittplatser', STANDING_ONLY: 'Endast ståplats', CRUSHED: 'Mycket trångt', FULL: 'Fullt' };
const themeColour = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const hasSpot = (point) => Boolean(point) && typeof point.lat === 'number' && typeof point.lon === 'number';

function openTrip(trip) {
  state.trip = trip;
  state.openStops = new Set();
  state.follow = true;
  state.followVehicle = false;
  state.lineWanted = false;
  state.autoFollow = true;
  if (settings.get('headingWanted', false)) startHeading(); // straight from the tap, as an iPhone asks for
  go('trip');
}

// The left of a card: when it starts, how long it takes, when it ends.
function timesColumn(leg, minutes) {
  const column = el('div', 'lc-times');
  const top = el('div', 'lc-top-time');
  top.append(clockCell(leg.dep, leg.depPlanned), el('span', 'lc-dur', `${minutes} min`));
  column.append(top, clockCell(leg.arr, leg.arrPlanned));
  return column;
}

// The line down a card: dotted for a walk, a solid bar in the line's colour for a ride.
function lineColumn(kind, colour) {
  const column = el('div', `lc-line ${kind}`);
  if (colour) column.style.color = colour;
  column.append(el('i', 'ring'), el('i', 'bar'), el('i', 'ring'));
  return column;
}

function walkCard(leg, index, trip) {
  const last = index === trip.legs.length - 1;
  const card = el('div', 'leg-card');
  const body = el('div', 'lc-body');

  const top = el('div', 'lc-top');
  top.append(el('b', 'lc-stop', index === 0 && state.from ? state.from.name : leg.from.name), modeSquare('walk', 'Gå'));
  body.append(top, el('span', 'lc-sub', `Gå ${walkLength(leg)}`));

  // Turn-by-turn directions are Google Maps' job: a plain link, which costs nothing.
  // To a station they end at its entrance, not at the platform under the ground.
  const target = !last && hasSpot(leg.door) ? leg.door : leg.to;
  if (hasSpot(target)) {
    const link = el('a', 'link', 'Vägbeskrivning i Google Maps');
    link.href = `https://www.google.com/maps/dir/?api=1&destination=${target.lat},${target.lon}&travelmode=walking`;
    link.target = '_blank';
    link.rel = 'noopener';
    body.append(link);
  }
  body.append(el('b', 'lc-stop end', last && state.to ? state.to.name : leg.to.name));

  card.append(timesColumn(leg, walkMinutes(leg)), lineColumn('walk'), body);
  return card;
}

function rideCard(leg, index) {
  const card = el('div', 'leg-card');
  const body = el('div', 'lc-body');
  const word = RIDE_WORD[leg.mode] || 'Linje';

  const top = el('div', 'lc-top');
  const icons = el('span', 'lc-icons');
  icons.append(lineBadge(leg));
  top.append(el('b', 'lc-stop', leg.from.name), icons);
  body.append(top);

  if (leg.cancelled) body.append(el('span', 'cancelled', 'Inställd'));
  const facts = el('div', 'lc-facts');
  // A bus stand named like its stop says nothing new.
  if (leg.platform && leg.platform !== leg.from.name) facts.append(el('span', 'lc-place', `${PLATFORM_WORD[leg.mode] || 'Läge'} ${leg.platform}`));
  if (CROWDING[leg.crowding]) {
    const chip = el('span', 'chip-quiet');
    chip.append(iconEl('crowd', 15), document.createTextNode(CROWDING[leg.crowding]));
    facts.append(chip);
  }
  if (facts.childNodes.length) body.append(facts);
  body.append(el('span', 'lc-sub', `${word} ${leg.line}${leg.direction ? ` mot ${leg.direction}` : ''}`));

  if (state.vehicle && state.vehicle.index === index) {
    const words = vehicleWords();
    if (words) body.append(el('p', state.vehicle.status === 'found' ? 'leg-live on' : 'leg-live', words));
  }

  leg.notices.forEach((notice) => {
    const box = el('div', 'notice');
    box.append(iconEl('warning', 18, 'Meddelande'), el('p', '', notice.text));
    body.append(box);
  });

  const between = leg.stops.slice(1, -1);
  if (between.length) {
    const open = state.openStops.has(index);
    const toggle = el('button', 'link');
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', String(open));
    toggle.append(document.createTextNode(`${open ? 'Dölj' : 'Visa'} ${between.length} ${between.length === 1 ? 'hållplats' : 'hållplatser'}`), iconEl(open ? 'close' : 'open', 20));
    toggle.addEventListener('click', () => {
      if (open) state.openStops.delete(index);
      else state.openStops.add(index);
      renderTrip();
    });
    body.append(toggle);
    if (open) {
      const list = el('ul', 'stops');
      between.forEach((stop) => {
        const item = el('li');
        item.append(el('time', '', stop.time ? clock(stop.time) : ''), el('span', '', stop.name));
        list.append(item);
      });
      body.append(list);
    }
  }

  body.append(el('b', 'lc-stop end', leg.to.name));

  const minutes = Math.max(1, Math.round((leg.arr - leg.dep) / 60000));
  card.append(timesColumn(leg, minutes), lineColumn('ride', lineColour(leg.mode, leg.line, leg.lineName)), body);
  return card;
}

// Back to the list, searched again from now: what the trouble notice offers.
function otherTrips() {
  state.when = { mode: 'now' };
  state.tripsState = 'idle'; // so the list is searched again, not shown as it was
  history.back();
}

// A change in a trip put together here: how long it is, what SL counts on, and the ride you aim for.
function changeBlock(trip, index, ride) {
  const change = trip.tight.changes[index];
  const box = el('div', 'transfer change');
  const head = el('div', 'change-head');
  head.append(el('span', 'transfer-time', `${change.wait} min`), iconEl('down', 18), el('b', '', `Byte till ${(RIDE_WORD[ride.mode] || 'nästa linje').toLowerCase()}`));
  box.append(head);
  if (change.slWalk !== null) {
    const note = el('p', change.tight ? 'change-note tight' : 'change-note');
    if (change.tight) note.append(iconEl('warning', 18, 'Snävt byte'));
    note.append(el('span', '', `${change.tight ? 'Snävt byte. ' : ''}SL räknar med ${change.slWalk} min gång här.`));
    box.append(note);
  }

  const options = trip.tight.alternatives[index];
  const before = rideIn(trip.tight.pieces[index]);
  const chosen = rideIn(trip.tight.pieces[index + 1]);
  const lastChange = index === trip.tight.changes.length - 1;
  if (options.length > 1) {
    box.append(el('span', 'change-label', 'Avgången du siktar på'));
    const list = el('div', 'change-options');
    options.forEach((piece) => {
      const onward = rideIn(piece);
      const row = el('button', 'change-option');
      row.type = 'button';
      row.setAttribute('aria-pressed', String(onward.dep === chosen.dep && onward.line === chosen.line));
      const to = el('span', 'change-to', lastChange ? `framme ${clock(piece.arr)}` : `${onward.to.name} ${clock(onward.arr)}`);
      if (lastChange && trip.tight.deadline !== null && piece.arr > trip.tight.deadline + 59999) to.append(el('span', 'late', ' · för sent'));
      row.append(el('i', 'radio'), el('span', 'change-time', clock(onward.dep)), lineBadge(onward), to, el('span', 'change-wait', `${waitMinutes(before.arr, onward.dep)} min`));
      row.addEventListener('click', () => aimFor(trip, index, piece));
      list.append(row);
    });
    box.append(list);
  }
  const whole = el('button', 'link', 'Visa hela bytet');
  whole.type = 'button';
  const arrow = iconEl('forward', 18);
  arrow.classList.add('quiet');
  whole.append(arrow);
  whole.addEventListener('click', () => {
    state.change = { index };
    go('change');
  });
  box.append(whole);
  return box;
}

// The direct rides of one part of a trip's way, leaving at or after a moment.
function onwardAsker(pattern) {
  return async (part, after) => {
    const lastPart = part === pattern.parts.length - 1;
    const to = lastPart ? await resolveEnd(state.to) : { ref: pattern.parts[part].to };
    return directRides({ from: { ref: pattern.parts[part].from }, to, when: sl.whenAt('dep', after) });
  };
}

// Another ride at a change: the open trip becomes the same trip with that ride, and what follows it.
async function aimFor(trip, index, piece) {
  let next = null;
  try {
    next = await takeOnward(trip, index, piece, onwardAsker(trip.tight.pattern));
  } catch {
    next = null;
  }
  if (!next) return false;
  state.trip = trip.start ? { ...next, start: trip.start } : next;
  state.openStops = new Set();
  if (state.screen === 'trip') {
    renderTrip();
    drawTripOnMap(true);
    followVehicle();
  }
  return true;
}

/* ---------- The change by itself ---------- */

function renderChange() {
  const trip = state.trip;
  const index = state.change ? state.change.index : 0;
  if (!trip || !trip.tight || !trip.tight.changes[index]) return;
  const change = trip.tight.changes[index];
  const lastChange = index === trip.tight.changes.length - 1;
  $('change-title').textContent = `Byte vid ${change.stop}`;
  $('change-hint').textContent = 'De som kommer fram och de närmaste avgångarna efter var och en, i tidsordning. Tryck på avgången du vill ta.';
  $('change-head').textContent = `Tid vid ${change.stop}`;

  // Every trip along the same way, the open one too (it may aim for a ride the list does not).
  // Trips from another start that reach this change and go on the same way belong here too.
  const onwardWay = (one) => one.tight.pattern.parts.slice(index + 1).map((part) => `${part.from}>${part.to}`).join('|');
  const same = [...state.tight.trips.filter((other) => other.tight.changes[index] && onwardWay(other) === onwardWay(trip)), trip];
  const mine = { arrive: rideIn(trip.tight.pieces[index]), leave: rideIn(trip.tight.pieces[index + 1]) };
  const rows = changeBoard(same, index).map((row) => {
    if (row.kind === 'arrive') {
      const line = el('div', 'board-arrive');
      const text = el('span', 'board-text');
      text.append(el('b', '', `${VEHICLE_NOUN[row.ride.mode] || 'Fordonet'} är framme`), el('span', '', `Från ${shortStop(row.ride.from.name)} ${clock(row.ride.dep)}`));
      line.append(el('span', 'board-time', clock(row.at)), lineBadge(row.ride), text);
      return line;
    }
    const button = el('button', 'board-leave');
    button.type = 'button';
    const from = rideIn(row.from.tight.pieces[index]);
    button.setAttribute('aria-pressed', String(from.dep === mine.arrive.dep && from.line === mine.arrive.line && row.ride.dep === mine.leave.dep && row.ride.line === mine.leave.line));
    const to = el('span', 'change-to', `${row.ride.to.name} ${clock(row.ride.arr)}`);
    if (lastChange && trip.tight.deadline !== null && row.piece.arr > trip.tight.deadline + 59999) to.append(el('span', 'late', ' · för sent'));
    button.append(el('span', 'board-time', clock(row.at)), lineBadge(row.ride), to, el('span', 'change-wait', `${row.wait} min`));
    button.addEventListener('click', async () => {
      if (await aimFor(row.from, index, row.piece)) history.back();
    });
    return button;
  });
  $('change-board').replaceChildren(...rows);
}

// Between two cards: how long you wait or walk, and what you change to.
function transferRow(minutes, ride) {
  const row = el('div', 'transfer');
  const missed = minutes < 0;
  if (missed) row.classList.add('missed');
  row.append(
    el('span', 'transfer-time', minutes >= 1 ? `${minutes} min` : ''),
    iconEl('down', 18),
    el('span', '', missed ? 'Bytet hinns inte' : `Byte till ${(RIDE_WORD[ride.mode] || 'nästa linje').toLowerCase()}`),
  );
  return row;
}

// The number on top of the trip: minutes until you leave, then minutes until you are there.
function renderHero() {
  if (state.trip) $('trip-hero').replaceChildren(countBox(state.trip, false, false));
}

function renderTrip() {
  const trip = state.trip;
  if (!trip) return;

  $('trip-route').textContent = `${state.from ? state.from.name : trip.legs[0].from.name} → ${state.to ? state.to.name : trip.legs[trip.legs.length - 1].to.name}`;
  renderHero();
  // Under the big number, in plain words: how long the trip takes and how many changes. The clock times are
  // in the parts below.
  const changes = trip.changes === 0 ? 'Inga byten' : trip.changes === 1 ? '1 byte' : `${trip.changes} byten`;
  const fact = (name, text) => {
    const part = el('span', 'summary-part');
    part.append(iconEl(name, 19), document.createTextNode(text));
    return part;
  };
  $('trip-summary').replaceChildren(fact('clock', `${formatDuration(timesOf(trip).minutes)} resa`), fact('transfer', changes));

  // Late, cancelled, or a change that cannot be made: said plainly on top, with a way to other trips.
  const trouble = tripTrouble(trip);
  const alert = $('trip-alert');
  alert.hidden = !trouble;
  if (trouble) {
    const others = el('button', 'button', 'Visa andra resor');
    others.type = 'button';
    others.addEventListener('click', otherTrips);
    const words = el('div', 'alert-words');
    words.append(iconEl('warning', 20), el('p', '', trouble.text));
    alert.className = `alert ${trouble.kind}`;
    alert.replaceChildren(words, others);
  }

  // As in the SL app: a card for the walk at each end and for every ride, and between two cards a line
  // saying how long the change takes. A walk between two rides is part of that change, not a card.
  const parts = [];
  let previous = null;
  trip.legs.forEach((leg, index) => {
    const edgeWalk = leg.kind === 'walk' && (index === 0 || index === trip.legs.length - 1);
    if (leg.kind === 'walk' && !edgeWalk) return;
    if (leg.kind === 'ride' && previous) {
      const minutes = Math.round((leg.dep - previous.arr) / 60000);
      // Straight from the walk onto the ride with no wait is not worth a line of its own.
      if (trip.tight) parts.push(changeBlock(trip, trip.legs.slice(0, index).filter((other) => other.kind === 'ride').length - 1, leg));
      else if (previous.kind === 'ride' || minutes >= 1) parts.push(transferRow(minutes, leg));
    }
    parts.push(leg.kind === 'walk' ? walkCard(leg, index, trip) : rideCard(leg, index));
    previous = leg;
  });
  if (trip.start && trip.start.walk > 0 && !state.walking) parts.unshift(walkNote(trip.start));
  $('trip-legs').replaceChildren(...parts);
}

// With walking time left out: where the first stop is and about how far, with the way there one tap away.
function walkNote(start) {
  const box = el('div', 'walk-note');
  box.append(modeSquare('walk', 'Gå'), el('span', '', `${start.name}: cirka ${start.walk} min gång`));
  const link = el('a', 'link', 'Vägbeskrivning');
  link.href = `https://www.google.com/maps/dir/?api=1&destination=${start.lat},${start.lon}&travelmode=walking`;
  link.target = '_blank';
  link.rel = 'noopener';
  box.append(link);
  return box;
}

/* ---------- The trip on the map ---------- */

function mapNote(text, actionLabel, action) {
  $('map-note-text').textContent = text;
  const button = $('map-note-action');
  button.hidden = !actionLabel;
  button.textContent = actionLabel || '';
  button.onclick = action || null;
  $('map-note').hidden = false;
  $('b-locate').hidden = true;
  $('b-follow').hidden = true;
}

// What to draw for a trip: a line for each leg and a dot for each stop.
function tripDrawing(trip) {
  const walkColour = themeColour('--accent');
  const lines = [];
  const dots = [];
  trip.legs.forEach((leg) => {
    const walk = leg.kind === 'walk';
    const colour = walk ? walkColour : lineColour(leg.mode, leg.line, leg.lineName) || '#141414';
    // SL gives no line for some walks: a straight one between its ends is better than nothing.
    const path = leg.path.length > 1 ? leg.path : [leg.from, leg.to].filter(hasSpot);
    lines.push({ path, colour, walk });
    if (!walk) {
      leg.stops.forEach((stop, index) => {
        const edge = index === 0 || index === leg.stops.length - 1;
        dots.push({ lat: stop.lat, lon: stop.lon, kind: edge ? 'change' : 'stop', colour, label: stop.name });
      });
    }
  });
  const last = trip.legs[trip.legs.length - 1];
  const goal = last.path.length ? last.path[last.path.length - 1] : last.to;
  if (hasSpot(goal)) dots.push({ lat: goal.lat, lon: goal.lon, kind: 'end', label: 'Mål' });
  return { lines, dots };
}

// The points that must be in view to see the whole trip.
function tripPoints(trip) {
  const points = [];
  trip.legs.forEach((leg) => {
    const path = leg.path.length > 1 ? leg.path : [leg.from, leg.to].filter(hasSpot);
    path.forEach((point, index) => {
      if (index % 8 === 0 || index === path.length - 1) points.push(point);
    });
  });
  return points;
}

function drawTripOnMap(fit) {
  if (!state.map || !state.trip) return;
  const { lines, dots } = tripDrawing(state.trip);
  state.map.drawTrip(lines, dots);
  if (state.position) state.map.setUser(state.position.lat, state.position.lon);
  if (fit) state.map.show(tripPoints(state.trip));
}

async function showTripMap() {
  if (state.map) {
    $('map-note').hidden = true;
    $('b-locate').hidden = false;
    drawTripOnMap(true);
    showVehicle();
    return;
  }
  if (state.mapStarting) return;
  if (state.mapBroken) {
    mapNote('Google godkände inte nyckeln, eller så är dagens kartladdningar slut.', 'Öppna inställningar', openSettings);
    return;
  }
  if (!getKey()) {
    mapNote('Lägg in din Google-nyckel i inställningarna för att se resan på kartan.', 'Öppna inställningar', openSettings);
    return;
  }
  // The app holds itself to the daily limit too, so the count can never run past it.
  if (mapLoadsToday() >= MAP_LOADS_A_DAY) {
    mapNote(`Dagens ${MAP_LOADS_A_DAY} kartladdningar är slut. Kartan är tillbaka i morgon. Resan står här under som vanligt.`);
    return;
  }
  if (!navigator.onLine) {
    mapNote('Ingen anslutning. Kartan visas när nätet är tillbaka.', 'Försök igen', showTripMap);
    return;
  }
  state.mapStarting = true;
  try {
    const centre = tripPoints(state.trip)[0] || state.position || STOCKHOLM;
    // One map for the whole time the app is open: opening other trips redraws it and costs nothing more.
    state.map = await createMap($('map'), { lat: centre.lat, lon: centre.lon });
    state.map.onUserDrag(() => {
      state.follow = false;
      $('b-locate').classList.remove('on');
      if (state.followVehicle) setFollowVehicle(false);
      state.autoFollow = false;
    });
    $('map-note').hidden = true;
    $('b-locate').hidden = false;
    $('b-locate').classList.toggle('on', state.follow);
    if (state.screen === 'trip') {
      drawTripOnMap(true);
      showVehicle();
    }
  } catch {
    mapNote('Kartan kunde inte laddas.', 'Försök igen', showTripMap);
  } finally {
    state.mapStarting = false;
  }
}

onAuthFailure(() => {
  state.map = null;
  state.mapBroken = true;
  mapNote('Google godkände inte nyckeln, eller så är dagens kartladdningar slut.', 'Öppna inställningar', openSettings);
});

// While a trip is open the phone's position is followed, to show you on the map. It stops when you leave.
function watchPosition() {
  if (state.watch !== null || !('geolocation' in navigator)) return;
  state.watch = navigator.geolocation.watchPosition(
    (found) => {
      state.position = { lat: found.coords.latitude, lon: found.coords.longitude, at: Date.now() };
      if (state.map && state.screen === 'trip') state.map.setUser(state.position.lat, state.position.lon);
    },
    () => {},
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 },
  );
}

function stopWatchingPosition() {
  if (state.watch !== null) navigator.geolocation.clearWatch(state.watch);
  state.watch = null;
}

// An open trip is fetched again once a minute until it has arrived, so late running shows.
async function refreshTrip() {
  const trip = state.trip;
  if (!trip || state.screen !== 'trip' || document.hidden) return;
  if (trip.tight) {
    try {
      const again = await freshTightTrip(trip);
      if (again && state.trip === trip && state.screen === 'trip') {
        state.trip = again;
        renderTrip();
        drawTripOnMap(false);
      }
    } catch {
      // The trip stays as it was shown.
    }
    keepTripFresh();
    return;
  }
  try {
    // A trip asked for from one of the stops near you is asked for from that stop again.
    const [from, to] = await Promise.all([trip.start ? { ref: trip.start.ref } : resolveEnd(state.from), resolveEnd(state.to)]);
    const found = (await sl.trips({ from, to, when: sl.whenAt('dep', (trip.depPlanned || trip.dep) - 60000) })).find((other) => other.id === trip.id);
    const again = found && trip.start ? { ...found, start: trip.start } : found;
    if (again && state.trip === trip && state.screen === 'trip') {
      state.trip = again;
      state.trips = state.trips.map((other) => (other.id === again.id ? again : other));
      renderTrip();
      drawTripOnMap(false);
    }
  } catch {
    // The trip stays as it was shown.
  }
  keepTripFresh();
}

// A trip put together here is refreshed ride by ride: each is asked for again and its live times taken.
async function freshTightTrip(trip) {
  const { pattern, pieces, alternatives, deadline } = trip.tight;
  const [from, to] = await Promise.all([trip.start ? { ref: pattern.parts[0].from } : resolveEnd(state.from), resolveEnd(state.to)]);
  const last = pattern.parts.length - 1;
  const fresh = await Promise.all(pieces.map(async (piece, part) => {
    const ride = rideIn(piece);
    const found = await directRides({
      from: part === 0 ? from : { ref: pattern.parts[part].from },
      to: part === last ? to : { ref: pattern.parts[part].to },
      when: sl.whenAt('dep', (piece.depPlanned || piece.dep) - 60000),
    }).catch(() => []);
    return found.find((other) => rideIn(other).depPlanned === ride.depPlanned && rideIn(other).line === ride.line) || piece;
  }));
  const again = joinTrips(fresh, pattern, alternatives, deadline);
  return trip.start ? { ...again, start: trip.start } : again;
}

function keepTripFresh() {
  clearTimeout(state.tripTimer);
  state.tripTimer = null;
  if (state.screen !== 'trip' || !state.trip || document.hidden || state.trip.arr < Date.now()) return;
  state.tripTimer = setTimeout(refreshTrip, REFRESH_EVERY);
}

/* ---------- The vehicle of the ride ---------- */

const VEHICLE_NOUN = { metro: 'Tåget', train: 'Tåget', tram: 'Vagnen', bus: 'Bussen', ship: 'Båten', ferry: 'Färjan' };

// What is said under the ride about its vehicle.
function vehicleWords() {
  const follow = state.vehicle;
  if (!follow || !state.trip) return '';
  const ride = state.trip.legs[follow.index];
  if (!ride) return '';
  const noun = VEHICLE_NOUN[ride.mode] || 'Fordonet';
  const found = follow.found;
  switch (follow.status) {
    case 'looking': return 'Letar efter fordonet…';
    case 'nokey': return 'Lägg in en Trafiklab-nyckel i inställningarna för att se var fordonet är.';
    case 'early': return 'Var fordonet är visas när det är mindre än 45 min kvar.';
    case 'waiting': return `${noun} har inte börjat den här turen än.`;
    case 'unknown': return 'SL sänder ingen position för den här turen.';
    case 'nopos': return `${noun} sänder ingen position just nu.`;
    case 'limit': return 'Dagens gräns för positionshämtningar är nådd.';
    case 'badkey': return 'Trafiklab godkände inte nyckeln. Kontrollera den i inställningarna.';
    case 'error': return 'Positionen kunde inte hämtas just nu.';
    case 'found': {
      // Before you are on board: how far it is from your stop. After: how far to where you get off.
      const onBoard = Date.now() >= ride.dep;
      const target = onBoard ? ride.to : ride.from;
      const far = hasSpot(target) ? formatDistance(distance(found.lat, found.lon, target.lat, target.lon)) : '';
      const where = far ? `${noun} är ${far} från ${target.name}` : `${noun} syns på kartan`;
      const old = found.time && Date.now() - found.time > 60000 ? ` · position från ${clock(found.time)}` : '';
      return where + old;
    }
    default: return '';
  }
}

function showVehicle() {
  const follow = state.vehicle;
  const ride = follow && state.trip ? state.trip.legs[follow.index] : null;
  if (state.map) {
    state.map.setVehicle(
      follow && follow.status === 'found' && ride
        ? {
            lat: follow.found.lat,
            lon: follow.found.lon,
            time: follow.found.time,
            bearing: follow.found.bearing,
            mode: ride.mode,
            track: rideTrack(ride),
            colour: lineColour(ride.mode, ride.line, ride.lineName) || '#141414',
            line: ride.line,
            label: `${VEHICLE_NOUN[ride.mode] || 'Fordonet'}, linje ${ride.line}`,
          }
        : null,
    );
  }
  if (ride && ride.mode === 'metro') loadMetroLine(ride.line);
  // An opened trip goes straight to following its vehicle, once there is one to follow.
  if (state.autoFollow && state.map && follow && follow.status === 'found' && ride) {
    state.autoFollow = false;
    setFollowVehicle(true);
  }
  showFollowButton();
  showRideLine();
  // The first time the vehicle is found the map zooms out to take it in, unless you have moved the map
  // yourself or it is too far away to be worth the lost detail.
  if (state.map && follow && follow.status === 'found' && !follow.fitted && state.follow) {
    follow.fitted = true;
    const points = tripPoints(state.trip);
    const near = points.some((point) => distance(point.lat, point.lon, follow.found.lat, follow.found.lon) < VEHICLE_IN_VIEW);
    if (near) state.map.show([...points, { lat: follow.found.lat, lon: follow.found.lon }]);
  }
  // The steps are drawn again only when the words change, not on every position.
  const words = `${follow ? follow.index : ''}|${vehicleWords()}`;
  if (words !== state.vehicleShown) {
    state.vehicleShown = words;
    renderTrip();
  }
}

/**
 * Follows the vehicle of the first ride that has not arrived yet, while its trip is open.
 * Once per ride it asks the feed which trip the ride is (a bigger file), then fetches the positions
 * (a small one) every ten seconds. Nothing is fetched without a key, in the background, or past the daily ceiling.
 */
async function followVehicle() {
  clearTimeout(state.vehicleTimer);
  state.vehicleTimer = null;
  const run = ++state.vehicleRun;
  if (!state.trip || state.screen !== 'trip' || document.hidden) return;

  const next = rideToFollow(state.trip, Date.now());
  if (!next) {
    state.vehicle = null;
    showVehicle();
    return;
  }
  const key = next.ride.tripId || `ride-${next.index}`;
  if (!state.vehicle || state.vehicle.key !== key) {
    state.vehicle = { key, index: next.index, tripIds: [], known: null, askedAt: 0, status: 'looking', found: null };
  }
  const follow = state.vehicle;
  follow.index = next.index;
  let again = VEHICLE_EVERY;
  showVehicle(); // says "looking" at once, before the first answer

  if (!getTrafiklabKey()) {
    follow.status = 'nokey';
    again = null;
  } else if (next.ride.dep - Date.now() > VEHICLE_FROM) {
    follow.status = 'early';
    again = 60000;
  } else {
    try {
      if (follow.tripIds.length === 0 && Date.now() - follow.askedAt >= MATCH_EVERY) {
        const match = matchRide(next.ride, await trafiklab.tripUpdates({ maxAge: 60000 }));
        if (run !== state.vehicleRun) return;
        follow.askedAt = Date.now();
        follow.tripIds = match.tripIds;
        follow.known = match.known;
      }
      if (follow.tripIds.length) {
        const found = findVehicle(await trafiklab.vehicles({ maxAge: FEED_FRESH }), follow.tripIds);
        if (run !== state.vehicleRun) return;
        follow.found = newerPosition(follow.found, found);
        follow.status = follow.found ? 'found' : 'nopos';
      } else {
        follow.found = null;
        follow.status = follow.known === 0 ? 'unknown' : 'waiting';
      }
    } catch (problem) {
      if (run !== state.vehicleRun) return;
      follow.found = null;
      follow.status = problem.limit ? 'limit' : problem.badKey ? 'badkey' : problem.noKey ? 'nokey' : 'error';
      again = problem.limit || problem.badKey || problem.noKey ? null : 30000;
    }
  }

  showVehicle();
  if (again !== null && state.screen === 'trip' && !document.hidden) state.vehicleTimer = setTimeout(followVehicle, again);
}

// The pill on the map, "Följ bussen": the map keeps the vehicle in its middle, close in, until you move the
// map, tap the pill again or tap the locate button.
function showFollowButton() {
  const button = $('b-follow');
  const follow = state.vehicle;
  const ride = follow && state.trip ? state.trip.legs[follow.index] : null;
  const found = Boolean(state.map && follow && follow.status === 'found' && ride);
  button.hidden = !found && !state.followVehicle;
  if (button.hidden) return;
  const noun = ride ? (VEHICLE_NOUN[ride.mode] || 'Fordonet').toLowerCase() : 'fordonet';
  const text = state.followVehicle ? `Följer ${noun}` : `Följ ${noun}`;
  if (button.dataset.text === text) return;
  button.dataset.text = text;
  button.classList.toggle('on', state.followVehicle);
  button.setAttribute('aria-pressed', String(state.followVehicle));
  const parts = [iconEl(ride ? ride.mode : 'bus', 20), el('span', '', text)];
  if (state.followVehicle) parts.push(crossEl(18));
  button.replaceChildren(...parts);
}

function setFollowVehicle(on) {
  state.followVehicle = on;
  const ride = state.vehicle && state.trip ? state.trip.legs[state.vehicle.index] : null;
  const metro = Boolean(ride && ride.mode === 'metro');
  if (on) {
    state.follow = false;
    $('b-locate').classList.remove('on');
    state.lineWanted = true;
  }
  if (state.map) state.map.followVehicle(on, metro ? FOLLOW_METRO_ZOOM : FOLLOW_ZOOM);
  showFollowButton();
  showRideLine();
}

// Following a metro train, its whole line is drawn with every station and its name, the rest of the
// network left out. Moving the map keeps it; the locate button or leaving the trip takes it away.
function showRideLine() {
  if (!state.map) return;
  const ride = state.vehicle && state.trip ? state.trip.legs[state.vehicle.index] : null;
  const wanted = state.lineWanted && ride && ride.mode === 'metro' && branchOf(ride.line) ? ride.line : null;
  const branch = wanted ? state.metroLines.get(wanted) : null;
  if (wanted && !branch) loadMetroLine(wanted);
  const shown = branch ? wanted : null;
  if (shown === state.lineShown) return;
  state.lineShown = shown;
  state.map.setLine(branch || null, branch ? lineColour('metro', wanted, ride.lineName) || '#161616' : null);
}

// A metro line from SL, once (kept on the phone a month, see sl.metroLine). When it comes the vehicle and
// the line on the map are drawn again with it; if SL does not answer it is asked again later.
function loadMetroLine(line) {
  if (!branchOf(line) || state.metroLines.has(line) || state.metroAsked.has(line)) return;
  state.metroAsked.add(line);
  sl.metroLine(line)
    .then((branch) => {
      if (!branch) return;
      state.metroLines.set(line, branch);
      if (state.screen === 'trip') showVehicle();
    })
    .catch(() => state.metroAsked.delete(line));
}

// The line a ride's vehicle runs on, the way it goes: for the metro the whole line, so a train on its way to
// your station is on it too; else the ride's own part. Kept on the ride, so the map sees the same line again.
function rideTrack(ride) {
  const branch = ride.mode === 'metro' ? state.metroLines.get(ride.line) : null;
  if (!branch) return ride.path;
  if (ride.trackOf !== branch) {
    ride.track = orient(branch.path, ride.from, ride.to);
    ride.trackOf = branch;
  }
  return ride.track;
}

function stopFollowingVehicle() {
  clearTimeout(state.vehicleTimer);
  state.vehicleTimer = null;
  state.vehicleRun += 1; // an answer still on its way is dropped
}

function enterTrip() {
  state.vehicle = null;
  state.vehicleShown = '';
  renderTrip();
  showTripMap();
  watchPosition();
  keepTripFresh();
  followVehicle();
  clearInterval(state.heroTimer);
  state.heroTimer = setInterval(renderHero, 15000); // the number follows the clock; nothing is fetched for it
}

function leaveTrip() {
  clearInterval(state.heroTimer);
  state.heroTimer = null;
  stopWatchingPosition();
  stopFollowingVehicle();
  if (state.followVehicle) setFollowVehicle(false);
  state.lineWanted = false;
  showRideLine();
  clearTimeout(state.tripTimer);
  state.tripTimer = null;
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

// On an iPhone the question can only be asked straight from a tap: the locate button, or opening a trip
// once you have said yes before.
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
  if (status === 'on') settings.set('headingWanted', true);
  showHeadingFact();
}

function locate() {
  startHeading();
  state.autoFollow = false;
  if (state.followVehicle) setFollowVehicle(false);
  state.lineWanted = false;
  showRideLine();
  state.follow = true;
  $('b-locate').classList.add('on');
  if (!state.map || !state.trip) return;
  const points = tripPoints(state.trip);
  if (state.position) points.unshift(state.position);
  if (state.vehicle && state.vehicle.status === 'found') points.push({ lat: state.vehicle.found.lat, lon: state.vehicle.found.lon });
  state.map.show(points);
}

/* ---------- Settings ---------- */

const formatDateTime = (moment) => new Intl.DateTimeFormat('sv-SE', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(moment));

function keyError(text) {
  $('key-error').textContent = text || '';
  $('key-error').hidden = !text;
}

function showSettingsFacts() {
  $('f-loads').textContent = `${mapLoadsToday()} av ${MAP_LOADS_A_DAY}`;
  $('f-calls').textContent = `${callsToday()} av ${CALLS_A_DAY}`;
  showHeadingFact();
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
  backupStatus('');
  showBackupQuestion(null);
  showTrafiklabKey();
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
  // Google's script can only be started once per opening: after a refused key the page starts over.
  if (state.mapBroken) {
    location.reload();
    return;
  }
  $('b-key-remove').hidden = false;
  $('settings').close();
  if (state.screen === 'trip') showTripMap();
}

/* The key for live vehicle positions (Trafiklab). Kept on the phone like the map key. */

function trafiklabKeyError(text) {
  $('tl-key-error').textContent = text || '';
  $('tl-key-error').hidden = !text;
}

function showTrafiklabKey() {
  const input = $('i-tl-key');
  input.value = getTrafiklabKey();
  input.type = 'password';
  $('b-tl-show').textContent = 'Visa';
  $('b-tl-show').setAttribute('aria-pressed', 'false');
  $('b-tl-remove').hidden = !getTrafiklabKey();
  trafiklabKeyError('');
}

function saveTrafiklabKey() {
  const value = $('i-tl-key').value.trim();
  if (!value) {
    trafiklabKeyError('Skriv in en nyckel först.');
    return;
  }
  if (/\s/.test(value) || value.length < 16) {
    trafiklabKeyError('Det ser inte ut som en hel nyckel. Kontrollera att allt kom med.');
    return;
  }
  setTrafiklabKey(value);
  showTrafiklabKey();
  if (state.screen === 'trip') followVehicle();
}

/* ---------- Moving to another phone: everything in one file ---------- */

let backupFound = null; // what the file just picked holds, until you say yes or no

function backupStatus(text) {
  $('backup-status').textContent = text || '';
  $('backup-status').hidden = !text;
}

function showBackupQuestion(found) {
  backupFound = found;
  $('backup-confirm').hidden = !found;
  if (found) $('backup-found').textContent = `Filen har ${describeBackup(found)}. Sparade resor och senaste platser i appen ersätts${found.keys.google || found.keys.trafiklab ? ', och nycklarna som finns i filen läggs in' : ''}.`;
}

async function saveBackup() {
  showBackupQuestion(null);
  const withKeys = $('i-backup-keys').checked;
  const backup = makeBackup({ saved: state.saved, latest: state.latest, googleKey: getKey(), trafiklabKey: getTrafiklabKey(), withKeys, madeAt: Date.now(), appVersion: VERSION });
  const file = new File([JSON.stringify(backup, null, 1)], `pendla-${today()}.json`, { type: 'application/json' });
  // On a phone the share sheet is the way to "Spara i Filer"; elsewhere the file is downloaded.
  const touch = window.matchMedia('(pointer: coarse)').matches;
  if (touch && navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      backupStatus('Filen är delad. Välj Spara i Filer för att behålla den.');
      return;
    } catch (problem) {
      if (problem.name === 'AbortError') return;
    }
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  backupStatus(`Filen ${file.name} är sparad bland dina hämtade filer.`);
}

async function pickedBackup() {
  const input = $('i-backup-file');
  const file = input.files && input.files[0];
  input.value = ''; // so the same file can be picked again
  if (!file) return;
  backupStatus('');
  if (file.size > 500000) {
    showBackupQuestion(null);
    backupStatus('Filen är för stor för att vara en fil från Pendla.');
    return;
  }
  const found = readBackup(await file.text());
  if (!found.ok) {
    showBackupQuestion(null);
    backupStatus({ notjson: 'Det där är ingen fil från Pendla.', notpendla: 'Det där är ingen fil från Pendla.', newer: 'Filen kommer från en nyare version av Pendla. Uppdatera appen först.' }[found.problem]);
    return;
  }
  showBackupQuestion(found);
}

function useBackup() {
  const found = backupFound;
  if (!found) return;
  state.saved = found.saved;
  state.latest = found.latest;
  state.savedNext = new Map();
  state.boards = new Map();
  state.removed = null;
  storeSaved();
  settings.set('latestPlaces', state.latest);
  if (found.keys.google) setKey(found.keys.google);
  if (found.keys.trafiklab) setTrafiklabKey(found.keys.trafiklab);
  showBackupQuestion(null);
  backupStatus(`Inläst: ${describeBackup(found)}.`);
  // The settings screen and the start screen under it show what was read in.
  $('i-key').value = getKey();
  $('b-key-remove').hidden = !getKey();
  showTrafiklabKey();
  showSettingsFacts();
  if (state.screen === 'start') renderStart();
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
  $('b-tl-save').addEventListener('click', saveTrafiklabKey);
  $('i-tl-key').addEventListener('input', () => trafiklabKeyError(''));
  $('b-tl-show').addEventListener('click', () => {
    const input = $('i-tl-key');
    const reveal = input.type === 'password';
    input.type = reveal ? 'text' : 'password';
    $('b-tl-show').textContent = reveal ? 'Dölj' : 'Visa';
    $('b-tl-show').setAttribute('aria-pressed', String(reveal));
  });
  $('b-tl-remove').addEventListener('click', () => {
    setTrafiklabKey('');
    showTrafiklabKey();
  });
  $('b-latest-clear').addEventListener('click', () => {
    state.latest = [];
    settings.set('latestPlaces', []);
    showSettingsFacts();
  });

  $('i-backup-keys').addEventListener('change', () => { $('backup-keys-note').hidden = !$('i-backup-keys').checked; });
  $('b-backup-save').addEventListener('click', saveBackup);
  $('b-backup-open').addEventListener('click', () => $('i-backup-file').click());
  $('i-backup-file').addEventListener('change', pickedBackup);
  $('b-backup-use').addEventListener('click', useBackup);
  $('b-backup-cancel').addEventListener('click', () => showBackupQuestion(null));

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
  $('place-search-icon').append(iconEl('search', 20));
  $('when-day-icon').append(iconEl('calendar', 20));
  $('when-time-icon').append(iconEl('clock', 20));

  startSettings();

  $('b-when-start').addEventListener('click', openWhen);
  $('b-when-results').addEventListener('click', openWhen);
  $('b-go').append(iconEl('search', 20), document.createTextNode('Sök resa'));
  $('b-go').addEventListener('click', () => {
    // Nothing to search for yet: the button takes you to what is missing.
    if (!state.to) openPlace('to');
    else if (!state.from) openPlace('from');
    else {
      go('results');
      searchTrips();
    }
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
  $('b-save').addEventListener('click', saveTrip);
  document.querySelectorAll('[data-changes]').forEach((button) => {
    button.addEventListener('click', () => pickChanges(button.dataset.changes));
  });
  document.querySelectorAll('[data-walking]').forEach((button) => {
    button.addEventListener('click', () => pickWalking(button.dataset.walking));
  });
  $('b-saved-edit').addEventListener('click', () => go('saved'));
  $('b-saved-undo').addEventListener('click', undoRemove);
  $('b-locate').append(iconEl('here', 22));
  $('b-locate').addEventListener('click', locate);
  $('b-follow').addEventListener('click', () => {
    if (state.followVehicle) locate();
    else setFollowVehicle(true);
  });
  if (!hasCompassEvents()) state.heading = 'unsupported';
  else if (!mustAsk()) startHeading(); // phones that need no question start at once

  history.replaceState({ screen: 'start' }, '');
  show('start', false);
  keepOfflineCopy();

  // Asked for once at the start, so "Min plats" and nearest-first search are ready. Failing is fine here.
  readPosition().catch(() => {});

  // Nothing is fetched while the app is in the background.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopRefreshing();
      stopSavedRefresh();
      stopBoards();
      leaveTrip();
    } else if (state.screen === 'start') {
      loadSavedNext();
      loadBoards();
    } else if (state.screen === 'results' && state.tripsState === 'ok' && state.when.mode === 'now' && !state.paged) {
      searchTrips({ quiet: true });
    } else if (state.screen === 'trip') {
      watchPosition();
      refreshTrip();
      followVehicle();
    }
  });
}

start();
