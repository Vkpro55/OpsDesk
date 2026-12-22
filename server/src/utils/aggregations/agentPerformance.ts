import type { PipelineStage } from 'mongoose';
import { resolvedIn, type Range } from './range.js';

// Daily medians can't combine: median over the range.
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

export const resolutionMedian = (range: Range): PipelineStage[] => [
  resolvedIn(range),
  { $group: { _id: null, medianResolutionMin: { $median: { input: '$sla.resolution.usedMin', method: 'approximate' } } } },
];
