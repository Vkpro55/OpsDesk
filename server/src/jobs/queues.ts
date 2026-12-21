import { type JobsOptions, Queue } from 'bullmq';
import { config } from '../config/config.js';
import { getContext } from '../middleware/requestContext.js';

// Names match the Jobs screen. `scheduled` holds timed jobs; `dead-letter`
// holds copies of jobs that failed every attempt (nothing processes it).
export const QUEUES = [
  'email-notifications',
  'attachment-processing',
  'webhook-delivery',
  'report-generation',
  'scheduled',
  'dead-letter',
] as const;
export type QueueName = (typeof QUEUES)[number];

// Every job carries these; the processor runs inside them, so the tenant plugin
// and the logs work as in the request that created the job.
export interface JobContext {
  orgId: string;
  requestId: string;
}

export const redisConnection = { host: config.redisHost, port: config.redisPort };

// Tests get their own keys, so a test worker never takes a local dev job; one
// prefix per vitest worker, since test files run in parallel and clean up their queues.
export const QUEUE_PREFIX =
  config.nodeEnv === 'test' ? `bull-test-${process.env.VITEST_POOL_ID ?? 0}` : 'bull';

// Jobs screen keys, under the queue prefix so tests clean them up with the queues.
// `<HEARTBEAT_KEY>:<host>:<pid>` per worker process; a hash of scheduled job name → last run.
export const HEARTBEAT_KEY = `${QUEUE_PREFIX}:heartbeat`;
export const SCHEDULED_RUNS_KEY = `${QUEUE_PREFIX}:scheduled-runs`;

// 5 tries, waiting 2s, 4s, 8s, 16s between them. Completed jobs go after a day;
// failed ones stay for the Jobs screen and the dead-letter flow.
export const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 2000 },
  removeOnComplete: { age: 24 * 60 * 60 },
  removeOnFail: false,
};

const queues = new Map<QueueName, Queue>();

// Created on first use, so code that never enqueues opens no connection.
export function queue(name: QueueName) {
  let q = queues.get(name);
  if (!q) {
    q = new Queue(name, {
      // Fail fast in a request when Redis is down instead of hanging it.
      connection: { ...redisConnection, enableOfflineQueue: false },
      prefix: QUEUE_PREFIX,
      defaultJobOptions: DEFAULT_JOB_OPTIONS,
    });
    queues.set(name, q);
  }
  return q;
}

// `data` is small: ids, never whole documents. orgId and requestId come from the
// request context, never from the caller. Give a deterministic `jobId` where a
// duplicate would hurt: BullMQ ignores a second job with the same id. BullMQ
// rejects ids with ':' (unless they have exactly 3 parts), so use '_', e.g.
// `sla-warning_<ticketId>`.
export function enqueue(name: QueueName, jobName: string, data: object, opts?: JobsOptions) {
  const ctx = getContext();
  if (!ctx?.orgId) throw new Error(`enqueue(${name}/${jobName}) needs an org context`);
  const payload: JobContext = { ...data, orgId: ctx.orgId, requestId: ctx.requestId };
  return queue(name).add(jobName, payload, opts);
}

export async function closeQueues() {
  await Promise.all([...queues.values()].map((q) => q.close()));
  queues.clear();
}
