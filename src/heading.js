// Which way the phone points, from its compass. Costs nothing: it is the phone's own sensor.

/** Degrees clockwise from north out of a device orientation event, or null if it has none. */
export function headingFromEvent(event) {
  // iPhone: a ready-made compass heading.
  if (typeof event.webkitCompassHeading === 'number' && event.webkitCompassHeading >= 0) {
    return event.webkitCompassHeading % 360;
  }
  // Others: alpha counts anticlockwise, and only "absolute" readings are tied to north.
  if (event.absolute === true && typeof event.alpha === 'number') return (360 - event.alpha) % 360;
  return null;
}

/**
 * The rotation to give the beam so it turns the short way round.
 * `current` keeps counting past 360 (or below 0); going from 350° to 10° turns 20°, not 340° backwards.
 */
export function turnTowards(current, to) {
  const delta = ((((to - current) % 360) + 540) % 360) - 180;
  return current + delta;
}

export const hasCompassEvents = () => typeof window !== 'undefined' && typeof window.DeviceOrientationEvent !== 'undefined';

/** iPhones only hand out compass readings after the person has said yes, and only ask after a tap. */
export const mustAsk = () => hasCompassEvents() && typeof window.DeviceOrientationEvent.requestPermission === 'function';

/**
 * Starts listening. On an iPhone this must be called straight from a tap.
 * Resolves to { status: 'on' | 'denied' | 'unsupported' }. `onHeading(degrees)` is called at most once a frame.
 */
export async function watchHeading(onHeading) {
  if (!hasCompassEvents()) return { status: 'unsupported' };

  if (mustAsk()) {
    try {
      const answer = await window.DeviceOrientationEvent.requestPermission();
      if (answer !== 'granted') return { status: 'denied' };
    } catch {
      return { status: 'denied' };
    }
  }

  let latest = null;
  let waiting = false;
  const listen = (event) => {
    const heading = headingFromEvent(event);
    if (heading === null) return;
    latest = heading;
    if (waiting) return;
    waiting = true;
    requestAnimationFrame(() => {
      waiting = false;
      onHeading(latest);
    });
  };
  window.addEventListener('deviceorientationabsolute', listen);
  window.addEventListener('deviceorientation', listen);
  return { status: 'on' };
}
