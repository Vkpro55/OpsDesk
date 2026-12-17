import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import app from '../app.js';
import { config } from '../config/config.js';
import { runAs } from '../middleware/requestContext.js';
import { Counter } from '../models/counter.js';
import { Membership, type Role } from '../models/membership.js';
import { Organization } from '../models/organization.js';
import { Ticket } from '../models/ticket.js';
import { TicketEvent } from '../models/ticketEvent.js';
import { User } from '../models/user.js';
import { signAccessToken } from '../services/tokens.js';
import redis from '../utils/redis.js';

type Who = { userId: string; token: string };
const acme: Record<string, Who> = {};
let acmeId: string;
let globexOwner: Who;

const signup = async (orgName: string, email: string) => {
  const res = await request(app)
    .post('/api/v1/auth/signup')
    .send({ orgName, name: 'Owner', email, password: 'correct-horse' });
  return {
    orgId: res.body.org.id as string,
    who: { userId: res.body.user.id, token: res.body.accessToken } as Who,
  };
};

const addMember = async (orgId: string, role: Role, email: string) => {
  const user = await User.create({ email, name: email.split('@')[0] });
  await Membership.create({ orgId, userId: user._id, role });
  return { userId: user.id as string, token: signAccessToken(user.id, orgId) };
};

const as = (who: Who) => ({ Authorization: `Bearer ${who.token}` });
const create = (who: Who, body: object = {}) =>
  request(app)
    .post('/api/v1/tickets')
    .set(as(who))
    .send({
      subject: 'Cannot log in',
      description: 'The login page spins forever.',
      category: 'technical',
      ...body,
    });
const get = (who: Who, id: string) =>
  request(app).get(`/api/v1/tickets/${id}`).set(as(who));
const list = (who: Who, query: object = {}) =>
  request(app).get('/api/v1/tickets').set(as(who)).query(query);
const post = (who: Who, id: string, body: object) =>
  request(app).post(`/api/v1/tickets/${id}/messages`).set(as(who)).send(body);
const move = (who: Who, id: string, to: string) =>
  request(app).post(`/api/v1/tickets/${id}/status`).set(as(who)).send({ to });
const thread = async (who: Who, id: string) =>
  (await request(app).get(`/api/v1/tickets/${id}/messages`).set(as(who))).body
    .items as { kind: string; visibility: string; body?: string; type?: string }[];
const seqs = (ticketId: string) =>
  runAs({ orgId: acmeId }, () =>
    TicketEvent.find({ ticketId }).sort({ seq: 1 }).lean().exec(),
  ).then((events) => events.map((e) => [e.seq, e.type]));

beforeAll(async () => {
  await mongoose.connect(config.mongoUrl, { dbName: 'opsdesk_test_tickets_api' });
  await mongoose.connection.dropDatabase();
  await Promise.all([
    User.init(),
    Organization.init(),
    Membership.init(),
    Ticket.init(),
    TicketEvent.init(),
    Counter.init(),
  ]);

  const a = await signup('Acme', 'owner@acme.com');
  acmeId = a.orgId;
  acme.owner = a.who;
  globexOwner = (await signup('Globex', 'owner@globex.com')).who;
  acme.agent = await addMember(acmeId, 'agent', 'agent@acme.com');
  acme.ann = await addMember(acmeId, 'customer', 'ann@acme.com');
  acme.bob = await addMember(acmeId, 'customer', 'bob@acme.com');
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await redis.quit();
});

it('a customer opens a ticket: #1001, open, seq 1, event 1 written', async () => {
  const res = await create(acme.ann, { priority: 'high' });
  expect(res.status).toBe(201);
  expect(res.body).toMatchObject({
    number: 1001,
    status: 'open',
    priority: 'high',
    seq: 1,
    requesterId: acme.ann.userId,
    assigneeId: null,
  });
  expect(res.body).not.toHaveProperty('sla');

  const events = await runAs({ orgId: acmeId }, () =>
    TicketEvent.find({ ticketId: res.body.id }).lean().exec(),
  );
  expect(events).toMatchObject([{ seq: 1, type: 'ticket.created' }]);
});

it('a customer cannot open a ticket for someone else; bad input is refused', async () => {
  const res = await create(acme.ann, { requesterId: acme.bob.userId });
  expect(res.body.requesterId).toBe(acme.ann.userId);

  const badCategory = await create(acme.ann, { category: 'Gardening' });
  expect([badCategory.status, badCategory.body.error.code]).toEqual([
    400,
    'INVALID_CATEGORY',
  ]);
  expect((await create(acme.ann, { orgId: acmeId })).status).toBe(400);
  expect((await create(acme.ann, { subject: '  ' })).status).toBe(400);
});

it('staff open tickets on behalf of a customer, never of another staff member', async () => {
  const res = await create(acme.agent, { requesterId: acme.bob.userId });
  expect([res.status, res.body.requesterId]).toEqual([201, acme.bob.userId]);
  expect(res.body).toHaveProperty('sla');

  const notCustomer = await create(acme.agent, { requesterId: acme.owner.userId });
  expect(notCustomer.body.error.code).toBe('INVALID_REQUESTER');
  const otherOrg = await create(acme.agent, { requesterId: globexOwner.userId });
  expect(otherOrg.body.error.code).toBe('INVALID_REQUESTER');
});

it('ticket numbers stay unique under 20 parallel creates', async () => {
  const results = await Promise.all(
    Array.from({ length: 20 }, () => create(acme.agent)),
  );
  expect(results.every((r) => r.status === 201)).toBe(true);
  const numbers = results.map((r) => r.body.number as number);
  expect(new Set(numbers).size).toBe(20);
});

it('customer A gets 404 for customer B; staff see both; Org B sees nothing', async () => {
  const bobs = (await create(acme.bob)).body.id as string;
  const notFound = await get(acme.ann, bobs);
  expect([notFound.status, notFound.body.error.code]).toEqual([
    404,
    'TICKET_NOT_FOUND',
  ]);
  expect((await get(acme.bob, bobs)).status).toBe(200);
  expect((await get(acme.agent, bobs)).status).toBe(200);
  expect((await get(globexOwner, bobs)).status).toBe(404);

  const annList = (await list(acme.ann)).body.items as { requesterId: string }[];
  expect(annList.length).toBeGreaterThan(0);
  expect(annList.every((t) => t.requesterId === acme.ann.userId)).toBe(true);
  expect((await list(globexOwner)).body.items).toEqual([]);
});

it('the second page continues exactly where the first ended', async () => {
  const all = (await list(acme.owner, { limit: 100 })).body;
  expect(all.nextCursor).toBeNull();
  const allIds = all.items.map((t: { id: string }) => t.id);
  expect(allIds.length).toBeGreaterThan(14);

  const paged: string[] = [];
  let cursor: string | undefined;
  do {
    const page = (await list(acme.owner, { limit: 7, ...(cursor && { cursor }) }))
      .body;
    expect(page.items.length).toBeLessThanOrEqual(7);
    paged.push(...page.items.map((t: { id: string }) => t.id));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  expect(paged).toEqual(allIds);

  expect((await list(acme.owner, { limit: 101 })).status).toBe(400);
  expect((await list(acme.owner, { cursor: 'nope' })).status).toBe(400);
});

it("a customer's thread never contains internal notes or their events", async () => {
  const id = (await create(acme.ann)).body.id as string;
  const note = await post(acme.agent, id, {
    body: 'VIP, refund quietly',
    visibility: 'internal',
    mentions: [acme.owner.userId],
  });
  expect(note.status).toBe(201);
  expect(note.body.message.mentions).toEqual([acme.owner.userId]);
  expect((await post(acme.agent, id, { body: 'Looking into it' })).status).toBe(
    201,
  );

  const annSees = await thread(acme.ann, id);
  expect(annSees.length).toBeGreaterThan(0);
  expect(annSees.every((i) => i.visibility === 'public')).toBe(true);
  expect(JSON.stringify(annSees)).not.toContain('VIP');

  const agentSees = await thread(acme.agent, id);
  expect(agentSees.some((i) => i.body === 'VIP, refund quietly')).toBe(true);
  expect(agentSees.filter((i) => i.kind === 'event').map((i) => i.type)).toEqual([
    'ticket.created',
    'status.changed',
  ]);

  expect(
    (await request(app).get(`/api/v1/tickets/${id}/messages`).set(as(acme.bob)))
      .status,
  ).toBe(404);
});

it('a customer cannot post a note or mention a customer; staff cannot mention customers', async () => {
  const id = (await create(acme.ann)).body.id as string;
  const note = await post(acme.ann, id, { body: 'hi', visibility: 'internal' });
  expect([note.status, note.body.error.code]).toEqual([403, 'FORBIDDEN']);

  const badMention = await post(acme.agent, id, {
    body: 'cc',
    visibility: 'internal',
    mentions: [acme.bob.userId],
  });
  expect(badMention.body.error.code).toBe('INVALID_MENTION');
  expect(await seqs(id)).toEqual([[1, 'ticket.created']]);
});

it('status: illegal move is 409; customer reply on waiting moves it to in_progress', async () => {
  const id = (await create(acme.ann)).body.id as string;
  const illegal = await move(acme.agent, id, 'waiting_on_customer');
  expect([illegal.status, illegal.body.error.code]).toEqual([
    409,
    'INVALID_STATUS_TRANSITION',
  ]);
  expect(illegal.body.error.details.allowed).toEqual([
    'in_progress',
    'resolved',
    'closed',
  ]);
  expect((await move(acme.ann, id, 'closed')).status).toBe(403);

  expect((await move(acme.agent, id, 'in_progress')).body.status).toBe(
    'in_progress',
  );
  expect((await move(acme.agent, id, 'waiting_on_customer')).status).toBe(200);
  const reply = await post(acme.ann, id, { body: 'Here are the logs' });
  expect(reply.body.ticket.status).toBe('in_progress');
});

it('each action adds exactly one event with the next seq', async () => {
  const id = (await create(acme.ann)).body.id as string;
  await move(acme.agent, id, 'in_progress');
  await post(acme.agent, id, { body: 'On it' });
  await post(acme.agent, id, { body: 'Checked logs', visibility: 'internal' });
  await move(acme.agent, id, 'resolved');
  expect(await seqs(id)).toEqual([
    [1, 'ticket.created'],
    [2, 'status.changed'],
    [3, 'message.created'],
    [4, 'message.created'],
    [5, 'status.changed'],
  ]);
  expect((await get(acme.ann, id)).body.seq).toBe(5);

  // A reply that also moves the status writes one event per change.
  const reopened = await post(acme.ann, id, { body: 'Still broken' });
  expect(reopened.body.ticket.status).toBe('open');
  expect((await seqs(id)).slice(5)).toEqual([
    [6, 'message.created'],
    [7, 'status.changed'],
  ]);
});

it('portal data: counts and status filter are per customer; thread carries names; /me has categories', async () => {
  const id = (await create(acme.bob)).body.id as string;
  await move(acme.agent, id, 'resolved');

  const counts = (await request(app).get('/api/v1/tickets/counts').set(as(acme.bob)))
    .body as Record<string, number>;
  const all = (await list(acme.bob, { limit: 100 })).body.items as { status: string }[];
  expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(all.length);
  expect(counts.resolved).toBe(all.filter((t) => t.status === 'resolved').length);

  const resolved = (await list(acme.bob, { status: 'resolved,closed' })).body.items as {
    status: string;
  }[];
  expect(resolved.length).toBe(counts.resolved + counts.closed);
  expect(resolved.every((t) => ['resolved', 'closed'].includes(t.status))).toBe(true);
  expect((await list(acme.bob, { status: 'nope' })).status).toBe(400);

  await post(acme.agent, id, { body: 'Fixed it' });
  const items = await request(app).get(`/api/v1/tickets/${id}/messages`).set(as(acme.bob));
  expect(items.body.items).toContainEqual(
    expect.objectContaining({ kind: 'message', body: 'Fixed it', authorName: 'agent' }),
  );

  const me = await request(app).get('/api/v1/me').set(as(acme.bob));
  expect(me.body.org.categories).toEqual(['general', 'billing', 'technical']);
});

it('closed tickets take no more messages', async () => {
  const id = (await create(acme.ann)).body.id as string;
  await move(acme.agent, id, 'closed');
  const res = await post(acme.ann, id, { body: 'Hello?' });
  expect([res.status, res.body.error.code]).toEqual([409, 'TICKET_CLOSED']);
});
