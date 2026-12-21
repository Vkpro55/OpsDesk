import { UnrecoverableError, Worker } from 'bullmq';
import { asyncLocalStorage } from '../middleware/requestContext.js';
import { logger } from '../utils/logger.js';
import { onJobFailed } from './deadLetters.js';
import type { Processors } from './processors/index.js';
import { QUEUE_PREFIX, type QueueName, redisConnection } from './queues.js';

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
    return worker;
  });
}
