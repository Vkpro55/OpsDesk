import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import app from '../app.js';
import { config } from '../config/config.js';
import { closeQueues } from '../jobs/queues.js';
import { limiters, rateLimitSwitch } from '../middleware/rateLimit.js';
import { Membership } from '../models/membership.js';
import { Organization } from '../models/organization.js';
import { User } from '../models/user.js';
import { signAccessToken } from '../services/tokens.js';
import redis, { scanKeys } from '../utils/redis.js';

type Who = { token: string; orgId: string };
let owner: Who;
let agent: Who;
let globex: Who;

const creds = { email: 'owner@acme.com', password: 'correct-horse' };
const me = (who: Who) => request(app).get('/api/v1/me').set('Authorization', `Bearer ${who.token}`);

beforeAll(async () => {
  await mongoose.connect(config.mongoUrl, { dbName: 'opsdesk_test_rate_limit' });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), Organization.init(), Membership.init()]);
  const signup = async (orgName: string, email: string) => {
    const b = (await request(app).post('/api/v1/auth/signup').send({ orgName, name: 'O', email, password: creds.password }))
      .body;
    return { token: b.accessToken, orgId: b.org.id } as Who;
  };
  owner = await signup('Acme', creds.email);
  globex = await signup('Globex', 'owner@globex.com');
  const u = await User.create({ email: 'neha@acme.com', name: 'Neha' });
  await Membership.create({ orgId: owner.orgId, userId: u._id, role: 'agent' });
  agent = { token: signAccessToken(u.id, owner.orgId), orgId: owner.orgId };

  const old = await scanKeys('rl-test:*');
  if (old.length) await redis.del(...old);
  rateLimitSwitch.on = true;
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await closeQueues();
  redis.disconnect();
});

it('the 11th login from one IP in a minute gets 429 with Retry-After', async () => {
  for (let i = 1; i <= 10; i++) {
    const res = await request(app).post('/api/v1/auth/login').send(creds);
    expect(res.status).toBe(200);
    expect(res.headers['ratelimit-remaining']).toBe(String(10 - i));
  }
  const res = await request(app).post('/api/v1/auth/login').send(creds);
  expect(res.status).toBe(429);
  expect(res.body.error.code).toBe('RATE_LIMITED');
  expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  expect(Number(res.headers['retry-after'])).toBeLessThanOrEqual(60);
});

it('two users in one org share the org limit; another org is not affected', async () => {
  await limiters.read.org.penalty(owner.orgId, 2998);

  expect((await me(owner)).headers['ratelimit-remaining']).toBe('1');
  const last = await me(agent);
  expect(last.status).toBe(200);
  expect(last.headers['ratelimit-remaining']).toBe('0');

  // The owner has used 2 of their own 300, but the org's 3000 are gone.
  const refused = await me(owner);
  expect(refused.status).toBe(429);
  expect(refused.body.error.code).toBe('RATE_LIMITED');
  expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);

  expect((await me(globex)).status).toBe(200);
});
