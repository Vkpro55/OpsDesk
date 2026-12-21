// Demo data: `npm run seed` wipes the database and creates 3 orgs with every role
// and ~400 tickets each over the last 60 days. `npm run seed:perf` does the same,
// then adds an org with 100,000 tickets for the explain() proof (8.4).
// SLA fields come from the real SLA code (newSla/nextSla). Documents go in with
// insertMany: the ticket service stamps "now" and fires emits, notifications and jobs.
import { faker } from '@faker-js/faker';
import { DateTime } from 'luxon';
import mongoose, { Types } from 'mongoose';
import { config } from '../config/config.js';
import { runAs } from '../middleware/requestContext.js';
import { Counter } from '../models/counter.js';
import '../models/deadLetter.js';
import '../models/invite.js';
import { Membership, type Role } from '../models/membership.js';
import { Message } from '../models/message.js';
import '../models/notification.js';
import { Organization, type PRIORITIES } from '../models/organization.js';
import '../models/report.js';
import '../models/savedView.js';
import { Ticket } from '../models/ticket.js';
import '../models/ticketEvent.js';
import { User } from '../models/user.js';
import { addBusinessMinutes, type Calendar, type Clock, newSla, nextSla, type Policy, type Sla } from '../services/sla.js';
import { calendarOf, policyFor, type SlaSettings } from '../services/tickets.js';
import type { TicketStatus } from '../services/ticketStateMachine.js';
import { hashPassword } from '../utils/password.js';
import redis from '../utils/redis.js';

type Priority = (typeof PRIORITIES)[number];

const PERF = process.argv.includes('--perf');
const PASSWORD = 'Password123!';
const DAY = 24 * 60 * 60 * 1000;
const now = new Date();
const out = (line = '') => process.stdout.write(`${line}\n`);

if (config.nodeEnv === 'production' && !process.argv.includes('--force')) {
  out('Refusing to wipe a production database. Add --force if you really mean it.');
  process.exit(1);
}

faker.seed(42);
const chance = (p: number) => faker.number.float({ min: 0, max: 1 }) < p;
const between = (min: number, max: number) => faker.number.float({ min, max });
const pick = <T>(list: readonly T[]) => faker.helpers.arrayElement(list);

const CATEGORIES = ['general', 'billing', 'technical', 'account'];
const hours = (open: string, close: string, days: string[]) =>
  Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, days.includes(d) ? { open, close } : null]));
const WEEK = ['mon', 'tue', 'wed', 'thu', 'fri'];

const ORGS = [
  { name: 'Acme Cloud', slug: 'acme', timezone: 'Asia/Kolkata', businessHours: hours('09:30', '18:30', WEEK) },
  { name: 'Globex Retail', slug: 'globex', timezone: 'Europe/London', businessHours: hours('08:00', '17:00', [...WEEK, 'sat']) },
  { name: 'Initech Labs', slug: 'initech', timezone: 'America/New_York', businessHours: hours('09:00', '17:00', WEEK) },
];

// Support-desk subjects per category; faker fills in the details.
const SUBJECTS: Record<string, (() => string)[]> = {
  billing: [
    () => `Refund not received for order #${faker.number.int({ min: 10000, max: 99999 })}`,
    () => `Charged twice for the ${pick(['Pro', 'Team', 'Business'])} plan`,
    () => `Invoice for ${faker.date.month()} shows the wrong tax number`,
    () => `Card declined when renewing, but my bank says it's fine`,
    () => `How do I switch from monthly to annual billing?`,
    () => `Need a copy of invoice ${faker.string.alphanumeric({ length: 8, casing: 'upper' })}`,
  ],
  technical: [
    () => `${pick(['CSV export', 'Webhook', 'Dashboard', 'Search', 'Mobile app'])} ${pick(['times out', 'returns a 500', 'is very slow', 'shows blank data'])}`,
    () => `API returns 401 with a valid key since ${faker.date.weekday()}`,
    () => `${faker.hacker.noun()} sync stuck at ${faker.number.int({ min: 10, max: 95 })}%`,
    () => `Attachments over ${faker.number.int({ min: 2, max: 9 })} MB fail to upload`,
    () => `Webhook signature check fails on our side`,
    () => `Notifications arrive hours late`,
  ],
  account: [
    () => `Can't invite a teammate, the link says expired`,
    () => `Please change the account owner to ${faker.person.fullName()}`,
    () => `Locked out after resetting two-factor`,
    () => `How do I delete a former employee's account?`,
    () => `Single sign-on with ${pick(['Okta', 'Azure AD', 'Google Workspace'])} not working`,
  ],
  general: [
    () => `How do I change our business hours?`,
    () => `Question about your data retention policy`,
    () => `Feature request: ${faker.hacker.verb()} ${faker.hacker.noun()} in bulk`,
    () => `Where can I find the ${pick(['status page', 'API docs', 'release notes'])}?`,
  ],
};
const CUSTOMER_LINES = [
  () => `Any update on this? It's blocking ${pick(['our finance team', 'our launch', 'a customer demo', 'month-end close'])}.`,
  () => `I tried that, still the same. Screenshot attached.`,
  () => `Thanks, that worked!`,
  () => `Order ${faker.number.int({ min: 10000, max: 99999 })}, account ${faker.internet.email()}.`,
];
const DESCRIPTIONS = [
  () => `Hi, ${faker.hacker.phrase()} This started ${pick(['yesterday', 'this morning', 'after the last update', 'two days ago'])}.`,
  () => `Hello team, since ${faker.date.weekday()} we see this on ${faker.number.int({ min: 2, max: 40 })} accounts. Can you check?`,
  () => `This is urgent for us: it's blocking ${pick(['our finance team', 'our launch', 'a customer demo', 'month-end close'])}.`,
  () => `Order ${faker.number.int({ min: 10000, max: 99999 })}, account ${faker.internet.email()}. Details above, thanks.`,
];
const AGENT_LINES = [
  () => `Thanks for reaching out. I'm looking into this now and will update you shortly.`,
  () => `Could you send the exact time it happened and a screenshot of the error?`,
  () => `We've applied a fix on our side. Can you try again and confirm?`,
  () => `I've escalated this to our ${pick(['billing', 'platform', 'payments'])} team; you'll hear back within a day.`,
  () => `The refund of $${faker.finance.amount({ min: 9, max: 499 })} has been issued; it can take 5–7 days to appear.`,
];
const NOTE_LINES = [
  () => `Checked the logs: ${faker.hacker.phrase()}`,
  () => `Customer is on the ${pick(['Pro', 'Business'])} plan, prioritise.`,
  () => `Looks like a duplicate of an older ticket, will link it.`,
  () => `Waiting on engineering, see the incident channel.`,
];

const TAGS = ['vip', 'refund', 'bug', 'mobile', 'onboarding', 'invoice', 'api'];

// Most tickets arrive on weekdays between 10:00 and 17:00 in the org's timezone;
// a third of them in the last week, so the queue has live work.
function arrival(timezone: string): Date {
  for (;;) {
    const daysAgo = chance(0.3) ? between(0, 7) : between(0, 60);
    let at = DateTime.fromJSDate(new Date(now.getTime() - daysAgo * DAY), { zone: timezone });
    if (at.weekday >= 6 && chance(0.7)) continue;
    const hour = chance(0.8) ? faker.number.int({ min: 10, max: 16 }) : faker.number.int({ min: 0, max: 23 });
    at = at.set({ hour, minute: faker.number.int(59), second: faker.number.int(59) });
    if (at.toJSDate() < now) return at.toJSDate();
  }
}

// The live state the breach check would have set by now (it moves running clocks).
function settle<C extends Clock>(c: C): C {
  if (c.metAt || (c.state !== 'on_track' && c.state !== 'at_risk')) return c;
  return { ...c, state: now >= c.dueAt ? 'breached' : now >= c.warnAt ? 'at_risk' : c.state };
}

interface People {
  staff: Types.ObjectId[];
  customers: Types.ObjectId[];
}

// One ticket's life, replayed through the SLA code: first staff reply, a few
// messages (some internal notes, some waiting on the customer), then maybe resolved
// and later closed. Anything that would happen after now doesn't happen.
function makeTicket(orgId: Types.ObjectId, number: number, cal: Calendar, org: SlaSettings, people: People, maxMessages: number) {
  const _id = new Types.ObjectId();
  const createdAt = arrival(cal.timezone);
  const priority = faker.helpers.weightedArrayElement<Priority>([
    { value: 'urgent', weight: 10 },
    { value: 'high', weight: 25 },
    { value: 'medium', weight: 45 },
    { value: 'low', weight: 20 },
  ]);
  const category = pick(CATEGORIES);
  const policy: Policy = policyFor(org, priority);
  const requesterId = pick(people.customers);
  // Unassigned only while new: older tickets were all picked up by someone.
  const ageDays = (now.getTime() - createdAt.getTime()) / DAY;
  const assigneeId = ageDays < 2 && chance(0.4) ? null : pick(people.staff);

  let sla: Sla = newSla(createdAt, policy, cal);
  let status = 'open' as TicketStatus;
  let at = createdAt;
  const messages: object[] = [];
  const later = (businessMins: number) => addBusinessMinutes(at, businessMins, cal);
  const move = (when: Date, to: TicketStatus, staffReply = false) => {
    sla = nextSla(sla, { now: when, from: status, to, staffReply }, cal);
    status = to;
    at = when;
  };
  const say = (when: Date, authorId: Types.ObjectId, body: string, visibility: 'public' | 'internal') =>
    messages.push({ orgId, ticketId: _id, authorId, body, visibility, mentions: [], attachments: [], createdAt: when, updatedAt: when });

  const count = faker.number.int({ min: 1, max: maxMessages });
  simulate: if (assigneeId) {
    // First reply: usually inside the target, sometimes late.
    const first = later(policy.firstResponseMins * between(0.1, 1.15));
    if (first > now) break simulate;
    say(first, assigneeId, pick(AGENT_LINES)(), 'public');
    move(first, 'in_progress', true);
    for (let i = 1; i < count; i++) {
      const when = later(between(15, 240));
      if (when > now) break simulate;
      if (status === 'waiting_on_customer' || chance(0.45)) {
        say(when, requesterId, pick(CUSTOMER_LINES)(), 'public');
        if (status === 'waiting_on_customer') move(when, 'in_progress');
        else at = when;
      } else if (chance(0.3)) {
        say(when, assigneeId, pick(NOTE_LINES)(), 'internal');
        at = when;
      } else {
        say(when, assigneeId, pick(AGENT_LINES)(), 'public');
        if (chance(0.35)) move(when, 'waiting_on_customer');
        else at = when;
      }
    }
    // Older tickets are almost all done; this week's are often still open.
    if (!chance(ageDays > 7 ? 0.98 : ageDays > 2 ? 0.6 : 0.25)) break simulate;
    const resolvedAt = new Date(Math.max(at.getTime(), addBusinessMinutes(createdAt, policy.resolutionMins * between(0.2, 1.1), cal).getTime()));
    if (resolvedAt > now) break simulate;
    move(resolvedAt, 'resolved');
    const closedAt = new Date(resolvedAt.getTime() + 7 * DAY);
    if (closedAt < now && chance(0.7)) move(closedAt, 'closed');
  }

  const ticket = {
    _id,
    orgId,
    number,
    subject: pick(SUBJECTS[category]!)(),
    description: pick(DESCRIPTIONS)(),
    status,
    priority,
    category,
    tags: faker.helpers.arrayElements(TAGS, faker.number.int({ min: 0, max: 2 })),
    requesterId,
    assigneeId,
    sla: { firstResponse: settle(sla.firstResponse), resolution: settle(sla.resolution) },
    seq: 0,
    mergedInto: null,
    links: [],
    lastActivityAt: at,
    attachments: [],
    createdAt,
    updatedAt: at,
  };
  return { ticket, messages };
}

async function seedOrg(spec: (typeof ORGS)[number], hash: string, ticketCount: number, maxMessages: number, customerCount = 40) {
  const org = await Organization.create({
    name: spec.name,
    slug: spec.slug,
    settings: { timezone: spec.timezone, businessHours: spec.businessHours, categories: CATEGORIES },
  });
  const orgId = org._id;
  const domain = `${spec.slug}.test`;
  const people: { email: string; name: string; role: Role }[] = [
    { email: `owner@${domain}`, name: faker.person.fullName(), role: 'owner' },
    { email: `manager@${domain}`, name: faker.person.fullName(), role: 'manager' },
    ...[1, 2, 3].map((n) => ({ email: `agent${n}@${domain}`, name: faker.person.fullName(), role: 'agent' as const })),
    ...Array.from({ length: customerCount }, (_, i) => ({
      email: `customer${i + 1}@${domain}`,
      name: faker.person.fullName(),
      role: 'customer' as const,
    })),
  ];
  const users = await User.insertMany(people.map(({ email, name }) => ({ email, name, passwordHash: hash })));
  await Membership.insertMany(users.map((u, i) => ({ orgId, userId: u._id, role: people[i]!.role })));
  const ids = (roles: Role[]) => users.filter((_, i) => roles.includes(people[i]!.role)).map((u) => u._id);
  const staffIds = { staff: ids(['manager', 'agent']), customers: ids(['customer']) };

  const settings = org.toObject() as unknown as SlaSettings;
  const cal = calendarOf(settings);
  const open = new Map<string, number>();
  await runAs({ orgId: String(orgId) }, async () => {
    // Batches of 5,000, unordered: a bad document doesn't stop the rest.
    for (let start = 0; start < ticketCount; start += 5000) {
      const batch = Array.from({ length: Math.min(5000, ticketCount - start) }, (_, i) =>
        makeTicket(orgId, start + i + 1, cal, settings, staffIds, maxMessages),
      );
      for (const { ticket } of batch)
        if (ticket.assigneeId && ['open', 'in_progress', 'waiting_on_customer'].includes(ticket.status))
          open.set(String(ticket.assigneeId), (open.get(String(ticket.assigneeId)) ?? 0) + 1);
      await Ticket.insertMany(
        batch.map((b) => b.ticket),
        { ordered: false },
      );
      await Message.insertMany(
        batch.flatMap((b) => b.messages),
        { ordered: false },
      );
      if (ticketCount > 5000) out(`  ${spec.slug}: ${Math.min(start + 5000, ticketCount)} tickets`);
    }
    await Counter.create({ key: 'ticketNumber', value: ticketCount });
  });
  await Promise.all(
    [...open].map(([userId, n]) => Membership.updateOne({ orgId, userId }, { openTicketCount: n })),
  );
  return people;
}

async function main() {
  await mongoose.connect(config.mongoUrl);
  await mongoose.connection.dropDatabase();
  for (const model of Object.values(mongoose.models)) await model.syncIndexes();
  const hash = await hashPassword(PASSWORD);

  out(`Seeding ${mongoose.connection.name}…`);
  const logins: [string, { email: string; role: Role }[]][] = [];
  for (const spec of ORGS) logins.push([spec.name, await seedOrg(spec, hash, 400, 6)]);
  if (PERF) {
    const spec = { name: 'Perf Co', slug: 'perf', timezone: 'UTC', businessHours: hours('09:00', '18:00', WEEK) };
    logins.push([spec.name, await seedOrg(spec, hash, 100_000, 2, 200)]);
  }

  out(`\nEvery account's password: ${PASSWORD}`);
  for (const [org, people] of logins) {
    out(`\n${org}`);
    for (const p of people.filter((p) => p.role !== 'customer')) out(`  ${p.role.padEnd(8)} ${p.email}`);
    const customers = people.filter((p) => p.role === 'customer');
    out(`  customer ${customers[0]!.email} … ${customers.at(-1)!.email}`);
  }
  out(`\nTickets: ${await Ticket.estimatedDocumentCount()}, messages: ${await Message.estimatedDocumentCount()}`);
  await mongoose.disconnect();
  // The ticket service's imports open Redis; close it so the script exits.
  redis.disconnect();
}

await main();
