import { OAuth2Client } from 'google-auth-library';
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
import redis from '../utils/redis.js';

const tokens: Record<string, string> = {};
let orgId: string;

const signup = (orgName: string, email: string) =>
  request(app)
    .post('/api/v1/auth/signup')
    .send({ orgName, name: 'Owner', email, password: 'correct-horse' });

const invite = (as: string, body: object) =>
  request(app)
    .post('/api/v1/members/invites')
    .set('Authorization', `Bearer ${tokens[as]}`)
    .send(body);

beforeAll(async () => {
  await mongoose.connect(config.mongoUrl, { dbName: 'opsdesk_test_invites' });
  await mongoose.connection.dropDatabase();
  await Promise.all([
    User.init(),
    Organization.init(),
    Membership.init(),
    Invite.init(),
  ]);

  const res = await signup('Acme', 'owner@acme.com');
  orgId = res.body.org.id;
  tokens.owner = res.body.accessToken;
  tokens.other = (await signup('Globex', 'owner@globex.com')).body.accessToken;

  for (const role of ['manager', 'agent'] as Role[]) {
    const user = await User.create({ email: `${role}@acme.com`, name: role });
    await Membership.create({ orgId, userId: user._id, role });
    tokens[role] = signAccessToken(user.id, orgId);
  }
});

afterAll(async () => {
  await queue('email-notifications').obliterate({ force: true });
  await closeQueues();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await redis.quit();
});

it('owner invites a manager: 201, token stored only as a hash, expires in 7 days', async () => {
  const res = await invite('owner', { email: 'New@Acme.com', role: 'manager' });
  expect(res.status).toBe(201);
  expect(res.body).toMatchObject({ email: 'new@acme.com', role: 'manager' });
  expect(res.body.token).toBeUndefined();

  const doc = await Invite.findById(res.body.id).setOptions({
    skipTenant: true,
  });
  expect(String(doc!.get('orgId'))).toBe(orgId);
  expect(doc!.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  const days = (doc!.expiresAt.getTime() - Date.now()) / 86_400_000;
  expect(days).toBeCloseTo(7, 1);
});

it('manager can invite an agent or customer, but not a manager', async () => {
  expect(
    (await invite('manager', { email: 'a@x.com', role: 'agent' })).status,
  ).toBe(201);
  expect(
    (await invite('manager', { email: 'c@x.com', role: 'customer' })).status,
  ).toBe(201);
  const res = await invite('manager', { email: 'm@x.com', role: 'manager' });
  expect(res.status).toBe(403);
  expect(res.body.error.code).toBe('FORBIDDEN');
});

it('agent cannot invite anyone; nobody can invite an owner', async () => {
  expect(
    (await invite('agent', { email: 'z@x.com', role: 'customer' })).status,
  ).toBe(403);
  const res = await invite('owner', { email: 'o@x.com', role: 'owner' });
  expect(res.status).toBe(400);
  expect(res.body.error.code).toBe('VALIDATION_ERROR');
});

it('a second pending invite for the same email in the same org -> 409; another org is fine', async () => {
  const dup = await invite('owner', { email: 'new@acme.com', role: 'agent' });
  expect(dup.status).toBe(409);
  expect(dup.body.error.code).toBe('INVITE_EXISTS');
  expect(
    (await invite('other', { email: 'new@acme.com', role: 'agent' })).status,
  ).toBe(201);
});

it('inviting a current member -> 409 ALREADY_MEMBER (any case); removed members and other orgs are fine', async () => {
  const dup = await invite('owner', { email: 'Agent@ACME.com', role: 'customer' });
  expect(dup.status).toBe(409);
  expect(dup.body.error.code).toBe('ALREADY_MEMBER');

  const gone = await User.create({ email: 'gone@acme.com', name: 'Gone' });
  await Membership.create({ orgId, userId: gone._id, role: 'agent', status: 'removed' });
  expect(
    (await invite('owner', { email: 'gone@acme.com', role: 'agent' })).status,
  ).toBe(201);
  expect(
    (await invite('other', { email: 'agent@acme.com', role: 'agent' })).status,
  ).toBe(201);
});

it('expiresAt has a TTL index that deletes at expiry', async () => {
  const indexes = await Invite.collection.indexes();
  expect(indexes).toContainEqual(
    expect.objectContaining({ key: { expiresAt: 1 }, expireAfterSeconds: 0 }),
  );
});

// Runs the queued invite email the way the worker would and reads the link from it.
const inviteAndGetToken = async (email: string) => {
  const res = await invite('owner', { email, role: 'agent' });
  const jobs = await queue('email-notifications').getJobs(['waiting']);
  const job = jobs.find((j) => j.name === 'invite' && j.data.inviteId === res.body.id)!;
  expect(job.data).toEqual({ inviteId: res.body.id, orgId, requestId: expect.any(String) });
  const spy = vi.spyOn(logger, 'info');
  await runAs({ orgId }, () => emailInvite(job.data.inviteId));
  const { text } = spy.mock.calls.at(-1)![0] as unknown as { text: string };
  spy.mockRestore();
  return { id: res.body.id as string, token: text.match(/\/invite\/(\S+)/)![1] };
};

const preview = (token: string) => request(app).get(`/api/v1/invites/${token}`);

it('GET /invites/:token (public) shows org, inviter, email and role', async () => {
  const { token } = await inviteAndGetToken('preview@acme.com');
  const res = await preview(token);
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({
    email: 'preview@acme.com',
    role: 'agent',
    org: { name: 'Acme' },
    invitedBy: { name: 'Owner' },
  });
  expect(res.body.tokenHash).toBeUndefined();
});

it('unknown or expired token -> 404 INVITE_NOT_FOUND', async () => {
  const unknown = await preview('not-a-real-token');
  expect(unknown.status).toBe(404);
  expect(unknown.body.error.code).toBe('INVITE_NOT_FOUND');

  const { id, token } = await inviteAndGetToken('late@acme.com');
  await Invite.updateOne(
    { _id: id },
    { expiresAt: new Date(Date.now() - 1000) },
  ).setOptions({ skipTenant: true });
  expect((await preview(token)).status).toBe(404);
});

const accept = (token: string, body: object) =>
  request(app).post(`/api/v1/invites/${token}/accept`).send(body);

const membershipsOf = async (email: string) => {
  const user = await User.findOne({ email });
  return user ? Membership.find({ userId: user._id, orgId }) : [];
};

it('new user accepts: 201 with a session, exactly one membership, token is then used up', async () => {
  const { token } = await inviteAndGetToken('fresh@acme.com');
  expect((await preview(token)).body.hasAccount).toBe(false);

  const res = await accept(token, { name: 'Fresh', password: 'correct-horse' });
  expect(res.status).toBe(201);
  expect(res.body.accessToken).toBeTruthy();
  expect(res.body.org.id).toBe(orgId);
  expect(res.headers['set-cookie']?.[0]).toMatch(/^rt=/);

  const memberships = await membershipsOf('fresh@acme.com');
  expect(memberships.map((m) => m.role)).toEqual(['agent']);
  expect((await preview(token)).status).toBe(404);
  expect(
    (await accept(token, { name: 'Fresh', password: 'x'.repeat(8) })).status,
  ).toBe(404);
});

it('new user without a name -> 400 on the name field, invite still usable', async () => {
  const { token } = await inviteAndGetToken('noname@acme.com');
  const res = await accept(token, { password: 'correct-horse' });
  expect(res.status).toBe(400);
  expect(res.body.error.details[0].path).toEqual(['name']);
  expect((await preview(token)).status).toBe(200);
});

it('existing account must give its own password; no second user is created', async () => {
  const { token } = await inviteAndGetToken('owner@globex.com');
  expect((await preview(token)).body.hasAccount).toBe(true);

  const wrong = await accept(token, {
    name: 'Hijack',
    password: 'new-password',
  });
  expect(wrong.status).toBe(401);
  expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');

  const ok = await accept(token, { password: 'correct-horse' });
  expect(ok.status).toBe(201);
  expect(await User.countDocuments({ email: 'owner@globex.com' })).toBe(1);
  expect((await User.findOne({ email: 'owner@globex.com' }))!.name).toBe(
    'Owner',
  );
  expect(await membershipsOf('owner@globex.com')).toHaveLength(1);
});

it('two clicks racing: one wins, the other fails cleanly, one membership', async () => {
  const { token } = await inviteAndGetToken('race@acme.com');
  const body = { name: 'Race', password: 'correct-horse' };
  const statuses = (
    await Promise.all([accept(token, body), accept(token, body)])
  )
    .map((r) => r.status)
    .sort();
  expect(statuses[0]).toBe(201);
  expect([404, 409]).toContain(statuses[1]);
  expect(await membershipsOf('race@acme.com')).toHaveLength(1);
});

it('Google: email must match the invite; a match creates the user with googleId', async () => {
  const verify = vi.spyOn(OAuth2Client.prototype, 'verifyIdToken');
  const googleSays = (email: string) =>
    verify.mockResolvedValue({
      getPayload: () => ({
        sub: `g-${email}`,
        email,
        name: 'Gee',
        email_verified: true,
      }),
    } as never);
  const { token } = await inviteAndGetToken('gee@acme.com');

  googleSays('someone-else@acme.com');
  const mismatch = await accept(token, { idToken: 'x' });
  expect(mismatch.status).toBe(403);
  expect(mismatch.body.error.code).toBe('INVITE_EMAIL_MISMATCH');

  googleSays('gee@acme.com');
  expect((await accept(token, { idToken: 'x' })).status).toBe(201);
  expect((await User.findOne({ email: 'gee@acme.com' }))!.googleId).toBe(
    'g-gee@acme.com',
  );
  verify.mockRestore();
});
