import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import app from '../app.js';
import { config } from '../config/config.js';
import { Invite } from '../models/invite.js';
import { Membership, type Role } from '../models/membership.js';
import { Organization } from '../models/organization.js';
import { User } from '../models/user.js';
import { signAccessToken } from '../services/tokens.js';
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
