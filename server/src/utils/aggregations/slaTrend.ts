import type { PipelineStage } from 'mongoose';
import { resolvedIn, type Range } from './range.js';

// Weekly SLA compliance (weeks start Monday, org local time): resolution clocks that
// stopped in the week, met on time ÷ all of them. Same definition as the SLA screen.
export const slaTrend = (range: Range, timezone: string): PipelineStage[] => [
  resolvedIn(range),
  {
    $group: {
      _id: { $dateTrunc: { date: '$sla.resolution.metAt', unit: 'week', startOfWeek: 'monday', timezone } },
      resolved: { $sum: 1 },
      met: { $sum: { $cond: [{ $eq: ['$sla.resolution.state', 'met'] }, 1, 0] } },
    },
  },
  { $sort: { _id: 1 } },
  { $project: { _id: 0, weekStart: '$_id', resolved: 1, met: 1, compliance: { $divide: ['$met', '$resolved'] } } },
];
