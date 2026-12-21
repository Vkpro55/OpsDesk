import { setTimeout as sleep } from 'node:timers/promises';
import type { Worker } from 'bullmq';
import { afterAll, beforeEach, expect, it } from 'vitest';
import type { Processors } from '../jobs/processors/index.js';
import { closeQueues, enqueue, queue } from '../jobs/queues.js';
import { startWorkers } from '../jobs/workers.js';
import { getContext, runAs } from '../middleware/requestContext.js';
import redis from '../utils/redis.js';

const ORG = '64b000000000000000000001';
let workers: Worker[] = [];

const run = (processors: Processors) => {
  workers = startWorkers(processors);
  return workers[0]!;
};

beforeEach(async () => {
  await Promise.all(workers.map((w) => w.close(true)));
  workers = [];
  await queue('report-generation').obliterate({ force: true });
});

afterAll(async () => {
  await Promise.all(workers.map((w) => w.close(true)));
  await queue('report-generation').obliterate({ force: true });
  await closeQueues();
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
