import { getContext } from '../middleware/requestContext.js';
import { AnalyticsDaily } from '../models/analyticsDaily.js';
import { Organization, PRIORITIES } from '../models/organization.js';
import { Ticket } from '../models/ticket.js';
import { User } from '../models/user.js';
import { agentPerformance, resolutionMedian } from '../utils/aggregations/agentPerformance.js';
import { heatmap } from '../utils/aggregations/heatmap.js';
import { slaTrend } from '../utils/aggregations/slaTrend.js';
import { volume } from '../utils/aggregations/volume.js';
import { logger } from '../utils/logger.js';
import redis, { scanKeys } from '../utils/redis.js';
import { forEachOrg } from './scheduled.js';
import { dayRange, lastDays, lastWeeksDays, weekdayOf, weekOf } from './sla.js';

// Analytics (9.2): precompute plus cache. The job stores each org's numbers per
// local day; the page adds up stored days; the sum is cached in Redis and the
// cache is cleared the moment the job writes new numbers (not on a guessed timer).
export const ANALYTICS_RANGES = { '7d': 7, '30d': 30, '90d': 90 } as const;
export type AnalyticsRange = keyof typeof ANALYTICS_RANGES;
const TREND_WEEKS = 8;
const BACKFILL_DAYS = 90;
const CACHE_TTL_S = 60 * 60; // safety net only

const cacheKey = (orgId: string, range: AnalyticsRange) => `analytics:${orgId}:summary:${range}`;
const timezoneOf = async (orgId: string) =>
  (await Organization.findById(orgId).select('settings.timezone').lean())?.settings?.timezone ?? 'UTC';

const toCounts = <K extends string>(rows: Record<K | 'count', string | number>[], key: K) =>
  Object.fromEntries(rows.map((r) => [r[key], r.count]));

// One local day's numbers from the 9.1 pipelines, upserted (keyed by org and date,
// so a second run just rewrites the same row).
async function computeDay(day: string, timezone: string, now: Date) {
  const range = dayRange(day, timezone);
  const [[v], hours, [sla]] = await Promise.all([
    Ticket.aggregate<{ byDay: { count: number }[]; byCategory: { category: string; count: number }[]; byPriority: { priority: string; count: number }[] }>(volume(range, timezone)).exec(),
    Ticket.aggregate<{ hour: number; count: number }>(heatmap(range, timezone)).exec(),
    Ticket.aggregate<{ resolved: number; met: number }>(slaTrend(range, timezone)).exec(),
  ]);
  const byHour = Array<number>(24).fill(0);
  for (const h of hours) byHour[h.hour] = h.count;
  await AnalyticsDaily.updateOne(
    { date: day },
    {
      $set: {
        created: v!.byDay.reduce((sum, d) => sum + d.count, 0),
        byCategory: toCounts(v!.byCategory, 'category'),
        byPriority: toCounts(v!.byPriority, 'priority'),
        byHour,
        resolved: sla?.resolved ?? 0,
        slaMet: sla?.met ?? 0,
        slaBreached: (sla?.resolved ?? 0) - (sla?.met ?? 0),
        computedAt: now,
      },
    },
    { upsert: true },
  );
}

export async function clearAnalyticsCache(orgId: string) {
  const keys = await scanKeys(`analytics:${orgId}:*`);
  if (keys.length) await redis.del(...keys);
}

// Every 15 minutes, per org: yesterday and today (today keeps changing; yesterday
// catches tickets resolved just before midnight), plus any of the last 90 days
// without a row (first run after a deploy or a seed). Then the org's cache goes.
export async function precomputeAnalytics(now = new Date()) {
  let days = 0;
  await forEachOrg(async (orgId) => {
    const timezone = await timezoneOf(orgId);
    const all = lastDays(BACKFILL_DAYS, now, timezone);
    const have = new Set(await AnalyticsDaily.distinct('date', { date: { $in: all } }));
    const todo = all.filter((d, i) => i >= all.length - 2 || !have.has(d));
    for (const day of todo) await computeDay(day, timezone, now);
    days += todo.length;
    await clearAnalyticsCache(orgId);
  });
  return { days };
}

type Row = { date: string; created: number; byCategory: Map<string, number> | Record<string, number>; byPriority: Map<string, number> | Record<string, number>; byHour: number[]; resolved: number; slaMet: number };
const entries = (m: Row['byCategory']) => (m instanceof Map ? [...m] : Object.entries(m));
const round = (n: number | null | undefined) => (n == null ? null : Math.round(n));

// The screen's numbers for a range of whole local days, ending today.
async function computeSummary(orgId: string, range: AnalyticsRange, now: Date) {
  const timezone = await timezoneOf(orgId);
  const days = lastDays(ANALYTICS_RANGES[range], now, timezone);
  const trendDays = lastWeeksDays(TREND_WEEKS, now, timezone);
  const first = days[0]! < trendDays[0]! ? days[0]! : trendDays[0]!;
  const rows = await AnalyticsDaily.find({ date: { $gte: first } }).lean<Row[]>();
  const byDate = new Map(rows.map((r) => [r.date, r]));
  const inRange = days.flatMap((d) => byDate.get(d) ?? []);

  const sum = (pick: (r: Row) => [string, number][]) => {
    const totals = new Map<string, number>();
    for (const r of inRange) for (const [k, n] of pick(r)) totals.set(k, (totals.get(k) ?? 0) + n);
    return totals;
  };
  const categories = sum((r) => entries(r.byCategory));
  const priorities = sum((r) => entries(r.byPriority));
  const cells = sum((r) => r.byHour.map((n, hour) => [`${weekdayOf(r.date)}:${hour}`, n]));

  const weeks = new Map<string, { resolved: number; met: number }>();
  for (const d of trendDays) {
    const w = weeks.get(weekOf(d)) ?? { resolved: 0, met: 0 };
    const r = byDate.get(d);
    weeks.set(weekOf(d), { resolved: w.resolved + (r?.resolved ?? 0), met: w.met + (r?.slaMet ?? 0) });
  }

  // Medians can't be added up from days: computed live over the range (indexed, < 1 s on 100k).
  const live = { from: dayRange(days[0]!, timezone).from, to: now };
  const [agents, [overall]] = await Promise.all([
    Ticket.aggregate<{ assigneeId: string; resolved: number; medianResolutionMin: number | null }>(agentPerformance(live)).exec(),
    Ticket.aggregate<{ medianResolutionMin: number | null }>(resolutionMedian(live)).exec(),
  ]);
  const users = await User.find({ _id: { $in: agents.map((a) => a.assigneeId) } }).select('name').lean();
  const nameOf = (id: string) => users.find((u) => String(u._id) === String(id))?.name ?? null;

  return {
    range,
    from: days[0],
    to: days.at(-1),
    timezone,
    computedAt: now.toISOString(),
    totals: {
      created: inRange.reduce((n, r) => n + r.created, 0),
      resolved: inRange.reduce((n, r) => n + r.resolved, 0),
      medianResolutionMin: round(overall?.medianResolutionMin),
    },
    byDay: days.map((date) => ({ date, count: byDate.get(date)?.created ?? 0 })),
    byCategory: [...categories].map(([category, count]) => ({ category, count })).sort((a, b) => b.count - a.count),
    byPriority: PRIORITIES.map((priority) => ({ priority, count: priorities.get(priority) ?? 0 })),
    slaTrend: [...weeks].map(([weekStart, w]) => ({ weekStart, ...w, compliance: w.resolved ? w.met / w.resolved : null })),
    agents: agents.map((a) => ({
      userId: String(a.assigneeId),
      name: nameOf(a.assigneeId),
      resolved: a.resolved,
      medianResolutionMin: round(a.medianResolutionMin),
    })),
    heatmap: [...cells].filter(([, n]) => n).map(([cell, count]) => {
      const [day, hour] = cell.split(':').map(Number);
      return { day: day!, hour: hour!, count };
    }),
  };
}

// Cache key analytics:<orgId>:summary:<range>. A miss computes and stores for an hour.
// ponytail: a miss that finishes after the job cleared the cache stores slightly old
// numbers until the next job run (15 min); add a version counter if that matters.
export async function getAnalytics(range: AnalyticsRange, now = new Date()) {
  const orgId = getContext()!.orgId!;
  const key = cacheKey(orgId, range);
  const hit = await redis.get(key);
  if (hit) {
    logger.info({ key }, 'analytics cache hit');
    return { cached: true, body: JSON.parse(hit) as Awaited<ReturnType<typeof computeSummary>> };
  }
  logger.info({ key }, 'analytics cache miss');
  const body = await computeSummary(orgId, range, now);
  await redis.set(key, JSON.stringify(body), 'EX', CACHE_TTL_S);
  return { cached: false, body };
}
