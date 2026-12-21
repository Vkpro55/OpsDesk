import type { PipelineStage } from 'mongoose';
import { createdIn, type Range } from './range.js';

// Tickets created by weekday (1 = Monday … 7 = Sunday) and hour, in the org's
// timezone: without it a ticket at 10:00 in India lands in the 04:00 column.
// Only non-empty cells are returned.
export const heatmap = (range: Range, timezone: string): PipelineStage[] => [
  createdIn(range),
  {
    $group: {
      _id: { day: { $isoDayOfWeek: { date: '$createdAt', timezone } }, hour: { $hour: { date: '$createdAt', timezone } } },
      count: { $sum: 1 },
    },
  },
  { $sort: { '_id.day': 1, '_id.hour': 1 } },
  { $project: { _id: 0, day: '$_id.day', hour: '$_id.hour', count: 1 } },
];
