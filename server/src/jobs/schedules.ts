import { queue } from './queues.js';

// Timed jobs, in UTC. A BullMQ job scheduler makes exactly one job per tick,
// however many workers run, with retries and a place on the Jobs screen; upsert
// means a restart updates the schedule instead of adding a second one.
// The SLA check runs every 15 s, not every minute: a 2-minute target warns at
// 96 s, and a minute tick would usually jump straight to "breached" (ADR-026).
export const SCHEDULES: { id: string; name: string; every: string; repeat: { pattern: string } | { everyMs: number } }[] = [
  { id: 'sla-breach-check', name: 'sla-check', every: 'Every 15 s', repeat: { everyMs: 15_000 } },
  { id: 'stale-ticket-autoclose', name: 'autoclose', every: 'Daily 02:00 UTC', repeat: { pattern: '0 2 * * *' } },
  { id: 'daily-digest', name: 'digest', every: 'Weekdays 08:30 UTC', repeat: { pattern: '30 8 * * 1-5' } },
  { id: 'analytics-precompute', name: 'analytics', every: 'Every 15 min', repeat: { pattern: '*/15 * * * *' } },
  { id: 'report-file-cleanup', name: 'report-cleanup', every: 'Daily 03:00 UTC', repeat: { pattern: '0 3 * * *' } },
];

export const registerSchedules = () =>
  Promise.all(
    SCHEDULES.map((s) =>
      queue('scheduled').upsertJobScheduler(
        s.id,
        'everyMs' in s.repeat ? { every: s.repeat.everyMs } : { pattern: s.repeat.pattern, tz: 'UTC' },
        { name: s.name, data: {} },
      ),
    ),
  );
