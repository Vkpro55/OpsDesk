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
import { config } from '../config/config.js';
import { getContext, runAs } from '../middleware/requestContext.js';
import { Counter } from '../models/counter.js';
import { Membership, type Role } from '../models/membership.js';
import { Organization } from '../models/organization.js';
import { Ticket } from '../models/ticket.js';
import { TicketEvent } from '../models/ticketEvent.js';
import { User } from '../models/user.js';
import { signAccessToken } from '../services/tokens.js';
import { attachSockets, closeSockets, io } from '../sockets/index.js';
import { agentsRoom, staffRoom, ticketRoom } from '../sockets/rooms.js';
import redis from '../utils/redis.js';

type Who = { userId: string; membershipId: string; token: string };

let server: Server;
let url: string;
let orgId: string;
let owner: Who;
let globexOwner: Who;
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

// Records every event a socket receives, so a test can assert on silence.
const inbox = (s: Client) => {
  const got: string[] = [];
  s.onAny((event: string) => got.push(event));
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
  ]);

  server = app.listen(0);
  attachSockets(server);
  await once(server, 'listening');
  url = `http://localhost:${(server.address() as AddressInfo).port}`;

  const a = await signup('Acme', 'owner@acme.com');
  orgId = a.orgId;
  owner = a.who;
  globexOwner = (await signup('Globex', 'owner@globex.com')).who;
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
  s.onAny((event: string, payload: Record<string, unknown>) => got.push([event, payload]));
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
