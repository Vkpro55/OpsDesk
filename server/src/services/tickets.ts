import { Types, type QueryFilter } from 'mongoose';
import { getContext } from '../middleware/requestContext.js';
import { Counter } from '../models/counter.js';
import { Membership } from '../models/membership.js';
import type { VISIBILITIES } from '../models/message.js';
import { Organization, type PRIORITIES } from '../models/organization.js';
import { TICKET_STATUSES, Ticket } from '../models/ticket.js';
import { TicketEvent } from '../models/ticketEvent.js';
import { withTransaction } from '../utils/db.js';
import { AppError } from '../utils/errors.js';
import { canViewTicket, type Viewer } from './ticketPolicy.js';
import { assertTransition, type TicketStatus } from './ticketStateMachine.js';

export type TicketDoc = InstanceType<typeof Ticket>;

export interface NewTicket {
  subject: string;
  description: string;
  category: string;
  priority: (typeof PRIORITIES)[number];
  requesterId?: string;
}

const FIRST_TICKET_NUMBER = 1001;

export const viewer = (): Viewer & { orgId: string } => {
  const { orgId, userId, role } = getContext()!;
  return { orgId: orgId!, userId: userId!, role: role! };
};

export const toTicketDTO = (t: TicketDoc, v: Viewer) => ({
  id: t.id as string,
  number: t.number,
  subject: t.subject,
  description: t.description,
  status: t.status,
  priority: t.priority,
  category: t.category,
  tags: t.tags,
  requesterId: String(t.requesterId),
  assigneeId: t.assigneeId ? String(t.assigneeId) : null,
  mergedInto: t.mergedInto ? String(t.mergedInto) : null,
  links: t.links.map(String),
  seq: t.seq,
  lastActivityAt: t.lastActivityAt,
  createdAt: t.createdAt,
  updatedAt: t.updatedAt,
  ...(v.role !== 'customer' && { sla: t.sla?.toObject() ?? null }),
});

async function resolveRequester(me: Viewer & { orgId: string }, id?: string) {
  if (me.role === 'customer' || !id || id === me.userId) return me.userId;
  // Membership has no tenant plugin (ADR-017): filter orgId by hand.
  const isCustomer = await Membership.exists({
    orgId: me.orgId,
    userId: id,
    role: 'customer',
    status: 'active',
  });
  if (!isCustomer)
    throw new AppError(
      'INVALID_REQUESTER',
      400,
      'The requester must be an active customer of this organization.',
    );
  return id;
}

export async function createTicket({ requesterId, ...input }: NewTicket) {
  const me = viewer();
  const org = await Organization.findById(me.orgId).select('settings.categories');
  if (!org!.settings.categories.includes(input.category))
    throw new AppError('INVALID_CATEGORY', 400, 'Pick a category from the list.', {
      allowed: org!.settings.categories,
    });
  const requester = await resolveRequester(me, requesterId);

  const ticket = await withTransaction(async () => {
    const counter = await Counter.findOneAndUpdate(
      { key: 'ticketNumber' },
      { $inc: { value: 1 } },
      { new: true, upsert: true },
    );
    const ticket = await Ticket.create({
      ...input,
      number: FIRST_TICKET_NUMBER - 1 + counter!.value,
      requesterId: requester,
      status: 'open',
      seq: 1,
    });
    await TicketEvent.create({
      ticketId: ticket._id,
      seq: 1,
      type: 'ticket.created',
      payload: { number: ticket.number, subject: ticket.subject },
      visibility: 'public',
      actorId: me.userId,
    });
    return ticket;
  });
  return toTicketDTO(ticket, me);
}

export async function findVisibleTicket(id: string, me: Viewer) {
  const ticket = await Ticket.findById(id);
  if (!ticket || !canViewTicket(me, ticket))
    throw new AppError('TICKET_NOT_FOUND', 404, 'Ticket not found.');
  return ticket;
}

export async function getTicket(id: string) {
  const me = viewer();
  return toTicketDTO(await findVisibleTicket(id, me), me);
}

export interface Change {
  type: string;
  payload: object;
  visibility: (typeof VISIBILITIES)[number];
}

// Call inside a transaction. One event per change, numbered from the ticket's
// seq; a concurrent change to the same ticket write-conflicts and retries.
export async function recordChanges(
  ticket: TicketDoc,
  me: Viewer,
  changes: Change[],
  $set: { status?: TicketStatus } = {},
) {
  const updated = await Ticket.findByIdAndUpdate(
    ticket._id,
    {
      $inc: { seq: changes.length },
      $set: { ...$set, lastActivityAt: new Date() },
    },
    { new: true },
  );
  const first = updated!.seq - changes.length + 1;
  await TicketEvent.insertMany(
    changes.map((c, i) => ({
      ...c,
      ticketId: ticket._id,
      seq: first + i,
      actorId: me.userId,
    })),
  );
  return updated!;
}

export async function changeStatus(id: string, to: TicketStatus) {
  const me = viewer();
  const ticket = await withTransaction(async () => {
    const ticket = await findVisibleTicket(id, me);
    const from = ticket.status as TicketStatus;
    assertTransition(from, to, me.role);
    return recordChanges(
      ticket,
      me,
      [{ type: 'status.changed', payload: { from, to }, visibility: 'public' }],
      { status: to },
    );
  });
  return toTicketDTO(ticket, me);
}

// ponytail: counts the org's whole index per call; cache in Redis (M8) if the queue page gets slow.
export async function countTickets() {
  const me = viewer();
  const mine =
    me.role === 'customer'
      ? [{ $match: { requesterId: new Types.ObjectId(me.userId) } }]
      : [];
  const rows = await Ticket.aggregate<{ _id: TicketStatus; n: number }>([
    ...mine,
    { $group: { _id: '$status', n: { $sum: 1 } } },
  ]);
  return Object.fromEntries(
    TICKET_STATUSES.map((s) => [s, rows.find((r) => r._id === s)?.n ?? 0]),
  ) as Record<TicketStatus, number>;
}

// Cursor = "<updatedAt ms>_<id>" of the last item; the next page is everything
// strictly older in (updatedAt desc, _id desc) order.
export async function listTickets({
  cursor,
  limit,
  status,
}: {
  cursor?: string;
  limit: number;
  status?: TicketStatus[];
}) {
  const me = viewer();
  const filter: QueryFilter<TicketDoc> = {};
  if (me.role === 'customer') filter.requesterId = me.userId;
  if (status?.length) filter.status = { $in: status };
  if (cursor) {
    const [ms, id] = cursor.split('_');
    const updatedAt = new Date(Number(ms));
    const _id = new Types.ObjectId(id);
    filter.updatedAt = { $lte: updatedAt };
    filter.$or = [{ updatedAt: { $lt: updatedAt } }, { _id: { $lt: _id } }];
  }

  const found = await Ticket.find(filter)
    .sort({ updatedAt: -1, _id: -1 })
    .limit(limit + 1);
  const items = found.slice(0, limit);
  const last = items.at(-1);
  return {
    items: items.map((t) => toTicketDTO(t, me)),
    nextCursor:
      found.length > limit && last
        ? `${last.updatedAt.getTime()}_${last.id}`
        : null,
  };
}
