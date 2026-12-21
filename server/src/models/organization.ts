import { Schema, model } from 'mongoose';

export const PLANS = ['free', 'pro', 'enterprise'] as const;
export const AUTO_ASSIGN_MODES = [
  'off',
  'round_robin',
  'least_loaded',
] as const;
export const PRIORITIES = ['urgent', 'high', 'medium', 'low'] as const;
export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

// One day's opening hours in the org's timezone; null = closed.
const dayHoursSchema = new Schema(
  {
    open: { type: String, required: true },
    close: { type: String, required: true },
  },
  { _id: false },
);

const nineToSix = { open: '09:00', close: '18:00' };

const businessHoursSchema = new Schema(
  Object.fromEntries(
    WEEKDAYS.map((day) => [day, { type: dayHoursSchema, default: null }]),
  ),
  { _id: false },
);

const slaPolicySchema = new Schema(
  {
    priority: { type: String, enum: PRIORITIES, required: true },
    firstResponseMins: { type: Number, required: true },
    resolutionMins: { type: Number, required: true },
  },
  { _id: false },
);

const settingsSchema = new Schema(
  {
    timezone: { type: String, default: 'UTC' },
    businessHours: {
      type: businessHoursSchema,
      default: () => ({
        mon: nineToSix,
        tue: nineToSix,
        wed: nineToSix,
        thu: nineToSix,
        fri: nineToSix,
        sat: null,
        sun: null,
      }),
    },
    // Minutes of business time (ADR-018). 1 business day = 540 with 09:00-18:00.
    slaPolicies: {
      type: [slaPolicySchema],
      default: [
        { priority: 'urgent', firstResponseMins: 60, resolutionMins: 240 },
        { priority: 'high', firstResponseMins: 120, resolutionMins: 540 },
        { priority: 'medium', firstResponseMins: 240, resolutionMins: 1620 },
        { priority: 'low', firstResponseMins: 540, resolutionMins: 2700 },
      ],
    },
    categories: {
      type: [String],
      default: ['general', 'billing', 'technical'],
    },
    autoAssignMode: { type: String, enum: AUTO_ASSIGN_MODES, default: 'off' },
    // Ticket events are POSTed here, signed with webhookSecret (generated on first set).
    webhookUrl: { type: String, default: null },
    webhookSecret: { type: String, default: null },
  },
  { _id: false },
);

const organizationSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    slug: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    settings: { type: settingsSchema, default: () => ({}) },
    plan: { type: String, enum: PLANS, default: 'free' },
  },
  {
    timestamps: true,
    methods: {
      toPublic() {
        return { id: this.id as string, name: this.name, slug: this.slug };
      },
    },
  },
);

export const Organization = model('Organization', organizationSchema);
