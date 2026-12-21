import { Schema, model } from 'mongoose';
import { tenantPlugin } from './plugins/tenant.js';

// A user's named ticket-list filter (8.2). `filters` holds the list's query
// parameters as strings, e.g. { status: 'open,in_progress', priority: 'urgent' }.
const savedViewSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    name: { type: String, required: true, trim: true },
    filters: { type: Map, of: String, default: {} },
  },
  { timestamps: true },
);

savedViewSchema.plugin(tenantPlugin);
savedViewSchema.index({ orgId: 1, userId: 1, name: 1 }, { unique: true });

export const SavedView = model('SavedView', savedViewSchema);
