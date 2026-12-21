import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import app from '../app.js';
import { config } from '../config/config.js';
import { closeQueues } from '../jobs/queues.js';
import { runAs } from '../middleware/requestContext.js';
import { Membership } from '../models/membership.js';
import { Organization, type PRIORITIES } from '../models/organization.js';
import { Ticket } from '../models/ticket.js';
import { User } from '../models/user.js';
import type { Clock } from '../services/sla.js';
import type { TicketStatus } from '../services/ticketStateMachine.js';
import { signAccessToken } from '../services/tokens.js';
import redis from '../utils/redis.js';

type Who = { token: string; orgId: string; userId: string };
type Priority = (typeof PRIORITIES)[number];
let owner: Who;
let agent: Who;
let globex: Who;

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (d: number) => new Date(Date.now() - d * DAY);
const as = (who: Who) => ({ Authorization: `Bearer ${who.token}` });
const summary = (who: Who, range = '30d') => request(app).get(`/api/v1/sla/summary?range=${range}`).set(as(who));

type ClockSeed = { state: Clock['state']; metAt?: Date | null; dueAt?: Date; usedMin?: number };
let number = 1000;
// A ticket with hand-set SLA clocks; only the fields the dashboard reads matter.
function seed(who: Who, status: TicketStatus, priority: Priority, fr: ClockSeed, res: ClockSeed) {
  const clock = (c: ClockSeed, target: number) => ({
    targetMin: target,
    warnAt: new Date((c.dueAt ?? daysAgo(40)).getTime() - 60_000),
    dueAt: c.dueAt ?? daysAgo(40),
    metAt: c.metAt ?? null,
    usedMin: c.usedMin ?? null,
    state: c.state,
  });
  return runAs({ orgId: who.orgId }, () =>
    Ticket.create({
      number: ++number,
      subject: `T${number}`,
      description: 'x',
      category: 'technical',
      status,
      priority,
      requesterId: new Types.ObjectId(),
      assigneeId: who === owner ? agent.userId : null,
      sla: { firstResponse: clock(fr, 60), resolution: { ...clock(res, 240), remainingMin: null } },
    }),
  );
}

const met = (d: number, usedMin?: number): ClockSeed => ({ state: 'met', metAt: daysAgo(d), usedMin });
const late = (d: number): ClockSeed => ({ state: 'breached', metAt: daysAgo(d), usedMin: 999 });

beforeAll(async () => {
  await mongoose.connect(config.mongoUrl, { dbName: 'opsdesk_test_sla_summary' });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), Organization.init(), Membership.init(), Ticket.init()]);
  const signup = async (orgName: string, email: string) => {
    const b = (await request(app).post('/api/v1/auth/signup').send({ orgName, name: 'O', email, password: 'correct-horse' }))
      .body;
    return { token: b.accessToken, orgId: b.org.id, userId: b.user.id } as Who;
  };
  owner = await signup('Acme', 'owner@acme.com');
  globex = await signup('Globex', 'owner@globex.com');
  const u = await User.create({ email: 'neha@acme.com', name: 'Neha Singh' });
  await Membership.create({ orgId: owner.orgId, userId: u._id, role: 'agent' });
  agent = { token: signAccessToken(u.id, owner.orgId), orgId: owner.orgId, userId: u.id };

  const week = new Date(Date.now() + 7 * DAY);
  await Promise.all([
    // Resolved in the last 30 days: urgent 2 on time + 1 late, high 1 on time → 3/4.
    seed(owner, 'resolved', 'urgent', met(2, 20), met(1)),
    seed(owner, 'closed', 'urgent', met(5, 40), met(4)),
    seed(owner, 'resolved', 'urgent', late(3), late(3)),
    seed(owner, 'resolved', 'high', met(40, 100), met(10)),
    // The 30 days before: 1 on time, 1 late → 1/2. Older than that: ignored.
    seed(owner, 'resolved', 'medium', met(45), met(45)),
    seed(owner, 'closed', 'low', met(50), late(50)),
    seed(owner, 'resolved', 'low', met(70), late(70)),
    // Open: resolution at risk; first response breached (and resolution at risk: breached wins);
    // resolution breached; paused (not live); first response met late (stopped: not live).
    seed(owner, 'in_progress', 'high', met(1, 30), { state: 'at_risk', dueAt: week }),
    seed(owner, 'open', 'urgent', { state: 'breached', dueAt: daysAgo(1) }, { state: 'at_risk', dueAt: week }),
    seed(owner, 'in_progress', 'medium', met(1, 50), { state: 'breached', dueAt: daysAgo(10) }),
    seed(owner, 'waiting_on_customer', 'medium', met(1, 10), { state: 'paused', dueAt: daysAgo(2) }),
    seed(owner, 'open', 'low', late(1), { state: 'on_track', dueAt: week }),
    // Another org's tickets never count.
    seed(globex, 'resolved', 'urgent', late(1), late(1)),
    seed(globex, 'open', 'urgent', { state: 'breached', dueAt: daysAgo(1) }, { state: 'breached', dueAt: daysAgo(1) }),
  ]);
});

afterAll(async () => {
  await closeQueues();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await redis.quit();
});

it('the dashboard matches a hand count of a small org', async () => {
  const res = await summary(owner);
  expect(res.status).toBe(200);
  const s = res.body;
  expect(s).toMatchObject({ range: '30d', resolved: 4, compliance: 0.75, previousCompliance: 0.5, atRiskCount: 1, breachedCount: 2 });
  // First responses stopped in the range: 20, 40, 30, 50, 10, and two late ones of 999 each.
  expect(s.avgFirstResponseMin).toBe(Math.round((20 + 40 + 30 + 50 + 10 + 999 + 999) / 7));
  expect(s.byPriority).toEqual([
    { priority: 'urgent', firstResponseMins: 60, resolutionMins: 240, resolved: 3, breached: 1, compliance: 2 / 3 },
    { priority: 'high', firstResponseMins: 120, resolutionMins: 540, resolved: 1, breached: 0, compliance: 1 },
    { priority: 'medium', firstResponseMins: 240, resolutionMins: 1620, resolved: 0, breached: 0, compliance: null },
    { priority: 'low', firstResponseMins: expect.any(Number), resolutionMins: expect.any(Number), resolved: 0, breached: 0, compliance: null },
  ]);

  expect(s.atRisk).toEqual([
    expect.objectContaining({ priority: 'high', clock: 'resolution', state: 'at_risk', assigneeName: 'Neha Singh' }),
  ]);
  expect(s.atRisk[0].leftMin).toBeGreaterThan(0);
  expect(s.breached.map((b: { priority: string; clock: string }) => [b.priority, b.clock])).toEqual([
    ['medium', 'resolution'],
    ['urgent', 'firstResponse'],
  ]);
  expect(s.breached[0].leftMin).toBeLessThan(s.breached[1].leftMin);
  expect(s.breached[0].usedPct).toBeGreaterThan(100);
});

it('ticket counts carry the same live numbers; ranges change the period', async () => {
  const counts = (await request(app).get('/api/v1/tickets/counts').set(as(agent))).body;
  expect(counts).toMatchObject({ slaAtRisk: 1, slaBreached: 2 });
  expect((await summary(owner, '7d')).body).toMatchObject({ resolved: 3, compliance: 2 / 3 });
  expect((await summary(owner, '1y')).status).toBe(400);
});

it('managers and owners only; another org sees only its own', async () => {
  expect((await summary(agent)).status).toBe(403);
  expect((await summary(globex)).body).toMatchObject({ resolved: 1, compliance: 0, atRiskCount: 0, breachedCount: 1 });
});

it('the dashboard queries use indexes', async () => {
  const orgId = new Types.ObjectId(owner.orgId);
  const plan = async (filter: object) => JSON.stringify(await Ticket.collection.find(filter).explain('queryPlanner'));
  const period = await plan({
    orgId,
    $or: [{ 'sla.resolution.metAt': { $gte: daysAgo(60) } }, { 'sla.firstResponse.metAt': { $gte: daysAgo(30) } }],
  });
  expect(period).toContain('orgId_1_sla.resolution.metAt_1');
  expect(period).toContain('orgId_1_sla.firstResponse.metAt_1');
  expect(period).not.toContain('COLLSCAN');
  const live = await plan({
    orgId,
    status: { $in: ['open', 'in_progress', 'waiting_on_customer'] },
    $or: [
      { 'sla.firstResponse.state': { $in: ['at_risk', 'breached'] }, 'sla.firstResponse.metAt': null },
      { 'sla.resolution.state': { $in: ['at_risk', 'breached'] }, 'sla.resolution.metAt': null },
    ],
  });
  expect(live).not.toContain('COLLSCAN');
});
