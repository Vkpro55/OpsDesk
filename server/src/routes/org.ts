import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config/config.js';
import { auth, rbac, tenancy } from '../middleware/auth.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { validate } from '../middleware/validate.js';
import {
  AUTO_ASSIGN_MODES,
  PRIORITIES,
  WEEKDAYS,
} from '../models/organization.js';
import {
  getSettings,
  updateSettings,
  type SettingsPatch,
} from '../services/orgSettings.js';
import { orgName } from './auth.js';

const hhmm = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use 24-hour HH:MM.');

// Zero-padded HH:MM compares correctly as a string.
const dayHours = z
  .object({ open: hhmm, close: hhmm })
  .refine((h) => h.close > h.open, {
    path: ['close'],
    message: 'Closing time must be after opening time.',
  })
  .nullable();

const businessHours = z.object(
  Object.fromEntries(WEEKDAYS.map((day) => [day, dayHours])) as Record<
    (typeof WEEKDAYS)[number],
    typeof dayHours
  >,
);

const isTimeZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

// IANA Area/Location names only. Offsets ("+05:30") and abbreviations ("IST") are
// refused: they drift with daylight saving. Not Intl.supportedValuesOf: it lists
// canonical names only and would reject Asia/Kolkata (canonical: Asia/Calcutta).
const timezone = z
  .string()
  .refine(
    (tz) => tz === 'UTC' || (tz.includes('/') && isTimeZone(tz)),
    'Pick a timezone from the list.',
  );

const minutes = z
  .number()
  .int()
  .positive('Must be more than zero.')
  .max(366 * 24 * 60);

const slaPolicies = z
  .array(
    z
      .object({
        priority: z.enum(PRIORITIES),
        firstResponseMins: minutes,
        resolutionMins: minutes,
      })
      .refine((p) => p.resolutionMins >= p.firstResponseMins, {
        path: ['resolutionMins'],
        message: 'Resolution must be at least the first-response target.',
      }),
  )
  .refine(
    (list) =>
      list.length === PRIORITIES.length &&
      PRIORITIES.every((p) => list.some((x) => x.priority === p)),
    'Set a target for every priority, once each.',
  );

const categories = z
  .array(z.string().trim().min(1).max(40))
  .max(50)
  .refine(
    (list) => new Set(list.map((c) => c.toLowerCase())).size === list.length,
    'Categories must be unique.',
  );

const settingsPatch = z
  .object({
    name: orgName,
    timezone,
    businessHours,
    slaPolicies,
    categories,
    autoAssignMode: z.enum(AUTO_ASSIGN_MODES),
    // https only in production; http allowed elsewhere for local receivers.
    webhookUrl: z
      .url({ protocol: config.nodeEnv === 'production' ? /^https$/ : /^https?$/ })
      .max(2000)
      .nullable(),
  })
  .partial()
  .strict();

const orgRouter = Router();
orgRouter.use(auth, tenancy, rbac('manager'), rateLimit());

orgRouter.get('/settings', async (_req, res) => {
  res.json(await getSettings());
});

orgRouter.patch(
  '/settings',
  validate({ body: settingsPatch }),
  async (req, res) => {
    res.json(await updateSettings(req.body as SettingsPatch));
  },
);

export { orgRouter };
