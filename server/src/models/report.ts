import { Schema, model } from 'mongoose';
import { TICKET_STATUSES } from './ticket.js';
import { tenantPlugin } from './plugins/tenant.js';

export const REPORT_STATUSES = ['pending', 'ready'] as const;

// A ticket CSV export. The job gets only this id; the filters are the ticket
// list's, with "me" meaning requestedBy.
const reportSchema = new Schema(
  {
    requestedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    filters: {
      status: [{ type: String, enum: TICKET_STATUSES }],
      assignee: { type: String, enum: ['me', 'none'], default: null },
      requester: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    },
    status: { type: String, enum: REPORT_STATUSES, default: 'pending' },
    rowCount: { type: Number, default: null },
    // Set after the "ready" notification is saved, so a retried job doesn't send a second one.
    notifiedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

reportSchema.plugin(tenantPlugin);
// Downloads work for 7 days. The CSV file is removed by the daily
// report-file-cleanup job (services/scheduled.ts).
reportSchema.index({ createdAt: 1 }, { expireAfterSeconds: 7 * 24 * 60 * 60 });

export const Report = model('Report', reportSchema);
