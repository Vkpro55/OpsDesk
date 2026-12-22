import type { Types } from 'mongoose';
import { getContext } from '../middleware/requestContext.js';
import { Invite } from '../models/invite.js';
import { Membership, outranks, type Role } from '../models/membership.js';
import { disconnectUser } from '../sockets/index.js';
import { withTransaction } from '../utils/db.js';
import { AppError } from '../utils/errors.js';
import { toInviteDto } from './invites.js';
import { unassignOpenTickets } from './tickets.js';

// No tenant plugin: filter orgId by hand.
const ctx = () => {
  const { orgId, role } = getContext()!;
  return { orgId: orgId!, myRole: role! };
};

export async function listMembers() {
  const { orgId } = ctx();
  const [members, invites] = await Promise.all([
    Membership.find({ orgId, status: { $ne: 'removed' } })
      .sort({ createdAt: 1 })
      .populate<{
        userId: { _id: Types.ObjectId; name: string; email: string };
      }>('userId', 'name email'),
    Invite.find().sort({ createdAt: -1 }),
  ]);
  return {
    members: members.map((m) => ({
      id: m.id as string,
      userId: String(m.userId._id),
      name: m.userId.name,
      email: m.userId.email,
      role: m.role,
      status: m.status,
      openTicketCount: m.openTicketCount,
    })),
    invites: invites.map(toInviteDto),
  };
}

async function findManageable(id: string) {
  const { orgId, myRole } = ctx();
  const member = await Membership.findOne({
    _id: id,
    orgId,
    status: { $ne: 'removed' },
  });
  if (!member) throw new AppError('MEMBER_NOT_FOUND', 404, 'Member not found.');
  if (member.role === 'owner')
    throw new AppError(
      'OWNER_PROTECTED',
      403,
      "The owner can't be changed or removed.",
    );
  if (!outranks(myRole, member.role))
    throw new AppError(
      'FORBIDDEN',
      403,
      `A ${myRole} can't manage a ${member.role}.`,
    );
  return member;
}

export async function changeRole(id: string, role: Role) {
  const member = await findManageable(id);
  const { myRole } = ctx();
  if (!outranks(myRole, role))
    throw new AppError(
      'FORBIDDEN',
      403,
      `A ${myRole} can't make someone a ${role}.`,
    );
  await withTransaction(async () => {
    member.role = role;
    await member.save();
    if (role === 'customer') await unassignOpenTickets(String(member.userId));
  });
  disconnectUser(String(member.orgId), String(member.userId));
  return { id: member.id as string, role: member.role };
}

export async function removeMember(id: string) {
  const member = await findManageable(id);
  await withTransaction(async () => {
    member.status = 'removed';
    await member.save();
    await unassignOpenTickets(String(member.userId));
  });
  disconnectUser(String(member.orgId), String(member.userId));
}

export async function listStaff() {
  const { orgId } = ctx();
  const staff = await Membership.find({
    orgId,
    role: { $in: ['owner', 'manager', 'agent'] },
    status: 'active',
  }).populate<{ userId: { _id: Types.ObjectId; name: string } }>('userId', 'name');
  return {
    staff: staff
      .map((m) => ({ userId: String(m.userId._id), name: m.userId.name }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}
