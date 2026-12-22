import type { PipelineStage } from 'mongoose';
import { createdIn, type Range } from './range.js';

// In the org's timezone, or hours shift.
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
