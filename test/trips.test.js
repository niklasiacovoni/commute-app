import test from 'node:test';
import assert from 'node:assert/strict';

import { placesFromSl, tripsFromSl } from '../src/providers/sl-data.js';
import { HERE, isHere, rankPlaces, rememberPlace } from '../src/places.js';
import { clock, dayLabel, formatDuration, minutesBetween, sameMinute, stockholm, whenLabel } from '../src/time.js';
import { ALL_LINE_COLOURS, lineColour } from '../src/lines.js';
import { ICON_NAMES, icon } from '../src/icons.js';

/* ---------- Places ---------- */

const FOUND = {
  locations: [
    { id: '9091001000009117', name: 'Stockholm, Odenplan', disassembledName: 'Odenplan', type: 'stop', coord: [59.342906, 18.049103], parent: { name: 'Stockholm' }, productClasses: [0, 2, 5], matchQuality: 964, isBest: true },
    { id: 'streetID:1', name: 'Stockholm, Odengatan', disassembledName: 'Odengatan', type: 'street', coord: [59.344573, 18.056137], parent: { name: 'Stockholm' }, matchQuality: 959 },
    { id: 'poiID:7', name: 'Odenparken', type: 'poi', coord: [59.292754, 18.28351], parent: { name: 'Nacka' }, matchQuality: 954 },
    { id: 'x', name: 'Utan plats', type: 'stop', matchQuality: 990 },
  ],
};

test('placesFromSl: a stop keeps its id, an address is found by position, hits without a position are dropped', () => {
  const places = placesFromSl(FOUND);
  assert.equal(places.length, 3);
  assert.deepEqual(places[0], {
    key: 'sl:9091001000009117', kind: 'stop', name: 'Odenplan', town: 'Stockholm',
    lat: 59.342906, lon: 18.049103, modes: ['metro', 'train', 'bus'], ref: '9091001000009117', quality: 964,
  });
  assert.equal(places[1].kind, 'address');
  assert.equal(places[1].ref, null);
  assert.equal(places[1].key, 'address:59.34457,18.05614');
  assert.equal(places[2].kind, 'place');
  assert.equal(places[2].name, 'Odenparken');
  assert.deepEqual(placesFromSl({}), []);
});

test('placesFromSl: the town is cut off the front of a name that has no short form', () => {
  const [place] = placesFromSl({ locations: [{ name: 'Nacka, Forum (köpcentrum)', type: 'poi', coord: [59.31, 18.16], parent: { name: 'Nacka' } }] });
  assert.equal(place.name, 'Forum (köpcentrum)');
});

test('rankPlaces: equally good matches come nearest first, better matches still win', () => {
  const same = [
    { key: 'a', name: 'Sveavägen 44', town: 'Danderyd', lat: 59.400242, lon: 18.082206, quality: 1000 },
    { key: 'b', name: 'Sveavägen 44', town: 'Sollentuna', lat: 59.421466, lon: 17.933625, quality: 1000 },
    { key: 'c', name: 'Sveavägen 44', town: 'Stockholm', lat: 59.336914, lon: 18.06256, quality: 1000 },
  ];
  const ranked = rankPlaces(same, { lat: 59.3446, lon: 18.0553 });
  assert.deepEqual(ranked.map((place) => place.town), ['Stockholm', 'Danderyd', 'Sollentuna']);
  assert.ok(ranked[0].metres > 800 && ranked[0].metres < 1100);

  const mixed = [
    { key: 'far', name: 'Odenplan', lat: 59.9, lon: 18.9, quality: 990 },
    { key: 'near', name: 'Odenvägen', lat: 59.3447, lon: 18.0554, quality: 800 },
  ];
  assert.deepEqual(rankPlaces(mixed, { lat: 59.3446, lon: 18.0553 }).map((place) => place.key), ['far', 'near']);
  assert.deepEqual(rankPlaces(mixed, null).map((place) => place.metres), [null, null]);
});

test('rememberPlace: newest first, no doubles, never "Min plats", only what is needed is kept', () => {
  const a = { key: 'a', name: 'A', metres: 12, quality: 900 };
  const b = { key: 'b', name: 'B' };
  let latest = rememberPlace([], a);
  latest = rememberPlace(latest, b);
  latest = rememberPlace(latest, a);
  assert.deepEqual(latest, [{ key: 'a', name: 'A' }, { key: 'b', name: 'B' }]);
  assert.equal(rememberPlace(latest, HERE), latest);
  assert.ok(isHere(HERE));
  assert.equal(rememberPlace(Array.from({ length: 8 }, (_, i) => ({ key: `k${i}` })), a).length, 8);
});

/* ---------- Trips ---------- */

const at = (text) => `2026-12-21T${text}Z`; // Stockholm is one hour ahead of this in winter
const footpath = (cls, from, to, dep, arr, duration, distance) => ({
  duration, distance,
  origin: { name: from, type: 'address', departureTimePlanned: at(dep), departureTimeEstimated: at(dep) },
  destination: { name: to, type: 'platform', parent: { disassembledName: to }, arrivalTimePlanned: at(arr), arrivalTimeEstimated: at(arr) },
  transportation: { product: { class: cls, name: 'footpath' } },
});
const metro = (line, depPlanned, dep, arrPlanned, arr, extra = {}) => ({
  duration: 324,
  origin: { name: 'Rådmansgatan, Stockholm', disassembledName: '2', type: 'platform', parent: { disassembledName: 'Rådmansgatan' }, properties: {}, departureTimePlanned: at(depPlanned), departureTimeEstimated: at(dep) },
  destination: { name: 'Slussen, Stockholm', disassembledName: '1', type: 'platform', parent: { disassembledName: 'Slussen' }, arrivalTimePlanned: at(arrPlanned), arrivalTimeEstimated: at(arr) },
  transportation: {
    disassembledName: line, number: `tunnelbanans gröna linje ${line}`, product: { class: 2, name: 'Tunnelbana' },
    destination: { name: 'Hagsätra' }, properties: { RealtimeTripId: `trip-${line}`, shortTrain: false },
  },
  isRealtimeControlled: true,
  realtimeStatus: ['MONITORED'],
  infos: [{ type: 'stopInfo', priority: 'high', infoLinks: [{ title: 'Bussar avgår från nya bussterminalen.' }] }],
  ...extra,
});

const ANSWER = {
  journeys: [
    // Later trip listed first, to see that the result is sorted.
    { legs: [footpath(100, 'Sveavägen 118', 'Rådmansgatan', '07:13:00', '07:18:00', 300, 302), footpath(99, 'Rådmansgatan', 'Rådmansgatan', '07:18:00', '07:21:00', 180), metro('18', '07:19:00', '07:21:00', '07:25:00', '07:27:00', { infos: [{ type: 'lineInfo', priority: 'high', infoLinks: [{ title: 'Glesare trafik.' }] }] })] },
    { legs: [footpath(100, 'Sveavägen 118', 'Rådmansgatan', '07:02:30', '07:07:30', 300, 302), footpath(99, 'Rådmansgatan', 'Rådmansgatan', '07:07:30', '07:10:30', 180), metro('19', '07:10:30', '07:10:30', '07:16:42', '07:15:54')] },
    { legs: [footpath(100, 'Sveavägen 118', 'Slussen', '07:06:00', '07:52:57', 2817, 3154)] },
    { legs: [] },
  ],
};

test('tripsFromSl: earliest first, the two walks to the platform become one, times and legs are read', () => {
  const trips = tripsFromSl(ANSWER);
  assert.equal(trips.length, 3);
  const [first] = trips;
  assert.equal(clock(first.dep), '08:02');
  assert.equal(clock(first.arr), '08:15');
  assert.equal(first.minutes, 13);
  assert.equal(first.changes, 0);
  assert.equal(first.walkOnly, false);
  assert.equal(first.warning, true); // anything SL says about a ride puts the warning sign on it
  assert.equal(first.legs[1].disrupted, false); // though a notice about the stop is not a disruption of the ride
  assert.equal(first.legs.length, 2);
  assert.deepEqual({ kind: first.legs[0].kind, seconds: first.legs[0].seconds, metres: first.legs[0].metres, to: first.legs[0].to.name }, { kind: 'walk', seconds: 480, metres: 302, to: 'Rådmansgatan' });
  const ride = first.legs[1];
  assert.deepEqual(
    { mode: ride.mode, line: ride.line, direction: ride.direction, platform: ride.platform, from: ride.from.name, to: ride.to.name, live: ride.live, tripId: ride.tripId, shortTrain: ride.shortTrain },
    { mode: 'metro', line: '19', direction: 'Hagsätra', platform: '2', from: 'Rådmansgatan', to: 'Slussen', live: true, tripId: 'trip-19', shortTrain: false },
  );
});

test('tripsFromSl: a late ride makes the walk before it late too, and a line notice is a warning', () => {
  const late = tripsFromSl(ANSWER).find((trip) => trip.legs.some((leg) => leg.line === '18'));
  assert.equal(clock(late.dep), '08:13');
  assert.equal(clock(late.depPlanned), '08:11'); // the train is 2 min late, so the walk could have started 2 min earlier
  assert.equal(clock(late.arr), '08:27');
  assert.equal(clock(late.arrPlanned), '08:25');
  assert.equal(late.warning, true);
});

test('tripsFromSl: the way on foot is a trip of its own, empty journeys are dropped, a cancelled ride is marked', () => {
  const trips = tripsFromSl(ANSWER);
  const onFoot = trips.find((trip) => trip.walkOnly);
  assert.equal(onFoot.minutes, 47);
  assert.equal(onFoot.id.startsWith('walk@'), true);

  const cancelled = tripsFromSl({ journeys: [{ legs: [metro('17', '07:10:00', '07:10:00', '07:16:00', '07:16:00', { realtimeStatus: ['TRIP_CANCELLED'] })] }] });
  assert.equal(cancelled[0].cancelled, true);
  assert.equal(cancelled[0].warning, true);
  assert.deepEqual(tripsFromSl({ systemMessages: [{ type: 'error', text: 'no it connection' }] }), []);
});

test('tripsFromSl: a bus stand comes from the platform name, and a walk of a few seconds is left out', () => {
  const bus = {
    duration: 600,
    origin: { name: 'Slussen, Stockholm', disassembledName: 'D', type: 'platform', parent: { disassembledName: 'Slussen' }, properties: { platformName: 'D' }, departureTimePlanned: at('07:00:00') },
    destination: { name: 'Hemmesta', type: 'platform', parent: { disassembledName: 'Hemmesta' }, arrivalTimePlanned: at('07:10:00') },
    transportation: { disassembledName: '474', number: 'blåbuss 474', product: { class: 5, name: 'Buss' }, destination: { name: 'Hemmesta' }, properties: {} },
  };
  const [trip] = tripsFromSl({ journeys: [{ legs: [footpath(100, 'Här', 'Slussen', '07:00:00', '07:00:00', 0, 0), bus] }] });
  assert.equal(trip.legs.length, 1);
  assert.equal(trip.legs[0].platform, 'D');
  assert.equal(trip.legs[0].live, false);
  assert.equal(trip.legs[0].dep, trip.legs[0].depPlanned); // no live time: the planned one is used
  assert.equal(lineColour(trip.legs[0].mode, trip.legs[0].line, trip.legs[0].lineName), '#0a6fb8');
});

/* ---------- Time, colours, icons ---------- */

test('time: Stockholm clock, same minute, durations and the label for when', () => {
  assert.deepEqual(stockholm(Date.parse('2026-12-21T06:30:00Z')), { date: '2026-12-21', time: '07:30' });
  assert.deepEqual(stockholm(Date.parse('2026-06-21T22:30:00Z')), { date: '2026-06-22', time: '00:30' });
  assert.equal(sameMinute(Date.parse(at('07:10:05')), Date.parse(at('07:10:55'))), true);
  assert.equal(sameMinute(Date.parse(at('07:10:55')), Date.parse(at('07:11:00'))), false);
  assert.equal(minutesBetween(0, 20000), 1);
  assert.equal(formatDuration(14), '14 min');
  assert.equal(formatDuration(65), '1 h 5 min');
  assert.equal(formatDuration(120), '2 h');
  assert.equal(dayLabel('2026-12-21', '2026-12-21'), 'i dag');
  assert.equal(dayLabel('2026-12-22', '2026-12-21'), 'i morgon');
  assert.equal(dayLabel('2027-01-01', '2026-12-31'), 'i morgon');
  assert.match(dayLabel('2026-12-24', '2026-12-21'), /24 dec/);
  assert.equal(whenLabel({ mode: 'now' }, '2026-12-21'), 'Åka nu');
  assert.equal(whenLabel({ mode: 'dep', date: '2026-12-21', time: '08:30' }, '2026-12-21'), 'Avgång i dag 08:30');
  assert.equal(whenLabel({ mode: 'arr', date: '2026-12-22', time: '09:00' }, '2026-12-21'), 'Framme i morgon 09:00');
});

test('lines: the metro lines have their colours, and white text reads on every badge colour', () => {
  assert.equal(lineColour('metro', '19', 'tunnelbanans gröna linje 19'), '#148541');
  assert.equal(lineColour('metro', '13'), '#c8102e');
  assert.equal(lineColour('metro', '11', 'tunnelbanans blå linje 11'), '#0a6fb8');
  assert.equal(lineColour('bus', '4', 'blåbuss 4'), '#0a6fb8');
  assert.equal(lineColour('bus', '422', 'buss 422'), null); // an ordinary bus has no colour of its own
  assert.equal(lineColour('tram', '30'), '#b4540e');
  const luminance = (hex) => {
    const channel = (index) => {
      const value = parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16) / 255;
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
  };
  for (const colour of ALL_LINE_COLOURS) {
    const contrast = 1.05 / (luminance(colour) + 0.05);
    assert.ok(contrast >= 4.5, `${colour} gives white text ${contrast.toFixed(2)}:1`);
  }
});

test('icons: every icon the app uses is there, hidden from screen readers unless it has a label', () => {
  for (const name of ['metro', 'train', 'tram', 'bus', 'ship', 'walk', 'back', 'forward', 'up', 'down', 'swap', 'clock', 'search', 'pin', 'here', 'history', 'calendar', 'star', 'settings', 'delete', 'drag', 'warning', 'flag']) {
    assert.ok(ICON_NAMES.includes(name), name);
  }
  assert.match(icon('bus', 20), /aria-hidden="true"/);
  assert.match(icon('warning', 24, 'Störning'), /role="img" aria-label="Störning"/);
  assert.equal(icon('finns-inte'), '');
});

test('tripsFromSl: a leg keeps its line on the map, its stops with times, and what SL says about it', () => {
  const ride = metro('19', '07:10:30', '07:10:30', '07:16:42', '07:15:54', {
    coords: [[59.3409, 18.0579], [59.3409, 18.0579], [59.3353, 18.0631], [59.3196, 18.0722]],
    stopSequence: [
      { name: 'Rådmansgatan, Stockholm', parent: { disassembledName: 'Rådmansgatan' }, coord: [59.3409, 18.0579], departureTimePlanned: at('07:10:30'), departureTimeEstimated: at('07:10:30') },
      { name: 'Hötorget, Stockholm', parent: { disassembledName: 'Hötorget' }, coord: [59.3353, 18.0631], arrivalTimePlanned: at('07:12:00'), departureTimeEstimated: at('07:12:06') },
      { name: 'Slussen, Stockholm', parent: { disassembledName: 'Slussen' }, coord: [59.3196, 18.0722], arrivalTimePlanned: at('07:16:42'), arrivalTimeEstimated: at('07:15:54') },
    ],
    infos: [
      { type: 'stopInfo', infoLinks: [{ title: 'Bussar mot Nacka avgår från nya bussterminalen.' }] },
      { type: 'stopInfo', infoLinks: [{ title: 'Bussar mot Nacka avgår från nya bussterminalen.' }] },
      { type: 'lineInfo', infoLinks: [{ title: 'Glesare trafik på gröna linjen.' }] },
      { type: 'lineInfo' },
    ],
  });
  ride.origin.coord = [59.3409, 18.0579];
  const [trip] = tripsFromSl({ journeys: [{ legs: [footpath(100, 'Sveavägen 118', 'Rådmansgatan', '07:02:30', '07:07:30', 300, 302), ride] }] });
  const leg = trip.legs[1];
  assert.equal(leg.path.length, 3); // the doubled point is dropped
  assert.deepEqual(leg.path[0], { lat: 59.3409, lon: 18.0579 });
  assert.deepEqual(leg.from, { name: 'Rådmansgatan', area: '', lat: 59.3409, lon: 18.0579 });
  assert.deepEqual(leg.stops.map((stop) => `${stop.name} ${clock(stop.time)}`), ['Rådmansgatan 08:10', 'Hötorget 08:12', 'Slussen 08:15']);
  assert.equal(leg.stops[1].lat, 59.3353);
  assert.deepEqual(leg.notices, [
    { text: 'Bussar mot Nacka avgår från nya bussterminalen.', disruption: false },
    { text: 'Glesare trafik på gröna linjen.', disruption: true },
  ]);
  assert.equal(trip.warning, true);
  assert.equal(trip.id, `trip-19@${Date.parse(at('07:10:30'))}`);
  assert.deepEqual(trip.legs[0].path, []); // a walk without a line from SL is simply not drawn
  assert.equal(trip.legs[0].door, null); // no position known for the entrance in this made-up walk
});

test('tripsFromSl: the walk to a station remembers the entrance, though it ends on the platform', () => {
  const outside = footpath(100, 'Sveavägen 118', 'Rådmansgatan', '07:02:30', '07:07:30', 300, 302);
  outside.destination.coord = [59.342384, 18.057422];
  const inside = footpath(99, 'Rådmansgatan', 'Rådmansgatan', '07:07:30', '07:10:30', 180);
  inside.destination.coord = [59.340877, 18.057916];
  const [trip] = tripsFromSl({ journeys: [{ legs: [outside, inside, metro('19', '07:10:30', '07:10:30', '07:16:42', '07:15:54')] }] });
  assert.deepEqual(trip.legs[0].door, { lat: 59.342384, lon: 18.057422 });
  assert.deepEqual({ lat: trip.legs[0].to.lat, lon: trip.legs[0].to.lon }, { lat: 59.340877, lon: 18.057916 });
});

test('tripsFromSl: a late trip keeps the id it had on time', () => {
  const onTime = tripsFromSl({ journeys: [{ legs: [metro('17', '07:10:00', '07:10:00', '07:16:00', '07:16:00')] }] })[0];
  const late = tripsFromSl({ journeys: [{ legs: [metro('17', '07:10:00', '07:14:00', '07:16:00', '07:20:00')] }] })[0];
  assert.equal(onTime.id, late.id);
  assert.notEqual(onTime.dep, late.dep);
});

test('tripsFromSl: how full the ride is comes along, and a ride SL says nothing about has no warning', () => {
  const quiet = metro('17', '07:10:00', '07:10:00', '07:16:00', '07:16:00', { infos: [] });
  quiet.origin.properties = { occupancy: 'MANY_SEATS' };
  const [trip] = tripsFromSl({ journeys: [{ legs: [quiet] }] });
  assert.equal(trip.legs[0].crowding, 'MANY_SEATS');
  assert.equal(trip.warning, false);
});
