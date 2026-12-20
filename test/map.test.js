import test from 'node:test';
import assert from 'node:assert/strict';

import { markerClass } from '../src/map.js';

// A stand-in for Google's library: just enough of OverlayView to run the marker's own code.
function fakeMaps() {
  const pane = { children: [], appendChild(node) { this.children.push(node); node.parent = this; } };
  class LatLng {
    constructor(lat, lng) { this.lat = lat; this.lng = lng; }
  }
  class OverlayView {
    setMap(map) {
      const had = this.map;
      this.map = map;
      if (map && !had) { this.onAdd(); this.draw(); }
      if (!map && had) this.onRemove();
    }
    getPanes() { return { overlayMouseTarget: pane }; }
    getProjection() {
      return this.map ? { fromLatLngToDivPixel: (point) => ({ x: Math.round(point.lng * 1000), y: Math.round(point.lat * 1000) }) } : null;
    }
  }
  return { maps: { LatLng, OverlayView }, pane };
}

const fakeElement = () => ({
  style: {},
  remove() { this.parent.children = this.parent.children.filter((node) => node !== this); },
});

test('a marker is put on the map at its point, follows a move, and leaves cleanly', () => {
  const { maps, pane } = fakeMaps();
  const HtmlMarker = markerClass(maps);
  const element = fakeElement();
  const marker = new HtmlMarker(59.3, 18.05, element);

  assert.equal(element.style.position, 'absolute');
  marker.draw(); // before it is on a map: nothing to do, and no error
  assert.equal(element.style.left, undefined);

  marker.setMap({});
  assert.deepEqual(pane.children, [element]);
  assert.equal(element.style.left, '18050px');
  assert.equal(element.style.top, '59300px');

  marker.moveTo(59.4, 18.06);
  assert.equal(element.style.left, '18060px');
  assert.equal(element.style.top, '59400px');

  marker.setMap(null);
  assert.deepEqual(pane.children, []);
});

import { headingFromEvent, turnTowards } from '../src/heading.js';

test('headingFromEvent: an iPhone reading, an absolute reading elsewhere, and nothing usable', () => {
  assert.equal(headingFromEvent({ webkitCompassHeading: 90, alpha: 12 }), 90);
  assert.equal(headingFromEvent({ webkitCompassHeading: 360 }), 0);
  assert.equal(headingFromEvent({ absolute: true, alpha: 90 }), 270);
  assert.equal(headingFromEvent({ absolute: true, alpha: 0 }), 0);
  assert.equal(headingFromEvent({ absolute: false, alpha: 90 }), null); // not tied to north
  assert.equal(headingFromEvent({ webkitCompassHeading: -1 }), null); // iPhone: compass not ready
  assert.equal(headingFromEvent({}), null);
});

test('turnTowards: the beam always turns the short way round', () => {
  assert.equal(turnTowards(0, 90), 90);
  assert.equal(turnTowards(350, 10), 370);
  assert.equal(turnTowards(370, 350), 350);
  assert.equal(turnTowards(10, 350), -10);
  assert.equal(turnTowards(-10, 180), -180); // straight behind: either way round is as short
  assert.equal(((turnTowards(725, 5) % 360) + 360) % 360, 5);
  assert.equal(turnTowards(725, 5), 725);
});
