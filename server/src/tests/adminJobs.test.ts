import type { Job, Worker } from 'bullmq';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import app from '../app.js';
import { config } from '../config/config.js';
import { flushDeadLetters } from '../jobs/deadLetters.js';
import { closeQueues, enqueue, queue } from '../jobs/queues.js';
import { recordScheduledRun, startHeartbeat, startWorkers } from '../jobs/workers.js';
import { runAs } from '../middleware/requestContext.js';
import { DeadLetter } from '../models/deadLetter.js';
import { Membership } from '../models/membership.js';
import { Organization } from '../models/organization.js';
import { User } from '../models/user.js';
import { backoffPolicy, countWorkers } from '../services/jobs.js';
import { signAccessToken } from '../services/tokens.js';
import redis from '../utils/redis.js';

type Who = { token: string; orgId: string };
let acme: Who;
let acmeAgent: Who;
let globex: Who;
let worker: Worker;
let failures = 0;

const as = (who: Who) => ({ Authorization: `Bearer ${who.token}` });
const overview = (who: Who) => request(app).get('/api/v1/admin/jobs').set(as(who));
const retry = (who: Who, q: string, id: string) => request(app).post(`/api/v1/admin/jobs/${q}/${id}/retry`).set(as(who));
const discard = (who: Who, q: string, id: string) => request(app).delete(`/api/v1/admin/jobs/${q}/${id}`).set(as(who));
const failed = (n: number) => expect.poll(() => failures, { timeout: 10_000 }).toBeGreaterThanOrEqual(n);

// Fails every time, then waits a minute: long enough to sit in Retrying for the test.
const failingJob = (who: Who) =>
  runAs({ requestId: 'r', orgId: who.orgId }, () =>
    enqueue('webhook-delivery', 'test.fail', {}, { backoff: { type: 'fixed', delay: 60_000 } }),
  );

beforeAll(async () => {
  await mongoose.connect(config.mongoUrl, { dbName: 'opsdesk_test_admin_jobs' });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), Organization.init(), Membership.init(), DeadLetter.init()]);
  const signup = async (orgName: string, email: string) => {
    const body = (await request(app).post('/api/v1/auth/signup').send({ orgName, name: 'O', email, password: 'correct-horse' }))
      .body;
    return { token: body.accessToken as string, orgId: body.org.id as string };
  };
  acme = await signup('Acme', 'owner@acme.com');
  globex = await signup('Globex', 'owner@globex.com');
  const agent = await User.create({ email: 'agent@acme.com', name: 'Agent' });
  await Membership.create({ orgId: acme.orgId, userId: agent._id, role: 'agent' });
  acmeAgent = { token: signAccessToken(agent.id, acme.orgId), orgId: acme.orgId };

  [worker] = startWorkers({
    'webhook-delivery': {
      'test.fail': async () => {
        throw new Error('502 Bad Gateway');
      },
      'test.ok': async () => 'delivered',
    },
  });
  worker!.on('failed', () => failures++);
});

afterAll(async () => {
  await worker.close(true);
  await flushDeadLetters();
  await Promise.all(['webhook-delivery', 'dead-letter'].map((q) => queue(q as 'dead-letter').obliterate({ force: true })));
  await closeQueues();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await redis.quit();
});

it('lists only this org’s retrying jobs, counts every org, and is for managers and owners only', async () => {
  const mine = await failingJob(acme);
  const theirs = await failingJob(globex);
  await failed(2);

  const res = await overview(acme);
  expect(res.status).toBe(200);
  expect(res.body.retrying).toEqual([
    {
      id: mine.id,
      queue: 'webhook-delivery',
      name: 'test.fail',
      attemptsMade: 1,
      attempts: 5,
      error: '502 Bad Gateway',
      nextTryAt: expect.any(String),
    },
  ]);
  expect(new Date(res.body.retrying[0].nextTryAt).getTime()).toBeGreaterThan(Date.now() + 50_000);
  expect(res.body.totals.retrying).toBe(2);
  expect(res.body.queues).toContainEqual(expect.objectContaining({ name: 'webhook-delivery', retrying: 2 }));
  expect(res.body.health).toEqual({ mongo: true, redis: true, workers: expect.any(Number) });
  expect(res.body.backoff).toEqual({ attempts: 5, delaysMs: [2000, 4000, 8000, 16000] });

  expect((await overview(acmeAgent)).status).toBe(403);
  expect((await retry(globex, 'webhook-delivery', mine.id!)).body.error.code).toBe('JOB_NOT_FOUND');
  expect((await discard(globex, 'webhook-delivery', mine.id!)).body.error.code).toBe('JOB_NOT_FOUND');

  // Retry now runs it at once (it fails again), Discard removes it.
  expect((await retry(acme, 'webhook-delivery', mine.id!)).status).toBe(204);
  await failed(3);
  expect((await queue('webhook-delivery').getJob(mine.id!))!.attemptsMade).toBe(2);
  expect((await discard(acme, 'webhook-delivery', mine.id!)).status).toBe(204);
  expect(await queue('webhook-delivery').getJob(mine.id!)).toBeUndefined();
  expect((await discard(acme, 'webhook-delivery', mine.id!)).status).toBe(404);
  expect(await queue('webhook-delivery').getJob(theirs.id!)).toBeDefined();
});

it('dead-letter rows are this org’s; Retry now requeues one, Discard drops one', async () => {
  const dead = (orgId: string, jobId: string) =>
    DeadLetter.create({
      orgId,
      queue: 'webhook-delivery',
      jobId,
      jobCreatedAt: new Date(),
      name: 'test.ok',
      data: { orgId, requestId: 'r' },
      error: 'Timeout after 10s',
      attemptsMade: 5,
      failedAt: new Date(),
    });
  const [a, b, g] = await Promise.all([dead(acme.orgId, 'd1'), dead(acme.orgId, 'd2'), dead(globex.orgId, 'd3')]);

  const rows = (await overview(acme)).body.deadLetter;
  expect(rows.map((r: { id: string }) => r.id).sort()).toEqual([a.id, b.id].sort());
  expect(rows[0]).toMatchObject({ queue: 'webhook-delivery', name: 'test.ok', attemptsMade: 5, error: 'Timeout after 10s' });

  expect((await retry(acme, 'dead-letter', g.id)).status).toBe(404);
  expect((await retry(acme, 'dead-letter', 'not-an-id')).status).toBe(404);
  expect((await retry(acme, 'dead-letter', a.id)).status).toBe(204);
  expect((await discard(acme, 'dead-letter', b.id)).status).toBe(204);
  expect((await DeadLetter.findById(a.id))!.status).toBe('requeued');
  expect((await DeadLetter.findById(b.id))!.status).toBe('discarded');
  // The requeued copy runs again and succeeds; Completed lists it for this org only.
  await expect
    .poll(async () => (await overview(acme)).body.completed, { timeout: 10_000 })
    .toEqual([expect.objectContaining({ queue: 'webhook-delivery', name: 'test.ok', attemptsMade: 1, finishedAt: expect.any(String) })]);
  expect((await overview(acme)).body.deadLetter).toEqual([]);
  expect((await overview(globex)).body.completed).toEqual([]);
});

it('counts live worker heartbeats, records scheduled runs and reports workers on /health/ready', async () => {
  const before = await countWorkers();
  const stop = startHeartbeat();
  await expect.poll(countWorkers).toBe(before + 1);
  expect((await request(app).get('/api/v1/health/ready')).body).toEqual({ status: 'ok', workers: before + 1 });
  await stop();
  expect(await countWorkers()).toBe(before);

  await recordScheduledRun({ name: 'autoclose', processedOn: 1000, finishedOn: 1400 } as Job, true);
  const autoclose = (await overview(acme)).body.scheduled.find((s: { id: string }) => s.id === 'stale-ticket-autoclose');
  expect(autoclose).toEqual({
    id: 'stale-ticket-autoclose',
    every: 'Daily 02:00 UTC',
    lastRun: { at: new Date(1400).toISOString(), ok: true, ms: 400 },
    nextRun: null,
  });
  expect(backoffPolicy().delaysMs).toHaveLength(4);
});
