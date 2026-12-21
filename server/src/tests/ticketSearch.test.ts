import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import app from '../app.js';
import { config } from '../config/config.js';
import { closeQueues } from '../jobs/queues.js';
import { runAs } from '../middleware/requestContext.js';
import { Membership } from '../models/membership.js';
import { Message } from '../models/message.js';
import { Organization, type PRIORITIES } from '../models/organization.js';
import { Ticket } from '../models/ticket.js';
import { User } from '../models/user.js';
import type { Clock } from '../services/sla.js';
import type { TicketStatus } from '../services/ticketStateMachine.js';
import { signAccessToken } from '../services/tokens.js';
import redis from '../utils/redis.js';

type Who = { token: string; orgId: string; userId: string };
let owner: Who;
let agent: Who;
let customer: Who;
let globex: Who;

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (d: number) => new Date(Date.now() - d * DAY);
const as = (who: Who) => ({ Authorization: `Bearer ${who.token}` });
const list = (who: Who, qs: string) => request(app).get(`/api/v1/tickets?${qs}`).set(as(who));
const subjects = async (who: Who, qs: string) => {
  const res = await list(who, qs);
  expect(res.status).toBe(200);
  return (res.body.items as { subject: string }[]).map((t) => t.subject).sort();
};

let number = 0;
type Seed = {
  subject: string;
  description?: string;
  priority?: (typeof PRIORITIES)[number];
  category?: string;
  tags?: string[];
  status?: TicketStatus;
  assigneeId?: string | null;
  createdAt?: Date;
  breached?: boolean;
};
async function seed(who: Who, t: Seed) {
  const clock = (state: Clock['state']) => ({ targetMin: 60, warnAt: daysAgo(1), dueAt: daysAgo(1), metAt: null, state });
  return runAs({ orgId: who.orgId }, async () => {
    const doc = await Ticket.create({
      number: ++number,
      description: 'Nothing to see.',
      category: 'general',
      requesterId: customer?.userId ?? new Types.ObjectId(),
      ...t,
      sla: { firstResponse: clock(t.breached ? 'breached' : 'on_track'), resolution: clock('on_track') },
    });
    if (t.createdAt) await Ticket.updateOne({ _id: doc._id }, { createdAt: t.createdAt }, { timestamps: false }).exec();
    return doc;
  });
}
const reply = (who: Who, ticketId: Types.ObjectId, body: string, visibility: 'public' | 'internal' = 'public') =>
  runAs({ orgId: who.orgId }, () => Message.create({ ticketId, authorId: who.userId, body, visibility }));

beforeAll(async () => {
  await mongoose.connect(config.mongoUrl, { dbName: 'opsdesk_test_ticket_search' });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), Organization.init(), Membership.init(), Ticket.init(), Message.init()]);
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

  const refund = await seed(owner, {
    subject: 'Invoice is wrong',
    priority: 'urgent',
    category: 'billing',
    tags: ['vip', 'refund'],
    assigneeId: agent.userId,
    createdAt: daysAgo(2),
  });
  await seed(owner, { subject: 'Card declined', priority: 'urgent', category: 'billing', tags: ['vip'], createdAt: daysAgo(20) });
  const login = await seed(owner, { subject: 'Cannot log in', priority: 'low', category: 'technical', breached: true });
  await seed(owner, { subject: 'Old export', status: 'resolved', description: 'Export of invoice history' });
  await reply(customer, login._id, 'I see a flamingo error on the login page');
  await reply(agent, refund._id, 'Customer looks like a pelican account, check limits', 'internal');
  await seed(globex, { subject: 'Globex flamingo invoice', category: 'billing' });
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await closeQueues();
  redis.disconnect();
});

describe('filters', () => {
  it('each filter narrows the list', async () => {
    expect(await subjects(owner, '')).toHaveLength(4);
    expect(await subjects(owner, 'priority=urgent')).toEqual(['Card declined', 'Invoice is wrong']);
    expect(await subjects(owner, 'priority=low,medium')).toEqual(['Cannot log in', 'Old export']);
    expect(await subjects(owner, 'category=billing&tags=vip,refund')).toEqual(['Invoice is wrong']);
    expect(await subjects(owner, `assignee=${agent.userId}`)).toEqual(['Invoice is wrong']);
    expect(await subjects(owner, 'assignee=none&status=open')).toEqual(['Cannot log in', 'Card declined']);
    const from = encodeURIComponent(daysAgo(10).toISOString());
    const to = encodeURIComponent(daysAgo(1).toISOString());
    expect(await subjects(owner, `createdFrom=${from}&createdTo=${to}`)).toEqual(['Invoice is wrong']);
    expect(await subjects(owner, 'slaState=breached')).toEqual(['Cannot log in']);
    expect(await subjects(owner, 'slaState=at_risk')).toEqual([]);
  });

  it('rejects operators and unknown values in the query string', async () => {
    expect((await list(owner, 'category[$ne]=x')).status).toBe(400);
    expect((await list(owner, 'assignee[$ne]=null')).status).toBe(400);
    expect((await list(owner, 'priority=p9')).status).toBe(400);
    expect((await list(owner, 'createdFrom=yesterday')).status).toBe(400);
  });
});

describe('search', () => {
  it('matches subject and description, best match first', async () => {
    const res = await list(owner, 'q=invoice');
    expect(res.body.items.map((t: { subject: string }) => t.subject)).toEqual(['Invoice is wrong', 'Old export']);
    expect(await subjects(owner, 'q=invoice&status=open')).toEqual(['Invoice is wrong']);
  });

  it('finds a word that appears only in a reply', async () => {
    expect(await subjects(owner, 'q=flamingo')).toEqual(['Cannot log in']);
    expect(await subjects(customer, 'q=flamingo')).toEqual(['Cannot log in']);
  });

  it("a customer's search never matches internal notes", async () => {
    expect(await subjects(agent, 'q=pelican')).toEqual(['Invoice is wrong']);
    expect(await subjects(customer, 'q=pelican')).toEqual([]);
  });

  it('pages relevance results with an offset cursor', async () => {
    const first = await list(owner, 'q=invoice&limit=1');
    expect(first.body.nextCursor).toBe('1');
    const second = await list(owner, 'q=invoice&limit=1&cursor=1');
    expect(second.body.items.map((t: { subject: string }) => t.subject)).toEqual(['Old export']);
    expect(second.body.nextCursor).toBeNull();
  });

  it('never returns another org’s tickets', async () => {
    expect(await subjects(globex, 'q=flamingo')).toEqual(['Globex flamingo invoice']);
    expect(await subjects(owner, 'q=globex')).toEqual([]);
  });

  it('uses the text and filter indexes', async () => {
    await runAs({ orgId: owner.orgId }, async () => {
      const plans = [
        JSON.stringify(await Ticket.find({ category: 'billing' }).sort({ updatedAt: -1, _id: -1 }).explain()),
        JSON.stringify(await Ticket.find({ $text: { $search: 'invoice' } }).explain()),
        JSON.stringify(await Message.find({ $text: { $search: 'flamingo' } }).explain()),
      ];
      for (const plan of plans) expect(plan).not.toContain('COLLSCAN');
      expect(plans[0]).toContain('orgId_1_category_1_updatedAt_-1');
      expect(plans[1]).toContain('TEXT');
    });
  });
});
