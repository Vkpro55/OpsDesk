// from inclusive, to exclusive (UTC).
export interface Range {
  from: Date;
  to: Date;
}

export const createdIn = ({ from, to }: Range) => ({ $match: { createdAt: { $gte: from, $lt: to } } });
export const resolvedIn = ({ from, to }: Range) => ({ $match: { 'sla.resolution.metAt': { $gte: from, $lt: to } } });
