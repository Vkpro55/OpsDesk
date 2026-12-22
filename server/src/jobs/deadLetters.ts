import type { Job } from 'bullmq';
import { asyncLocalStorage } from '../middleware/requestContext.js';
import { DeadLetter } from '../models/deadLetter.js';
import { logger } from '../utils/logger.js';
import { captureError } from '../utils/sentry.js';
import { queue } from './queues.js';

// The copy in the dead-letter queue: one per failed job, so a repeated report is ignored.
// Includes the creation time: BullMQ ids restart if a queue's keys are lost.
export const deadLetterJobId = (queueName: string, jobId: string, createdAt: Date) =>
  `${queueName}_${jobId}_${createdAt.getTime()}`;

const pending = new Set<Promise<void>>();

// Called on every failed attempt; acts only on the last one (attempts used up,
// or an UnrecoverableError, which BullMQ never retries). Saves a DeadLetter and
// adds a copy to the dead-letter queue, so a person can requeue it by hand.
export function onJobFailed(queueName: string, job: Job | undefined, err: Error) {
  if (!job?.id) return;
  const final = err.name === 'UnrecoverableError' || job.attemptsMade >= (job.opts.attempts ?? 1);
  if (!final) return;

  const { orgId = null, requestId } = job.data ?? {};
  const work = asyncLocalStorage.run({ requestId, ...(orgId && { orgId }) }, async () => {
    const jobId = job.id!;
    const jobCreatedAt = new Date(job.timestamp);
    try {
      logger.error(
        { err, queue: queueName, job: job.name, jobId, attemptsMade: job.attemptsMade },
        'job failed every attempt, moved to dead-letter',
      );
      captureError(err, { queue: queueName, job: job.name, jobId });
      await DeadLetter.updateOne(
        { queue: queueName, jobId, jobCreatedAt },
        {
          $setOnInsert: {
            orgId,
            name: job.name,
            data: job.data,
            error: err.message,
            attemptsMade: job.attemptsMade,
            failedAt: new Date(job.finishedOn ?? Date.now()),
          },
        },
        { upsert: true },
      );
      await queue('dead-letter').add(
        job.name,
        { ...job.data, queue: queueName, jobId, error: err.message },
        { jobId: deadLetterJobId(queueName, jobId, jobCreatedAt), attempts: 1 },
      );
    } catch (saveErr) {
      logger.error({ err: saveErr, queue: queueName, jobId }, 'could not record a dead letter');
    }
  });
  pending.add(work);
  void work.finally(() => pending.delete(work));
}

// Shutdown waits for these, so a job that just died isn't lost with the process.
export const flushDeadLetters = () => Promise.allSettled([...pending]);
