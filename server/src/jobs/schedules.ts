import { queue } from './queues.js';

// Timed jobs, in UTC. A BullMQ job scheduler makes exactly one job per tick,
// however many workers run, with retries and a place on the Jobs screen; upsert
// means a restart updates the schedule instead of adding a second one.
export const SCHEDULES = [
  { id: 'stale-ticket-autoclose', pattern: '0 2 * * *', name: 'autoclose' },
  { id: 'daily-digest', pattern: '30 8 * * 1-5', name: 'digest' },
  { id: 'report-file-cleanup', pattern: '0 3 * * *', name: 'report-cleanup' },
] as const;

export const registerSchedules = () =>
  Promise.all(
    SCHEDULES.map((s) =>
      queue('scheduled').upsertJobScheduler(s.id, { pattern: s.pattern, tz: 'UTC' }, { name: s.name, data: {} }),
    ),
  );
