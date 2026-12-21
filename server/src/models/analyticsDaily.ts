import { Schema, model } from 'mongoose';
import { tenantPlugin } from './plugins/tenant.js';

// One org's numbers for one local day (9.2), written by the analytics-precompute
// job. Finished days don't change, so the page adds these up instead of counting
// tickets on every view. Created counts are by createdAt; resolved and SLA counts
// by the day the resolution clock stopped.
const analyticsDailySchema = new Schema({
  date: { type: String, required: true }, // 'YYYY-MM-DD' in the org's timezone
  created: { type: Number, default: 0 },
  byCategory: { type: Map, of: Number, default: {} },
  byPriority: { type: Map, of: Number, default: {} },
  byHour: { type: [Number], default: () => Array(24).fill(0) }, // local hour 0–23
  resolved: { type: Number, default: 0 },
  slaMet: { type: Number, default: 0 },
  slaBreached: { type: Number, default: 0 },
  computedAt: { type: Date, required: true },
});

analyticsDailySchema.plugin(tenantPlugin);
analyticsDailySchema.index({ orgId: 1, date: 1 }, { unique: true });

export const AnalyticsDaily = model('AnalyticsDaily', analyticsDailySchema);
