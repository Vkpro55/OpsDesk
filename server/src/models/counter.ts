import { Schema, model } from 'mongoose';
import { tenantPlugin } from './plugins/tenant.js';

export const COUNTER_KEYS = ['ticketNumber', 'roundRobin'] as const;

const counterSchema = new Schema({
  key: { type: String, enum: COUNTER_KEYS, required: true },
  value: { type: Number, default: 0 },
});

counterSchema.plugin(tenantPlugin);
counterSchema.index({ orgId: 1, key: 1 }, { unique: true });

export const Counter = model('Counter', counterSchema);
