import { hostname } from 'node:os';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import { asyncLocalStorage } from '../middleware/requestContext.js';
import { logger } from '../utils/logger.js';
import redis from '../utils/redis.js';
import { onJobFailed } from './deadLetters.js';
import type { Processors } from './processors/index.js';
import { HEARTBEAT_KEY, QUEUE_PREFIX, type QueueName, redisConnection, SCHEDULED_RUNS_KEY } from './queues.js';

// The Jobs screen counts live keys: one per worker process, gone 30s after it dies.
export function startHeartbeat() {
  const key = `${HEARTBEAT_KEY}:${hostname()}:${process.pid}`;
  const beat = () =>
    redis.set(key, Date.now(), 'EX', 30).catch((err) => logger.warn({ err }, 'worker heartbeat failed'));
  void beat();
  const timer = setInterval(beat, 10_000);
  return async () => {
    clearInterval(timer);
    await redis.del(key);
  };
}

// Last run of each scheduled job, for the Jobs screen. Only the status and time:
// the result counts span every org.
export const recordScheduledRun = (job: Job, ok: boolean) =>
  redis
    .hset(
      SCHEDULED_RUNS_KEY,
      job.name,
      JSON.stringify({ at: job.finishedOn ?? Date.now(), ok, ms: (job.finishedOn ?? Date.now()) - (job.processedOn ?? 0) }),
    )
    .catch((err) => logger.warn({ err, job: job.name }, 'could not record a scheduled run'));

// One BullMQ worker per queue that has processors. Each job runs inside the
// orgId and requestId it was created with: the tenant plugin scopes its queries
// and its logs carry the requestId of the request that added it.
export function startWorkers(processors: Processors) {
  return Object.entries(processors).map(([name, byJob]) => {
    const worker = new Worker(
      name as QueueName,
      (job) => {
        const { orgId, requestId } = job.data;
        return asyncLocalStorage.run({ orgId, requestId }, async () => {
          const fields = { queue: name, job: job.name, jobId: job.id, attempt: job.attemptsMade + 1 };
          const run = byJob![job.name];
          // Retrying can't make a missing processor appear: dead-letter it at once.
          if (!run) throw new UnrecoverableError(`No processor for ${name}/${job.name}`);
          logger.info(fields, 'job started');
          try {
            const result = await run(job);
            logger.info(fields, 'job completed');
            return result;
          } catch (err) {
            logger.warn({ ...fields, err }, 'job attempt failed');
            throw err;
          }
        });
      },
      // Workers block on Redis, so BullMQ requires unlimited retries per request.
      { connection: { ...redisConnection, maxRetriesPerRequest: null }, prefix: QUEUE_PREFIX },
    );
    worker.on('error', (err) => logger.error({ err, queue: name }, 'worker error'));
    worker.on('failed', (job, err) => onJobFailed(name, job, err));
    if (name === 'scheduled') {
      worker.on('completed', (job) => void recordScheduledRun(job, true));
      worker.on('failed', (job) => job && void recordScheduledRun(job, false));
    }
    return worker;
  });
}
