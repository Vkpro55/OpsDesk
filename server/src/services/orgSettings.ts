import { randomBytes } from 'node:crypto';
import { getContext } from '../middleware/requestContext.js';
import { Organization } from '../models/organization.js';
import { AppError } from '../utils/errors.js';

type OrgDoc = InstanceType<typeof Organization>;
type Settings = OrgDoc['settings'];

export interface SettingsPatch extends Partial<
  Pick<
    Settings,
    | 'timezone'
    | 'businessHours'
    | 'slaPolicies'
    | 'categories'
    | 'autoAssignMode'
    | 'webhookUrl'
  >
> {
  name?: string;
}

// Only the owner sees the webhook secret, as only the owner sets the webhook.
const toDto = (org: OrgDoc) => {
  const { webhookSecret, ...settings } = org.toObject().settings;
  return { name: org.name, ...settings, ...(getContext()!.role === 'owner' && { webhookSecret }) };
};

// Organization is the tenant itself (no tenant plugin): the id comes only from the auth context.
export async function getSettings() {
  const org = await Organization.findById(getContext()!.orgId);
  return toDto(org!);
}

export async function updateSettings({ name, ...settings }: SettingsPatch) {
  const { orgId, role } = getContext()!;
  // The webhook sends every ticket event, internal notes too, outside the app.
  if (
    role !== 'owner' &&
    (name !== undefined || settings.timezone !== undefined || settings.webhookUrl !== undefined)
  )
    throw new AppError(
      'FORBIDDEN',
      403,
      'Only the owner can change the organization name, timezone and webhook.',
    );

  const $set: Record<string, unknown> = {};
  if (name !== undefined) $set.name = name;
  for (const [key, value] of Object.entries(settings))
    $set[`settings.${key}`] = value;

  if (settings.webhookUrl) {
    const current = await Organization.findById(orgId).select('settings.webhookSecret');
    if (!current!.settings.webhookSecret)
      $set['settings.webhookSecret'] = randomBytes(32).toString('hex');
  }

  const org = await Organization.findByIdAndUpdate(
    orgId,
    { $set },
    { returnDocument: 'after', runValidators: true },
  );
  return toDto(org!);
}
