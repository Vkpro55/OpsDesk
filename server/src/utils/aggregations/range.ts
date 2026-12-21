// A report's time window: from inclusive, to exclusive (UTC instants).
export interface Range {
  from: Date;
  to: Date;
}

export const createdIn = ({ from, to }: Range) => ({ $match: { createdAt: { $gte: from, $lt: to } } });
export const resolvedIn = ({ from, to }: Range) => ({ $match: { 'sla.resolution.metAt': { $gte: from, $lt: to } } });
