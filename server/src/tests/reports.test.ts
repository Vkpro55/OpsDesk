import { rm } from 'node:fs/promises';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import app from '../app.js';
import { config } from '../config/config.js';
import { closeQueues, queue } from '../jobs/queues.js';
import { runAs } from '../middleware/requestContext.js';
import { Membership, type Role } from '../models/membership.js';
import { Notification } from '../models/notification.js';
import { Organization } from '../models/organization.js';
import { Ticket } from '../models/ticket.js';
import { User } from '../models/user.js';
import { csvCell, generateTicketCsv } from '../services/reports.js';
import { signAccessToken } from '../services/tokens.js';
import redis from '../utils/redis.js';

type Who = { token: string; userId: string };
const acme: Record<string, Who> = {};
let acmeId: string;
let globex: Who;

const as = (who: Who) => ({ Authorization: `Bearer ${who.token}` });
const requestExport = (who: Who, filters: object) =>
  request(app).post('/api/v1/reports/tickets').set(as(who)).send(filters);
const download = (who: Who, id: string) => request(app).get(`/api/v1/reports/${id}/download`).set(as(who));
const generate = (id: string) => runAs({ orgId: acmeId }, () => generateTicketCsv(id));
const rows = (csv: string) => csv.trim().split('\r\n');

beforeAll(async () => {
  await mongoose.connect(config.mongoUrl, { dbName: 'opsdesk_test_reports' });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), Organization.init(), Membership.init(), Ticket.init()]);

  const signup = async (orgName: string, email: string) =>
    (await request(app).post('/api/v1/auth/signup').send({ orgName, name: 'Owner', email, password: 'correct-horse' }))
      .body;
  const a = await signup('Acme', 'owner@acme.com');
  acmeId = a.org.id;
  acme.owner = { token: a.accessToken, userId: a.user.id };
  const g = await signup('Globex', 'owner@globex.com');
  globex = { token: g.accessToken, userId: g.user.id };
  for (const [name, role] of [
    ['Neha Singh', 'agent'],
    ['Ann', 'customer'],
  ] as [string, Role][]) {
    const user = await User.create({ email: `${role}@acme.com`, name });
    await Membership.create({ orgId: acmeId, userId: user._id, role });
    acme[role] = { token: signAccessToken(user.id, acmeId), userId: user.id };
  }

  // 600 tickets (more than one 500-row batch); #1001 is assigned to the agent
  // and has a subject a spreadsheet would run as a formula.
  await runAs({ orgId: acmeId }, () =>
    Ticket.insertMany(
      Array.from({ length: 600 }, (_, i) => ({
        number: 1001 + i,
        subject: i === 0 ? '=HYPERLINK("http://evil.test","Click")' : `Ticket ${i}`,
        description: 'x',
        category: 'technical',
        requesterId: acme.customer!.userId,
        assigneeId: i === 0 ? acme.agent!.userId : null,
        status: i % 2 ? 'resolved' : 'open',
        tags: i === 0 ? ['billing', 'vip'] : [],
      })),
    ),
  );
});

afterAll(async () => {
  await queue('report-generation').obliterate({ force: true });
  await closeQueues();
  await rm(config.uploadDir, { recursive: true, force: true });
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await redis.quit();
});

it('an export returns at once; the job writes the filtered CSV and notifies the requester once', async () => {
  const res = await requestExport(acme.agent!, { status: ['open', 'in_progress', 'waiting_on_customer'], assignee: 'me' });
  expect(res.status).toBe(202);
  expect(res.body).toEqual({ id: expect.any(String), status: 'pending' });
  const job = await queue('report-generation').getJob(`report_${res.body.id}`);
  expect(job!.name).toBe('tickets-csv');
  expect(job!.data).toEqual({ reportId: res.body.id, orgId: acmeId, requestId: expect.any(String) });
  expect((await download(acme.agent!, res.body.id)).body.error.code).toBe('REPORT_NOT_READY');

  expect(await generate(res.body.id)).toEqual({ rows: 1 });
  expect(await generate(res.body.id)).toEqual({ rows: 1 });
  const notes = (await request(app).get('/api/v1/notifications').set(as(acme.agent!))).body.items;
  expect(notes).toEqual([
    expect.objectContaining({ type: 'report_ready', reportId: res.body.id, rowCount: 1, ticketId: null }),
  ]);

  const file = await download(acme.agent!, res.body.id);
  expect(file.status).toBe(200);
  expect(file.headers['content-type']).toBe('text/csv; charset=utf-8');
  expect(file.headers['content-disposition']).toMatch(/^attachment; filename=tickets-\d{4}-\d{2}-\d{2}\.csv$/);
  const [header, row] = rows(file.text);
  expect(header).toBe(
    '"Number","Subject","Status","Priority","Category","Tags","Requester","Assignee","Created","Updated","Last activity"',
  );
  expect(row).toMatch(
    /^"1001","'=HYPERLINK\(""http:\/\/evil.test"",""Click""\)","open","medium","technical","billing vip","Ann","Neha Singh","\d{4}-/,
  );
});

it('an unfiltered export streams every ticket of the org, in number order', async () => {
  const res = await requestExport(acme.owner!, {});
  expect(await generate(res.body.id)).toEqual({ rows: 600 });
  const lines = rows((await download(acme.owner!, res.body.id)).text);
  expect(lines).toHaveLength(601);
  expect(lines[600]).toMatch(/^"1600",/);
});

it('only the requester can download; customers cannot export; bad filters are refused', async () => {
  const res = await requestExport(acme.agent!, { status: ['resolved'] });
  await generate(res.body.id);
  expect((await download(acme.agent!, res.body.id)).status).toBe(200);
  expect((await download(acme.owner!, res.body.id)).status).toBe(404);
  expect((await download(globex, res.body.id)).status).toBe(404);
  expect((await requestExport(acme.customer!, {})).status).toBe(403);
  expect((await requestExport(acme.agent!, { orgId: acmeId })).status).toBe(400);
  expect((await requestExport(acme.agent!, { status: ['lost'] })).status).toBe(400);
  expect(await runAs({ orgId: acmeId }, () => Notification.countDocuments({ type: 'report_ready' }).exec())).toBe(3);
});

it('csvCell quotes every cell and defuses formulas', () => {
  expect(csvCell('say "hi"')).toBe('"say ""hi"""');
  expect(csvCell('+1 555')).toBe(`"'+1 555"`);
  expect(csvCell('-2')).toBe(`"'-2"`);
  expect(csvCell('@SUM(A1)')).toBe(`"'@SUM(A1)"`);
  expect(csvCell(null)).toBe('""');
  expect(csvCell(42)).toBe('"42"');
  expect(csvCell(new Date('2026-12-21T09:00:00Z'))).toBe('"2026-12-21T09:00:00.000Z"');
});
