import { Schema, model } from 'mongoose';
import { tenantPlugin } from './plugins/tenant.js';

// Resolved/SLA counts use the day the clock stopped.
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
