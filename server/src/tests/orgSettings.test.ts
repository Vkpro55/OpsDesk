import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import app from '../app.js';
import { config } from '../config/config.js';
import { Membership, type Role } from '../models/membership.js';
import { Organization } from '../models/organization.js';
import { User } from '../models/user.js';
import { signAccessToken } from '../services/tokens.js';
import redis from '../utils/redis.js';

const tokens: Record<string, string> = {};
let acmeId: string;

const signup = (orgName: string, email: string) =>
  request(app)
    .post('/api/v1/auth/signup')
    .send({ orgName, name: 'Owner', email, password: 'correct-horse' });

const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
const read = (who: string) => request(app).get('/api/v1/org/settings').set(as(who));
const save = (who: string, body: object) =>
  request(app).patch('/api/v1/org/settings').set(as(who)).send(body);

const issuePaths = (res: request.Response) =>
  (res.body.error.details as { path: unknown[] }[]).map((d) => d.path.join('.'));

beforeAll(async () => {
  await mongoose.connect(config.mongoUrl, { dbName: 'opsdesk_test_org_settings' });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), Organization.init(), Membership.init()]);

  const acme = await signup('Acme', 'owner@acme.com');
  acmeId = acme.body.org.id;
  tokens.owner = acme.body.accessToken;
  tokens.globex = (await signup('Globex', 'owner@globex.com')).body.accessToken;

  for (const role of ['manager', 'agent'] as Role[]) {
    const user = await User.create({ email: `${role}@acme.com`, name: role });
    await Membership.create({ orgId: acmeId, userId: user._id, role });
    tokens[role] = signAccessToken(user.id, acmeId);
  }
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await redis.quit();
});

it('a new org gets Mon-Fri 09:00-18:00, UTC, four SLA targets in minutes', async () => {
  const res = await read('owner');
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({
    name: 'Acme',
    timezone: 'UTC',
    autoAssignMode: 'off',
    businessHours: {
      mon: { open: '09:00', close: '18:00' },
      fri: { open: '09:00', close: '18:00' },
      sat: null,
      sun: null,
    },
  });
  expect(res.body.slaPolicies).toContainEqual({
    priority: 'urgent',
    firstResponseMins: 60,
    resolutionMins: 240,
  });
});

it('managers can read; agents cannot', async () => {
  expect((await read('manager')).status).toBe(200);
  expect((await read('agent')).status).toBe(403);
});

it('a manager saves hours, SLA, categories and mode; name and timezone are owner-only', async () => {
  const hours = (await read('manager')).body.businessHours;
  const res = await save('manager', {
    businessHours: { ...hours, sat: { open: '10:00', close: '14:00' } },
    categories: ['Billing', 'Bug'],
    autoAssignMode: 'least_loaded',
  });
  expect(res.status).toBe(200);
  expect(res.body.businessHours.sat).toEqual({ open: '10:00', close: '14:00' });
  expect(res.body.categories).toEqual(['Billing', 'Bug']);
  expect(res.body.autoAssignMode).toBe('least_loaded');
  expect(res.body.name).toBe('Acme');

  for (const body of [{ name: 'Hacked' }, { timezone: 'Asia/Kolkata' }]) {
    const denied = await save('manager', body);
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('FORBIDDEN');
  }
  expect((await read('owner')).body).toMatchObject({ name: 'Acme', timezone: 'UTC' });
});

it('the owner changes name and timezone (IANA names only)', async () => {
  const res = await save('owner', { name: 'Acme Inc', timezone: 'Asia/Kolkata' });
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ name: 'Acme Inc', timezone: 'Asia/Kolkata' });

  for (const timezone of ['+05:30', 'Mars/Olympus', 'IST'])
    expect((await save('owner', { timezone })).status).toBe(400);
});

it('validation: close after open, positive minutes, resolution >= first response, all priorities once', async () => {
  const { businessHours, slaPolicies } = (await read('owner')).body;

  const badHours = await save('owner', {
    businessHours: { ...businessHours, mon: { open: '18:00', close: '09:00' } },
  });
  expect(badHours.status).toBe(400);
  expect(issuePaths(badHours)).toContain('businessHours.mon.close');

  const [first, ...rest] = slaPolicies;
  const badSla = await save('owner', {
    slaPolicies: [{ ...first, firstResponseMins: 120, resolutionMins: 60 }, ...rest],
  });
  expect(badSla.status).toBe(400);
  expect(issuePaths(badSla)).toContain('slaPolicies.0.resolutionMins');

  for (const policies of [
    [{ ...first, firstResponseMins: 0 }, ...rest],
    [{ ...first, firstResponseMins: 1.5 }, ...rest],
    rest,
    [first, first, ...rest.slice(1)],
  ])
    expect((await save('owner', { slaPolicies: policies })).status).toBe(400);

  expect((await save('owner', { categories: ['Bug', 'bug'] })).status).toBe(400);
  expect((await save('owner', { categories: ['  '] })).status).toBe(400);

  const closed = Object.fromEntries(Object.keys(businessHours).map((day) => [day, null]));
  const noOpenDay = await save('owner', { businessHours: closed });
  expect(noOpenDay.body.error.details[0].message).toBe('Open at least one day.');
  const noCategory = await save('owner', { categories: [] });
  expect(noCategory.body.error.details[0].message).toBe('Keep at least one category.');
});

it('orgId can never come from the body, and Org B never sees or changes Org A', async () => {
  const smuggled = await save('globex', { orgId: acmeId, name: 'Pwned' });
  expect(smuggled.status).toBe(400);

  await save('globex', { categories: ['Globex only'] });
  const globex = (await read('globex')).body;
  expect(globex.name).toBe('Globex');
  expect(globex.categories).toEqual(['Globex only']);

  const acme = (await read('owner')).body;
  expect(acme.name).toBe('Acme Inc');
  expect(acme.categories).not.toContain('Globex only');
});
