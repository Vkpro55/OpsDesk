import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import app from '../app.js';
import { config } from '../config/config.js';
import { closeQueues, queue } from '../jobs/queues.js';
import { runAs } from '../middleware/requestContext.js';
import { Invite } from '../models/invite.js';
import { Membership, type Role } from '../models/membership.js';
import { Organization } from '../models/organization.js';
import { User } from '../models/user.js';
import { emailInvite } from '../services/invites.js';
import { signAccessToken } from '../services/tokens.js';
import { logger } from '../utils/logger.js';
import { hashPassword } from '../utils/password.js';
import redis from '../utils/redis.js';

type Member = { id: string; token: string };
const acme: Record<string, Member> = {};
let acmeId: string;
let globexOwner: Member;

const signup = async (orgName: string, email: string) => {
  const res = await request(app)
    .post('/api/v1/auth/signup')
    .send({ orgName, name: 'Owner', email, password: 'correct-horse' });
  const m = await Membership.findOne({ userId: res.body.user.id });
  return {
    orgId: res.body.org.id as string,
    member: { id: m!.id as string, token: res.body.accessToken as string },
  };
};

const addMember = async (orgId: string, role: Role, email: string) => {
  const user = await User.create({
    email,
    name: role,
    passwordHash: await hashPassword('correct-horse'),
  });
  const m = await Membership.create({ orgId, userId: user._id, role });
  return { id: m.id as string, token: signAccessToken(user.id, orgId) };
};

const as = (who: Member) => ({ Authorization: `Bearer ${who.token}` });
const list = (who: Member) => request(app).get('/api/v1/members').set(as(who));
const patch = (who: Member, id: string, role: string) =>
  request(app).patch(`/api/v1/members/${id}`).set(as(who)).send({ role });
const remove = (who: Member, id: string) =>
  request(app).delete(`/api/v1/members/${id}`).set(as(who));

// Runs the one queued invite email the way the worker would, then removes the
// job, and reads the link from the email.
const sendAndCatchToken = async (send: () => Promise<request.Response>) => {
  const res = await send();
  const jobs = await queue('email-notifications').getJobs(['waiting']);
  const job = jobs.find((j) => j.name === 'invite' && j.data.inviteId === res.body.id);
  const spy = vi.spyOn(logger, 'info');
  await runAs({ orgId: job!.data.orgId }, () => emailInvite(job!.data.inviteId));
  const { text } = spy.mock.calls.at(-1)![0] as unknown as { text: string };
  spy.mockRestore();
  await job!.remove();
  return { res, token: text.match(/\/invite\/(\S+)/)![1] };
};

beforeAll(async () => {
  await mongoose.connect(config.mongoUrl, { dbName: 'opsdesk_test_members' });
  await mongoose.connection.dropDatabase();
  await Promise.all([
    User.init(),
    Organization.init(),
    Membership.init(),
    Invite.init(),
  ]);

  const a = await signup('Acme', 'owner@acme.com');
  acmeId = a.orgId;
  acme.owner = a.member;
  globexOwner = (await signup('Globex', 'owner@globex.com')).member;
  for (const role of ['manager', 'agent', 'customer'] as Role[])
    acme[role] = await addMember(acmeId, role, `${role}@acme.com`);
});

afterAll(async () => {
  await queue('email-notifications').obliterate({ force: true });
  await closeQueues();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await redis.quit();
});

it('GET /members: managers see their org only; agents and customers are refused', async () => {
  const res = await list(acme.manager);
  expect(res.status).toBe(200);
  expect(
    res.body.members.map((m: { email: string }) => m.email).sort(),
  ).toEqual([
    'agent@acme.com',
    'customer@acme.com',
    'manager@acme.com',
    'owner@acme.com',
  ]);
  expect(res.body.invites).toEqual([]);
  expect((await list(acme.agent)).status).toBe(403);
});

it('cross-org: Org B cannot see, change or remove Org A members', async () => {
  const globex = await list(globexOwner);
  expect(globex.body.members.map((m: { email: string }) => m.email)).toEqual([
    'owner@globex.com',
  ]);
  expect((await patch(globexOwner, acme.agent.id, 'customer')).status).toBe(
    404,
  );
  expect((await remove(globexOwner, acme.agent.id)).status).toBe(404);
});

it('the owner cannot be removed or demoted, by anyone', async () => {
  for (const who of [acme.owner, acme.manager]) {
    const del = await remove(who, acme.owner.id);
    expect(del.status).toBe(403);
    expect(del.body.error.code).toBe('OWNER_PROTECTED');
    expect((await patch(who, acme.owner.id, 'agent')).status).toBe(403);
  }
  expect((await patch(acme.owner, acme.agent.id, 'owner')).status).toBe(400);
});

it('role changes follow the ladder', async () => {
  expect((await patch(acme.manager, acme.manager.id, 'agent')).status).toBe(
    403,
  );
  expect((await patch(acme.manager, acme.agent.id, 'manager')).status).toBe(
    403,
  );

  const ok = await patch(acme.manager, acme.customer.id, 'agent');
  expect(ok.status).toBe(200);
  expect(ok.body.role).toBe('agent');
  expect((await patch(acme.owner, acme.customer.id, 'customer')).status).toBe(
    200,
  );
});

it('removing a member signs them out at once and hides them; re-inviting brings them back', async () => {
  expect((await remove(acme.manager, acme.agent.id)).status).toBe(204);
  expect(
    (await request(app).get('/api/v1/me').set(as(acme.agent))).status,
  ).toBe(401);
  const emails = (await list(acme.owner)).body.members.map(
    (m: { email: string }) => m.email,
  );
  expect(emails).not.toContain('agent@acme.com');
  expect((await remove(acme.manager, acme.agent.id)).status).toBe(404);

  const { token } = await sendAndCatchToken(() =>
    request(app)
      .post('/api/v1/members/invites')
      .set(as(acme.manager))
      .send({ email: 'agent@acme.com', role: 'customer' }),
  );
  const back = await request(app)
    .post(`/api/v1/invites/${token}/accept`)
    .send({ password: 'correct-horse' });
  expect(back.status).toBe(201);
  const m = await Membership.findById(acme.agent.id);
  expect([m!.status, m!.role]).toEqual(['active', 'customer']);
  expect(await Membership.countDocuments({ userId: m!.userId })).toBe(1);
});

it('resend: new link works, old link dies; the ladder applies', async () => {
  const first = await sendAndCatchToken(() =>
    request(app)
      .post('/api/v1/members/invites')
      .set(as(acme.owner))
      .send({ email: 'boss@acme.com', role: 'manager' }),
  );
  const id = first.res.body.id as string;
  expect((await list(acme.owner)).body.invites[0]).toMatchObject({
    id,
    email: 'boss@acme.com',
  });

  const resend = (who: Member) =>
    request(app).post(`/api/v1/members/invites/${id}/resend`).set(as(who));
  expect((await resend(acme.manager)).status).toBe(403);

  const second = await sendAndCatchToken(() => resend(acme.owner));
  expect(second.res.status).toBe(200);
  expect(
    (await request(app).get(`/api/v1/invites/${first.token}`)).status,
  ).toBe(404);
  expect(
    (await request(app).get(`/api/v1/invites/${second.token}`)).status,
  ).toBe(200);
  expect((await resend(globexOwner)).status).toBe(404);
});
