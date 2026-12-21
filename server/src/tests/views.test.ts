import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import app from '../app.js';
import { config } from '../config/config.js';
import { closeQueues } from '../jobs/queues.js';
import { runAs } from '../middleware/requestContext.js';
import { Membership } from '../models/membership.js';
import { Organization } from '../models/organization.js';
import { SavedView } from '../models/savedView.js';
import { Ticket } from '../models/ticket.js';
import { User } from '../models/user.js';
import { signAccessToken } from '../services/tokens.js';
import redis from '../utils/redis.js';

type Who = { token: string; orgId: string; userId: string };
let owner: Who;
let agent: Who;
let customer: Who;
let globex: Who;

const as = (who: Who) => ({ Authorization: `Bearer ${who.token}` });
const views = (who: Who) => request(app).get('/api/v1/views').set(as(who));
const save = (who: Who, body: object) => request(app).post('/api/v1/views').set(as(who)).send(body);
const urgentBilling = { name: 'Urgent billing', filters: { priority: 'urgent', category: 'billing' } };

beforeAll(async () => {
  await mongoose.connect(config.mongoUrl, { dbName: 'opsdesk_test_views' });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), Organization.init(), Membership.init(), Ticket.init(), SavedView.init()]);
  const signup = async (orgName: string, email: string) => {
    const b = (await request(app).post('/api/v1/auth/signup').send({ orgName, name: 'O', email, password: 'correct-horse' }))
      .body;
    return { token: b.accessToken, orgId: b.org.id, userId: b.user.id } as Who;
  };
  owner = await signup('Acme', 'owner@acme.com');
  globex = await signup('Globex', 'owner@globex.com');
  const member = async (email: string, role: 'agent' | 'customer') => {
    const u = await User.create({ email, name: email });
    await Membership.create({ orgId: owner.orgId, userId: u._id, role });
    return { token: signAccessToken(u.id, owner.orgId), orgId: owner.orgId, userId: u.id } as Who;
  };
  agent = await member('neha@acme.com', 'agent');
  customer = await member('cust@acme.com', 'customer');

  let number = 0;
  const ticket = (priority: 'urgent' | 'low', category: string) =>
    runAs({ orgId: owner.orgId }, () =>
      Ticket.create({ number: ++number, subject: 's', description: 'd', priority, category, requesterId: new Types.ObjectId() }),
    );
  await Promise.all([ticket('urgent', 'billing'), ticket('urgent', 'billing'), ticket('urgent', 'technical'), ticket('low', 'billing')]);
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await closeQueues();
  redis.disconnect();
});

it('saves a view and lists it with its current count', async () => {
  const res = await save(owner, urgentBilling);
  expect(res.status).toBe(201);
  expect(res.body).toEqual({ id: expect.any(String), ...urgentBilling });
  expect((await views(owner)).body.items).toEqual([{ ...res.body, count: 2 }]);
  expect((await save(owner, urgentBilling)).body.error.code).toBe('VIEW_NAME_TAKEN');
});

it('keeps views per user and per org', async () => {
  const mine = (await views(owner)).body.items[0];
  expect((await views(agent)).body.items).toEqual([]);
  expect((await views(globex)).body.items).toEqual([]);
  // Another user, same org, can't delete it; nor can another org.
  expect((await request(app).delete(`/api/v1/views/${mine.id}`).set(as(agent))).status).toBe(404);
  expect((await request(app).delete(`/api/v1/views/${mine.id}`).set(as(globex))).status).toBe(404);
  // The same name is fine for someone else.
  expect((await save(agent, urgentBilling)).status).toBe(201);
  expect((await request(app).delete(`/api/v1/views/${mine.id}`).set(as(owner))).status).toBe(204);
  expect((await views(owner)).body.items).toEqual([]);
});

it('accepts only the list filters, as strings', async () => {
  for (const filters of [{ status: 'nope' }, { $where: '1' }, { priority: { $ne: null } }, { cursor: '5' }])
    expect((await save(owner, { name: 'Bad', filters })).status).toBe(400);
  expect((await save(owner, { name: ' ', filters: {} })).status).toBe(400);
});

it('is staff only', async () => {
  expect((await views(customer)).status).toBe(403);
});
