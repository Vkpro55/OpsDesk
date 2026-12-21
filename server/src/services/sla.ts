import { DateTime } from 'luxon';
import { WEEKDAYS } from '../models/organization.js';

// ALL business-hours time math lives here (CLAUDE.md). Pure: no database. Every
// "Friday" or "09:00" is the org's local wall clock, so days and windows are built
// in its timezone with Luxon; durations are real elapsed time, so on a
// daylight-saving day a 00:00–04:00 window lasts 3 or 5 hours, as the clock shows.

type DayHours = { open: string; close: string } | null;

export interface Calendar {
  timezone: string;
  // Same shape as org settings.businessHours: HH:MM, close after open; null or missing = closed.
  hours: Partial<Record<(typeof WEEKDAYS)[number], DayHours>>;
  // Local dates, 'YYYY-MM-DD'.
  holidays: string[];
}

// An org with no open day would otherwise loop forever.
const MAX_DAYS = 400;

// The day's open window, or null when it's closed or a holiday. `day` is local midnight.
function windowOf(day: DateTime, cal: Calendar) {
  const hours = cal.hours[WEEKDAYS[day.weekday - 1]!];
  if (!hours || cal.holidays.includes(day.toISODate()!)) return null;
  const time = (hhmm: string) => {
    const [hour, minute] = hhmm.split(':').map(Number);
    return day.set({ hour, minute });
  };
  return { open: time(hours.open), close: time(hours.close) };
}

const nextDay = (t: DateTime) => t.startOf('day').plus({ days: 1 }).startOf('day');

// The moment that is `minutes` of business time after `start` (returned in UTC).
// A deadline that lands exactly on closing time stays there.
export function addBusinessMinutes(start: Date, minutes: number, cal: Calendar): Date {
  let cursor: DateTime = DateTime.fromJSDate(start, { zone: cal.timezone });
  let remaining = minutes * 60_000;
  for (let i = 0; i < MAX_DAYS; i++, cursor = nextDay(cursor)) {
    const window = windowOf(cursor.startOf('day'), cal);
    if (!window || cursor >= window.close) continue;
    if (cursor < window.open) cursor = window.open;
    const available = window.close.diff(cursor).toMillis();
    if (remaining <= available) return cursor.plus({ milliseconds: remaining }).toUTC().toJSDate();
    remaining -= available;
  }
  throw new Error(`No business hours in the calendar within ${MAX_DAYS} days.`);
}

// Business minutes between two moments: each day's window overlapped with [start, end).
export function businessMinutesBetween(start: Date, end: Date, cal: Calendar): number {
  const from = DateTime.fromJSDate(start, { zone: cal.timezone });
  const to = DateTime.fromJSDate(end, { zone: cal.timezone });
  let ms = 0;
  for (let day: DateTime = from.startOf('day'); day < to; day = nextDay(day)) {
    const window = windowOf(day, cal);
    if (!window) continue;
    const overlap = DateTime.min(window.close, to).diff(DateTime.max(window.open, from)).toMillis();
    if (overlap > 0) ms += overlap;
  }
  return Math.round(ms / 60_000);
}
