// explain() proof (8.4): runs the heaviest queries against the 100,000-ticket org
// that `npm run seed:perf` creates, and writes each plan to docs/explain/<label>/
// plus a summary table. Usage: `npm run explain -- before` (label defaults to "latest").
// Filters come from the app's own code (ticketFilter, the breach job's filter), so
// the proof is about the queries the app really sends.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import mongoose, { type Query } from 'mongoose';
import { config } from '../config/config.js';
import { runAs } from '../middleware/requestContext.js';
import { Membership } from '../models/membership.js';
import { Message } from '../models/message.js';
import { Organization } from '../models/organization.js';
import { Ticket } from '../models/ticket.js';
import { User } from '../models/user.js';
import { ticketFilter } from '../services/tickets.js';
import redis from '../utils/redis.js';

const label = process.argv[2] ?? 'latest';
const dir = join(import.meta.dirname, '../../../docs/explain', label);
const out = (line = '') => process.stdout.write(`${line}\n`);

type Plan = Record<string, unknown>;
// Every stage and index name in a plan tree (classic or SBE "queryPlan").
function walk(node: unknown, stages: string[], indexes: Set<string>) {
  if (!node || typeof node !== 'object') return;
  const n = node as Plan;
  if (typeof n.stage === 'string') stages.push(n.stage);
  if (typeof n.indexName === 'string') indexes.add(n.indexName);
  for (const key of ['queryPlan', 'inputStage', 'inputStages', 'innerStage', 'outerStage'])
    for (const child of [n[key]].flat()) walk(child, stages, indexes);
}

// Long lists (the 1,000 matched ids in a search plan) are cut to keep the files readable.
const shorten = (_key: string, v: unknown) =>
  Array.isArray(v) && v.length > 20 ? [...v.slice(0, 3), `… ${v.length - 3} more`] : v;

const rows: string[] = [];
async function explain(name: string, title: string, query: () => Query<unknown, unknown>) {
  await query().exec(); // warm the cache and plan cache first
  const result = (await query().explain('executionStats')) as unknown as Plan;
  const doc = (Array.isArray(result) ? result[0] : result) as Plan;
  const stages: string[] = [];
  const indexes = new Set<string>();
  walk((doc.queryPlanner as Plan).winningPlan, stages, indexes);
  const stats = doc.executionStats as Plan;
  writeFileSync(join(dir, `${name}.json`), JSON.stringify(doc, shorten, 2));
  const flags = [stages.includes('COLLSCAN') && 'COLLSCAN', stages.includes('SORT') && 'in-memory SORT'].filter(Boolean);
  rows.push(
    `| ${title} | ${[...indexes].join(', ') || '–'} | ${[...new Set(stages)].join(' → ')} | ${stats.totalKeysExamined} | ${stats.totalDocsExamined} | ${stats.nReturned} | ${stats.executionTimeMillis} ms | ${flags.join(', ') || 'ok'} |`,
  );
  out(rows.at(-1));
}

async function main() {
  await mongoose.connect(config.mongoUrl);
  const org = await Organization.findOne({ slug: 'perf' });
  if (!org) throw new Error('No "perf" org: run `npm run seed:perf` against this database first.');
  // Make the database's indexes match the code's (adds new ones, drops removed ones).
  await Ticket.syncIndexes();
  await Message.syncIndexes();
  const agentUser = await User.findOne({ email: 'agent1@perf.test' });
  const agent = await Membership.findOne({ orgId: org._id, userId: agentUser!._id });
  const orgId = String(org._id);
  const count = await runAs({ orgId }, () => Ticket.countDocuments().exec());
  mkdirSync(dir, { recursive: true });

  out(`${count} tickets in org "perf" · label ${label}\n`);
  rows.push('| Query | Index used | Plan | Keys examined | Docs examined | Returned | Time | Flags |', '|---|---|---|---|---|---|---|---|');

  await runAs({ orgId, userId: String(agent!.userId), role: 'agent' }, async () => {
    // 1. The agent queue: open + in progress, newest activity first, first page.
    const queue = await ticketFilter({ status: ['open', 'in_progress'] });
    await explain('1-agent-queue', '1. Agent queue (open + in progress, by updatedAt)', () =>
      Ticket.find(queue.filter()).sort({ updatedAt: -1, _id: -1 }).limit(26),
    );

    // 2. Search with filters. Step a: ticket text hits with the filters; step b:
    // message text hits; step c: the list page over the combined ids.
    const q = 'refund';
    const plain = await ticketFilter({ priority: ['urgent'], category: 'billing' });
    await explain('2a-search-tickets', '2a. Search: tickets $text + priority + category', () =>
      Ticket.find({ ...plain.filter(), $text: { $search: q } }, { score: { $meta: 'textScore' } })
        .sort({ score: { $meta: 'textScore' } })
        .select('_id')
        .limit(1000),
    );
    await explain('2b-search-messages', '2b. Search: messages $text', () =>
      Message.find({ $text: { $search: q } }).select('ticketId').limit(5000),
    );
    // Default order with q is relevance: the list reads the matching ids, then one page of documents.
    const search = await ticketFilter({ q, priority: ['urgent'], category: 'billing' });
    await explain('2c-search-relevance', '2c. Search: matched ids that pass the filters (relevance, default)', () =>
      Ticket.find(search.filter()).select('_id'),
    );
    await explain('2d-search-by-update', '2d. Search: page by updatedAt (sort=updated)', () =>
      Ticket.find(search.filter()).sort({ updatedAt: -1, _id: -1 }).limit(26),
    );
  });

  // 3. The SLA breach scan (every 15 s, all orgs at once): the breach job's filter.
  const now = new Date();
  for (const clock of ['resolution', 'firstResponse'] as const)
    await explain(`3-sla-breach-${clock}`, `3. SLA breach scan (${clock})`, () =>
      Ticket.find({
        [`sla.${clock}.state`]: { $in: ['on_track', 'at_risk'] },
        [`sla.${clock}.dueAt`]: { $lte: now },
      })
        .setOptions({ skipTenant: true })
        .select('_id orgId')
        .limit(500),
    );

  writeFileSync(join(dir, 'summary.md'), `${count} tickets in org "perf".\n\n${rows.join('\n')}\n`);
  await mongoose.disconnect();
  redis.disconnect();
}

await main();
