// The big number: minutes until you leave, then minutes until you are there. No browser APIs, so it runs in tests.

import { clock } from './time.js';

/**
 * @returns { label, number, unit }: "Gå om" 4 "min", "Går" "nu", "Gå" "08:04" (an hour or more away),
 *          "Framme om" 12 "min" once the trip has started, "Framme" "08:57" when it is over.
 */
export function countdown(trip, now) {
  const verb = trip.legs[0] && trip.legs[0].kind === 'walk' ? 'Gå' : 'Går';
  if (now < trip.dep) {
    const minutes = Math.round((trip.dep - now) / 60000);
    if (minutes >= 60) return { label: verb, number: clock(trip.dep), unit: '' };
    if (minutes < 1) return { label: verb, number: 'nu', unit: '' };
    return { label: `${verb} om`, number: String(minutes), unit: 'min' };
  }
  if (now < trip.arr) {
    const minutes = Math.max(1, Math.round((trip.arr - now) / 60000));
    if (minutes >= 60) return { label: 'Framme', number: clock(trip.arr), unit: '' };
    return { label: 'Framme om', number: String(minutes), unit: 'min' };
  }
  return { label: 'Framme', number: clock(trip.arr), unit: '' };
}
