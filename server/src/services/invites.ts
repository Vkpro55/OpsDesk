import { randomBytes } from 'node:crypto';
import { config } from '../config/config.js';
import { getContext } from '../middleware/requestContext.js';
import { Invite } from '../models/invite.js';
import { ROLES, type Role } from '../models/membership.js';
import { Organization } from '../models/organization.js';
import { User } from '../models/user.js';
import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { isDuplicateKey } from './auth.js';
import { sha256 } from './tokens.js';

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export async function createInvite(email: string, role: Role) {
  const { userId, role: myRole } = getContext()!;
  if (ROLES.indexOf(role) <= ROLES.indexOf(myRole!))
    throw new AppError('FORBIDDEN', 403, `A ${myRole} can't invite a ${role}.`);

  const token = randomBytes(32).toString('base64url');
  const invite = await Invite.create({
    email,
    role,
    tokenHash: sha256(token),
    invitedBy: userId,
    expiresAt: new Date(Date.now() + INVITE_TTL_MS),
  }).catch((err) => {
    if (isDuplicateKey(err, 'email'))
      throw new AppError(
        'INVITE_EXISTS',
        409,
        'This email already has a pending invite.',
      );
    throw err;
  });

  // ponytail: link logged in place of an email; becomes emailQueue.add in M6.
  logger.info(
    { inviteId: invite.id, link: `${config.clientUrl}/invite/${token}` },
    'invite created',
  );
  return {
    id: invite.id as string,
    email: invite.email,
    role: invite.role,
    expiresAt: invite.expiresAt,
  };
}

export async function findInvite(token: string) {
  // skipTenant: public route, no org context yet. tokenHash is globally unique.
  // expiresAt check: the TTL monitor only deletes about once a minute.
  const invite = await Invite.findOne({
    tokenHash: sha256(token),
    expiresAt: { $gt: new Date() },
  }).setOptions({ skipTenant: true });
  if (!invite)
    throw new AppError(
      'INVITE_NOT_FOUND',
      404,
      'This invite has expired or was already used.',
    );
  return invite;
}

export async function previewInvite(token: string) {
  const invite = await findInvite(token);
  const [org, inviter] = await Promise.all([
    Organization.findById(invite.get('orgId')),
    User.findById(invite.invitedBy),
  ]);
  return {
    email: invite.email,
    role: invite.role,
    expiresAt: invite.expiresAt,
    org: { name: org!.name },
    invitedBy: { name: inviter?.name ?? 'Someone' },
  };
}
