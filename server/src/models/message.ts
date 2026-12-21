import { Schema, model } from 'mongoose';
import { tenantPlugin } from './plugins/tenant.js';

export const VISIBILITIES = ['public', 'internal'] as const;
export const ATTACHMENT_STATUSES = ['processing', 'ready', 'rejected'] as const;

// contentType is the type the file's extension claims; the attachment-processing
// job checks the bytes match before it becomes ready.
export const attachmentSchema = new Schema({
  name: { type: String, required: true },
  contentType: { type: String, required: true },
  size: { type: Number, required: true },
  storageKey: { type: String, required: true },
  status: { type: String, enum: ATTACHMENT_STATUSES, default: 'processing' },
});

const messageSchema = new Schema(
  {
    ticketId: { type: Schema.Types.ObjectId, ref: 'Ticket', required: true },
    authorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    body: { type: String, required: true },
    visibility: { type: String, enum: VISIBILITIES, required: true },
    mentions: [{ type: Schema.Types.ObjectId, ref: 'User' }],
    attachments: [attachmentSchema],
  },
  { timestamps: true },
);

messageSchema.plugin(tenantPlugin);
messageSchema.index({ orgId: 1, ticketId: 1, createdAt: 1 });
// Ticket search (8.1). One text index per collection; orgId first keeps each org's search in its own part.
messageSchema.index({ orgId: 1, body: 'text' });

export const Message = model('Message', messageSchema);
