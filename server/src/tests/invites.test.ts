import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import app from '../app.js';
import { config } from '../config/config.js';
import { Invite } from '../models/invite.js';
import { Membership, type Role } from '../models/membership.js';
import { Organization } from '../models/organization.js';
import { User } from '../models/user.js';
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

it('expiresAt has a TTL index that deletes at expiry', async () => {
  const indexes = await Invite.collection.indexes();
  expect(indexes).toContainEqual(
    expect.objectContaining({ key: { expiresAt: 1 }, expireAfterSeconds: 0 }),
  );
});

const inviteAndGetToken = async (email: string) => {
  const spy = vi.spyOn(logger, 'info');
  const res = await invite('owner', { email, role: 'agent' });
  const { link } = spy.mock.calls.at(-1)![0] as unknown as { link: string };
  spy.mockRestore();
  return { id: res.body.id as string, token: link.split('/invite/')[1] };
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
