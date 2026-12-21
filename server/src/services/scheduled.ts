import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Types } from 'mongoose';
import { config } from '../config/config.js';
import { enqueue } from '../jobs/queues.js';
import { getContext, runAs } from '../middleware/requestContext.js';
import { Membership } from '../models/membership.js';
import { Organization } from '../models/organization.js';
import { Ticket } from '../models/ticket.js';
import { User } from '../models/user.js';
import { logger } from '../utils/logger.js';
import { sendEmail } from './email.js';
import type { TicketStatus } from './ticketStateMachine.js';
import { autoCloseTicket, markSla, type SlaClockName } from './tickets.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const BATCH = 500;
const OPEN: TicketStatus[] = ['open', 'in_progress', 'waiting_on_customer'];

// ADR-022: idle = no change of any kind (lastActivityAt) for this long.
export const AUTOCLOSE_RULES: { from: TicketStatus; idleDays: number }[] = [
  { from: 'waiting_on_customer', idleDays: 7 },
  { from: 'resolved', idleDays: 3 },
];

// Scheduled jobs carry no org: they go through every org, one at a time, each
// inside its own org context, so the tenant plugin scopes every query as usual.
export async function forEachOrg(fn: (orgId: string) => Promise<void>) {
  for await (const org of Organization.find().select('_id').lean().cursor())
    await runAs({ orgId: String(org._id) }, () => fn(String(org._id)));
}

// Daily 02:00 UTC. Batches of 500 ids; each ticket closes in its own transaction
// through the state machine (event, seq, load counts, emits) like any change.
// Idempotent: a second run finds nothing left to close.
export async function autoCloseStaleTickets(now = new Date()) {
  let closed = 0;
  await forEachOrg(async () => {
    for (const { from, idleDays } of AUTOCLOSE_RULES) {
      const idleBefore = new Date(now.getTime() - idleDays * DAY_MS);
      for (;;) {
        const batch = await Ticket.find({ status: from, lastActivityAt: { $lt: idleBefore } })
          .sort({ lastActivityAt: 1 })
          .limit(BATCH)
          .select('_id')
          .lean();
        let done = 0;
        for (const t of batch) if (await autoCloseTicket(String(t._id), from, idleBefore)) done++;
        closed += done;
        // A short batch is the last; a batch where nothing closed would repeat forever.
        if (batch.length < BATCH || done === 0) break;
      }
    }
  });
  logger.info({ closed }, 'stale tickets closed');
  return { closed };
}

// Weekdays 08:30 UTC. One email job per active staff member with open tickets.
// ponytail: UTC for every org; the org's own 08:30 needs one scheduler per
// timezone (or an hourly run that picks the orgs whose local time it is).
export async function queueDailyDigests(now = new Date()) {
  let queued = 0;
  const day = now.toISOString().slice(0, 10);
  await forEachOrg(async (orgId) => {
    // Membership has no tenant plugin (ADR-017): filter orgId by hand.
    const staff = await Membership.find({
      orgId,
      role: { $in: ['owner', 'manager', 'agent'] },
      status: 'active',
    }).select('userId');
    if (!staff.length) return;
    const state = (s: string) => ({
      $cond: [{ $or: [{ $eq: ['$sla.firstResponse.state', s] }, { $eq: ['$sla.resolution.state', s] }] }, 1, 0],
    });
    const rows = await Ticket.aggregate<{ _id: Types.ObjectId; open: number; atRisk: number; breached: number }>([
      { $match: { assigneeId: { $in: staff.map((m) => m.userId) }, status: { $in: OPEN } } },
      { $group: { _id: '$assigneeId', open: { $sum: 1 }, atRisk: { $sum: state('at_risk') }, breached: { $sum: state('breached') } } },
    ]);
    for (const r of rows) {
      await enqueue(
        'email-notifications',
        'digest',
        { userId: String(r._id), open: r.open, atRisk: r.atRisk, breached: r.breached },
        // One per person per day, even if the run is repeated.
        { jobId: `digest_${day}_${orgId}_${String(r._id)}` },
      );
      queued++;
    }
  });
  logger.info({ queued }, 'daily digests queued');
  return { queued };
}

// Email processor for one digest, in the member's org context.
export async function emailDigest(data: { userId: string; open: number; atRisk: number; breached: number }) {
  const orgId = getContext()!.orgId!;
  const [user, active] = await Promise.all([
    User.findById(data.userId).select('email name'),
    Membership.exists({ orgId, userId: data.userId, status: 'active' }),
  ]);
  if (!user || !active) return 'skipped: not an active member';
  await sendEmail({
    to: user.email,
    template: 'digest',
    data: { ...data, name: user.name, link: `${config.clientUrl}/tickets` },
  });
  return 'sent';
}

// Daily 03:00 UTC. Report records expire after 7 days (TTL); their CSV files
// are removed here. Leftover .tmp files from a crashed run go after a day.
export async function removeOldReportFiles(now = Date.now()) {
  const dir = join(config.uploadDir, 'reports');
  let removed = 0;
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const path = join(dir, name);
    const age = now - (await stat(path)).mtimeMs;
    if (age > (name.endsWith('.tmp') ? DAY_MS : 7 * DAY_MS)) {
      await rm(path, { force: true });
      removed++;
    }
  }
  return { removed };
}

// Every minute (7.3): clocks past 100% become breached, then clocks past 80%
// become at_risk (breach first, so a ticket that skipped a tick isn't warned and
// breached in the same run). One query across every org (skipTenant: the job
// has no org); each ticket is then changed inside its own org context.
// Each query has its own cross-org index: breach { state, dueAt }, warn
// { state, warnAt }. (Breach used to also filter warnAt, which let the planner pick
// the warnAt index and read every at-risk ticket to find the few overdue: 8.4.)
// ponytail: BATCH tickets per clock per run; the rest are caught next minute.
export async function checkSlaClocks(now = new Date()) {
  const counts = { atRisk: 0, breached: 0 };
  for (const to of ['breached', 'at_risk'] as const)
    for (const clock of ['firstResponse', 'resolution'] as SlaClockName[]) {
      const due = await Ticket.find({
        [`sla.${clock}.state`]: { $in: to === 'breached' ? ['on_track', 'at_risk'] : ['on_track'] },
        ...(to === 'breached' ? { [`sla.${clock}.dueAt`]: { $lte: now } } : { [`sla.${clock}.warnAt`]: { $lte: now } }),
      })
        .setOptions({ skipTenant: true })
        .select('_id orgId')
        .limit(BATCH)
        .lean<{ _id: Types.ObjectId; orgId: Types.ObjectId }[]>();
      for (const t of due)
        if (await runAs({ orgId: String(t.orgId) }, () => markSla(String(t._id), clock, to, now)))
          counts[to === 'breached' ? 'breached' : 'atRisk']++;
    }
  if (counts.atRisk || counts.breached) logger.info(counts, 'sla clocks moved');
  return counts;
}
