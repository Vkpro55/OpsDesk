import { mkdir, rm, utimes, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import app from '../app.js';
import { config } from '../config/config.js';
import { closeQueues, queue } from '../jobs/queues.js';
import { registerSchedules, SCHEDULES } from '../jobs/schedules.js';
import { runAs } from '../middleware/requestContext.js';
import { Membership, type Role } from '../models/membership.js';
import { Organization } from '../models/organization.js';
import { Ticket } from '../models/ticket.js';
import { TicketEvent } from '../models/ticketEvent.js';
import { User } from '../models/user.js';
import { autoCloseStaleTickets, emailDigest, queueDailyDigests, removeOldReportFiles } from '../services/scheduled.js';
import { signAccessToken } from '../services/tokens.js';
import { logger } from '../utils/logger.js';
import redis from '../utils/redis.js';

type Who = { token: string; userId: string };
const DAY = 24 * 60 * 60 * 1000;
const orgs: Record<string, { id: string; owner: Who; agent: Who; customer: Who }> = {};

const as = (who: Who) => ({ Authorization: `Bearer ${who.token}` });

// A ticket opened through the API, then aged by hand (test setup only).
async function ticketIn(org: string, status: string, idleDays: number, assign = false) {
  const o = orgs[org]!;
  const t = (
    await request(app)
      .post('/api/v1/tickets')
      .set(as(o.customer))
      .send({ subject: `${status} ${idleDays}d`, description: 'x', category: 'technical' })
  ).body;
  if (assign) await request(app).post(`/api/v1/tickets/${t.id}/assign`).set(as(o.owner)).send({ assigneeId: o.agent.userId });
  await runAs({ orgId: o.id }, () =>
    Ticket.updateOne({ _id: t.id }, { $set: { status, lastActivityAt: new Date(Date.now() - idleDays * DAY) } }).exec(),
  );
  return t.id as string;
}
const statusOf = (org: string, id: string) =>
  runAs({ orgId: orgs[org]!.id }, async () => (await Ticket.findById(id))!.status);
const loadOf = async (org: string) =>
  (await Membership.findOne({ orgId: orgs[org]!.id, userId: orgs[org]!.agent.userId }))!.openTicketCount;

beforeAll(async () => {
  await mongoose.connect(config.mongoUrl, { dbName: 'opsdesk_test_scheduled' });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), Organization.init(), Membership.init(), Ticket.init()]);
  for (const name of ['acme', 'globex']) {
    const res = await request(app)
      .post('/api/v1/auth/signup')
      .send({ orgName: name, name: 'Owner', email: `owner@${name}.com`, password: 'correct-horse' });
    const id = res.body.org.id as string;
    const member = async (role: Role) => {
      const user = await User.create({ email: `${role}@${name}.com`, name: `${name} ${role}` });
      await Membership.create({ orgId: id, userId: user._id, role });
      return { token: signAccessToken(user.id, id), userId: user.id as string };
    };
    orgs[name] = {
      id,
      owner: { token: res.body.accessToken, userId: res.body.user.id },
      agent: await member('agent'),
      customer: await member('customer'),
    };
  }
});

afterAll(async () => {
  await Promise.all(
    (['scheduled', 'email-notifications'] as const).map((q) => queue(q).obliterate({ force: true })),
  );
  await closeQueues();
  await rm(config.uploadDir, { recursive: true, force: true });
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await redis.quit();
});

it('autoclose: 7 idle days waiting or 3 resolved close in every org, through the state machine', async () => {
  const waitingOld = await ticketIn('acme', 'waiting_on_customer', 8, true);
  const waitingNew = await ticketIn('acme', 'waiting_on_customer', 6);
  const resolvedOld = await ticketIn('acme', 'resolved', 4);
  const resolvedNew = await ticketIn('acme', 'resolved', 2);
  const openOld = await ticketIn('acme', 'open', 30);
  const globexOld = await ticketIn('globex', 'waiting_on_customer', 10);
  expect(await loadOf('acme')).toBe(1);

  expect(await autoCloseStaleTickets()).toEqual({ closed: 3 });
  expect(await statusOf('acme', waitingOld)).toBe('closed');
  expect(await statusOf('acme', resolvedOld)).toBe('closed');
  expect(await statusOf('globex', globexOld)).toBe('closed');
  for (const [id, status] of [
    [waitingNew, 'waiting_on_customer'],
    [resolvedNew, 'resolved'],
    [openOld, 'open'],
  ])
    expect(await statusOf('acme', id!)).toBe(status);

  // The activity line: no actor, the system's reason, the next seq; the load count follows.
  const event = await runAs({ orgId: orgs.acme!.id }, () =>
    TicketEvent.findOne({ ticketId: waitingOld, type: 'status.changed' }).exec(),
  );
  expect(event).toMatchObject({ actorId: null, payload: { from: 'waiting_on_customer', to: 'closed', auto: 'stale' } });
  expect(await loadOf('acme')).toBe(0);

  expect(await autoCloseStaleTickets()).toEqual({ closed: 0 });
});

it('digest: one email job per staff member with open tickets, once per day', async () => {
  const id = await ticketIn('globex', 'in_progress', 0, true);
  expect(id).toBeTruthy();
  const now = new Date('2026-12-21T08:30:00Z');
  expect(await queueDailyDigests(now)).toEqual({ queued: 1 });
  expect(await queueDailyDigests(now)).toEqual({ queued: 1 });

  const g = orgs.globex!;
  const jobs = (await queue('email-notifications').getJobs(['waiting'])).filter((j) => j.name === 'digest');
  expect(jobs).toHaveLength(1);
  expect(jobs[0]!.id).toBe(`digest_2026-12-21_${g.id}_${g.agent.userId}`);
  expect(jobs[0]!.data).toMatchObject({ userId: g.agent.userId, open: 1, atRisk: 0, breached: 0, orgId: g.id });

  const spy = vi.spyOn(logger, 'info');
  expect(await runAs({ orgId: g.id }, () => emailDigest(jobs[0]!.data as never))).toBe('sent');
  expect(spy.mock.calls.at(-1)![0]).toMatchObject({
    to: 'agent@globex.com',
    subject: 'Your tickets today: 1 open',
    text: expect.stringContaining('Open: 1 · SLA at risk: 0 · Breached: 0'),
  });
  spy.mockRestore();
});

it('report cleanup removes CSVs older than 7 days and stale temp files', async () => {
  const dir = join(config.uploadDir, 'reports');
  await mkdir(dir, { recursive: true });
  const file = async (name: string, ageDays: number) => {
    await writeFile(join(dir, name), 'x');
    const at = new Date(Date.now() - ageDays * DAY);
    await utimes(join(dir, name), at, at);
  };
  await file('old.csv', 8);
  await file('new.csv', 2);
  await file('crashed.csv.tmp', 2);
  await file('running.csv.tmp', 0);
  expect(await removeOldReportFiles()).toEqual({ removed: 2 });
  expect((await readdir(dir)).sort()).toEqual(['new.csv', 'running.csv.tmp']);
});

it('schedulers are registered once, in UTC, however often the worker starts', async () => {
  await registerSchedules();
  await registerSchedules();
  const schedulers = await queue('scheduled').getJobSchedulers();
  expect(schedulers.map((s) => [s.key, s.pattern ?? null, s.every ?? null, s.name]).sort()).toEqual(
    SCHEDULES.map((s) =>
      'pattern' in s.repeat ? [s.id, s.repeat.pattern, null, s.name] : [s.id, null, s.repeat.everyMs, s.name],
    ).sort(),
  );
  expect(schedulers.filter((s) => s.pattern).every((s) => s.tz === 'UTC')).toBe(true);
  const autoclose = schedulers.find((s) => s.key === 'stale-ticket-autoclose')!;
  const next = new Date(autoclose.next!);
  expect([next.getUTCHours(), next.getUTCMinutes()]).toEqual([2, 0]);
  for (const s of SCHEDULES) await queue('scheduled').removeJobScheduler(s.id);
});
