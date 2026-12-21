import { setTimeout as sleep } from 'node:timers/promises';
import type { Job, Worker } from 'bullmq';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { config } from '../config/config.js';
import { flushDeadLetters } from '../jobs/deadLetters.js';
import type { Processors } from '../jobs/processors/index.js';
import { closeQueues, enqueue, queue } from '../jobs/queues.js';
import { startWorkers } from '../jobs/workers.js';
import { getContext, runAs } from '../middleware/requestContext.js';
import { DeadLetter } from '../models/deadLetter.js';
import { discardDeadLetter, requeueDeadLetter } from '../services/deadLetters.js';
import redis from '../utils/redis.js';

const ORG = '64b000000000000000000001';
const OTHER_ORG = '64b000000000000000000002';
let workers: Worker[] = [];

const run = (processors: Processors) => {
  workers = startWorkers(processors);
  return workers[0]!;
};

const clearQueues = () =>
  Promise.all(
    (['report-generation', 'dead-letter'] as const).map((q) => queue(q).obliterate({ force: true })),
  );

beforeAll(async () => {
  await mongoose.connect(config.mongoUrl, { dbName: 'opsdesk_test_jobs' });
  await mongoose.connection.dropDatabase();
  await DeadLetter.init();
});

beforeEach(async () => {
  await Promise.all(workers.map((w) => w.close(true)));
  workers = [];
  await clearQueues();
});

afterAll(async () => {
  await Promise.all(workers.map((w) => w.close(true)));
  await flushDeadLetters();
  await clearQueues();
  await closeQueues();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await redis.quit();
});

const inRequest = <T>(fn: () => T) => runAs({ requestId: 'req-123', orgId: ORG }, fn);

it('every job carries orgId and requestId from the request context, never from the caller', async () => {
  const job = await inRequest(() =>
    enqueue('report-generation', 'test.noop', { reportId: 'r1', orgId: 'someone-else' }),
  );
  expect(job.data).toEqual({ reportId: 'r1', orgId: ORG, requestId: 'req-123' });
  expect(job.opts).toMatchObject({
    attempts: 5,
    backoff: { type: 'exponential', delay: 2000 },
    removeOnComplete: { age: 86400 },
    removeOnFail: false,
  });
  expect(() => runAs({ requestId: 'r' }, () => enqueue('report-generation', 'test.noop', {}))).toThrow(
    'needs an org context',
  );
});

it('the worker runs the job inside the context it was created in', async () => {
  let seen: unknown;
  const worker = run({
    'report-generation': {
      'test.context': async () => {
        seen = getContext();
      },
    },
  });
  const done = new Promise((resolve) => worker.on('completed', resolve));
  await inRequest(() => enqueue('report-generation', 'test.context', {}));
  await done;
  expect(seen).toEqual({ orgId: ORG, requestId: 'req-123' });
});

it('close() during a job waits for it to finish instead of dropping it', async () => {
  const worker = run({
    'report-generation': {
      'test.slow': async () => {
        await sleep(800);
        return 'finished';
      },
    },
  });
  const active = new Promise((resolve) => worker.on('active', resolve));
  const job = await inRequest(() => enqueue('report-generation', 'test.slow', {}));
  await active;

  const started = Date.now();
  await worker.close();
  expect(Date.now() - started).toBeGreaterThan(500);
  const after = await queue('report-generation').getJob(job.id!);
  expect(await after!.getState()).toBe('completed');
  expect(after!.returnvalue).toBe('finished');
});

const deadLetterFor = async (job: Job) => {
  for (let i = 0; i < 100; i++) {
    const d = await DeadLetter.findOne({
      queue: 'report-generation',
      jobId: job.id,
      jobCreatedAt: new Date(job.timestamp),
    });
    // The dead-letter queue copy is added just after the record: wait for it too.
    if (d) return flushDeadLetters().then(() => d);
    await sleep(50);
  }
  throw new Error(`no dead letter for job ${job.id}`);
};

it('a job that always throws runs 5 times, then lands in DeadLetter and the dead-letter queue', async () => {
  let runs = 0;
  run({
    'report-generation': {
      'test.broken': async () => {
        runs++;
        throw new Error('provider is down');
      },
    },
  });
  const job = await inRequest(() =>
    enqueue('report-generation', 'test.broken', { reportId: 'r9' }, { backoff: { type: 'exponential', delay: 10 } }),
  );
  const dead = await deadLetterFor(job);
  const copyId = `report-generation_${job.id}_${job.timestamp}`;

  expect(runs).toBe(5);
  expect(dead).toMatchObject({
    orgId: new mongoose.Types.ObjectId(ORG),
    name: 'test.broken',
    error: 'provider is down',
    attemptsMade: 5,
    status: 'dead',
    data: { reportId: 'r9', orgId: ORG, requestId: 'req-123' },
  });
  expect(await queue('dead-letter').getJob(copyId)).toBeTruthy();

  await workers[0]!.close();
  const requeued = await inRequest(() => requeueDeadLetter(dead.id));
  expect(requeued.status).toBe('requeued');
  const fresh = await queue('report-generation').getJob(requeued.requeuedJobId!);
  expect(await fresh!.getState()).toBe('waiting');
  expect(fresh!.data).toEqual({ reportId: 'r9', orgId: ORG, requestId: 'req-123' });
  expect(fresh!.opts.attempts).toBe(5);
  expect(await queue('dead-letter').getJob(copyId)).toBeFalsy();

  await expect(inRequest(() => requeueDeadLetter(dead.id))).rejects.toMatchObject({
    code: 'DEAD_LETTER_RESOLVED',
  });
});

it('a job with no processor is dead-lettered after one run; another org can’t touch it; discard keeps the record', async () => {
  run({ 'report-generation': {} });
  const job = await inRequest(() => enqueue('report-generation', 'test.unknown', {}));
  const dead = await deadLetterFor(job);
  expect(dead.attemptsMade).toBe(1);

  for (const act of [requeueDeadLetter, discardDeadLetter])
    await expect(runAs({ requestId: 'r', orgId: OTHER_ORG }, () => act(dead.id))).rejects.toMatchObject({
      code: 'DEAD_LETTER_NOT_FOUND',
    });

  const discarded = await inRequest(() => discardDeadLetter(dead.id));
  expect(discarded.status).toBe('discarded');
  expect(await DeadLetter.findById(dead.id)).toMatchObject({ status: 'discarded' });
});
