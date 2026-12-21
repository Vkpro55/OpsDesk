import { Organization, PRIORITIES } from '../models/organization.js';
import { Ticket } from '../models/ticket.js';
import { getContext } from '../middleware/requestContext.js';
import { withProgress, type Sla } from './sla.js';
import { lookupsFor, OPEN_STATUSES } from './tickets.js';

const DAY_MS = 24 * 60 * 60 * 1000;
export const RANGES = { '7d': 7, '30d': 30, '90d': 90 } as const;

type Live = 'at_risk' | 'breached';
const CLOCKS = ['firstResponse', 'resolution'] as const;

// An open ticket with a clock that is still running (not stopped) in one of `states`.
// Each $or branch has its { orgId, state } index.
const liveClock = (states: Live[]) => ({
  status: { $in: OPEN_STATUSES },
  $or: CLOCKS.map((c) => ({ [`sla.${c}.state`]: { $in: states }, [`sla.${c}.metAt`]: null })),
});

// At risk excludes tickets where any clock has breached, so the two never overlap.
export const liveSlaFilter = (state: 'at_risk' | 'breached') =>
  state === 'breached' ? liveClock(['breached']) : { ...liveClock(['at_risk']), $nor: liveClock(['breached']).$or };

// For the queue's count strip: a ticket counts once, as breached if any clock is.
export async function countLiveSla() {
  const [atRisk, breachedCount] = await Promise.all([
    Ticket.countDocuments(liveSlaFilter('at_risk')),
    Ticket.countDocuments(liveSlaFilter('breached')),
  ]);
  return { slaAtRisk: atRisk, slaBreached: breachedCount };
}

const LIST = 20;
// ponytail: live lists read up to 500 open at-risk/breached tickets; page them if an org ever has more.
const LIVE_MAX = 500;

// The SLA screen (7.4). Compliance = resolved tickets in the range whose
// resolution clock stopped on time (state 'met': met at or before dueAt, pauses
// included) ÷ all resolved tickets in the range. Business minutes throughout.
export async function slaSummary(range: keyof typeof RANGES, now = new Date()) {
  const days = RANGES[range];
  const from = new Date(now.getTime() - days * DAY_MS);
  const prevFrom = new Date(from.getTime() - days * DAY_MS);
  const metIn = (start: Date, end: Date) => ({ $gte: start, $lt: end });
  const onTime = { $sum: { $cond: [{ $eq: ['$sla.resolution.state', 'met'] }, 1, 0] } };

  const [periods, org, live] = await Promise.all([
    // The tenant plugin puts $match { orgId } first; each $or branch uses { orgId, '*.metAt' }.
    Ticket.aggregate<{
      byPriority: { _id: string; resolved: number; met: number }[];
      previous: { resolved: number; met: number }[];
      firstResponse: { avg: number }[];
    }>([
      {
        $match: {
          $or: [
            { 'sla.resolution.metAt': metIn(prevFrom, now) },
            { 'sla.firstResponse.metAt': metIn(from, now) },
          ],
        },
      },
      {
        $facet: {
          byPriority: [
            { $match: { 'sla.resolution.metAt': metIn(from, now) } },
            { $group: { _id: '$priority', resolved: { $sum: 1 }, met: onTime } },
          ],
          previous: [
            { $match: { 'sla.resolution.metAt': metIn(prevFrom, from) } },
            { $group: { _id: null, resolved: { $sum: 1 }, met: onTime } },
          ],
          firstResponse: [
            { $match: { 'sla.firstResponse.metAt': metIn(from, now), 'sla.firstResponse.usedMin': { $type: 'number' } } },
            { $group: { _id: null, avg: { $avg: '$sla.firstResponse.usedMin' } } },
          ],
        },
      },
    ]),
    // Organization has no tenant plugin: the id comes from the auth context.
    Organization.findById(getContext()!.orgId).select('settings.slaPolicies').lean(),
    Ticket.find(liveClock(['at_risk', 'breached'])).limit(LIVE_MAX),
  ]);
  const { byPriority, previous, firstResponse } = periods[0]!;

  const rate = (met: number, resolved: number) => (resolved ? met / resolved : null);
  const rows = PRIORITIES.map((priority) => {
    const g = byPriority.find((b) => b._id === priority) ?? { resolved: 0, met: 0 };
    const policy = org!.settings.slaPolicies.find((p) => p.priority === priority)!;
    return {
      priority,
      firstResponseMins: policy.firstResponseMins,
      resolutionMins: policy.resolutionMins,
      resolved: g.resolved,
      breached: g.resolved - g.met,
      compliance: rate(g.met, g.resolved),
    };
  });
  const resolved = rows.reduce((n, r) => n + r.resolved, 0);
  const met = rows.reduce((n, r) => n + r.resolved - r.breached, 0);

  // Each live ticket under its worst running clock: breached first, then least time left.
  const { names, cal } = await lookupsFor(live);
  const items = live.map((t) => {
    const progress = withProgress(t.toObject().sla as Sla, now, cal!);
    const clocks = CLOCKS.map((name) => ({ name, ...progress[name] })).filter(
      (c) => c.leftMin !== null && (c.state === 'at_risk' || c.state === 'breached'),
    );
    const worst = clocks.sort((a, b) => Number(b.state === 'breached') - Number(a.state === 'breached') || a.leftMin! - b.leftMin!)[0]!;
    return {
      id: t.id as string,
      number: t.number,
      subject: t.subject,
      priority: t.priority,
      assigneeName: t.assigneeId ? (names.get(String(t.assigneeId)) ?? null) : null,
      clock: worst.name,
      state: worst.state as Live,
      leftMin: worst.leftMin!,
      usedPct: worst.usedPct!,
    };
  });
  const list = (state: Live) => items.filter((i) => i.state === state).sort((a, b) => a.leftMin - b.leftMin);

  return {
    range,
    from,
    compliance: rate(met, resolved),
    previousCompliance: rate(previous[0]?.met ?? 0, previous[0]?.resolved ?? 0),
    resolved,
    atRiskCount: list('at_risk').length,
    breachedCount: list('breached').length,
    avgFirstResponseMin: firstResponse[0] ? Math.round(firstResponse[0].avg) : null,
    atRisk: list('at_risk').slice(0, LIST),
    breached: list('breached').slice(0, LIST),
    byPriority: rows,
  };
}
