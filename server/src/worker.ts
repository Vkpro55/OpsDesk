import './instrument.js';
import * as Sentry from '@sentry/node';
import mongoose from 'mongoose';
import { flushDeadLetters } from './jobs/deadLetters.js';
import { useWorkerEmitter } from './jobs/emitter.js';
import { processors } from './jobs/processors/index.js';
import { closeQueues } from './jobs/queues.js';
import { registerSchedules, SCHEDULES } from './jobs/schedules.js';
import { startHeartbeat, startWorkers } from './jobs/workers.js';
import { exitIfStuck } from './lifecycle/forceExit.js';
import { connectDB } from './utils/db.js';
import { logger } from './utils/logger.js';
import redis from './utils/redis.js';

// Separate process from the API (ADR-005): it runs job processors and has no
// HTTP server, so heavy jobs never slow requests and both scale on their own.
await connectDB();
useWorkerEmitter();
const workers = startWorkers(processors);
await registerSchedules();
const stopHeartbeat = startHeartbeat();
logger.info({ queues: workers.map((w) => w.name), schedules: SCHEDULES.map((s) => s.id) }, 'worker started');

let stopping = false;

// close() stops taking new jobs and waits for the active ones to finish. A
// worker killed mid-job anyway leaves the job "stalled", and BullMQ gives it to
// another worker: jobs aren't lost.
async function stop(signal: NodeJS.Signals) {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, 'worker stopping, finishing active jobs');
  // ponytail: a job longer than this is cut off; BullMQ sees it stalled and another
  // worker runs it again (processors are idempotent). Raise with the host's grace period.
  exitIfStuck('worker');
  try {
    await Promise.all(workers.map((w) => w.close()));
    await stopHeartbeat();
    await flushDeadLetters();
    await closeQueues();
    await mongoose.connection.close();
    await redis.quit();
    await Sentry.close(2000);
    logger.info('worker stopped');
    process.exit(0);
  } catch (err) {
    logger.error({ err }, 'worker shutdown failed');
    process.exit(1);
  }
}

process.on('SIGTERM', () => void stop('SIGTERM'));
process.on('SIGINT', () => void stop('SIGINT'));
