import { setTimeout as sleep } from 'node:timers/promises';
import type { Job } from 'bullmq';
import { logger } from '../../utils/logger.js';
import type { JobContext, QueueName } from '../queues.js';

export type Processor = (job: Job<JobContext & Record<string, unknown>>) => Promise<unknown>;

// queue → job name → processor. Processors must be idempotent: a retry, or a
// job taken over after a stalled worker, runs the same job again.
export type Processors = Partial<Record<QueueName, Record<string, Processor>>>;

// Development check for the worker: sleeps, so a shutdown can be tried mid-job.
const devSleep: Processor = async (job) => {
  const ms = Number(job.data.ms ?? 5000);
  logger.info({ ms }, 'dev.sleep started');
  await sleep(ms);
  logger.info('dev.sleep finished');
  return { slept: ms };
};

export const processors: Processors = {
  'report-generation': { 'dev.sleep': devSleep },
};
