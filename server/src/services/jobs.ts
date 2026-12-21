import type { Job } from 'bullmq';
import mongoose, { isValidObjectId } from 'mongoose';
import {
  DEFAULT_JOB_OPTIONS,
  HEARTBEAT_KEY,
  QUEUES,
  queue,
  type QueueName,
  SCHEDULED_RUNS_KEY,
} from '../jobs/queues.js';
import { SCHEDULES } from '../jobs/schedules.js';
import { getContext } from '../middleware/requestContext.js';
import { DeadLetter } from '../models/deadLetter.js';
import { AppError } from '../utils/errors.js';
import redis from '../utils/redis.js';
import { discardDeadLetter, requeueDeadLetter } from './deadLetters.js';

// Queues are shared by every org (ADR-023): the screen's counts are whole-system
// numbers, but the job rows (and acting on them) are only this org's jobs.
const WORK_QUEUES = QUEUES.filter((q) => q !== 'dead-letter');

// ponytail: rows come from the newest SCAN jobs per queue and state, filtered by
// org in memory; page by org (or keep a per-org index) if queues grow past that.
const SCAN = 500;

export async function countWorkers() {
  let cursor = '0';
  let n = 0;
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', `${HEARTBEAT_KEY}:*`, 'COUNT', 100);
    cursor = next;
    n += keys.length;
  } while (cursor !== '0');
  return n;
}

// Delays between tries, as BullMQ computes exponential backoff: delay × 2^(try-1).
export function backoffPolicy() {
  const attempts = DEFAULT_JOB_OPTIONS.attempts ?? 1;
  const { delay = 0 } = DEFAULT_JOB_OPTIONS.backoff as { delay?: number };
  return { attempts, delaysMs: Array.from({ length: attempts - 1 }, (_, i) => delay * 2 ** i) };
}

// A retry waits in the delayed set; its score holds the run time (ms × 0x1000 + a counter).
async function nextTryAt(q: QueueName, id: string) {
  const score = await redis.zscore(queue(q).keys.delayed!, id);
  return score ? new Date(Math.floor(Number(score) / 0x1000)) : null;
}

const retrying = async (q: QueueName) =>
  (await queue(q).getJobs(['delayed'], 0, SCAN - 1)).filter((j) => j.attemptsMade > 0);

const ownJobs = (jobs: Job[]) => jobs.filter((j) => j.data?.orgId === getContext()!.orgId);

const row = (q: string, j: Job) => ({
  id: j.id!,
  queue: q,
  name: j.name,
  attemptsMade: j.attemptsMade,
  attempts: j.opts.attempts ?? 1,
  error: j.failedReason || null,
});

async function scheduled() {
  const [schedulers, runs] = await Promise.all([queue('scheduled').getJobSchedulers(), redis.hgetall(SCHEDULED_RUNS_KEY)]);
  return SCHEDULES.map((s) => {
    const last = runs[s.name] ? (JSON.parse(runs[s.name]!) as { at: number; ok: boolean; ms: number }) : null;
    const next = schedulers.find((j) => j.key === s.id)?.next;
    return {
      id: s.id,
      every: s.every,
      lastRun: last && { at: new Date(last.at), ok: last.ok, ms: last.ms },
      nextRun: next ? new Date(next) : null,
    };
  });
}

export async function jobsOverview() {
  const orgId = getContext()!.orgId!;
  const [workers, deadCopies, sched] = await Promise.all([
    countWorkers(),
    queue('dead-letter').getJobs(['waiting'], 0, SCAN - 1),
    scheduled(),
  ]);

  const perQueue = await Promise.all(
    WORK_QUEUES.map(async (name) => {
      const [counts, retry, completed] = await Promise.all([
        queue(name).getJobCounts('waiting', 'prioritized', 'active', 'completed'),
        retrying(name),
        queue(name).getJobs(['completed'], 0, SCAN - 1),
      ]);
      return { name, counts, retry, completed };
    }),
  );

  const queues = perQueue.map(({ name, counts, retry }) => ({
    name,
    waiting: (counts.waiting ?? 0) + (counts.prioritized ?? 0),
    active: counts.active ?? 0,
    retrying: retry.length,
    dead: deadCopies.filter((j) => j.data?.queue === name).length,
    // Completed jobs are kept a day (removeOnComplete), so this is roughly "the last 24h".
    completed: counts.completed ?? 0,
  }));
  const sum = (k: 'waiting' | 'active' | 'retrying' | 'dead' | 'completed') => queues.reduce((n, q) => n + q[k], 0);

  const retryRows = await Promise.all(
    perQueue.flatMap(({ name, retry }) =>
      ownJobs(retry).map(async (j) => ({ ...row(name, j), nextTryAt: await nextTryAt(name, j.id!) })),
    ),
  );
  const dead = await DeadLetter.find({ orgId, status: 'dead' }).sort({ failedAt: -1 }).limit(100);

  return {
    health: {
      mongo: mongoose.connection.readyState === 1,
      redis: redis.status === 'ready',
      workers,
    },
    totals: {
      waiting: sum('waiting'),
      active: sum('active'),
      retrying: sum('retrying'),
      dead: sum('dead'),
      completed: sum('completed'),
    },
    queues,
    scheduled: sched,
    backoff: backoffPolicy(),
    retrying: retryRows.sort((a, b) => Number(a.nextTryAt) - Number(b.nextTryAt)),
    deadLetter: dead.map((d) => ({
      id: d.id as string,
      queue: d.queue,
      name: d.name,
      attemptsMade: d.attemptsMade,
      error: d.error,
      failedAt: d.failedAt,
    })),
    completed: perQueue
      .flatMap(({ name, completed }) =>
        ownJobs(completed).map((j) => ({ ...row(name, j), finishedAt: new Date(j.finishedOn ?? j.timestamp) })),
      )
      .sort((a, b) => Number(b.finishedAt) - Number(a.finishedAt))
      .slice(0, 100),
  };
}

const notFound = () => new AppError('JOB_NOT_FOUND', 404, 'Job not found.');

// Only a job of this org that is waiting for its next try can be retried early or discarded.
async function retryingJob(q: QueueName, id: string) {
  const job = await queue(q).getJob(id);
  if (!job || job.data?.orgId !== getContext()!.orgId) throw notFound();
  if ((await job.getState()) !== 'delayed' || job.attemptsMade === 0)
    throw new AppError('JOB_NOT_RETRYING', 409, 'This job is not waiting for a retry any more.');
  return job;
}

// The dead-letter "queue" in these routes means a DeadLetter record (id = its _id).
export async function retryJob(q: QueueName, id: string) {
  if (q === 'dead-letter') {
    if (!isValidObjectId(id)) throw notFound();
    await requeueDeadLetter(id);
  } else await (await retryingJob(q, id)).promote();
}

export async function discardJob(q: QueueName, id: string) {
  if (q === 'dead-letter') {
    if (!isValidObjectId(id)) throw notFound();
    await discardDeadLetter(id);
  } else await (await retryingJob(q, id)).remove();
}
