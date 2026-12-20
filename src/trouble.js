// What is wrong with a trip, if anything, in words. No browser APIs, so it runs in tests too.

import { clock } from './time.js';

/** A trip this many minutes behind its timetable is worth telling about. */
export const LATE_MINUTES = 3;

/**
 * @returns null when the trip runs as planned, else { kind: 'cancelled' | 'missed' | 'late', text }
 * Cancelled comes first, then a change that can no longer be made, then late running.
 */
export function tripTrouble(trip) {
  const rides = trip.legs.filter((leg) => leg.kind === 'ride');

  const cancelled = rides.find((leg) => leg.cancelled);
  if (cancelled) {
    return { kind: 'cancelled', text: `Linje ${cancelled.line} från ${cancelled.from.name} är inställd.` };
  }

  for (let index = 1; index < rides.length; index += 1) {
    // The next ride leaves before the one before it has arrived.
    if (rides[index].dep < rides[index - 1].arr) {
      return { kind: 'missed', text: `Bytet till linje ${rides[index].line} vid ${rides[index].from.name} hinns inte.` };
    }
  }

  const late = Math.round((trip.arr - trip.arrPlanned) / 60000);
  if (late >= LATE_MINUTES) {
    return { kind: 'late', text: `Resan är ${late} min sen. Du är framme ${clock(trip.arr)} i stället för ${clock(trip.arrPlanned)}.` };
  }
  return null;
}
