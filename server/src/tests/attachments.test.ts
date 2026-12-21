import { mkdir, readdir, rm } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import app from '../app.js';
import { config } from '../config/config.js';
import { closeQueues, queue } from '../jobs/queues.js';
import { runAs } from '../middleware/requestContext.js';
import { Membership, type Role } from '../models/membership.js';
import { Organization } from '../models/organization.js';
import { User } from '../models/user.js';
import { bytesMatch, checkAttachment } from '../services/attachments.js';
import { signAccessToken } from '../services/tokens.js';
import redis from '../utils/redis.js';

type Who = { token: string; userId: string };
const acme: Record<string, Who> = {};
let acmeId: string;
let globex: Who;

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 1)]);
const as = (who: Who) => ({ Authorization: `Bearer ${who.token}` });

const newTicket = (who: Who, files: [Buffer, string][], subject = 'Refund missing') => {
  const req = request(app)
    .post('/api/v1/tickets')
    .set(as(who))
    .field('subject', subject)
    .field('description', 'See the receipt.')
    .field('category', 'technical');
  for (const [bytes, name] of files) req.attach('files', bytes, name);
  return req;
};
const reply = (who: Who, ticketId: string, files: [Buffer, string][], fields: Record<string, string> = {}) => {
  const req = request(app).post(`/api/v1/tickets/${ticketId}/messages`).set(as(who)).field('body', 'Attached.');
  for (const [k, v] of Object.entries(fields)) req.field(k, v);
  for (const [bytes, name] of files) req.attach('files', bytes, name);
  return req;
};
const download = (who: Who, ticketId: string, attachmentId: string) =>
  request(app)
    .get(`/api/v1/tickets/${ticketId}/attachments/${attachmentId}`)
    .set(as(who))
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
const check = (ticketId: string, messageId: string | null, attachmentId: string) =>
  runAs({ orgId: acmeId }, () => checkAttachment({ ticketId, messageId, attachmentId }));
const filesOnDisk = async () => (await readdir(config.uploadDir)).length;

beforeAll(async () => {
  await mongoose.connect(config.mongoUrl, { dbName: 'opsdesk_test_attachments' });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), Organization.init(), Membership.init()]);
  await rm(config.uploadDir, { recursive: true, force: true });
  await mkdir(config.uploadDir, { recursive: true });

  const signup = async (orgName: string, email: string) =>
    (await request(app).post('/api/v1/auth/signup').send({ orgName, name: 'Owner', email, password: 'correct-horse' }))
      .body;
  const a = await signup('Acme', 'owner@acme.com');
  acmeId = a.org.id;
  const g = await signup('Globex', 'owner@globex.com');
  globex = { token: g.accessToken, userId: g.user.id };
  for (const [name, role] of [
    ['agent', 'agent'],
    ['ann', 'customer'],
    ['bob', 'customer'],
  ] as [string, Role][]) {
    const user = await User.create({ email: `${name}@acme.com`, name });
    await Membership.create({ orgId: acmeId, userId: user._id, role });
    acme[name] = { token: signAccessToken(user.id, acmeId), userId: user.id };
  }
});

afterAll(async () => {
  await Promise.all(
    (['attachment-processing', 'email-notifications'] as const).map((q) => queue(q).obliterate({ force: true })),
  );
  await closeQueues();
  await rm(config.uploadDir, { recursive: true, force: true });
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await redis.quit();
});

it('a PNG on a new ticket is checked by the job, then only people who see the ticket can download it', async () => {
  const res = await newTicket(acme.ann!, [[PNG, 'receipt.png']]);
  expect(res.status).toBe(201);
  const [att] = res.body.attachments;
  expect(att).toMatchObject({ name: 'receipt.png', contentType: 'image/png', size: PNG.length, status: 'processing' });
  const job = await queue('attachment-processing').getJob(`attachment_${att.id}`);
  expect(job!.data).toEqual({
    ticketId: res.body.id,
    messageId: null,
    attachmentId: att.id,
    orgId: acmeId,
    requestId: expect.any(String),
  });

  expect((await download(acme.ann!, res.body.id, att.id)).status).toBe(409);
  expect(await check(res.body.id, null, att.id)).toEqual({ status: 'ready' });
  expect(await check(res.body.id, null, att.id)).toBe('skipped: already checked or gone');

  const file = await download(acme.ann!, res.body.id, att.id);
  expect(file.status).toBe(200);
  expect(file.body.equals(PNG)).toBe(true);
  expect(file.headers['content-type']).toBe('image/png');
  expect(file.headers['content-disposition']).toBe('attachment; filename=receipt.png');
  expect(file.headers['x-content-type-options']).toBe('nosniff');
  expect((await download(acme.agent!, res.body.id, att.id)).status).toBe(200);
  expect((await download(acme.bob!, res.body.id, att.id)).status).toBe(404);
  expect((await download(globex, res.body.id, att.id)).status).toBe(404);

  const ticket = await request(app).get(`/api/v1/tickets/${res.body.id}`).set(as(acme.ann!));
  expect(ticket.body.attachments).toEqual([{ ...att, status: 'ready' }]);
});

it('the job rejects and deletes a file whose bytes are not its type; real text passes', async () => {
  const ticket = (await newTicket(acme.ann!, [])).body;
  const res = await reply(acme.ann!, ticket.id, [
    [Buffer.from('MZ\0\0 this is an exe'), 'photo.png'],
    [Buffer.from('Order BC-22817 — ₹18,400'), 'notes.txt'],
  ]);
  expect(res.status).toBe(201);
  const [fake, text] = res.body.message.attachments;
  const before = await filesOnDisk();
  expect(await check(ticket.id, res.body.message.id, fake.id)).toEqual({ status: 'rejected' });
  expect(await filesOnDisk()).toBe(before - 1);
  expect(await check(ticket.id, res.body.message.id, text.id)).toEqual({ status: 'ready' });

  const rejected = await download(acme.ann!, ticket.id, fake.id);
  expect([rejected.status, JSON.parse(rejected.body.toString()).error.code]).toEqual([409, 'ATTACHMENT_NOT_READY']);
  const thread = await request(app).get(`/api/v1/tickets/${ticket.id}/messages`).set(as(acme.ann!));
  expect(thread.body.items.find((i: { kind: string }) => i.kind === 'message').attachments.map((a: { status: string }) => a.status)).toEqual([
    'rejected',
    'ready',
  ]);
});

it('a file on an internal note never reaches a customer', async () => {
  const ticket = (await newTicket(acme.ann!, [])).body;
  const res = await reply(acme.agent!, ticket.id, [[Buffer.from('internal'), 'notes.txt']], {
    visibility: 'internal',
    mentions: acme.agent!.userId,
  });
  expect(res.status).toBe(201);
  const [att] = res.body.message.attachments;
  await check(ticket.id, res.body.message.id, att.id);
  expect((await download(acme.agent!, ticket.id, att.id)).status).toBe(200);
  expect((await download(acme.ann!, ticket.id, att.id)).status).toBe(404);
});

it('type, size and count are checked on the server; a refused request leaves no file behind', async () => {
  const before = await filesOnDisk();
  const code = (res: request.Response) => [res.status, res.body.error.code];
  expect(code(await newTicket(acme.ann!, [[Buffer.from('MZ'), 'setup.exe']]))).toEqual([400, 'UNSUPPORTED_FILE_TYPE']);
  expect(code(await newTicket(acme.ann!, [[Buffer.alloc(10 * 1024 * 1024 + 1), 'big.txt']]))).toEqual([
    413,
    'FILE_TOO_LARGE',
  ]);
  const six = Array.from({ length: 6 }, (_, i) => [PNG, `p${i}.png`] as [Buffer, string]);
  expect(code(await newTicket(acme.ann!, six))).toEqual([400, 'TOO_MANY_FILES']);
  expect(code(await newTicket(acme.ann!, [[PNG, 'ok.png']], ' '))).toEqual([400, 'VALIDATION_ERROR']);
  const other = (await newTicket(acme.bob!, [])).body;
  expect(code(await reply(acme.ann!, other.id, [[PNG, 'ok.png']]))).toEqual([404, 'TICKET_NOT_FOUND']);

  for (let i = 0; i < 50 && (await filesOnDisk()) !== before; i++) await sleep(20);
  expect(await filesOnDisk()).toBe(before);
});

it('recognises each allowed type by its first bytes', () => {
  expect(bytesMatch('image/png', PNG)).toBe(true);
  expect(bytesMatch('image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
  expect(bytesMatch('application/pdf', Buffer.from('%PDF-1.7'))).toBe(true);
  expect(bytesMatch('text/plain', Buffer.from('héllo'))).toBe(true);
  expect(bytesMatch('text/plain', Buffer.from('héllo').subarray(0, 2))).toBe(true);
  expect(bytesMatch('image/png', Buffer.from('%PDF-1.7'))).toBe(false);
  expect(bytesMatch('image/jpeg', Buffer.from([0xff, 0xd8]))).toBe(false);
  expect(bytesMatch('text/plain', Buffer.from([0x68, 0x00, 0x69]))).toBe(false);
  expect(bytesMatch('text/plain', Buffer.from([0xc3, 0x28]))).toBe(false);
});
