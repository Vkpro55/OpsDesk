import type { PipelineStage } from 'mongoose';
import { resolvedIn, type Range } from './range.js';

// Per assignee: tickets resolved in the range and their median resolution time in
// business minutes (sla.resolution.usedMin: set when the clock stops, waiting on
// the customer not counted). A median over the range itself: daily medians can't
// be combined. Tickets from before usedMin existed are counted but not in the median.
export const agentPerformance = (range: Range): PipelineStage[] => [
  resolvedIn(range),
  { $match: { assigneeId: { $ne: null } } },
  {
    $group: {
      _id: '$assigneeId',
      resolved: { $sum: 1 },
      medianResolutionMin: { $median: { input: '$sla.resolution.usedMin', method: 'approximate' } },
    },
  },
  { $sort: { resolved: -1, _id: 1 } },
  { $project: { _id: 0, assigneeId: '$_id', resolved: 1, medianResolutionMin: 1 } },
];

// The median over every resolved ticket in the range (the screen's stat card).
export const resolutionMedian = (range: Range): PipelineStage[] => [
  resolvedIn(range),
  { $group: { _id: null, medianResolutionMin: { $median: { input: '$sla.resolution.usedMin', method: 'approximate' } } } },
];
