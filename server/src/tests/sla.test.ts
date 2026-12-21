import { DateTime } from 'luxon';
import { describe, expect, it } from 'vitest';
import { addBusinessMinutes, businessMinutesBetween, type Calendar } from '../services/sla.js';

const nineToFive = { open: '09:00', close: '17:00' };
const weekdays = (hours: { open: string; close: string }, timezone: string, holidays: string[] = []): Calendar => ({
  timezone,
  hours: { mon: hours, tue: hours, wed: hours, thu: hours, fri: hours, sat: null, sun: null },
  holidays,
});

// Local wall-clock time in a zone → the UTC instant we store.
const at = (local: string, zone: string) => DateTime.fromISO(local, { zone }).toJSDate();

// Week of Mon 11 – Sun 17 January 2027 (no daylight-saving change), in New York.
const NY = 'America/New_York';
const ny = weekdays(nineToFive, NY);
const nyAt = (local: string) => at(local, NY);

describe('addBusinessMinutes (Mon–Fri 09:00–17:00)', () => {
  it('Friday 18:00 + 4h → Monday 13:00, so Monday 09:00 is not past the deadline', () => {
    const due = addBusinessMinutes(nyAt('2027-01-15T18:00'), 240, ny);
    expect(due).toEqual(nyAt('2027-01-18T13:00'));
    expect(nyAt('2027-01-18T09:00') < due).toBe(true);
  });

  it('Tuesday 10:00 + 2h → Tuesday 12:00 (same day)', () => {
    expect(addBusinessMinutes(nyAt('2027-01-12T10:00'), 120, ny)).toEqual(nyAt('2027-01-12T12:00'));
  });

  it('Tuesday 07:00 + 1h → Tuesday 10:00 (starts at opening)', () => {
    expect(addBusinessMinutes(nyAt('2027-01-12T07:00'), 60, ny)).toEqual(nyAt('2027-01-12T10:00'));
  });

  it('Thursday 16:00 + 3h → Friday 11:00 (crosses a night)', () => {
    expect(addBusinessMinutes(nyAt('2027-01-14T16:00'), 180, ny)).toEqual(nyAt('2027-01-15T11:00'));
  });

  it('Friday 16:00 + 8h → Monday 16:00 (crosses a weekend)', () => {
    expect(addBusinessMinutes(nyAt('2027-01-15T16:00'), 480, ny)).toEqual(nyAt('2027-01-18T16:00'));
  });

  it('a holiday on Monday pushes Friday 18:00 + 4h to Tuesday 13:00', () => {
    const cal = weekdays(nineToFive, NY, ['2027-01-18']);
    expect(addBusinessMinutes(nyAt('2027-01-15T18:00'), 240, cal)).toEqual(nyAt('2027-01-19T13:00'));
  });

  it('ending exactly at closing stays on that day, not the next opening', () => {
    expect(addBusinessMinutes(nyAt('2027-01-12T09:00'), 480, ny)).toEqual(nyAt('2027-01-12T17:00'));
  });

  it('Europe/London across the March daylight-saving change counts exactly the working hours', () => {
    // Clocks go forward on Sun 29 March 2026: Friday 16:00 is 16:00 UTC, Monday 10:00 is 09:00 UTC.
    const london = weekdays(nineToFive, 'Europe/London');
    const due = addBusinessMinutes(at('2026-03-27T16:00', 'Europe/London'), 120, london);
    expect(due).toEqual(at('2026-03-30T10:00', 'Europe/London'));
    expect(due.toISOString()).toBe('2026-03-30T09:00:00.000Z');
  });

  it('Asia/Kolkata 09:00–18:00 (the settings screen default): one business day is 540 minutes', () => {
    const kolkata = weekdays({ open: '09:00', close: '18:00' }, 'Asia/Kolkata');
    expect(addBusinessMinutes(at('2027-01-11T17:00', 'Asia/Kolkata'), 540, kolkata)).toEqual(
      at('2027-01-12T17:00', 'Asia/Kolkata'),
    );
    expect(addBusinessMinutes(at('2027-01-11T17:00', 'Asia/Kolkata'), 540, kolkata).toISOString()).toBe(
      '2027-01-12T11:30:00.000Z',
    );
  });

  it('throws for a calendar with no open days instead of looping forever', () => {
    const closed: Calendar = { timezone: 'UTC', hours: {}, holidays: [] };
    expect(() => addBusinessMinutes(new Date('2027-01-11T10:00Z'), 60, closed)).toThrow(/no business hours/i);
  });
});

describe('businessMinutesBetween', () => {
  it('Friday 18:00 → Monday 10:00 is 60', () => {
    expect(businessMinutesBetween(nyAt('2027-01-15T18:00'), nyAt('2027-01-18T10:00'), ny)).toBe(60);
  });

  it('counts partial days at both ends and skips holidays', () => {
    expect(businessMinutesBetween(nyAt('2027-01-14T16:00'), nyAt('2027-01-15T11:00'), ny)).toBe(180);
    const cal = weekdays(nineToFive, NY, ['2027-01-18']);
    expect(businessMinutesBetween(nyAt('2027-01-15T16:00'), nyAt('2027-01-19T10:00'), cal)).toBe(120);
  });

  it('is 0 when end is not after start, and undoes addBusinessMinutes', () => {
    expect(businessMinutesBetween(nyAt('2027-01-12T12:00'), nyAt('2027-01-12T10:00'), ny)).toBe(0);
    const start = nyAt('2027-01-13T15:20');
    expect(businessMinutesBetween(start, addBusinessMinutes(start, 1000, ny), ny)).toBe(1000);
  });

  it('a window on the daylight-saving night has only its real minutes', () => {
    // Sun 29 March 2026 in London: 01:00 jumps to 02:00, so 00:00–04:00 lasts 3 hours.
    const cal: Calendar = { timezone: 'Europe/London', hours: { sun: { open: '00:00', close: '04:00' } }, holidays: [] };
    expect(businessMinutesBetween(at('2026-03-28T12:00', 'Europe/London'), at('2026-03-30T12:00', 'Europe/London'), cal)).toBe(180);
  });
});
