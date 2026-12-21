import { Schema, model } from 'mongoose';
import { attachmentSchema } from './message.js';
import { PRIORITIES } from './organization.js';
import { tenantPlugin } from './plugins/tenant.js';

export const TICKET_STATUSES = [
  'open',
  'in_progress',
  'waiting_on_customer',
  'resolved',
  'closed',
] as const;
export const SLA_STATES = [
  'on_track',
  'at_risk',
  'breached',
  'met',
  'paused',
] as const;

const slaClock = () => ({
  targetMin: Number,
  warnAt: Date,
  dueAt: Date,
  metAt: Date,
  usedMin: Number,
  state: { type: String, enum: SLA_STATES, default: 'on_track' },
});

const slaSchema = new Schema(
  {
    firstResponse: new Schema(slaClock(), { _id: false }),
    resolution: new Schema(
      { ...slaClock(), remainingMin: Number },
      { _id: false },
    ),
  },
  { _id: false },
);

const ticketSchema = new Schema(
  {
    number: { type: Number, required: true },
    subject: { type: String, required: true, trim: true },
    description: { type: String, required: true },
    status: { type: String, enum: TICKET_STATUSES, default: 'open' },
    priority: { type: String, enum: PRIORITIES, default: 'medium' },
    category: { type: String, required: true },
    tags: { type: [String], default: [] },
    requesterId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    assigneeId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    sla: slaSchema,
    seq: { type: Number, default: 0 },
    mergedInto: { type: Schema.Types.ObjectId, ref: 'Ticket', default: null },
    links: [{ type: Schema.Types.ObjectId, ref: 'Ticket' }],
    lastActivityAt: { type: Date, default: Date.now },
    // Files sent with the description (replies keep theirs on the message).
    attachments: [attachmentSchema],
  },
  { timestamps: true },
);

ticketSchema.plugin(tenantPlugin);
ticketSchema.index({ orgId: 1, status: 1, priority: 1, updatedAt: -1 });
ticketSchema.index({ orgId: 1, assigneeId: 1, status: 1, updatedAt: -1 });
ticketSchema.index({ orgId: 1, requesterId: 1, updatedAt: -1, _id: -1 });
ticketSchema.index({ orgId: 1, updatedAt: -1, _id: -1 });
ticketSchema.index({ orgId: 1, number: 1 }, { unique: true });
// List filters (8.1): equality, then the list's sort.
ticketSchema.index({ orgId: 1, category: 1, updatedAt: -1 });
ticketSchema.index({ orgId: 1, tags: 1, updatedAt: -1 });
// Analytics (9.1): tickets created in a date range.
ticketSchema.index({ orgId: 1, createdAt: 1 });
ticketSchema.index({ orgId: 1, subject: 'text', description: 'text' });
// Scheduled autoclose: stale tickets of one status, oldest activity first.
ticketSchema.index({ orgId: 1, status: 1, lastActivityAt: 1 });

// SLA dashboard (per org), and the breach job, which scans every org at once.
ticketSchema.index({ orgId: 1, 'sla.resolution.state': 1, 'sla.resolution.dueAt': 1 });
ticketSchema.index({ orgId: 1, 'sla.firstResponse.state': 1, 'sla.firstResponse.dueAt': 1 });
// Dashboard periods: clocks stopped in a date range.
ticketSchema.index({ orgId: 1, 'sla.resolution.metAt': 1 });
ticketSchema.index({ orgId: 1, 'sla.firstResponse.metAt': 1 });
ticketSchema.index({ 'sla.resolution.state': 1, 'sla.resolution.warnAt': 1 });
ticketSchema.index({ 'sla.firstResponse.state': 1, 'sla.firstResponse.warnAt': 1 });
// The breach job's scan, across orgs (8.4: without these it read every at-risk ticket).
ticketSchema.index({ 'sla.resolution.state': 1, 'sla.resolution.dueAt': 1 });
ticketSchema.index({ 'sla.firstResponse.state': 1, 'sla.firstResponse.dueAt': 1 });

export const Ticket = model('Ticket', ticketSchema);
