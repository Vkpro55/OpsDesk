import type { PipelineStage } from 'mongoose';
import { createdIn, type Range } from './range.js';

// Tickets created per day (the org's local days), by category and by priority.
// Run with Ticket.aggregate: the tenant plugin puts $match { orgId } first, then
// this createdAt range uses the { orgId, createdAt } index.
export const volume = (range: Range, timezone: string): PipelineStage[] => [
  createdIn(range),
  {
    $facet: {
      byDay: [
        { $group: { _id: { $dateToString: { date: '$createdAt', format: '%Y-%m-%d', timezone } }, count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
        { $project: { _id: 0, date: '$_id', count: 1 } },
      ],
      byCategory: [
        { $group: { _id: '$category', count: { $sum: 1 } } },
        { $sort: { count: -1, _id: 1 } },
        { $project: { _id: 0, category: '$_id', count: 1 } },
      ],
      byPriority: [
        { $group: { _id: '$priority', count: { $sum: 1 } } },
        { $project: { _id: 0, priority: '$_id', count: 1 } },
      ],
    },
  },
];
