import mongoose, { Types, type PipelineStage } from 'mongoose';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { config } from '../config/config.js';
import { closeQueues } from '../jobs/queues.js';
import { runAs } from '../middleware/requestContext.js';
import { Ticket } from '../models/ticket.js';
import type { TicketStatus } from '../services/ticketStateMachine.js';
import { agentPerformance } from '../utils/aggregations/agentPerformance.js';
import { heatmap } from '../utils/aggregations/heatmap.js';
import { slaTrend } from '../utils/aggregations/slaTrend.js';
import { volume } from '../utils/aggregations/volume.js';
import redis from '../utils/redis.js';

// Hand-made data for Acme (Asia/Kolkata, UTC+5:30); one Globex ticket in every window.
const acme = String(new Types.ObjectId());
const globex = String(new Types.ObjectId());
const agentA = new Types.ObjectId();
const agentB = new Types.ObjectId();
const IST = 'Asia/Kolkata';
const at = (iso: string) => new Date(iso);
const run = <T>(orgId: string, pipeline: PipelineStage[]) => runAs({ orgId }, () => Ticket.aggregate<T>(pipeline).exec());

let number = 0;
type Seed = {
  createdAt: string;
  category?: string;
  priority?: string;
  status?: TicketStatus;
  assigneeId?: Types.ObjectId | null;
  metAt?: string;
  usedMin?: number;
  state?: 'met' | 'breached';
};
const ticket = (t: Seed) => ({
  number: ++number,
  subject: 's',
  description: 'd',
  category: t.category ?? 'general',
  priority: t.priority ?? 'medium',
  status: t.status ?? (t.metAt ? 'resolved' : 'open'),
  requesterId: new Types.ObjectId(),
  assigneeId: t.assigneeId ?? null,
  createdAt: at(t.createdAt),
  updatedAt: at(t.createdAt),
  ...(t.metAt && {
    sla: {
      resolution: { targetMin: 60, warnAt: at(t.metAt), dueAt: at(t.metAt), metAt: at(t.metAt), usedMin: t.usedMin, state: t.state ?? 'met', remainingMin: 0 },
    },
  }),
});

beforeAll(async () => {
  await mongoose.connect(config.mongoUrl, { dbName: 'opsdesk_test_aggregations' });
  await mongoose.connection.dropDatabase();
  await Ticket.init();
  const created = '2026-11-10T06:00:00Z'; // before the volume window
  await runAs({ orgId: acme }, () =>
    Ticket.insertMany([
      // Created in the window: Mon 10:00 IST, Wed 01:30 IST (still Tue in UTC), Wed 10:30 IST; one too early.
      ticket({ createdAt: '2026-11-30T04:30:00Z', category: 'billing', priority: 'urgent' }),
      ticket({ createdAt: '2026-12-01T20:00:00Z', category: 'billing', priority: 'high' }),
      ticket({ createdAt: '2026-12-02T05:00:00Z', category: 'technical', priority: 'urgent' }),
      ticket({ createdAt: '2026-10-01T05:00:00Z', category: 'billing' }),
      // Resolved. Week of Mon 30 Nov (IST): 1 met of 3. Week of Mon 7 Dec: 3 of 3.
      ticket({ createdAt: created, assigneeId: agentA, metAt: '2026-12-01T06:00:00Z', usedMin: 10 }),
      ticket({ createdAt: created, assigneeId: agentA, metAt: '2026-12-02T06:00:00Z', usedMin: 30, state: 'breached' }),
      ticket({ createdAt: created, assigneeId: agentA, metAt: '2026-12-08T06:00:00Z', usedMin: 50, status: 'closed' }),
      ticket({ createdAt: created, assigneeId: agentB, metAt: '2026-12-09T06:00:00Z', usedMin: 100 }),
      ticket({ createdAt: created, metAt: '2026-12-09T07:00:00Z', usedMin: 5 }),
      // Sun 29 Nov 20:00 UTC is Mon 30 Nov 01:30 IST: the 30 Nov week, not the 23 Nov one.
      ticket({ createdAt: created, metAt: '2026-11-29T20:00:00Z', usedMin: 70, state: 'breached' }),
      ticket({ createdAt: created, assigneeId: agentB, metAt: '2026-10-01T06:00:00Z', usedMin: 1 }),
    ]),
  );
  await runAs({ orgId: globex }, () =>
    Ticket.insertMany([
      ticket({ createdAt: '2026-11-30T04:30:00Z', category: 'billing', priority: 'urgent' }),
      ticket({ createdAt: created, assigneeId: agentA, metAt: '2026-12-01T06:00:00Z', usedMin: 999, state: 'breached' }),
    ]),
  );
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await closeQueues();
  redis.disconnect();
});

const window = { from: at('2026-11-15T00:00:00Z'), to: at('2026-12-15T00:00:00Z') };

it('volume: per local day, category and priority', async () => {
  const [v] = await run<Record<string, unknown>>(acme, volume(window, IST));
  expect(v).toEqual({
    byDay: [
      { date: '2026-11-30', count: 1 },
      { date: '2026-12-02', count: 2 },
    ],
    byCategory: [
      { category: 'billing', count: 2 },
      { category: 'technical', count: 1 },
    ],
    byPriority: expect.arrayContaining([
      { priority: 'urgent', count: 2 },
      { priority: 'high', count: 1 },
    ]),
  });
  expect((v!.byPriority as unknown[]).length).toBe(2);
});

it('heatmap: local weekday and hour', async () => {
  expect(await run(acme, heatmap(window, IST))).toEqual([
    { day: 1, hour: 10, count: 1 },
    { day: 3, hour: 1, count: 1 },
    { day: 3, hour: 10, count: 1 },
  ]);
});

it('agent performance: resolved count and median business minutes, assigned only', async () => {
  expect(await run(acme, agentPerformance(window))).toEqual([
    { assigneeId: agentA, resolved: 3, medianResolutionMin: 30 },
    { assigneeId: agentB, resolved: 1, medianResolutionMin: 100 },
  ]);
});

it('SLA trend: weekly compliance, weeks starting Monday in the org timezone', async () => {
  const weeks = { from: at('2026-11-22T18:30:00Z'), to: at('2026-12-13T18:30:00Z') }; // Mon 23 Nov – Mon 14 Dec IST
  expect(await run(acme, slaTrend(weeks, IST))).toEqual([
    { weekStart: at('2026-11-29T18:30:00Z'), resolved: 3, met: 1, compliance: 1 / 3 },
    { weekStart: at('2026-12-06T18:30:00Z'), resolved: 3, met: 3, compliance: 1 },
  ]);
});

it("another org's tickets never count", async () => {
  const [v] = await run<{ byDay: unknown[] }>(globex, volume(window, IST));
  expect(v!.byDay).toEqual([{ date: '2026-11-30', count: 1 }]);
  expect(await run(globex, agentPerformance(window))).toEqual([{ assigneeId: agentA, resolved: 1, medianResolutionMin: 999 }]);
});

it('starts on an index, not a collection scan', async () => {
  await runAs({ orgId: acme }, async () => {
    for (const pipeline of [volume(window, IST), heatmap(window, IST), agentPerformance(window), slaTrend(window, IST)]) {
      const plan = JSON.stringify(await Ticket.aggregate(pipeline).explain());
      expect(plan).not.toContain('COLLSCAN');
      expect(plan).toContain('IXSCAN');
    }
  });
});
