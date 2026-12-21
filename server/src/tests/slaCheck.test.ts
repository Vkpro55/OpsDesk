import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import app from '../app.js';
import { config } from '../config/config.js';
import { closeQueues, queue } from '../jobs/queues.js';
import { runAs } from '../middleware/requestContext.js';
import { Membership } from '../models/membership.js';
import { Notification } from '../models/notification.js';
import { Organization } from '../models/organization.js';
import { Ticket } from '../models/ticket.js';
import { TicketEvent } from '../models/ticketEvent.js';
import { User } from '../models/user.js';
import { checkSlaClocks } from '../services/scheduled.js';
import type { Sla } from '../services/sla.js';
import { signAccessToken } from '../services/tokens.js';
import redis from '../utils/redis.js';

type Who = { token: string; orgId: string; userId: string };
let owner: Who;
let manager: Who;
let agent: Who;
let globex: Who;

const as = (who: Who) => ({ Authorization: `Bearer ${who.token}` });
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);
const inOrg = <T>(who: Who, fn: () => Promise<T>) => runAs({ orgId: who.orgId }, fn);

async function ticket(who: Who, assignee: Who | null) {
  const t = (
    await request(app)
      .post('/api/v1/tickets')
      .set(as(who))
      .send({ subject: 'Down', description: 'x', category: 'technical', priority: 'urgent' })
  ).body;
  if (assignee) await request(app).post(`/api/v1/tickets/${t.id}/assign`).set(as(who)).send({ assigneeId: assignee.userId });
  return t.id as string;
}

// Moves a ticket's clock times into the past, as if time had passed.
const age = (who: Who, id: string, set: Record<string, unknown>) =>
  inOrg(who, () => Ticket.updateOne({ _id: id }, { $set: set }).exec());
const clock = async (who: Who, id: string) =>
  (await inOrg(who, () => Ticket.findById(id).exec()))!.toObject().sla as unknown as Sla;
const notes = (who: Who, id: string) =>
  inOrg(who, () => Notification.find({ 'data.ticketId': id, type: /^sla_/ }).select('userId type').lean().exec());
const settle = (who: Who, id: string, n: number) =>
  expect.poll(async () => (await notes(who, id)).length, { timeout: 5000 }).toBe(n);

beforeAll(async () => {
  await mongoose.connect(config.mongoUrl, { dbName: 'opsdesk_test_sla_check' });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), Organization.init(), Membership.init(), Ticket.init(), TicketEvent.init()]);
  const signup = async (orgName: string, email: string) => {
    const b = (await request(app).post('/api/v1/auth/signup').send({ orgName, name: 'O', email, password: 'correct-horse' }))
      .body;
    return { token: b.accessToken, orgId: b.org.id, userId: b.user.id } as Who;
  };
  owner = await signup('Acme', 'owner@acme.com');
  globex = await signup('Globex', 'owner@globex.com');
  const member = async (role: 'manager' | 'agent') => {
    const u = await User.create({ email: `${role}@acme.com`, name: role });
    await Membership.create({ orgId: owner.orgId, userId: u._id, role });
    return { token: signAccessToken(u.id, owner.orgId), orgId: owner.orgId, userId: u.id as string };
  };
  manager = await member('manager');
  agent = await member('agent');
});

afterAll(async () => {
  await queue('email-notifications').obliterate({ force: true });
  await queue('webhook-delivery').obliterate({ force: true });
  await closeQueues();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await redis.quit();
});

it('past 80% a clock becomes at_risk once: an internal event, and the assignee is told', async () => {
  const id = await ticket(owner, agent);
  await age(owner, id, { 'sla.resolution.warnAt': minutesAgo(1) });

  const [first, second] = await Promise.all([checkSlaClocks(), checkSlaClocks()]);
  expect(first.atRisk + second.atRisk).toBe(1);
  expect(await checkSlaClocks()).toEqual({ atRisk: 0, breached: 0 });

  expect((await clock(owner, id)).resolution.state).toBe('at_risk');
  expect((await clock(owner, id)).firstResponse.state).toBe('on_track');
  const events = await inOrg(owner, () => TicketEvent.find({ ticketId: id, type: /^sla\./ }).lean().exec());
  expect(events).toEqual([
    expect.objectContaining({ type: 'sla.at_risk', payload: { clock: 'resolution' }, visibility: 'internal', actorId: null }),
  ]);
  await settle(owner, id, 1);
  expect(await notes(owner, id)).toEqual([expect.objectContaining({ type: 'sla_warning' })]);
  expect(String((await notes(owner, id))[0]!.userId)).toBe(agent.userId);
});

it('past 100% a clock is breached without a warning first; assignee and managers are told', async () => {
  const id = await ticket(owner, agent);
  await age(owner, id, { 'sla.firstResponse.warnAt': minutesAgo(30), 'sla.firstResponse.dueAt': minutesAgo(10) });
  expect(await checkSlaClocks()).toEqual({ atRisk: 0, breached: 1 });
  expect((await clock(owner, id)).firstResponse.state).toBe('breached');
  await settle(owner, id, 3);
  const got = (await notes(owner, id)).map((n) => [String(n.userId), n.type]).sort();
  expect(got).toEqual(
    [
      [agent.userId, 'sla_breached'],
      [manager.userId, 'sla_breached'],
      [owner.userId, 'sla_breached'],
    ].sort(),
  );
});

it('an unassigned ticket warns the managers; paused and met clocks are left alone', async () => {
  const id = await ticket(owner, null);
  await age(owner, id, { 'sla.resolution.warnAt': minutesAgo(1) });
  const paused = await ticket(owner, agent);
  await age(owner, paused, { 'sla.resolution.state': 'paused', 'sla.resolution.warnAt': minutesAgo(9), 'sla.resolution.dueAt': minutesAgo(5) });
  const met = await ticket(owner, agent);
  await age(owner, met, { 'sla.firstResponse.state': 'met', 'sla.firstResponse.warnAt': minutesAgo(9), 'sla.firstResponse.dueAt': minutesAgo(5) });

  expect(await checkSlaClocks()).toEqual({ atRisk: 1, breached: 0 });
  await settle(owner, id, 2);
  expect((await notes(owner, id)).map((n) => String(n.userId)).sort()).toEqual([manager.userId, owner.userId].sort());
  expect((await clock(owner, paused)).resolution.state).toBe('paused');
  expect((await clock(owner, met)).firstResponse.state).toBe('met');
});

it('one run covers every org, and each change is written inside its own org', async () => {
  const id = await ticket(globex, null);
  await age(globex, id, { 'sla.resolution.warnAt': minutesAgo(1) });
  expect(await checkSlaClocks()).toEqual({ atRisk: 1, breached: 0 });
  const event = await inOrg(globex, () => TicketEvent.findOne({ ticketId: id, type: 'sla.at_risk' }).lean().exec());
  expect(String((event as { orgId?: unknown })!.orgId)).toBe(globex.orgId);
  await settle(globex, id, 1);
  expect(String((await notes(globex, id))[0]!.userId)).toBe(globex.userId);
  expect(await inOrg(owner, () => Notification.countDocuments({ 'data.ticketId': id }).exec())).toBe(0);
});
