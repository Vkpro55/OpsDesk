import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { io as connectClient, type Socket as Client } from 'socket.io-client';
import request from 'supertest';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import app from '../app.js';
import { emitter } from '../jobs/emitter.js';
import { config } from '../config/config.js';
import { getContext, runAs } from '../middleware/requestContext.js';
import { Counter } from '../models/counter.js';
import { Membership, type Role } from '../models/membership.js';
import { Notification } from '../models/notification.js';
import { Organization } from '../models/organization.js';
import { Ticket } from '../models/ticket.js';
import { TicketEvent } from '../models/ticketEvent.js';
import { User } from '../models/user.js';
import { signAccessToken } from '../services/tokens.js';
import { attachSockets, closeSockets, io } from '../sockets/index.js';
import { agentsRoom, staffRoom, ticketRoom, userRoom } from '../sockets/rooms.js';
import redis from '../utils/redis.js';

type Who = { userId: string; membershipId: string; token: string };

let server: Server;
let url: string;
let orgId: string;
let owner: Who;
let globexOwner: Who;
let globexOrgId: string;
const acme: Record<string, Who> = {};
const clients: Client[] = [];

const signup = async (orgName: string, email: string) => {
  const res = await request(app)
    .post('/api/v1/auth/signup')
    .send({ orgName, name: 'Owner', email, password: 'correct-horse' });
  const m = await Membership.findOne({ userId: res.body.user.id });
  return {
    orgId: res.body.org.id as string,
    who: {
      userId: res.body.user.id,
      membershipId: m!.id,
      token: res.body.accessToken,
    } as Who,
  };
};

const addMember = async (role: Role, email: string): Promise<Who> => {
  const user = await User.create({ email, name: email.split('@')[0] });
  const m = await Membership.create({ orgId, userId: user._id, role });
  return {
    userId: user.id,
    membershipId: m.id,
    token: signAccessToken(user.id, orgId),
  };
};

const as = (who: Who) => ({ Authorization: `Bearer ${who.token}` });

const createTicket = async (who: Who) =>
  (
    await request(app).post('/api/v1/tickets').set(as(who)).send({
      subject: 'Cannot log in',
      description: 'The login page spins forever.',
      category: 'technical',
    })
  ).body.id as string;

const connect = (auth: Record<string, unknown> = {}) =>
  new Promise<Client>((resolve, reject) => {
    const s = connectClient(url, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      auth,
    });
    clients.push(s);
    s.on('connect', () => resolve(s));
    s.on('connect_error', reject);
  });

const join = (s: Client, payload: unknown) => s.emitWithAck('ticket:join', payload);

// Presence, viewers, typing and notifications have their own tests; the rest ignore them.
const ticketEvent = (event: string) => !/^(presence|viewers|typing|notification):/.test(event);

// Records every ticket event a socket receives, so a test can assert on silence.
const inbox = (s: Client) => {
  const got: string[] = [];
  s.onAny((event: string) => ticketEvent(event) && got.push(event));
  return got;
};

beforeAll(async () => {
  await mongoose.connect(config.mongoUrl, { dbName: 'opsdesk_test_sockets' });
  await mongoose.connection.dropDatabase();
  await Promise.all([
    User.init(),
    Organization.init(),
    Membership.init(),
    Ticket.init(),
    TicketEvent.init(),
    Counter.init(),
    Notification.init(),
  ]);

  server = app.listen(0);
  attachSockets(server);
  await once(server, 'listening');
  url = `http://localhost:${(server.address() as AddressInfo).port}`;

  const a = await signup('Acme', 'owner@acme.com');
  orgId = a.orgId;
  owner = a.who;
  const g = await signup('Globex', 'owner@globex.com');
  globexOwner = g.who;
  globexOrgId = g.orgId;
  acme.agent = await addMember('agent', 'agent@acme.com');
  acme.alice = await addMember('customer', 'alice@acme.com');
  acme.bob = await addMember('customer', 'bob@acme.com');
});

afterAll(async () => {
  clients.forEach((c) => c.close());
  await closeSockets();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await redis.quit();
});

it('refuses a socket with no token, a bad token or a forged token', async () => {
  const forged = jwt.sign({ orgId }, 'not-the-secret', {
    subject: acme.agent.userId,
  });
  for (const auth of [{}, { token: 'garbage' }, { token: forged }])
    await expect(connect(auth)).rejects.toThrow('UNAUTHENTICATED');
});

it('accepts a valid token and runs handlers in the member’s context', async () => {
  io!.on('connection', (socket) =>
    socket.on('whoami', (ack: (ctx: unknown) => void) => ack(getContext())),
  );
  const s = await connect({ token: acme.agent.token });
  expect(await s.emitWithAck('whoami')).toMatchObject({
    orgId,
    userId: acme.agent.userId,
    role: 'agent',
    requestId: expect.any(String),
  });
});

it('internal events reach staff in the ticket, never the customer', async () => {
  const ticketId = await createTicket(acme.alice);
  const staff = await connect({ token: acme.agent.token });
  const customer = await connect({ token: acme.alice.token });
  expect(await join(staff, { ticketId })).toEqual({ ok: true });
  expect(await join(customer, { ticketId, lastSeq: 1 })).toMatchObject({ ok: true });
  const staffGot = inbox(staff);
  const customerGot = inbox(customer);

  io!.to(agentsRoom(ticketId)).emit('note:created', { ticketId });
  io!.to(ticketRoom(ticketId)).emit('message:created', { ticketId });
  io!.to(staffRoom(orgId)).emit('queue:updated', { ticketId });
  await sleep(200);

  expect(staffGot.sort()).toEqual(['message:created', 'note:created', 'queue:updated']);
  expect(customerGot).toEqual(['message:created']);
});

it('a customer can’t join another customer’s ticket; Org B can’t join Org A’s', async () => {
  const ticketId = await createTicket(acme.alice);
  for (const who of [acme.bob, globexOwner]) {
    const s = await connect({ token: who.token });
    const got = inbox(s);
    expect(await join(s, { ticketId })).toEqual({
      error: { code: 'TICKET_NOT_FOUND', message: 'Ticket not found.' },
    });
    io!.to(ticketRoom(ticketId)).emit('message:created', { ticketId });
    await sleep(100);
    expect(got).toEqual([]);
  }
});

it('rejects a bad payload and joins nothing', async () => {
  const s = await connect({ token: owner.token });
  for (const payload of [{}, { ticketId: 'ticket:1' }, 'x'])
    expect(await join(s, payload)).toMatchObject({
      error: { code: 'VALIDATION_ERROR' },
    });
});

it('ticket:leave stops the ticket’s events', async () => {
  const ticketId = await createTicket(acme.alice);
  const s = await connect({ token: owner.token });
  await join(s, { ticketId });
  expect(await s.emitWithAck('ticket:leave', { ticketId })).toEqual({ ok: true });
  const got = inbox(s);
  io!.to(ticketRoom(ticketId)).emit('message:created', { ticketId });
  io!.to(agentsRoom(ticketId)).emit('note:created', { ticketId });
  await sleep(100);
  expect(got).toEqual([]);
});

const record = (s: Client) => {
  const got: [string, Record<string, unknown>][] = [];
  s.onAny((event: string, payload: Record<string, unknown>) => ticketEvent(event) && got.push([event, payload]));
  return got;
};

const inRoom = async (ticketId: string) => {
  const staff = await connect({ token: owner.token });
  const customer = await connect({ token: acme.alice.token });
  await join(staff, { ticketId });
  await join(customer, { ticketId });
  return { staff: record(staff), customer: record(customer) };
};

it('a status change via the API sends exactly one ticket:updated with the new seq, per audience', async () => {
  const ticketId = await createTicket(acme.alice);
  const { staff, customer } = await inRoom(ticketId);

  const res = await request(app)
    .post(`/api/v1/tickets/${ticketId}/status`)
    .set(as(owner))
    .send({ to: 'in_progress' });
  expect(res.status).toBe(200);
  await sleep(200);

  const updates = (got: typeof staff) => got.filter(([e]) => e === 'ticket:updated');
  for (const got of [staff, customer]) {
    expect(updates(got)).toHaveLength(1);
    expect(updates(got)[0]![1]).toMatchObject({
      ticketId,
      seq: res.body.seq,
      item: { kind: 'event', type: 'status.changed', payload: { to: 'in_progress' } },
      ticket: { status: 'in_progress', seq: res.body.seq },
    });
  }
  expect(updates(staff)[0]![1].ticket).toHaveProperty('sla');
  expect(updates(customer)[0]![1].ticket).not.toHaveProperty('sla');
  expect(staff.map(([e]) => e)).toContain('queue:updated');
  expect(customer.map(([e]) => e)).toEqual(['ticket:updated']);
});

it('an internal note via the API reaches staff only; a public reply reaches both', async () => {
  const ticketId = await createTicket(acme.alice);
  const { staff, customer } = await inRoom(ticketId);
  const post = (body: object) =>
    request(app).post(`/api/v1/tickets/${ticketId}/messages`).set(as(owner)).send(body);

  expect((await post({ body: 'Refund approved?', visibility: 'internal' })).status).toBe(201);
  await sleep(200);
  expect(staff.map(([e]) => e)).toEqual(['note:created', 'queue:updated']);
  expect(staff[0]![1]).toMatchObject({
    item: { kind: 'message', body: 'Refund approved?', visibility: 'internal', authorName: 'Owner' },
  });
  expect(customer).toEqual([]);

  expect((await post({ body: 'We are on it.' })).status).toBe(201);
  await sleep(200);
  expect(customer.map(([e]) => e)).toEqual(['message:created', 'ticket:updated']);
  expect(customer.map(([, p]) => p.seq)).toEqual([3, 4]);
});

it('a change that rolls back sends nothing', async () => {
  const a = await createTicket(acme.alice);
  const b = await createTicket(acme.alice);
  const one = await inRoom(a);
  const two = await inRoom(b);
  const real = TicketEvent.insertMany.bind(TicketEvent);
  const spy = vi
    .spyOn(TicketEvent, 'insertMany')
    .mockImplementationOnce(real as never)
    .mockImplementationOnce((() => {
      throw new Error('boom');
    }) as never);

  const res = await request(app)
    .post(`/api/v1/tickets/${a}/merge`)
    .set(as(owner))
    .send({ targetId: b });
  spy.mockRestore();
  expect(res.status).toBe(500);
  await sleep(200);
  for (const got of [one.staff, one.customer, two.staff, two.customer]) expect(got).toEqual([]);
});

const seqOf = async (ticketId: string) =>
  (await request(app).get(`/api/v1/tickets/${ticketId}`).set(as(owner))).body.seq as number;
const ownerDoes = (ticketId: string, path: string, body: object) =>
  request(app).post(`/api/v1/tickets/${ticketId}${path}`).set(as(owner)).send(body);
type Replay = { ok: true; seq: number; events: { event: string; payload: { seq: number } }[] };

it('rejoining with lastSeq replays exactly what was missed; customers skip internal events', async () => {
  const ticketId = await createTicket(acme.alice);
  const last = await seqOf(ticketId);
  const before = await connect({ token: acme.alice.token });
  await join(before, { ticketId });
  before.close();

  await ownerDoes(ticketId, '/status', { to: 'in_progress' });
  await ownerDoes(ticketId, '/messages', { body: 'Checking logs', visibility: 'internal' });
  await ownerDoes(ticketId, '/messages', { body: 'Found it' });

  const customer = (await join(await connect({ token: acme.alice.token }), {
    ticketId,
    lastSeq: last,
  })) as Replay;
  expect(customer.seq).toBe(last + 3);
  expect(customer.events.map((e) => [e.event, e.payload.seq])).toEqual([
    ['ticket:updated', last + 1],
    ['message:created', last + 3],
  ]);

  const staff = (await join(await connect({ token: owner.token }), {
    ticketId,
    lastSeq: last,
  })) as Replay;
  expect(staff.events.map((e) => [e.event, e.payload.seq])).toEqual([
    ['ticket:updated', last + 1],
    ['note:created', last + 2],
    ['message:created', last + 3],
  ]);

  const upToDate = await join(await connect({ token: owner.token }), {
    ticketId,
    lastSeq: last + 3,
  });
  expect(upToDate).toEqual({ ok: true, seq: last + 3, events: [] });
});

it('rejoining asks for a REST refetch when events expired or lastSeq is ahead', async () => {
  const ticketId = await createTicket(acme.alice);
  const last = await seqOf(ticketId);
  await ownerDoes(ticketId, '/status', { to: 'in_progress' });
  await ownerDoes(ticketId, '/status', { to: 'waiting_on_customer' });
  await runAs({ orgId }, async () => {
    await TicketEvent.deleteOne({ ticketId, seq: last + 1 });
  });

  const s = await connect({ token: owner.token });
  for (const lastSeq of [last, last + 5])
    expect(await join(s, { ticketId, lastSeq })).toEqual({ ok: true, resyncRequired: true });
});

const events = (s: Client, prefix: string) => {
  const got: [string, Record<string, unknown>][] = [];
  s.onAny((event: string, payload: Record<string, unknown>) => {
    if (event.startsWith(prefix)) got.push([event, payload]);
  });
  return got;
};

it('typing: internal-note typing reaches staff only; public typing reaches the customer', async () => {
  const ticketId = await createTicket(acme.alice);
  const typist = await connect({ token: owner.token });
  const otherStaff = await connect({ token: acme.agent.token });
  const customer = await connect({ token: acme.alice.token });
  for (const s of [typist, otherStaff, customer]) await join(s, { ticketId });
  const staffGot = events(otherStaff, 'typing:');
  const customerGot = events(customer, 'typing:');

  const type = (s: Client, channel: string) => s.emitWithAck('typing:start', { ticketId, channel });
  expect(await type(typist, 'internal')).toEqual({ ok: true });
  await sleep(150);
  expect(staffGot).toHaveLength(1);
  expect(customerGot).toEqual([]);

  await type(typist, 'public');
  await sleep(150);
  expect(customerGot).toEqual([
    ['typing:start', { ticketId, channel: 'public', userId: owner.userId, name: 'Owner' }],
  ]);

  expect(await type(customer, 'internal')).toMatchObject({ error: { code: 'NOT_IN_TICKET' } });
  const outsider = await connect({ token: acme.bob.token });
  expect(await type(outsider, 'public')).toMatchObject({ error: { code: 'NOT_IN_TICKET' } });
});

it('presence: online with the first tab, away only when every tab is away, offline after the last closes', async () => {
  const agent2 = await addMember('agent', 'agent2@acme.com');
  const watcher = await connect({ token: owner.token });
  const seen = events(watcher, 'presence:');
  const about = () => seen.filter(([, p]) => p.userId === agent2.userId).map(([, p]) => p.status);

  const tab1 = await connect({ token: agent2.token });
  const tab2 = await connect({ token: agent2.token });
  await sleep(200);
  expect(about()).toEqual(['online']);
  expect(await watcher.emitWithAck('presence:list', {})).toMatchObject({
    ok: true,
    presence: { [agent2.userId]: 'online' },
  });

  tab1.emit('presence:away');
  await sleep(200);
  expect(about()).toEqual(['online']);
  tab2.emit('presence:away');
  await sleep(200);
  expect(about()).toEqual(['online', 'away']);

  tab1.close();
  tab2.close();
  await sleep(300);
  expect(about()).toEqual(['online', 'away', 'offline']);
});

it('presence: a customer sees only the agent handling their open ticket', async () => {
  const agent3 = await addMember('agent', 'agent3@acme.com');
  const ticketId = await createTicket(acme.alice);
  await ownerDoes(ticketId, '/assign', { assigneeId: agent3.userId });
  const customer = await connect({ token: acme.alice.token });
  await join(customer, { ticketId });
  const seen = events(customer, 'presence:');

  await connect({ token: agent3.token });
  await sleep(300);
  expect(seen).toEqual([['presence:updated', { userId: agent3.userId, status: 'online' }]]);
  const list = (await customer.emitWithAck('presence:list', {})) as { presence: Record<string, string> };
  expect(list.presence[agent3.userId]).toBe('online');
  expect(list.presence).not.toHaveProperty(owner.userId);
});

it('viewers: staff see who has the ticket open; customers never get the list', async () => {
  const ticketId = await createTicket(acme.alice);
  const staff = await connect({ token: owner.token });
  const seen = events(staff, 'viewers:');
  await join(staff, { ticketId });
  const customer = await connect({ token: acme.alice.token });
  const customerSeen = events(customer, 'viewers:');
  await join(customer, { ticketId });
  await sleep(200);
  const names = () => (seen.at(-1)![1].viewers as { name: string }[]).map((v) => v.name).sort();
  expect(names()).toEqual(['Owner', 'alice']);

  await customer.emitWithAck('ticket:leave', { ticketId });
  await sleep(200);
  expect(names()).toEqual(['Owner']);
  expect(customerSeen).toEqual([]);
});

it('auto-assign prefers an online agent over a less loaded offline one', async () => {
  const offline = await addMember('agent', 'offline@acme.com');
  const online = await addMember('agent', 'online@acme.com');
  await connect({ token: online.token });
  await sleep(200);
  await Membership.updateMany({ orgId, role: 'agent' }, { openTicketCount: 50 });
  await Membership.updateOne({ userId: offline.userId }, { openTicketCount: 0 });
  await Organization.updateOne({ _id: orgId }, { 'settings.autoAssignMode': 'least_loaded' });

  const ticketId = await createTicket(acme.alice);
  const res = await request(app).get(`/api/v1/tickets/${ticketId}`).set(as(owner));
  expect(res.body.assigneeId).not.toBe(offline.userId);
  expect(res.body.assigneeId).not.toBeNull();
  await Organization.updateOne({ _id: orgId }, { 'settings.autoAssignMode': 'off' });
});

it('notifications: assigning, @mentioning and a customer reply light up the right bell at once', async () => {
  const neha = await addMember('agent', 'neha@acme.com');
  const s = await connect({ token: neha.token });
  const got: { type: string; actorName: string | null; ticketNumber: number }[] = [];
  s.on('notification:created', ({ notification }) => got.push(notification));
  const ticketId = await createTicket(acme.alice);
  const say = (who: Who, body: object) =>
    request(app).post(`/api/v1/tickets/${ticketId}/messages`).set(as(who)).send(body);

  await request(app)
    .post(`/api/v1/tickets/${ticketId}/assign`)
    .set(as(owner))
    .send({ assigneeId: neha.userId });
  await say(owner, { body: '@neha can you check?', visibility: 'internal', mentions: [neha.userId] });
  await say(acme.alice, { body: 'Any update?' });
  // Your own actions never notify you.
  await say(neha, { body: 'note to self', visibility: 'internal', mentions: [neha.userId] });
  const mine = await createTicket(acme.alice);
  await request(app).post(`/api/v1/tickets/${mine}/assign`).set(as(neha)).send({ assigneeId: neha.userId });
  await sleep(300);

  expect(got.map((n) => [n.type, n.actorName])).toEqual([
    ['assigned', 'Owner'],
    ['mentioned', 'Owner'],
    ['reply', 'alice'],
  ]);
  const list = (who: Who) => request(app).get('/api/v1/notifications').set(as(who));
  const before = await list(neha);
  expect(before.body.unreadCount).toBe(3);
  expect(before.body.items).toHaveLength(3);

  const first = before.body.items[0].id;
  // Another user, in this org or another, can't touch it.
  for (const who of [owner, globexOwner])
    expect(
      (await request(app).post(`/api/v1/notifications/${first}/read`).set(as(who))).status,
    ).toBe(404);
  expect((await list(globexOwner)).body).toEqual({ items: [], unreadCount: 0 });

  await request(app).post(`/api/v1/notifications/${first}/read`).set(as(neha)).expect(204);
  expect((await list(neha)).body.unreadCount).toBe(2);
  await request(app).post('/api/v1/notifications/read-all').set(as(neha)).expect(204);
  const after = await list(neha);
  expect(after.body.unreadCount).toBe(0);
  expect(after.body.items.every((n: { readAt: string | null }) => n.readAt)).toBe(true);
});

it('a user in two orgs gets each org’s notifications only on that org’s socket', async () => {
  const user = await User.create({ email: 'priya@both.com', name: 'Priya' });
  await Membership.create([
    { orgId, userId: user._id, role: 'agent' },
    { orgId: globexOrgId, userId: user._id, role: 'agent' },
  ]);
  const inOrg = (org: string) => new Promise<string[]>((resolve) => {
    void connect({ token: signAccessToken(user.id, org) }).then((s) => {
      const got: string[] = [];
      s.on('notification:created', ({ notification }) => got.push(notification.subject));
      resolve(got);
    });
  });
  const acmeBell = await inOrg(orgId);
  const globexBell = await inOrg(globexOrgId);

  const ticket = await request(app)
    .post('/api/v1/tickets')
    .set(as(globexOwner))
    .send({ subject: 'Globex secret', description: 'd', category: 'technical' });
  await request(app)
    .post(`/api/v1/tickets/${ticket.body.id}/assign`)
    .set(as(globexOwner))
    .send({ assigneeId: user.id })
    .expect(200);
  await sleep(300);

  expect(globexBell).toEqual(['Globex secret']);
  expect(acmeBell).toEqual([]);
  await Membership.deleteMany({ userId: user._id });
});

it('the worker’s Redis emitter reaches a browser socket through the API servers', async () => {
  const s = await connect({ token: owner.token });
  const got = new Promise((resolve) => s.on('worker:ping', resolve));
  emitter.to(userRoom(orgId, owner.userId)).emit('worker:ping', { from: 'worker' });
  expect(await got).toEqual({ from: 'worker' });
});

it('staff list for @mentions: active staff of my org only, agents and up', async () => {
  const res = await request(app).get('/api/v1/members/staff').set(as(acme.agent)).expect(200);
  const names = res.body.staff.map((m: { name: string }) => m.name);
  expect(names).toContain('neha');
  expect(names).not.toContain('alice');
  const globex = await request(app).get('/api/v1/members/staff').set(as(globexOwner));
  expect(globex.body.staff.map((m: { userId: string }) => m.userId)).toEqual([globexOwner.userId]);
  expect((await request(app).get('/api/v1/members/staff').set(as(acme.alice))).status).toBe(403);
});

it('a role change disconnects the member so they rejoin with the new role', async () => {
  const s = await connect({ token: acme.agent.token });
  const gone = new Promise((resolve) => s.on('disconnect', resolve));
  const res = await request(app)
    .patch(`/api/v1/members/${acme.agent.membershipId}`)
    .set(as(owner))
    .send({ role: 'customer' });
  expect(res.status).toBe(200);
  expect(await gone).toBe('io server disconnect');
  await request(app)
    .patch(`/api/v1/members/${acme.agent.membershipId}`)
    .set(as(owner))
    .send({ role: 'agent' });
});

it('removing a member disconnects their sockets and refuses new ones', async () => {
  const s = await connect({ token: acme.agent.token });
  const gone = new Promise((resolve) => s.on('disconnect', resolve));
  const del = await request(app)
    .delete(`/api/v1/members/${acme.agent.membershipId}`)
    .set(as(owner));
  expect(del.status).toBe(204);
  expect(await gone).toBe('io server disconnect');
  await expect(connect({ token: acme.agent.token })).rejects.toThrow(
    'UNAUTHENTICATED',
  );
});
