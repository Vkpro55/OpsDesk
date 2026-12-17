import { Schema, model } from 'mongoose';
import { VISIBILITIES } from './message.js';
import { tenantPlugin } from './plugins/tenant.js';

const ticketEventSchema = new Schema(
  {
    ticketId: { type: Schema.Types.ObjectId, ref: 'Ticket', required: true },
    seq: { type: Number, required: true },
    type: { type: String, required: true },
    payload: { type: Schema.Types.Mixed, default: {} },
    visibility: { type: String, enum: VISIBILITIES, required: true },
    actorId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

ticketEventSchema.plugin(tenantPlugin);
ticketEventSchema.index({ ticketId: 1, seq: 1 }, { unique: true });
ticketEventSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: 7 * 24 * 60 * 60 },
);

export const TicketEvent = model('TicketEvent', ticketEventSchema);
