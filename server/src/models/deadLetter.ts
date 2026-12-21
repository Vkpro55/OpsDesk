import { Schema, model } from 'mongoose';

export const DEAD_LETTER_STATUSES = ['dead', 'requeued', 'discarded'] as const;

// A job that failed every attempt. Global, like Membership (ADR-017): no tenant
// plugin, because a job may have no org (a system sweep). Org-facing queries
// filter orgId from the auth context by hand.
const deadLetterSchema = new Schema(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', default: null },
    queue: { type: String, required: true },
    jobId: { type: String, required: true },
    // BullMQ ids restart if a queue's keys are lost, so (queue, jobId) alone can repeat.
    jobCreatedAt: { type: Date, required: true },
    name: { type: String, required: true },
    data: { type: Schema.Types.Mixed, default: {} },
    error: { type: String, required: true },
    attemptsMade: { type: Number, required: true },
    failedAt: { type: Date, required: true },
    status: { type: String, enum: DEAD_LETTER_STATUSES, default: 'dead' },
    requeuedJobId: { type: String, default: null },
    resolvedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// One record per failed job, even if the failure is reported twice.
deadLetterSchema.index({ queue: 1, jobId: 1, jobCreatedAt: 1 }, { unique: true });
deadLetterSchema.index({ orgId: 1, status: 1, failedAt: -1 });

export const DeadLetter = model('DeadLetter', deadLetterSchema);
