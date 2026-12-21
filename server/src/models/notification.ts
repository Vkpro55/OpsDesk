import { Schema, model } from 'mongoose';
import { tenantPlugin } from './plugins/tenant.js';

export const NOTIFICATION_TYPES = [
  'assigned',
  'mentioned',
  'sla_warning',
  'sla_breached',
  'reply',
] as const;

const notificationSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    type: { type: String, enum: NOTIFICATION_TYPES, required: true },
    data: {
      ticketId: { type: Schema.Types.ObjectId, ref: 'Ticket', required: true },
      ticketNumber: { type: Number, required: true },
      subject: { type: String, required: true },
      actorName: { type: String, default: null },
    },
    readAt: { type: Date, default: null },
    // Set by the email processor, so a retried job doesn't email twice.
    emailedAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

notificationSchema.plugin(tenantPlugin);
// Serves the unread count (one count query) and the panel list.
// ponytail: the list's createdAt sort runs in memory over one user's 30 days;
// add { orgId, userId, createdAt: -1 } if that ever gets large.
notificationSchema.index({ orgId: 1, userId: 1, readAt: 1, createdAt: -1 });
notificationSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: 30 * 24 * 60 * 60 },
);

export const Notification = model('Notification', notificationSchema);
