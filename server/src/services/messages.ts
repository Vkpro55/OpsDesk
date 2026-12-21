import { Membership } from '../models/membership.js';
import { Message, type VISIBILITIES } from '../models/message.js';
import { TicketEvent } from '../models/ticketEvent.js';
import { User } from '../models/user.js';
import { withTransaction } from '../utils/db.js';
import { AppError } from '../utils/errors.js';
import { queueAttachmentChecks, toAttachmentDTO, type Upload } from './attachments.js';
import type { Viewer } from './ticketPolicy.js';
import { canTransition, type TicketStatus } from './ticketStateMachine.js';
import {
  findVisibleTicket,
  lookupsFor,
  recordChanges,
  toTicketDTO,
  viewer,
  type Change,
} from './tickets.js';

type Visibility = (typeof VISIBILITIES)[number];
type MessageDoc = InstanceType<typeof Message>;
export type EventDoc = InstanceType<typeof TicketEvent>;

export interface NewMessage {
  body: string;
  visibility: Visibility;
  mentions: string[];
}

const toMessageDTO = (m: MessageDoc) => ({
  id: m.id as string,
  ticketId: String(m.ticketId),
  authorId: String(m.authorId),
  body: m.body,
  visibility: m.visibility,
  mentions: m.mentions.map(String),
  attachments: m.attachments.map(toAttachmentDTO),
  createdAt: m.createdAt,
});

export const toEventDTO = (e: EventDoc) => ({
  id: e.id as string,
  seq: e.seq,
  type: e.type,
  payload: e.payload as object,
  visibility: e.visibility,
  actorId: e.actorId ? String(e.actorId) : null,
  createdAt: e.createdAt,
});

// The only code that reads messages for display. Customers get public items only.
export async function listForViewer(ticketId: string) {
  const me = viewer();
  await findVisibleTicket(ticketId, me);
  const onlyPublic =
    me.role === 'customer' ? { visibility: 'public' as const } : {};
  const [messages, events] = await Promise.all([
    Message.find({ ticketId, ...onlyPublic }).sort({ createdAt: 1, _id: 1 }),
    TicketEvent.find({
      ticketId,
      type: { $ne: 'message.created' },
      ...onlyPublic,
    }).sort({ seq: 1 }),
  ]);
  const ids = [...messages.map((m) => m.authorId), ...events.map((e) => e.actorId)];
  const users = await User.find({ _id: { $in: ids } }).select('name');
  const nameOf = (id: unknown) =>
    users.find((u) => u._id.equals(String(id)))?.name ?? null;

  const items = [
    ...messages.map((m) => ({
      kind: 'message' as const,
      ...toMessageDTO(m),
      authorName: nameOf(m.authorId),
    })),
    ...events.map((e) => ({
      kind: 'event' as const,
      ...toEventDTO(e),
      actorName: e.actorId ? nameOf(e.actorId) : null,
    })),
  ].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  return { items };
}

// Replies that move the ticket on their own. Internal notes never do.
function autoMove(status: TicketStatus, me: Viewer, visibility: Visibility) {
  if (visibility === 'internal') return null;
  const to: TicketStatus | null =
    me.role === 'customer'
      ? status === 'waiting_on_customer'
        ? 'in_progress'
        : status === 'resolved'
          ? 'open'
          : null
      : status === 'open'
        ? 'in_progress'
        : null;
  return to && canTransition(status, to) ? to : null;
}

async function assertStaffMentions(orgId: string, mentions: string[]) {
  const ids = [...new Set(mentions)];
  if (!ids.length) return;
  // Membership has no tenant plugin (ADR-017): filter orgId by hand.
  const staff = await Membership.countDocuments({
    orgId,
    userId: { $in: ids },
    role: { $ne: 'customer' },
    status: 'active',
  });
  if (staff !== ids.length)
    throw new AppError(
      'INVALID_MENTION',
      400,
      'You can only mention active staff of this organization.',
    );
}

export async function postMessage(ticketId: string, input: NewMessage, uploads: Upload[] = []) {
  const me = viewer();
  if (input.visibility === 'internal' && me.role === 'customer')
    throw new AppError('FORBIDDEN', 403, "Customers can't post internal notes.");
  await assertStaffMentions(me.orgId, input.mentions);

  const result = await withTransaction(async () => {
    const ticket = await findVisibleTicket(ticketId, me);
    const from = ticket.status as TicketStatus;
    if (from === 'closed')
      throw new AppError(
        'TICKET_CLOSED',
        409,
        'This ticket is closed. Open a new ticket instead.',
      );

    const message = await Message.create({
      ...input,
      ticketId: ticket._id,
      authorId: me.userId,
      attachments: uploads,
    });
    const dto = toMessageDTO(message);
    const changes: Change[] = [
      { type: 'message.created', payload: dto, visibility: input.visibility },
    ];
    const to = autoMove(from, me, input.visibility);
    if (to)
      changes.push({
        type: 'status.changed',
        payload: { from, to },
        visibility: 'public',
      });

    const updated = await recordChanges(
      ticket,
      me,
      changes,
      to ? { status: to } : {},
    );
    return {
      message: dto,
      ticket: toTicketDTO(updated, me, await lookupsFor([updated])),
    };
  });
  await queueAttachmentChecks(
    result.ticket.id,
    result.message.id,
    result.message.attachments.map((a) => a.id),
  );
  return result;
}
