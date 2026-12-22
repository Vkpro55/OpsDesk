import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import app from '../app.js';
import { config } from '../config/config.js';
import { closeQueues } from '../jobs/queues.js';
import { runAs } from '../middleware/requestContext.js';
import { AnalyticsDaily } from '../models/analyticsDaily.js';
import { Membership } from '../models/membership.js';
import { Organization } from '../models/organization.js';
import { Ticket } from '../models/ticket.js';
import { User } from '../models/user.js';
import { precomputeAnalytics } from '../services/analytics.js';
import { signAccessToken } from '../services/tokens.js';
import redis from '../utils/redis.js';

type Who = { token: string; orgId: string; userId: string };
let owner: Who;
let agent: Who;
let globex: Who;

const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(Date.now() - days * DAY - 60 * 60 * 1000);
const as = (who: Who) => ({ Authorization: `Bearer ${who.token}` });
const analytics = (who: Who, range = '30d') => request(app).get(`/api/v1/analytics?range=${range}`).set(as(who));

let number = 0;
const ticket = (createdAt: Date, extra: object = {}) => ({
  number: ++number,
  subject: 's',
  description: 'd',
  category: 'billing',
  priority: 'urgent',
  requesterId: new Types.ObjectId(),
  createdAt,
  updatedAt: createdAt,
  ...extra,
});
const resolved = (createdAt: Date, metAt: Date, usedMin: number, state: 'met' | 'breached', assigneeId: string) =>
  ticket(createdAt, {
    status: 'resolved',
    category: 'technical',
    priority: 'low',
    assigneeId,
    sla: { resolution: { targetMin: 60, warnAt: metAt, dueAt: metAt, metAt, usedMin, state, remainingMin: 0 } },
  });

beforeAll(async () => {
  await mongoose.connect(config.mongoUrl, { dbName: 'opsdesk_test_analytics' });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), Organization.init(), Membership.init(), Ticket.init(), AnalyticsDaily.init()]);
  const signup = async (orgName: string, email: string) => {
    const b = (await request(app).post('/api/v1/auth/signup').send({ orgName, name: 'Olga Owner', email, password: 'correct-horse' }))
      .body;
    return { token: b.accessToken, orgId: b.org.id, userId: b.user.id } as Who;
  };
  owner = await signup('Acme', 'owner@acme.com');
  globex = await signup('Globex', 'owner@globex.com');
  await Organization.updateOne({ _id: owner.orgId }, { 'settings.timezone': 'Asia/Kolkata' });
  const u = await User.create({ email: 'neha@acme.com', name: 'Neha Singh' });
  await Membership.create({ orgId: owner.orgId, userId: u._id, role: 'agent' });
  agent = { token: signAccessToken(u.id, owner.orgId), orgId: owner.orgId, userId: u.id };

  await runAs({ orgId: owner.orgId }, () =>
    Ticket.insertMany([
      ticket(ago(0)),
      ticket(ago(2)),
      ticket(ago(10)),
      ticket(ago(40)), // outside 30 days
      resolved(ago(40), ago(3), 20, 'met', agent.userId),
      resolved(ago(40), ago(4), 40, 'met', agent.userId),
      resolved(ago(40), ago(5), 90, 'breached', agent.userId),
      resolved(ago(70), ago(60), 5, 'met', agent.userId), // before both windows (8 weeks reach back at most 55 days)
    ]),
  );
  await runAs({ orgId: globex.orgId }, () => Ticket.insertMany([ticket(ago(1))]));
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await closeQueues();
  redis.disconnect();
});

it('the job stores one row per local day, and a second run changes nothing', async () => {
  await precomputeAnalytics();
  const rows = () => runAs({ orgId: owner.orgId }, () => AnalyticsDaily.countDocuments().exec());
  expect(await rows()).toBe(90);
  await precomputeAnalytics();
  expect(await rows()).toBe(90);
});

it('serves the range from stored days: miss, then hit, then miss after the job writes', async () => {
  await precomputeAnalytics();
  const first = await analytics(owner);
  expect(first.status).toBe(200);
  expect(first.headers['x-cache']).toBe('miss');
  const b = first.body;
  expect(b).toMatchObject({
    range: '30d',
    timezone: 'Asia/Kolkata',
    totals: { created: 3, resolved: 3, medianResolutionMin: 40 },
    byCategory: [{ category: 'billing', count: 3 }],
    agents: [{ userId: agent.userId, name: 'Neha Singh', resolved: 3, medianResolutionMin: 40 }],
  });
  expect(b.byDay).toHaveLength(30);
  expect(b.byDay.reduce((n: number, d: { count: number }) => n + d.count, 0)).toBe(3);
  expect(b.byPriority).toContainEqual({ priority: 'urgent', count: 3 });
  expect(b.heatmap.reduce((n: number, c: { count: number }) => n + c.count, 0)).toBe(3);
  expect(b.slaTrend).toHaveLength(8);
  expect(b.slaTrend.reduce((n: number, w: { met: number }) => n + w.met, 0)).toBe(2);
  expect(await redis.exists(`analytics:${owner.orgId}:summary:30d`)).toBe(1);

  const second = await analytics(owner);
  expect(second.headers['x-cache']).toBe('hit');
  expect(second.body).toEqual(b);

  await precomputeAnalytics();
  expect((await analytics(owner)).headers['x-cache']).toBe('miss');
});

it('each org gets only its own numbers', async () => {
  const res = await analytics(globex, '7d');
  expect(res.body.totals).toMatchObject({ created: 1, resolved: 0 });
  expect(res.body.agents).toEqual([]);
});

it('is manager and above, with a known range', async () => {
  expect((await analytics(agent)).status).toBe(403);
  expect((await analytics(owner, '1y')).status).toBe(400);
});
