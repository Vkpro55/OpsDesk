import { randomBytes } from 'node:crypto';
import { config } from '../config/config.js';
import { enqueue } from '../jobs/queues.js';
import { getContext, runAs } from '../middleware/requestContext.js';
import { Invite } from '../models/invite.js';
import { Membership, outranks, type Role } from '../models/membership.js';
import { Organization } from '../models/organization.js';
import { User } from '../models/user.js';
import { withTransaction } from '../utils/db.js';
import { AppError } from '../utils/errors.js';
import { hashPassword, verifyPassword } from '../utils/password.js';
import { isDuplicateKey, verifyGoogleToken } from './auth.js';
import { sendEmail } from './email.js';
import { sha256 } from './tokens.js';

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const inviteNotFound = () =>
  new AppError(
    'INVITE_NOT_FOUND',
    404,
    'This invite has expired or was already used.',
  );

const fieldError = (field: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, message, [{ path: [field], message }]);

type InviteDoc = InstanceType<typeof Invite>;

const assertCanGrant = (role: Role) => {
  const myRole = getContext()!.role!;
  if (!outranks(myRole, role))
    throw new AppError('FORBIDDEN', 403, `A ${myRole} can't invite a ${role}.`);
};

// A new expiry and an unusable placeholder hash on every send, so a resend kills
// the old link at once. The worker makes the real link when it emails it
// (emailInvite): the token never sits in Redis or the database.
async function sendInvite(invite: InviteDoc) {
  // Only this org's membership: never hint that the email has an account elsewhere.
  // Removed members may be re-invited (accept reactivates them).
  const user = await User.findOne({ email: invite.email }, '_id');
  if (
    user &&
    (await Membership.exists({
      orgId: getContext()!.orgId,
      userId: user._id,
      status: { $ne: 'removed' },
    }))
  )
    throw new AppError(
      'ALREADY_MEMBER',
      409,
      'This person is already a member of this organization.',
    );

  invite.tokenHash = sha256(randomBytes(32).toString('base64url'));
  invite.expiresAt = new Date(Date.now() + INVITE_TTL_MS);
  await invite.save().catch((err) => {
    if (isDuplicateKey(err, 'email'))
      throw new AppError(
        'INVITE_EXISTS',
        409,
        'This email already has a pending invite.',
      );
    throw err;
  });

  await enqueue('email-notifications', 'invite', { inviteId: invite.id as string });
  return toInviteDto(invite);
}

export const toInviteDto = (invite: InviteDoc) => ({
  id: invite.id as string,
  email: invite.email,
  role: invite.role,
  expiresAt: invite.expiresAt,
  createdAt: invite.createdAt,
});

export async function createInvite(email: string, role: Role) {
  assertCanGrant(role);
  return sendInvite(
    new Invite({ email, role, invitedBy: getContext()!.userId }),
  );
}

export async function resendInvite(id: string) {
  const invite = await Invite.findById(id);
  if (!invite) throw inviteNotFound();
  assertCanGrant(invite.role);
  return sendInvite(invite);
}

// Email processor. Runs in the invite's org context. Each send makes a new token,
// so if a retry sends a second email, only the newest link works.
export async function emailInvite(inviteId: string) {
  const invite = await Invite.findById(inviteId);
  if (!invite || invite.expiresAt <= new Date()) return 'skipped: invite gone';
  const token = randomBytes(32).toString('base64url');
  invite.tokenHash = sha256(token);
  await invite.save();
  const [org, inviter] = await Promise.all([
    Organization.findById(invite.get('orgId')).select('name'),
    User.findById(invite.invitedBy).select('name'),
  ]);
  await sendEmail({
    to: invite.email,
    template: 'invite',
    data: {
      orgName: org!.name,
      inviterName: inviter?.name ?? 'Someone',
      role: invite.role,
      link: `${config.clientUrl}/invite/${token}`,
      expiresAt: invite.expiresAt,
    },
  });
  return 'sent';
}

export async function findInvite(token: string) {
  // skipTenant: public route, no org context yet. tokenHash is globally unique.
  // expiresAt check: the TTL monitor only deletes about once a minute.
  const invite = await Invite.findOne({
    tokenHash: sha256(token),
    expiresAt: { $gt: new Date() },
  }).setOptions({ skipTenant: true });
  if (!invite) throw inviteNotFound();
  return invite;
}

export async function previewInvite(token: string) {
  const invite = await findInvite(token);
  const [org, inviter, hasAccount] = await Promise.all([
    Organization.findById(invite.get('orgId')),
    User.findById(invite.invitedBy),
    User.exists({ email: invite.email }),
  ]);
  return {
    email: invite.email,
    role: invite.role,
    expiresAt: invite.expiresAt,
    hasAccount: !!hasAccount,
    org: { name: org!.name },
    invitedBy: { name: inviter?.name ?? 'Someone' },
  };
}

export interface AcceptInput {
  name?: string;
  password?: string;
  idToken?: string;
}

export async function acceptInvite(
  token: string,
  { name, password, idToken }: AcceptInput,
) {
  const invite = await findInvite(token);
  const orgId = String(invite.get('orgId'));
  const google = idToken ? await verifyGoogleToken(idToken) : undefined;
  if (google && google.email !== invite.email)
    throw new AppError(
      'INVITE_EMAIL_MISMATCH',
      403,
      `This invite is for ${invite.email}. Use the Google account with that email.`,
    );

  // An existing account must prove it's theirs: never set a password from an invite link.
  const existing = await User.findOne({ email: invite.email }).select(
    '+passwordHash',
  );
  let newUser: { name: string; passwordHash?: string; googleId?: string } = {
    name: '',
  };
  if (google) {
    newUser = { name: google.name, googleId: google.googleId };
  } else if (existing) {
    const ok =
      !!password &&
      !!existing.passwordHash &&
      (await verifyPassword(password, existing.passwordHash));
    if (!ok)
      throw new AppError(
        'INVALID_CREDENTIALS',
        401,
        "That password doesn't match your account.",
      );
  } else {
    if (!name) throw fieldError('name', 'Enter your name.');
    if (!password || password.length < 8)
      throw fieldError('password', 'Use at least 8 characters.');
    newUser = { name, passwordHash: await hashPassword(password) };
  }

  const user = await runAs({ orgId }, () =>
    withTransaction(async () => {
      const user =
        existing ?? (await User.create({ email: invite.email, ...newUser }));
      if (google && !user.googleId) {
        user.googleId = google.googleId;
        await user.save();
      }
      const rejoined = await Membership.findOneAndUpdate(
        { orgId, userId: user._id, status: 'removed' },
        { $set: { role: invite.role, status: 'active' } },
      );
      if (!rejoined)
        await Membership.create({
          orgId,
          userId: user._id,
          role: invite.role,
        });
      const { deletedCount } = await Invite.deleteOne({ _id: invite._id });
      if (!deletedCount) throw inviteNotFound();
      return user;
    }),
  ).catch((err) => {
    // Racing accepts: the loser hits the email index (new user) or the membership index.
    if (isDuplicateKey(err, 'email') || isDuplicateKey(err, 'userId'))
      throw new AppError(
        'ALREADY_MEMBER',
        409,
        "You're already a member of this organization.",
      );
    throw err;
  });

  const org = await Organization.findById(orgId);
  return { user: user.toPublic(), org: org!.toPublic() };
}
