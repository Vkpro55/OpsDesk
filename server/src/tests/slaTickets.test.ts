import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import app from '../app.js';
import { config } from '../config/config.js';
import { closeQueues } from '../jobs/queues.js';
import { Membership } from '../models/membership.js';
import { Organization } from '../models/organization.js';
import { Ticket } from '../models/ticket.js';
import { User } from '../models/user.js';
import { signAccessToken } from '../services/tokens.js';
import { addBusinessMinutes, type Calendar } from '../services/sla.js';
import redis from '../utils/redis.js';

type Who = { token: string; orgId: string };
let owner: Who;
let customer: Who & { userId: string };
let cal: Calendar;

const as = (who: Who) => ({ Authorization: `Bearer ${who.token}` });
const api = (who: Who, method: 'get' | 'post' | 'patch', path: string, body?: object) =>
  request(app)[method](`/api/v1/tickets${path}`).set(as(who)).send(body);
const ms = (iso: string) => new Date(iso).getTime();

beforeAll(async () => {
  await mongoose.connect(config.mongoUrl, { dbName: 'opsdesk_test_sla_tickets' });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), Organization.init(), Membership.init(), Ticket.init()]);
  const body = (
    await request(app)
      .post('/api/v1/auth/signup')
      .send({ orgName: 'Acme', name: 'Owner', email: 'owner@acme.com', password: 'correct-horse' })
  ).body;
  owner = { token: body.accessToken, orgId: body.org.id };
  const user = await User.create({ email: 'ann@acme.com', name: 'Ann' });
  await Membership.create({ orgId: owner.orgId, userId: user._id, role: 'customer' });
  customer = { token: signAccessToken(user.id, owner.orgId), orgId: owner.orgId, userId: user.id };
  const org = await Organization.findById(owner.orgId).lean();
  cal = { timezone: org!.settings.timezone, hours: org!.settings.businessHours as Calendar['hours'], holidays: [] };
});

afterAll(async () => {
  await closeQueues();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await redis.quit();
});

const newTicket = async (priority: string) =>
  (
    await api(owner, 'post', '/', {
      subject: 'Down',
      description: 'x',
      category: 'technical',
      priority,
      requesterId: customer.userId,
    })
  ).body;

it('a new P1 ticket gets its targets from the urgent policy, in business time; customers never see them', async () => {
  const t = await newTicket('urgent');
  const near = (iso: string, minutes: number) =>
    expect(Math.abs(ms(iso) - addBusinessMinutes(new Date(t.createdAt), minutes, cal).getTime())).toBeLessThan(5000);
  expect(t.sla.firstResponse).toMatchObject({ targetMin: 60, metAt: null, state: 'on_track' });
  expect(t.sla.resolution).toMatchObject({ targetMin: 240, metAt: null, state: 'on_track', remainingMin: null });
  near(t.sla.firstResponse.warnAt, 48);
  near(t.sla.firstResponse.dueAt, 60);
  near(t.sla.resolution.warnAt, 192);
  near(t.sla.resolution.dueAt, 240);
  expect((await api(customer, 'get', `/${t.id}`)).body.sla).toBeUndefined();
});

it('an internal note leaves first response running; the first public staff reply meets it', async () => {
  const t = await newTicket('high');
  const note = await api(owner, 'post', `/${t.id}/messages`, { body: 'checking logs', visibility: 'internal' });
  expect(note.body.ticket.sla.firstResponse.metAt).toBeNull();
  const reply = await api(owner, 'post', `/${t.id}/messages`, { body: 'On it', visibility: 'public' });
  expect(reply.body.ticket.sla.firstResponse).toMatchObject({ metAt: expect.any(String), state: 'met' });
  expect(reply.body.ticket.status).toBe('in_progress');
});

it('waiting on the customer pauses resolution, and the reply resumes it; resolving stops it', async () => {
  const t = await newTicket('medium');
  await api(owner, 'post', `/${t.id}/status`, { to: 'in_progress' });
  const waiting = (await api(owner, 'post', `/${t.id}/status`, { to: 'waiting_on_customer' })).body;
  expect(waiting.sla.resolution).toMatchObject({ state: 'paused', remainingMin: expect.any(Number) });
  expect(waiting.sla.resolution.remainingMin).toBeGreaterThan(1600);

  const back = (await api(customer, 'post', `/${t.id}/messages`, { body: 'here you go', visibility: 'public' })).body;
  expect(back.ticket.status).toBe('in_progress');
  const resumed = (await api(owner, 'get', `/${t.id}`)).body.sla.resolution;
  expect(resumed).toMatchObject({ state: 'on_track', remainingMin: null });
  expect(ms(resumed.dueAt)).toBeGreaterThanOrEqual(ms(t.sla.resolution.dueAt) - 5000);

  const done = (await api(owner, 'post', `/${t.id}/status`, { to: 'resolved' })).body.sla;
  expect(done.resolution).toMatchObject({ metAt: expect.any(String), state: 'met' });
  expect(done.firstResponse).toMatchObject({ metAt: expect.any(String), state: 'met' });
});

it('a priority change recomputes both targets with the new policy', async () => {
  const t = await newTicket('low');
  const edited = (await api(owner, 'patch', `/${t.id}`, { priority: 'urgent' })).body.sla;
  expect(edited.firstResponse.targetMin).toBe(60);
  expect(edited.resolution.targetMin).toBe(240);
  expect(ms(edited.resolution.dueAt)).toBeLessThan(ms(t.sla.resolution.dueAt));
});

it('the dashboard and breach-job queries use the SLA indexes', async () => {
  const plan = async (filter: object) =>
    JSON.stringify(await Ticket.collection.find(filter).explain('queryPlanner'));
  expect(
    await plan({ orgId: new mongoose.Types.ObjectId(owner.orgId), 'sla.resolution.state': 'on_track', 'sla.resolution.dueAt': { $lt: new Date() } }),
  ).toContain('sla.resolution.state_1_sla.resolution.dueAt_1');
  expect(await plan({ 'sla.resolution.state': 'on_track', 'sla.resolution.warnAt': { $lte: new Date() } })).toContain(
    'sla.resolution.state_1_sla.resolution.warnAt_1',
  );
  expect(await plan({ 'sla.firstResponse.state': 'on_track', 'sla.firstResponse.warnAt': { $lte: new Date() } })).toContain(
    'sla.firstResponse.state_1_sla.firstResponse.warnAt_1',
  );
});
