import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import app from '../app.js';
import { config } from '../config/config.js';
import { closeQueues, queue } from '../jobs/queues.js';
import { runAs } from '../middleware/requestContext.js';
import { Membership, type Role } from '../models/membership.js';
import { Notification } from '../models/notification.js';
import { Organization } from '../models/organization.js';
import { TicketEvent } from '../models/ticketEvent.js';
import { User } from '../models/user.js';
import { emailNotification } from '../services/notifications.js';
import { signAccessToken } from '../services/tokens.js';
import { deliverWebhook, isInternalAddress, signature } from '../services/webhooks.js';
import { logger } from '../utils/logger.js';
import redis from '../utils/redis.js';

type Who = { token: string; userId: string };
const acme: Record<string, Who> = {};
let acmeId: string;
let globex: Who;
const servers: Server[] = [];

const as = (who: Who) => ({ Authorization: `Bearer ${who.token}` });
const settings = (who: Who) => request(app).get('/api/v1/org/settings').set(as(who));
const saveWebhook = (who: Who, webhookUrl: string | null) =>
  request(app).patch('/api/v1/org/settings').set(as(who)).send({ webhookUrl });
const openTicket = () =>
  request(app)
    .post('/api/v1/tickets')
    .set(as(acme.customer!))
    .send({ subject: 'Webhook test', description: 'Something broke.', category: 'technical' });

const signup = async (orgName: string, email: string) => {
  const res = await request(app)
    .post('/api/v1/auth/signup')
    .send({ orgName, name: 'Owner', email, password: 'correct-horse' });
  return { orgId: res.body.org.id as string, who: { token: res.body.accessToken, userId: res.body.user.id } };
};

const listen = async (server: Server) => {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

const until = async <T>(get: () => Promise<T | null | undefined>) => {
  for (let i = 0; i < 100; i++) {
    const value = await get();
    if (value) return value;
    await sleep(20);
  }
  throw new Error('timed out');
};

beforeAll(async () => {
  await mongoose.connect(config.mongoUrl, { dbName: 'opsdesk_test_emails_webhooks' });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), Organization.init(), Membership.init()]);

  const a = await signup('Acme', 'owner@acme.com');
  acmeId = a.orgId;
  acme.owner = a.who;
  globex = (await signup('Globex', 'owner@globex.com')).who;
  for (const role of ['manager', 'agent', 'customer'] as Role[]) {
    const user = await User.create({ email: `${role}@acme.com`, name: role });
    await Membership.create({ orgId: acmeId, userId: user._id, role });
    acme[role] = { token: signAccessToken(user.id, acmeId), userId: user.id };
  }
});

afterAll(async () => {
  await Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve))));
  await Promise.all(
    (['email-notifications', 'webhook-delivery'] as const).map((q) => queue(q).obliterate({ force: true })),
  );
  await closeQueues();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await redis.quit();
});

it('assigning a ticket emails the assignee once, through the queue', async () => {
  const ticket = (await openTicket()).body;
  await request(app)
    .post(`/api/v1/tickets/${ticket.id}/assign`)
    .set(as(acme.manager!))
    .send({ assigneeId: acme.agent!.userId });

  const n = await until(() => runAs({ orgId: acmeId }, () => Notification.findOne({ userId: acme.agent!.userId }).exec()));
  const job = await until(() => queue('email-notifications').getJob(`notification-email_${n.id}`));
  expect(job.data).toEqual({ notificationId: n.id, orgId: acmeId, requestId: expect.any(String) });

  const spy = vi.spyOn(logger, 'info');
  expect(await runAs({ orgId: acmeId }, () => emailNotification(n.id))).toBe('sent');
  expect(spy.mock.calls.at(-1)![0]).toMatchObject({
    to: 'agent@acme.com',
    subject: expect.stringContaining('assigned'),
    text: expect.stringContaining(`/tickets/${ticket.id}`),
  });
  spy.mockRestore();
  // A retry after the send doesn't email again.
  expect(await runAs({ orgId: acmeId }, () => emailNotification(n.id))).toBe('skipped');
});

it('only the owner sets the webhook; the secret is made once and only the owner sees it', async () => {
  expect((await saveWebhook(acme.manager!, 'http://example.com/hook')).status).toBe(403);
  expect((await saveWebhook(acme.owner!, 'ftp://example.com/hook')).status).toBe(400);

  const first = await saveWebhook(acme.owner!, 'http://example.com/hook');
  expect(first.status).toBe(200);
  expect(first.body.webhookSecret).toMatch(/^[0-9a-f]{64}$/);
  const second = await saveWebhook(acme.owner!, 'http://example.com/other');
  expect(second.body.webhookSecret).toBe(first.body.webhookSecret);

  const managerView = (await settings(acme.manager!)).body;
  expect(managerView.webhookUrl).toBe('http://example.com/other');
  expect(managerView).not.toHaveProperty('webhookSecret');
  expect((await settings(globex)).body).toMatchObject({ webhookUrl: null, webhookSecret: null });
});

it('each ticket event is queued once after commit and delivered signed', async () => {
  const received: { headers: IncomingHttpHeaders; body: string }[] = [];
  const url = await listen(
    createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        received.push({ headers: req.headers, body });
        res.end();
      });
    }),
  );
  const secret = (await saveWebhook(acme.owner!, `${url}/hook`)).body.webhookSecret;

  const ticket = (await openTicket()).body;
  const event = (await runAs({ orgId: acmeId }, () => TicketEvent.findOne({ ticketId: ticket.id }).exec()))!;
  const job = await until(() => queue('webhook-delivery').getJob(`webhook_${event.id}`));
  expect(job.name).toBe('ticket-event');
  expect(job.data).toEqual({ eventId: event.id, orgId: acmeId, requestId: expect.any(String) });

  expect(await runAs({ orgId: acmeId }, () => deliverWebhook(event.id, job.id!))).toEqual({ status: 200 });
  const [{ headers, body }] = received as [(typeof received)[0]];
  expect(headers['x-opsdesk-signature']).toBe(signature(body, secret));
  expect(headers['x-opsdesk-event']).toBe('ticket.created');
  expect(headers['x-opsdesk-delivery']).toBe(job.id);
  expect(JSON.parse(body)).toMatchObject({
    id: event.id,
    type: 'ticket.created',
    ticket: { id: ticket.id, number: ticket.number },
    seq: 1,
  });
});

it('a receiver that fails 3 times: delivery throws 3 times, then succeeds; turned off, it is skipped', async () => {
  const url = await listen(createServer(app));
  await saveWebhook(acme.owner!, `${url}/api/v1/dev/flaky-webhook?key=flaky-test&fails=3`);
  const ticket = (await openTicket()).body;
  const event = (await runAs({ orgId: acmeId }, () => TicketEvent.findOne({ ticketId: ticket.id }).exec()))!;
  const deliver = () => runAs({ orgId: acmeId }, () => deliverWebhook(event.id, 'test-delivery'));

  for (let i = 0; i < 3; i++) await expect(deliver()).rejects.toThrow('The webhook answered 502.');
  expect(await deliver()).toEqual({ status: 200 });

  await saveWebhook(acme.owner!, null);
  expect(await deliver()).toBe('skipped: webhook turned off');
  await expect(
    runAs({ orgId: acmeId }, () => deliverWebhook(new mongoose.Types.ObjectId().toString(), 'x')),
  ).rejects.toThrow('The ticket event expired or was deleted.');
});

it('production webhooks never reach internal addresses', () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '172.20.0.5', '192.168.1.1', '169.254.169.254', '0.0.0.0', '::1', '::ffff:127.0.0.1', 'fd00::1', 'fe80::1'])
    expect(isInternalAddress(address), address).toBe(true);
  for (const address of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111'])
    expect(isInternalAddress(address), address).toBe(false);
});
