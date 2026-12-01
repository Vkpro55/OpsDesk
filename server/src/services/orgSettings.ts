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
  >
> {
  name?: string;
}

const toDto = (org: OrgDoc) => ({ name: org.name, ...org.toObject().settings });

// Organization is the tenant itself (no tenant plugin): the id comes only from the auth context.
export async function getSettings() {
  const org = await Organization.findById(getContext()!.orgId);
  return toDto(org!);
}

export async function updateSettings({ name, ...settings }: SettingsPatch) {
  const { orgId, role } = getContext()!;
  if (role !== 'owner' && (name !== undefined || settings.timezone !== undefined))
    throw new AppError(
      'FORBIDDEN',
      403,
      'Only the owner can change the organization name and timezone.',
    );

  const $set: Record<string, unknown> = {};
  if (name !== undefined) $set.name = name;
  for (const [key, value] of Object.entries(settings))
    $set[`settings.${key}`] = value;

  const org = await Organization.findByIdAndUpdate(
    orgId,
    { $set },
    { new: true, runValidators: true },
  );
  return toDto(org!);
}
