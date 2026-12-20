// Clock times. Everything is shown and asked for in Stockholm time, wherever the phone thinks it is.
// No browser-only APIs, so it runs in tests too.

const ZONE = 'Europe/Stockholm';

const partsFormat = new Intl.DateTimeFormat('sv-SE', {
  timeZone: ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** { date: '2026-12-21', time: '07:30' } for a moment, in Stockholm time. */
export function stockholm(moment) {
  const parts = Object.fromEntries(partsFormat.formatToParts(new Date(moment)).map((part) => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

/**
 * The moment a Stockholm clock time stands for: "2026-12-20T23:46:24" (no zone written, as SL's departure
 * boards give it) -> milliseconds. null when it is not a time.
 */
export function fromStockholm(text) {
  const asIfUtc = Date.parse(`${text}Z`);
  if (Number.isNaN(asIfUtc)) return null;
  // What Stockholm's clock shows at that instant says how far ahead of UTC Stockholm is.
  const shown = stockholm(asIfUtc);
  const ahead = Date.parse(`${shown.date}T${shown.time}:00Z`) - Math.floor(asIfUtc / 60000) * 60000;
  return asIfUtc - ahead;
}

/** "08:12" */
export const clock = (moment) => stockholm(moment).time;

/** Two moments that show as the same minute on a clock. */
export const sameMinute = (a, b) => Math.floor(a / 60000) === Math.floor(b / 60000);

/** Whole minutes from one moment to another, never less than 1 for a real trip. */
export function minutesBetween(from, to) {
  return Math.max(1, Math.round((to - from) / 60000));
}

/** "14 min", "1 h 5 min" */
export function formatDuration(minutes) {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

const dayFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: ZONE, weekday: 'short', day: 'numeric', month: 'short' });

/** "i dag", "i morgon" or "tis 22 dec." for a date written as 2026-12-22. `today` is the same kind of string. */
export function dayLabel(date, today) {
  if (date === today) return 'i dag';
  const next = new Date(`${today}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  if (date === next.toISOString().slice(0, 10)) return 'i morgon';
  return dayFormat.format(new Date(`${date}T12:00:00Z`));
}

/**
 * When to travel, as the app keeps it: { mode: 'now' } or { mode: 'dep' | 'arr', date: '2026-12-21', time: '07:30' }.
 * "Åka nu", "Avgång i dag 08:30", "Framme i morgon 09:00".
 */
export function whenLabel(when, today) {
  if (!when || when.mode === 'now') return 'Åka nu';
  return `${when.mode === 'arr' ? 'Framme' : 'Avgång'} ${dayLabel(when.date, today)} ${when.time}`;
}
