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
// Exact (fractional): callers round for display, so a 2-minute target can show 85%.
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
  return ms / 60_000;
}

// ---- SLA clocks on a ticket (ADR-009, ADR-025) ----

export interface Policy {
  firstResponseMins: number;
  resolutionMins: number;
}

type ClockState = 'on_track' | 'at_risk' | 'breached' | 'met' | 'paused';
export interface Clock {
  targetMin: number;
  warnAt: Date;
  dueAt: Date;
  metAt: Date | null;
  state: ClockState;
  // Business minutes the clock ran, set when it stops (for "Met · 22m" and averages).
  usedMin: number | null;
}
// remainingMin: business minutes left (negative = late), kept while paused or stopped.
export interface Sla {
  firstResponse: Clock;
  resolution: Clock & { remainingMin: number | null };
}

// Warn when 80% of the target is used. Not rounded: 80% of 2 minutes is 96 s (T-003).
const warnPart = (target: number) => target * 0.8;

export function newSla(start: Date, policy: Policy, cal: Calendar): Sla {
  const clock = (target: number): Clock => ({
    targetMin: target,
    warnAt: addBusinessMinutes(start, warnPart(target), cal),
    dueAt: addBusinessMinutes(start, target, cal),
    metAt: null,
    state: 'on_track',
    usedMin: null,
  });
  return {
    firstResponse: clock(policy.firstResponseMins),
    resolution: { ...clock(policy.resolutionMins), remainingMin: null },
  };
}

const minutesLeft = (now: Date, c: Clock, cal: Calendar) =>
  now <= c.dueAt ? businessMinutesBetween(now, c.dueAt, cal) : -businessMinutesBetween(c.dueAt, now, cal);

// A running clock with `left` business minutes to go, counted from now.
function runFrom<C extends Clock>(c: C, now: Date, left: number, cal: Calendar): C {
  if (left <= 0) return { ...c, dueAt: c.dueAt < now ? c.dueAt : now, state: 'breached' };
  const toWarn = left - (c.targetMin - warnPart(c.targetMin));
  return {
    ...c,
    warnAt: toWarn > 0 ? addBusinessMinutes(now, toWarn, cal) : now,
    dueAt: addBusinessMinutes(now, left, cal),
    state: toWarn > 0 ? 'on_track' : 'at_risk',
  };
}

const hundredths = (m: number) => Math.round(m * 100) / 100;

// `left`: business minutes that were still to go (negative = late).
const stop = <C extends Clock>(c: C, now: Date, left: number): C => ({
  ...c,
  metAt: now,
  usedMin: hundredths(c.targetMin - left),
  state: left < 0 || c.state === 'breached' ? 'breached' : 'met',
});

type Status = 'open' | 'in_progress' | 'waiting_on_customer' | 'resolved' | 'closed';
const DONE: Status[] = ['resolved', 'closed'];

export interface SlaChange {
  now: Date;
  from: Status;
  to: Status;
  // A public reply by staff: the first one meets the first-response target.
  staffReply?: boolean;
  // The new priority's policy, on a priority change.
  policy?: Policy;
}

// The ticket's clocks after one update. Only resolution pauses (waiting on the
// customer); both stop when the ticket is resolved or closed; a reopened ticket
// resumes resolution with the minutes it had left. Pure: the caller saves it.
export function nextSla(sla: Sla, { now, from, to, staffReply, policy }: SlaChange, cal: Calendar): Sla {
  let fr = sla.firstResponse;
  let res = sla.resolution;
  const paused = res.state === 'paused';

  // A new target changes the minutes left by the difference, pauses included.
  if (policy) {
    if (!fr.metAt) fr = runFrom({ ...fr, targetMin: policy.firstResponseMins }, now, minutesLeft(now, fr, cal) + policy.firstResponseMins - fr.targetMin, cal);
    if (!res.metAt) {
      const left = (paused ? res.remainingMin! : minutesLeft(now, res, cal)) + policy.resolutionMins - res.targetMin;
      res = { ...res, targetMin: policy.resolutionMins };
      res = paused ? { ...res, remainingMin: left } : runFrom(res, now, left, cal);
    }
  }

  if (!fr.metAt && (staffReply || DONE.includes(to))) fr = stop(fr, now, minutesLeft(now, fr, cal));

  if (from !== to) {
    const left = () => (res.state === 'paused' ? res.remainingMin! : minutesLeft(now, res, cal));
    if (DONE.includes(to) && !DONE.includes(from)) {
      const l = left();
      res = { ...stop(res, now, l), remainingMin: l };
    } else if (DONE.includes(from) && !DONE.includes(to)) {
      res = runFrom({ ...res, metAt: null, usedMin: null }, now, res.remainingMin!, cal);
      res.remainingMin = null;
    } else if (to === 'waiting_on_customer') {
      res = { ...res, remainingMin: left(), state: 'paused' };
    } else if (from === 'waiting_on_customer') {
      res = { ...runFrom(res, now, res.remainingMin!, cal), remainingMin: null };
    }
  }
  return { firstResponse: fr, resolution: res };
}

export type ClockProgress = { leftMin: number | null; usedPct: number | null };

// What a badge or bar shows, computed now (the browser never does business-hours
// math): minutes left (negative = over) and % of the target used, for a clock
// that hasn't stopped. A paused clock shows what it had left when it paused.
export function withProgress(sla: Sla, now: Date, cal: Calendar) {
  const one = <C extends Clock>(c: C, paused: number | null): C & ClockProgress => {
    const left = c.metAt ? null : (paused ?? minutesLeft(now, c, cal));
    return { ...c, leftMin: left === null ? null : hundredths(left), usedPct: left === null ? null : Math.round((100 * (c.targetMin - left)) / c.targetMin) };
  };
  return {
    firstResponse: one(sla.firstResponse, null),
    resolution: one(sla.resolution, sla.resolution.state === 'paused' ? sla.resolution.remainingMin : null),
  };
}

// Local calendar days, for analytics (9.2): 'YYYY-MM-DD' in the org's timezone.
export const localDay = (at: Date, timezone: string) => DateTime.fromJSDate(at, { zone: timezone }).toISODate()!;

// The UTC instants a local day starts and ends at (end exclusive; 23 or 25 hours on DST days).
export function dayRange(day: string, timezone: string) {
  const start = DateTime.fromISO(day, { zone: timezone });
  return { from: start.toJSDate(), to: start.plus({ days: 1 }).toJSDate() };
}

const isoDays = (first: DateTime, last: DateTime) =>
  Array.from({ length: Math.round(last.diff(first, 'days').days) + 1 }, (_, i) => first.plus({ days: i }).toISODate()!);

// The last `count` local days, oldest first, ending with today.
export function lastDays(count: number, now: Date, timezone: string) {
  const today = DateTime.fromJSDate(now, { zone: timezone }).startOf('day');
  return isoDays(today.minus({ days: count - 1 }), today);
}

// Every local day from the Monday `weeks - 1` weeks back to today: `weeks` whole weeks, the last one so far.
export function lastWeeksDays(weeks: number, now: Date, timezone: string) {
  const today = DateTime.fromJSDate(now, { zone: timezone }).startOf('day');
  return isoDays(today.startOf('week').minus({ weeks: weeks - 1 }), today);
}

// The Monday of a local day's week, and its ISO weekday (1 = Monday … 7 = Sunday).
export const weekOf = (day: string) => DateTime.fromISO(day).startOf('week').toISODate()!;
export const weekdayOf = (day: string) => DateTime.fromISO(day).weekday;
