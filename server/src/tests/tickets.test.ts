import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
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
  const statuses = ['open', 'in_progress', 'waiting_on_customer', 'resolved', 'closed'];
  expect(statuses.reduce((sum, s) => sum + counts[s], 0)).toBe(all.length);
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

it('queue data: unassigned and mine counts, assignee filter, names and legal moves on each ticket', async () => {
  const counts = (await request(app).get('/api/v1/tickets/counts').set(as(acme.agent)))
    .body as Record<string, number>;
  const open = counts.open + counts.in_progress + counts.waiting_on_customer;
  expect(counts.unassigned).toBe(open);
  expect(counts.mine).toBe(0);

  const unassigned = (
    await list(acme.agent, { status: 'open,in_progress,waiting_on_customer', assignee: 'none', limit: 100 })
  ).body.items;
  expect(unassigned.length).toBe(counts.unassigned);
  expect((await list(acme.agent, { assignee: 'me' })).body.items).toEqual([]);
  expect((await list(acme.agent, { assignee: 'someone' })).status).toBe(400);

  const id = (await create(acme.ann)).body.id as string;
  const staffView = (await get(acme.agent, id)).body;
  expect(staffView).toMatchObject({
    requesterName: 'ann',
    assigneeName: null,
    allowedMoves: ['in_progress', 'resolved', 'closed'],
  });
  expect((await get(acme.ann, id)).body.allowedMoves).toEqual([]);
  await move(acme.agent, id, 'resolved');
  expect((await get(acme.ann, id)).body.allowedMoves).toEqual(['open']);
});

const assign = (who: Who, id: string, assigneeId: string | null) =>
  request(app).post(`/api/v1/tickets/${id}/assign`).set(as(who)).send({ assigneeId });
const load = async (orgId: string, who: Who) =>
  (await Membership.findOne({ orgId, userId: who.userId }))!.openTicketCount;

it('assignment: agents take or drop their own, managers reassign, counts follow status', async () => {
  const id = (await create(acme.ann)).body.id as string;
  expect((await assign(acme.ann, id, acme.ann.userId)).status).toBe(403);
  expect((await assign(acme.owner, id, acme.bob.userId)).body.error.code).toBe(
    'INVALID_ASSIGNEE',
  );
  expect((await assign(acme.owner, id, globexOwner.userId)).body.error.code).toBe(
    'INVALID_ASSIGNEE',
  );
  expect((await assign(globexOwner, id, globexOwner.userId)).status).toBe(404);

  const taken = await assign(acme.agent, id, acme.agent.userId);
  expect(taken.body).toMatchObject({ assigneeId: acme.agent.userId, assigneeName: 'agent' });
  expect(await load(acmeId, acme.agent)).toBe(1);
  expect((await assign(acme.agent, id, acme.owner.userId)).status).toBe(403);

  await assign(acme.owner, id, acme.owner.userId);
  expect([await load(acmeId, acme.agent), await load(acmeId, acme.owner)]).toEqual([0, 1]);
  expect((await assign(acme.agent, id, acme.agent.userId)).status).toBe(403);
  expect((await assign(acme.agent, id, null)).status).toBe(403);

  const events = (await seqs(id)).length;
  expect((await assign(acme.owner, id, acme.owner.userId)).status).toBe(200);
  expect((await seqs(id)).length).toBe(events);

  await move(acme.owner, id, 'resolved');
  expect(await load(acmeId, acme.owner)).toBe(0);
  await post(acme.ann, id, { body: 'Still broken' });
  expect(await load(acmeId, acme.owner)).toBe(1);
  await move(acme.owner, id, 'closed');
  expect(await load(acmeId, acme.owner)).toBe(0);
  expect((await assign(acme.owner, id, null)).body.error.code).toBe('TICKET_CLOSED');

  const assignments = (await thread(acme.owner, id)).filter(
    (i) => i.type === 'assignment.changed',
  );
  expect(assignments).toHaveLength(2);
});

it('auto-assign: least-loaded spreads 12 tickets 4/4/4, round-robin takes turns, removing an agent unassigns their open tickets', async () => {
  const { orgId, who: owner } = await signup('Initech', 'owner@initech.com');
  const agents: Who[] = [];
  for (const name of ['a1', 'a2', 'a3'])
    agents.push(await addMember(orgId, 'agent', `${name}@initech.com`));
  const customer = await addMember(orgId, 'customer', 'cust@initech.com');
  const loads = () => Promise.all(agents.map((a) => load(orgId, a)));
  const setMode = (mode: string) =>
    Organization.updateOne({ _id: orgId }, { 'settings.autoAssignMode': mode });

  await setMode('least_loaded');
  const created = [];
  for (let i = 0; i < 12; i++) created.push((await create(customer)).body);
  expect(await loads()).toEqual([4, 4, 4]);
  expect(created[0]).toMatchObject({ seq: 2 });
  const line = (await request(app).get(`/api/v1/tickets/${created[0].id}/messages`).set(as(owner)))
    .body.items.find((i: { type?: string }) => i.type === 'assignment.changed');
  expect(line.payload).toMatchObject({ from: null, auto: 'least_loaded' });

  await setMode('round_robin');
  const turns = [];
  for (let i = 0; i < 3; i++) turns.push((await create(customer)).body.assigneeId);
  expect(new Set(turns).size).toBe(3);
  expect(await loads()).toEqual([5, 5, 5]);

  const a1 = await Membership.findOne({ orgId, userId: agents[0]!.userId });
  expect((await request(app).delete(`/api/v1/members/${a1!.id}`).set(as(owner))).status).toBe(204);
  expect(await load(orgId, agents[0]!)).toBe(0);
  const stillAssigned = await runAs({ orgId }, () =>
    Ticket.countDocuments({ assigneeId: agents[0]!.userId }).exec(),
  );
  expect(stillAssigned).toBe(0);
});

it('making an agent a customer unassigns their open tickets; a staff role change keeps them', async () => {
  const { orgId, who: owner } = await signup('Umbrella', 'owner@umbrella.com');
  const agent = await addMember(orgId, 'agent', 'agent@umbrella.com');
  const customer = await addMember(orgId, 'customer', 'cust@umbrella.com');
  await Organization.updateOne({ _id: orgId }, { 'settings.autoAssignMode': 'least_loaded' });
  const id = (await create(customer)).body.id as string;
  const member = await Membership.findOne({ orgId, userId: agent.userId });
  const setRole = (role: string) =>
    request(app).patch(`/api/v1/members/${member!.id}`).set(as(owner)).send({ role });

  expect((await setRole('manager')).status).toBe(200);
  expect((await get(owner, id)).body.assigneeId).toBe(agent.userId);
  expect((await setRole('customer')).status).toBe(200);
  expect((await get(owner, id)).body.assigneeId).toBeNull();
  expect(await load(orgId, agent)).toBe(0);
});

it('edits: staff change priority, category and tags (normalized), one event each; no-ops, customers, status and Org B are refused', async () => {
  const id = (await create(acme.ann)).body.id as string;
  const edit = (who: Who, body: object) =>
    request(app).patch(`/api/v1/tickets/${id}`).set(as(who)).send(body);

  expect((await edit(acme.ann, { priority: 'urgent' })).status).toBe(403);
  expect((await edit(globexOwner, { priority: 'low' })).status).toBe(404);
  expect((await edit(acme.agent, { status: 'closed' })).status).toBe(400);
  expect((await edit(acme.agent, {})).status).toBe(400);
  expect((await edit(acme.agent, { category: 'gardening' })).body.error.code).toBe(
    'INVALID_CATEGORY',
  );

  const before = (await seqs(id)).length;
  const res = await edit(acme.agent, {
    priority: 'urgent',
    category: 'billing',
    tags: ['Payments ', 'payments', 'vip'],
  });
  expect(res.body).toMatchObject({
    priority: 'urgent',
    category: 'billing',
    tags: ['payments', 'vip'],
  });
  expect((await seqs(id)).slice(before).map(([, type]) => type)).toEqual([
    'priority.changed',
    'category.changed',
    'tags.changed',
  ]);

  await edit(acme.agent, { priority: 'urgent', tags: ['vip', 'payments'] });
  expect((await seqs(id)).length).toBe(before + 3);

  expect((await edit(acme.agent, { tags: ['vip'] })).body.tags).toEqual(['vip']);
  expect((await get(acme.agent, id)).body).toMatchObject({ priority: 'urgent', tags: ['vip'] });
  expect((await thread(acme.ann, id)).some((i) => i.type === 'tags.changed')).toBe(false);
});

const merge = (who: Who, id: string, targetId: string) =>
  request(app).post(`/api/v1/tickets/${id}/merge`).set(as(who)).send({ targetId });
const link = (who: Who, id: string, ticketId: string) =>
  request(app).post(`/api/v1/tickets/${id}/links`).set(as(who)).send({ ticketId });
const bodies = async (who: Who, id: string) =>
  (await thread(who, id)).filter((i) => i.kind === 'message').map((i) => i.body);

it('merge: the request and messages move, tags combine, source closes with events on both and frees its load; guards', async () => {
  const source = (await create(acme.ann, { description: 'Charged twice this month.' })).body.id as string;
  const target = (await create(acme.ann)).body.id as string;
  const bobs = (await create(acme.bob)).body.id as string;
  await post(acme.ann, source, { body: 'Same problem again' });
  await post(acme.agent, source, { body: 'Duplicate of the other one', visibility: 'internal' });
  await request(app).patch(`/api/v1/tickets/${source}`).set(as(acme.agent)).send({ tags: ['dup', 'billing'] });
  await request(app).patch(`/api/v1/tickets/${target}`).set(as(acme.agent)).send({ tags: ['billing'] });
  await assign(acme.agent, source, acme.agent.userId);
  const loadBefore = await load(acmeId, acme.agent);

  expect((await merge(acme.ann, source, target)).status).toBe(403);
  expect((await merge(globexOwner, source, target)).status).toBe(404);
  expect((await merge(acme.agent, source, source)).body.error.code).toBe('INVALID_MERGE');
  expect((await merge(acme.agent, source, bobs)).body.error.code).toBe(
    'MERGE_REQUESTER_MISMATCH',
  );

  const res = await merge(acme.agent, source, target);
  expect(res.body).toMatchObject({ status: 'closed', mergedInto: target });
  expect(await load(acmeId, acme.agent)).toBe(loadBefore - 1);
  expect(await bodies(acme.agent, target)).toEqual([
    'Charged twice this month.',
    'Same problem again',
    'Duplicate of the other one',
  ]);
  expect(await bodies(acme.agent, source)).toEqual([]);
  expect(await bodies(acme.ann, target)).toEqual(['Charged twice this month.', 'Same problem again']);
  expect((await get(acme.agent, target)).body.tags).toEqual(['billing', 'dup']);
  expect((await seqs(source)).slice(-2).map(([, type]) => type)).toEqual([
    'ticket.merged',
    'status.changed',
  ]);
  expect((await seqs(target)).at(-1)?.[1]).toBe('ticket.merged_in');
  expect((await get(acme.ann, source)).body.related.mergedInto).toMatchObject({
    id: target,
    status: 'open',
  });

  expect((await merge(acme.agent, source, target)).status).toBe(409);
  expect((await merge(acme.agent, target, source)).body.error.code).toBe('TICKET_CLOSED');
});

it('merge goes through the state machine: an in-progress source must be moved first', async () => {
  const source = (await create(acme.ann)).body.id as string;
  const target = (await create(acme.ann)).body.id as string;
  await move(acme.agent, source, 'in_progress');
  expect((await merge(acme.agent, source, target)).body.error.code).toBe(
    'INVALID_STATUS_TRANSITION',
  );
});

it('a merge that fails halfway leaves both tickets untouched', async () => {
  const source = (await create(acme.ann)).body.id as string;
  const target = (await create(acme.ann)).body.id as string;
  await post(acme.ann, source, { body: 'Original message' });

  // Let the target's events through, then fail on the source's: by then the
  // messages have moved and the target has changed, so all of it must roll back.
  const real = TicketEvent.insertMany.bind(TicketEvent);
  const spy = vi
    .spyOn(TicketEvent, 'insertMany')
    .mockImplementationOnce(real as never)
    .mockImplementationOnce((() => {
      throw new Error('boom');
    }) as never);
  const res = await merge(acme.agent, source, target);
  spy.mockRestore();

  expect(res.status).toBe(500);
  expect((await get(acme.agent, source)).body).toMatchObject({ status: 'open', mergedInto: null });
  expect(await bodies(acme.agent, source)).toEqual(['Original message']);
  expect(await bodies(acme.agent, target)).toEqual([]);
  expect(await seqs(target)).toEqual([[1, 'ticket.created']]);
});

it('link: both list each other, no status change, idempotent; customers only see links they may open', async () => {
  const a = (await create(acme.ann)).body.id as string;
  const b = (await create(acme.bob)).body.id as string;
  expect((await link(acme.ann, a, b)).status).toBe(403);
  expect((await link(acme.agent, a, a)).body.error.code).toBe('INVALID_LINK');

  expect((await link(acme.agent, a, b)).body).toMatchObject({ status: 'open', links: [b] });
  expect((await get(acme.agent, b)).body.links).toEqual([a]);
  await link(acme.agent, b, a);
  expect((await seqs(a)).map(([, type]) => type)).toEqual(['ticket.created', 'ticket.linked']);

  expect((await get(acme.agent, a)).body.related.links).toMatchObject([{ id: b }]);
  expect((await get(acme.ann, a)).body.related.links).toEqual([]);
  expect((await thread(acme.ann, a)).some((i) => i.type === 'ticket.linked')).toBe(false);
});

it('list ?requester= narrows staff lists; customers stay limited to their own', async () => {
  const bobOnly = (await list(acme.agent, { requester: acme.bob.userId, limit: 100 })).body
    .items as { requesterId: string }[];
  expect(bobOnly.length).toBeGreaterThan(0);
  expect(bobOnly.every((t) => t.requesterId === acme.bob.userId)).toBe(true);
  const annTries = (await list(acme.ann, { requester: acme.bob.userId })).body.items as {
    requesterId: string;
  }[];
  expect(annTries.every((t) => t.requesterId === acme.ann.userId)).toBe(true);
});

it('closed tickets take no more messages', async () => {
  const id = (await create(acme.ann)).body.id as string;
  await move(acme.agent, id, 'closed');
  const res = await post(acme.ann, id, { body: 'Hello?' });
  expect([res.status, res.body.error.code]).toEqual([409, 'TICKET_CLOSED']);
});
