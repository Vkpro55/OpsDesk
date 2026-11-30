import { Schema, model } from 'mongoose';
import { ROLES } from './membership.js';
import { tenantPlugin } from './plugins/tenant.js';

const inviteSchema = new Schema(
  {
    email: { type: String, required: true, lowercase: true, trim: true },
    role: { type: String, enum: ROLES, required: true },
    tokenHash: { type: String, required: true, unique: true },
    invitedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    expiresAt: { type: Date, required: true, expires: 0 },
  },
  { timestamps: true },
);

inviteSchema.plugin(tenantPlugin);
inviteSchema.index({ orgId: 1, email: 1 }, { unique: true });

export const Invite = model('Invite', inviteSchema);
