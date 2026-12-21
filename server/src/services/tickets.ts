import { Types, type QueryFilter } from 'mongoose';
import { getContext } from '../middleware/requestContext.js';
import { Counter } from '../models/counter.js';
import { Membership, type Role } from '../models/membership.js';
import { Message, type VISIBILITIES } from '../models/message.js';
import {
  Organization,
  type AUTO_ASSIGN_MODES,
  type PRIORITIES,
} from '../models/organization.js';
import { TICKET_STATUSES, Ticket } from '../models/ticket.js';
import { TicketEvent } from '../models/ticketEvent.js';
import { User } from '../models/user.js';
import type { EventDoc } from './messages.js';
import { emitTicketEvents } from '../sockets/emit.js';
import { track } from '../sockets/index.js';
import { onCommit, withTransaction } from '../utils/db.js';
import { AppError } from '../utils/errors.js';
import { queueAttachmentChecks, toAttachmentDTO, type Upload } from './attachments.js';
import { notifyTicketEvents } from './notifications.js';
import { enqueueWebhooksSafely } from './webhooks.js';
import { onlineUserIds } from './presence.js';
import { countLiveSla, liveSlaFilter } from './slaSummary.js';
import { type Calendar, newSla, nextSla, type Policy, type Sla, withProgress } from './sla.js';
import { canViewTicket, type Viewer } from './ticketPolicy.js';
import {
  allowedMoves,
  assertTransition,
  canTransition,
  type TicketStatus,
} from './ticketStateMachine.js';

export type TicketDoc = InstanceType<typeof Ticket>;
type AutoAssignMode = (typeof AUTO_ASSIGN_MODES)[number];

export interface NewTicket {
  subject: string;
  description: string;
  category: string;
  priority: (typeof PRIORITIES)[number];
  requesterId?: string;
}

const FIRST_TICKET_NUMBER = 1001;
export const OPEN_STATUSES: TicketStatus[] = ['open', 'in_progress', 'waiting_on_customer'];

export const viewer = (): Viewer & { orgId: string } => {
  const { orgId, userId, role } = getContext()!;
  return { orgId: orgId!, userId: userId!, role: role! };
};

export interface Lookups {
  names: Map<string, string>;
  cal: Calendar | null;
  now: Date;
}

// What toTicketDTO needs besides the tickets (all from one org): userId -> name
// for every requester and assignee (plus `more`), and the org's SLA calendar.
export async function lookupsFor(tickets: TicketDoc[], more: unknown[] = []): Promise<Lookups> {
  const ids = [...tickets.flatMap((t) => [t.requesterId, t.assigneeId]), ...more].filter(Boolean);
  const orgId = tickets[0]?.get('orgId');
  const [users, org] = await Promise.all([
    User.find({ _id: { $in: ids } }).select('name'),
    orgId ? Organization.findById(orgId).select(SLA_FIELDS).lean<SlaSettings>() : null,
  ]);
  return {
    names: new Map(users.map((u) => [u.id as string, u.name])),
    cal: org ? calendarOf(org) : null,
    now: new Date(),
  };
}

export const toTicketDTO = (t: TicketDoc, v: Viewer, { names, cal, now }: Lookups) => ({
  id: t.id as string,
  number: t.number,
  subject: t.subject,
  description: t.description,
  status: t.status,
  priority: t.priority,
  category: t.category,
  tags: t.tags,
  requesterId: String(t.requesterId),
  requesterName: names.get(String(t.requesterId)) ?? null,
  assigneeId: t.assigneeId ? String(t.assigneeId) : null,
  assigneeName: t.assigneeId ? (names.get(String(t.assigneeId)) ?? null) : null,
  mergedInto: t.mergedInto ? String(t.mergedInto) : null,
  links: t.links.map(String),
  allowedMoves: allowedMoves(t.status as TicketStatus, v.role),
  seq: t.seq,
  lastActivityAt: t.lastActivityAt,
  attachments: t.attachments.map(toAttachmentDTO),
  createdAt: t.createdAt,
  updatedAt: t.updatedAt,
  // Staff only. Each clock also gets leftMin and usedPct as of now (ADR-027).
  ...(v.role !== 'customer' && {
    sla: t.sla?.resolution?.dueAt && cal ? withProgress(t.toObject().sla as Sla, now, cal) : (t.sla ?? null),
  }),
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

// Membership has no tenant plugin (ADR-017): every query below filters orgId by hand.
async function staffName(orgId: string, userId: string) {
  const isStaff = await Membership.exists({
    orgId,
    userId,
    role: { $ne: 'customer' },
    status: 'active',
  });
  if (!isStaff)
    throw new AppError(
      'INVALID_ASSIGNEE',
      400,
      'The assignee must be an active agent, manager or owner of this organization.',
    );
  return (await User.findById(userId).select('name'))!.name;
}

// Call inside a transaction. Online agents first; when none is online, any
// active agent, so the ticket still gets an owner who sees it on return.
async function pickAgent(orgId: string, mode: AutoAssignMode) {
  const active = { orgId, role: 'agent', status: 'active' } as const;
  const online = await onlineUserIds(orgId);
  return (
    (online.length && (await pickFrom({ ...active, userId: { $in: online } }, mode))) ||
    pickFrom(active, mode)
  );
}

async function pickFrom(
  agents: { orgId: string; role: 'agent'; status: 'active'; userId?: { $in: string[] } },
  mode: AutoAssignMode,
) {
  if (mode === 'least_loaded') {
    const least = await Membership.findOne(agents).sort({
      openTicketCount: 1,
      userId: 1,
    });
    return least ? String(least.userId) : null;
  }
  const all = await Membership.find(agents).sort({ userId: 1 }).select('userId');
  if (!all.length) return null;
  const turn = await Counter.findOneAndUpdate(
    { key: 'roundRobin' },
    { $inc: { value: 1 } },
    { new: true, upsert: true },
  );
  return String(all[(turn!.value - 1) % all.length]!.userId);
}

// A ticket counts toward its assignee's openTicketCount while it's open,
// in progress or waiting. Call inside the same transaction as the change.
async function shiftLoad(orgId: string, from: string | null, to: string | null) {
  if (from === to) return;
  if (from)
    await Membership.updateOne({ orgId, userId: from }, { $inc: { openTicketCount: -1 } });
  if (to)
    await Membership.updateOne({ orgId, userId: to }, { $inc: { openTicketCount: 1 } });
}

const loadOwner = (t: TicketDoc) =>
  t.assigneeId && OPEN_STATUSES.includes(t.status as TicketStatus)
    ? String(t.assigneeId)
    : null;

const assignmentChange = (
  from: string | null,
  to: string | null,
  toName: string | null,
  auto?: AutoAssignMode,
): Change => ({
  type: 'assignment.changed',
  payload: { from, to, toName, ...(auto && { auto }) },
  visibility: 'public',
});

export type SlaSettings = {
  settings: { timezone: string; businessHours: Calendar['hours']; slaPolicies: (Policy & { priority: string })[] };
};
const SLA_FIELDS = 'settings.timezone settings.businessHours settings.slaPolicies';

// ponytail: no holidays in org settings yet; add a field when the settings screen gets one.
export const calendarOf = (org: SlaSettings): Calendar => ({
  timezone: org.settings.timezone,
  hours: org.settings.businessHours,
  holidays: [],
});
export const policyFor = (org: SlaSettings, priority: string) =>
  org.settings.slaPolicies.find((p) => p.priority === priority)!;

function assertCategory(categories: string[], category: string) {
  if (!categories.includes(category))
    throw new AppError('INVALID_CATEGORY', 400, 'Pick a category from the list.', {
      allowed: categories,
    });
}

export async function createTicket({ requesterId, ...input }: NewTicket, uploads: Upload[] = []) {
  const me = viewer();
  const org = await Organization.findById(me.orgId)
    .select(`settings.categories settings.autoAssignMode ${SLA_FIELDS}`)
    .lean();
  assertCategory(org!.settings.categories, input.category);
  const requester = await resolveRequester(me, requesterId);
  const mode = org!.settings.autoAssignMode as AutoAssignMode;

  const ticket = await withTransaction(async () => {
    const counter = await Counter.findOneAndUpdate(
      { key: 'ticketNumber' },
      { $inc: { value: 1 } },
      { new: true, upsert: true },
    );
    const assigneeId = mode === 'off' ? null : await pickAgent(me.orgId, mode);
    const ticket = await Ticket.create({
      ...input,
      number: FIRST_TICKET_NUMBER - 1 + counter!.value,
      requesterId: requester,
      assigneeId,
      attachments: uploads,
      status: 'open',
      sla: newSla(new Date(), policyFor(org!, input.priority), calendarOf(org!)),
      seq: assigneeId ? 2 : 1,
    });
    const events: (Change & { seq: number })[] = [
      {
        seq: 1,
        type: 'ticket.created',
        payload: { number: ticket.number, subject: ticket.subject },
        visibility: 'public',
      },
    ];
    if (assigneeId) {
      const name = (await User.findById(assigneeId).select('name'))!.name;
      events.push({ seq: 2, ...assignmentChange(null, assigneeId, name, mode) });
      await shiftLoad(me.orgId, null, assigneeId);
    }
    const written = await TicketEvent.insertMany(
      events.map((e) => ({
        ...e,
        ticketId: ticket._id,
        actorId: new Types.ObjectId(me.userId),
      })),
    );
    publishAfterCommit(ticket, written);
    return ticket;
  });
  await queueAttachmentChecks(ticket.id, null, ticket.attachments.map((a) => String(a._id)));
  return toTicketDTO(ticket, me, await lookupsFor([ticket]));
}

export async function findVisibleTicket(id: string, me: Viewer) {
  const ticket = await Ticket.findById(id);
  if (!ticket || !canViewTicket(me, ticket))
    throw new AppError('TICKET_NOT_FOUND', 404, 'Ticket not found.');
  return ticket;
}

// The detail view also gets number, subject and status of the merge target and
// linked tickets, limited to the ones the viewer may open.
export async function getTicket(id: string) {
  const me = viewer();
  const ticket = await findVisibleTicket(id, me);
  const ids = ticket.mergedInto ? [...ticket.links, ticket.mergedInto] : ticket.links;
  const others = (
    await Ticket.find({ _id: { $in: ids } }).select('number subject status requesterId')
  ).filter((t) => canViewTicket(me, t));
  const brief = (ref: unknown) => {
    const t = others.find((o) => o._id.equals(String(ref)));
    return t ? { id: t.id as string, number: t.number, subject: t.subject, status: t.status } : null;
  };
  return {
    ...toTicketDTO(ticket, me, await lookupsFor([ticket])),
    related: {
      mergedInto: ticket.mergedInto ? brief(ticket.mergedInto) : null,
      links: ticket.links.map(brief).filter(Boolean),
    },
  };
}

// Sockets and notifications only ever hear about committed changes.
const publishAfterCommit = (ticket: TicketDoc, events: EventDoc[]) =>
  onCommit(() => {
    void emitTicketEvents(ticket, events);
    notifyTicketEvents(ticket, events);
    track(enqueueWebhooksSafely(ticket, events));
  });

export interface Change {
  type: string;
  payload: object;
  visibility: (typeof VISIBILITIES)[number];
}

// Call inside a transaction, with `ticket` read in it. One event per change,
// numbered from the ticket's seq; a concurrent change to the same ticket
// write-conflicts and retries. Every status and assignee change goes through
// here, so this is also the one place that keeps openTicketCount right and
// that sends the change to sockets (after commit).
// `me.userId` null = the system (a scheduled job): events get no actor.
export async function recordChanges(
  ticket: TicketDoc,
  me: { orgId: string; userId: string | null; role?: Role },
  changes: Change[],
  $set: {
    status?: TicketStatus;
    assigneeId?: string | null;
    mergedInto?: string;
    links?: Types.ObjectId[];
  } & TicketEdit = {},
) {
  const now = new Date();
  const sla = await slaAfter(ticket, me, changes, $set, now);
  const updated = await Ticket.findByIdAndUpdate(
    ticket._id,
    {
      $inc: { seq: changes.length },
      $set: { ...$set, lastActivityAt: now, ...(sla && { sla }) },
    },
    { new: true },
  );
  await shiftLoad(me.orgId, loadOwner(ticket), loadOwner(updated!));
  const first = updated!.seq - changes.length + 1;
  const written = await TicketEvent.insertMany(
    changes.map((c, i) => ({
      ...c,
      ticketId: ticket._id,
      seq: first + i,
      actorId: me.userId ? new Types.ObjectId(me.userId) : null,
    })),
  );
  publishAfterCommit(updated!, written);
  return updated!;
}

// The ticket's SLA clocks after this update, or null when they don't change
// (ADR-009, ADR-025). Same transaction as the change itself.
async function slaAfter(
  ticket: TicketDoc,
  me: { orgId: string; role?: Role },
  changes: Change[],
  $set: { status?: TicketStatus; priority?: string },
  now: Date,
) {
  const current = ticket.toObject().sla as Sla | undefined;
  if (!current?.resolution?.dueAt) return null;
  const from = ticket.status as TicketStatus;
  const to = $set.status ?? from;
  const staffReply =
    !!me.role && me.role !== 'customer' && changes.some((c) => c.type === 'message.created' && c.visibility === 'public');
  const priority = $set.priority !== undefined && $set.priority !== ticket.priority ? $set.priority : undefined;
  if (from === to && !priority && !(staffReply && !current.firstResponse.metAt)) return null;
  const org = await Organization.findById(me.orgId).select(SLA_FIELDS).lean<SlaSettings>();
  return nextSla(
    current,
    { now, from, to, staffReply, ...(priority && { policy: policyFor(org!, priority) }) },
    calendarOf(org!),
  );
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
  return toTicketDTO(ticket, me, await lookupsFor([ticket]));
}

// Scheduled autoclose (6.6, ADR-022), in the ticket's org context. Closes
// through the state machine as the system, and only if the ticket is still
// in `from` and idle since `idleBefore` (a reply may have arrived meanwhile).
export async function autoCloseTicket(id: string, from: TicketStatus, idleBefore: Date) {
  const orgId = getContext()!.orgId!;
  return withTransaction(async () => {
    const ticket = await Ticket.findById(id);
    if (!ticket || ticket.status !== from || ticket.lastActivityAt >= idleBefore) return false;
    if (!canTransition(from, 'closed')) return false;
    await recordChanges(
      ticket,
      { orgId, userId: null },
      [{ type: 'status.changed', payload: { from, to: 'closed', auto: 'stale' }, visibility: 'public' }],
      { status: 'closed' },
    );
    return true;
  });
}

export type SlaClockName = 'firstResponse' | 'resolution';

// The breach check (7.3), in the ticket's org context: moves one clock to at_risk
// or breached only if it is still in one of `from` and past `field` (state and
// time are in the filter), so two workers or a retry can't do it twice. The
// internal event carries it to the staff view, the bell and webhooks after
// commit. Not lastActivityAt: the clock moving isn't activity (autoclose).
export async function markSla(
  id: string,
  clock: SlaClockName,
  to: 'at_risk' | 'breached',
  now: Date,
) {
  const from = to === 'at_risk' ? ['on_track'] : ['on_track', 'at_risk'];
  const field = to === 'at_risk' ? 'warnAt' : 'dueAt';
  return withTransaction(async () => {
    const updated = await Ticket.findOneAndUpdate(
      { _id: id, [`sla.${clock}.state`]: { $in: from }, [`sla.${clock}.${field}`]: { $lte: now } },
      { $set: { [`sla.${clock}.state`]: to }, $inc: { seq: 1 } },
      { new: true },
    );
    if (!updated) return false;
    const written = await TicketEvent.insertMany([
      {
        ticketId: updated._id,
        seq: updated.seq,
        type: `sla.${to}`,
        payload: { clock },
        visibility: 'internal',
        actorId: null,
      },
    ]);
    publishAfterCommit(updated, written);
    return true;
  });
}

// Agents may only take an unassigned ticket or let go of their own;
// managers and owners may assign anyone (roles table).
export async function assignTicket(id: string, assigneeId: string | null) {
  const me = viewer();
  const toName = assigneeId ? await staffName(me.orgId, assigneeId) : null;
  const ticket = await withTransaction(async () => {
    const ticket = await findVisibleTicket(id, me);
    const from = ticket.assigneeId ? String(ticket.assigneeId) : null;
    if (from === assigneeId) return ticket;
    if (ticket.status === 'closed')
      throw new AppError('TICKET_CLOSED', 409, "A closed ticket can't be reassigned.");
    const selfOrNobody = (u: string | null) => u === null || u === me.userId;
    if (me.role === 'agent' && !(selfOrNobody(from) && selfOrNobody(assigneeId)))
      throw new AppError(
        'FORBIDDEN',
        403,
        "Agents can only take unassigned tickets or unassign their own. Ask a manager to reassign someone else's ticket.",
      );
    return recordChanges(ticket, me, [assignmentChange(from, assigneeId, toName)], {
      assigneeId,
    });
  });
  return toTicketDTO(ticket, me, await lookupsFor([ticket]));
}

export interface TicketEdit {
  priority?: (typeof PRIORITIES)[number];
  category?: string;
  tags?: string[];
}

// Staff only (route). Tags arrive trimmed, lowercased and de-duplicated (zod).
// Status is not editable here: it only moves through changeStatus.
export async function editTicket(id: string, edit: TicketEdit) {
  const me = viewer();
  if (edit.category !== undefined) {
    const org = await Organization.findById(me.orgId).select('settings.categories');
    assertCategory(org!.settings.categories, edit.category);
  }
  const ticket = await withTransaction(async () => {
    const ticket = await findVisibleTicket(id, me);
    const changes: Change[] = [];
    const $set: TicketEdit = {};
    for (const field of ['priority', 'category'] as const) {
      const to = edit[field];
      if (to === undefined || to === ticket[field]) continue;
      changes.push({
        type: `${field}.changed`,
        payload: { from: ticket[field], to },
        visibility: 'public',
      });
      Object.assign($set, { [field]: to });
    }
    if (edit.tags) {
      const added = edit.tags.filter((t) => !ticket.tags.includes(t));
      const removed = ticket.tags.filter((t) => !edit.tags!.includes(t));
      if (added.length || removed.length) {
        changes.push({ type: 'tags.changed', payload: { added, removed }, visibility: 'internal' });
        $set.tags = edit.tags;
      }
    }
    return changes.length ? recordChanges(ticket, me, changes, $set) : ticket;
  });
  return toTicketDTO(ticket, me, await lookupsFor([ticket]));
}

// All or nothing: messages move, tags combine, the source closes (through the
// state machine, so an in-progress source must be moved first) and both tickets
// get an event. Same requester only: otherwise one customer's messages would
// show up in another customer's ticket. Different requesters → link instead.
export async function mergeTickets(id: string, targetId: string) {
  const me = viewer();
  if (id === targetId)
    throw new AppError('INVALID_MERGE', 400, "A ticket can't be merged into itself.");
  const source = await withTransaction(async () => {
    const source = await findVisibleTicket(id, me);
    const target = await findVisibleTicket(targetId, me);
    if (target.status === 'closed')
      throw new AppError('TICKET_CLOSED', 409, "You can't merge into a closed ticket.");
    if (String(source.requesterId) !== String(target.requesterId))
      throw new AppError(
        'MERGE_REQUESTER_MISMATCH',
        409,
        'Only tickets from the same requester can be merged. Link them as related instead.',
      );
    const from = source.status as TicketStatus;
    assertTransition(from, 'closed', me.role);

    const moved = await Message.updateMany(
      { ticketId: source._id },
      { $set: { ticketId: target._id } },
    );
    const tags = [...new Set([...target.tags, ...source.tags])];
    await recordChanges(
      target,
      me,
      [
        {
          type: 'ticket.merged_in',
          payload: { from: id, fromNumber: source.number, messages: moved.modifiedCount },
          visibility: 'public',
        },
      ],
      tags.length > target.tags.length ? { tags } : {},
    );
    return recordChanges(
      source,
      me,
      [
        {
          type: 'ticket.merged',
          payload: { into: targetId, intoNumber: target.number },
          visibility: 'public',
        },
        { type: 'status.changed', payload: { from, to: 'closed' }, visibility: 'public' },
      ],
      { status: 'closed', mergedInto: targetId },
    );
  });
  return toTicketDTO(source, me, await lookupsFor([source]));
}

const linkChange = (other: TicketDoc): Change => ({
  type: 'ticket.linked',
  payload: { ticketId: other.id as string, number: other.number },
  visibility: 'internal',
});

// Both tickets list each other; no status change. Already linked = no-op.
export async function linkTickets(id: string, otherId: string) {
  const me = viewer();
  if (id === otherId)
    throw new AppError('INVALID_LINK', 400, "A ticket can't be linked to itself.");
  const ticket = await withTransaction(async () => {
    const ticket = await findVisibleTicket(id, me);
    const other = await findVisibleTicket(otherId, me);
    if (ticket.links.some((l) => l.equals(other._id))) return ticket;
    await recordChanges(other, me, [linkChange(ticket)], {
      links: [...other.links, ticket._id],
    });
    return recordChanges(ticket, me, [linkChange(other)], {
      links: [...ticket.links, other._id],
    });
  });
  return toTicketDTO(ticket, me, await lookupsFor([ticket]));
}

// Call inside a transaction: a removed member's open tickets go back to Unassigned.
// ponytail: one write per ticket; fine for one person's open queue, batch if it gets big.
export async function unassignOpenTickets(userId: string) {
  const me = viewer();
  const tickets = await Ticket.find({
    assigneeId: userId,
    status: { $in: OPEN_STATUSES },
  });
  for (const t of tickets)
    await recordChanges(t, me, [assignmentChange(userId, null, null)], {
      assigneeId: null,
    });
}

type Bucket = { status: TicketStatus; assignee: 'none' | 'me' | 'other' };

// One aggregation for every count on the queue and the portal tabs.
// ponytail: counts the org's whole index per call; cache in Redis (M8) if the queue page gets slow.
export async function countTickets() {
  const me = viewer();
  const meId = new Types.ObjectId(me.userId);
  const own =
    me.role === 'customer' ? [{ $match: { requesterId: meId } }] : [];
  const rows = await Ticket.aggregate<{ _id: Bucket; n: number }>([
    ...own,
    {
      $group: {
        _id: {
          status: '$status',
          assignee: {
            $switch: {
              branches: [
                { case: { $eq: ['$assigneeId', null] }, then: 'none' },
                { case: { $eq: ['$assigneeId', meId] }, then: 'me' },
              ],
              default: 'other',
            },
          },
        },
        n: { $sum: 1 },
      },
    },
  ]);
  const sum = (keep: (b: Bucket) => boolean) =>
    rows.filter((r) => keep(r._id)).reduce((total, r) => total + r.n, 0);
  const openWith = (assignee: Bucket['assignee']) =>
    sum((b) => b.assignee === assignee && OPEN_STATUSES.includes(b.status));

  return {
    ...(Object.fromEntries(
      TICKET_STATUSES.map((s) => [s, sum((b) => b.status === s)]),
    ) as Record<TicketStatus, number>),
    unassigned: openWith('none'),
    mine: openWith('me'),
    // Staff only: open tickets with an SLA clock at risk / breached (each counted once).
    ...(me.role !== 'customer' && (await countLiveSla())),
  };
}

// Cursor = "<updatedAt ms>_<id>" of the last item; the next page is everything
// strictly older in (updatedAt desc, _id desc) order.
export interface TicketFilters {
  cursor?: string;
  limit: number;
  status?: TicketStatus[];
  priority?: (typeof PRIORITIES)[number][];
  assignee?: string; // 'me' | 'none' | a user id
  requester?: string;
  category?: string;
  tags?: string[];
  createdFrom?: Date;
  createdTo?: Date;
  slaState?: 'at_risk' | 'breached';
  q?: string;
  sort?: 'relevance' | 'updated';
}

// ponytail: reads up to 5,000 matching messages and 1,000 tickets per search; page past that if search ever needs it.
const MESSAGE_HITS = 5000;
const SEARCH_TICKETS = 1000;

// Tickets whose conversation mentions q. Customers search public replies only.
async function ticketIdsFromMessages(q: string, me: Viewer) {
  const hits = await Message.find({
    $text: { $search: q },
    ...(me.role === 'customer' && { visibility: 'public' }),
  })
    .select('ticketId')
    .limit(MESSAGE_HITS)
    .lean();
  return hits.map((m) => String(m.ticketId));
}

// The Mongo filter for a list's filters, from parsed values only. With q, also the
// matching ids in rank order. Shared by the list and saved-view counts.
export async function ticketFilter(f: Omit<TicketFilters, 'cursor' | 'limit' | 'sort'>, me = viewer()) {
  const and: QueryFilter<TicketDoc>[] = [];
  const base: QueryFilter<TicketDoc> = {};
  if (me.role === 'customer') base.requesterId = me.userId;
  else if (f.requester) base.requesterId = f.requester;
  if (f.status?.length) base.status = { $in: f.status };
  if (f.priority?.length) base.priority = { $in: f.priority };
  if (f.assignee) base.assigneeId = f.assignee === 'me' ? me.userId : f.assignee === 'none' ? null : f.assignee;
  if (f.category) base.category = f.category;
  if (f.tags?.length) base.tags = { $all: f.tags };
  if (f.createdFrom || f.createdTo)
    base.createdAt = { ...(f.createdFrom && { $gte: f.createdFrom }), ...(f.createdTo && { $lt: f.createdTo }) };
  // Customers never see SLA, so they can't filter by it either.
  if (f.slaState && me.role !== 'customer') and.push(liveSlaFilter(f.slaState));
  const filter = () => (and.length ? { ...base, $and: and } : base);

  // Search, in two steps: subject/description hits (best score first), then tickets
  // whose messages match. ($text inside an $or can't use the orgId-prefixed index:
  // MongoDB drops the branch's orgId because the tenant filter repeats it on top.)
  let ranked: string[] = [];
  if (f.q) {
    const [hits, fromMessages] = await Promise.all([
      Ticket.find({ ...filter(), $text: { $search: f.q } }, { score: { $meta: 'textScore' } })
        .sort({ score: { $meta: 'textScore' } })
        .select('_id')
        .limit(SEARCH_TICKETS)
        .lean(),
      ticketIdsFromMessages(f.q, me),
    ]);
    ranked = [...new Set([...hits.map((t) => String(t._id)), ...fromMessages])].slice(0, SEARCH_TICKETS);
    base._id = { $in: ranked.map((id) => new Types.ObjectId(id)) };
  }
  return { and, filter, ranked };
}

export async function countFiltered(f: Omit<TicketFilters, 'cursor' | 'limit' | 'sort'>) {
  const { filter } = await ticketFilter(f);
  return Ticket.countDocuments(filter());
}

export async function listTickets(f: TicketFilters) {
  const me = viewer();
  const { and, filter, ranked } = await ticketFilter(f, me);

  const byRelevance = Boolean(f.q) && f.sort !== 'updated';
  const offset = byRelevance && f.cursor && !f.cursor.includes('_') ? Number(f.cursor) : 0;
  let found: TicketDoc[];
  if (byRelevance) {
    // ponytail: offset paging over at most 1,000 ranked ids (a score has no stable cursor).
    const matching = new Set((await Ticket.find(filter()).select('_id').lean()).map((t) => String(t._id)));
    const page = ranked.filter((id) => matching.has(id)).slice(offset, offset + f.limit + 1);
    const docs = new Map((await Ticket.find({ _id: { $in: page } })).map((t) => [t.id as string, t]));
    found = page.map((id) => docs.get(id)!);
  } else {
    if (f.cursor?.includes('_')) {
      const [ms, id] = f.cursor.split('_');
      const updatedAt = new Date(Number(ms));
      and.push({ updatedAt: { $lte: updatedAt } }, { $or: [{ updatedAt: { $lt: updatedAt } }, { _id: { $lt: new Types.ObjectId(id) } }] });
    }
    found = await Ticket.find(filter()).sort({ updatedAt: -1, _id: -1 }).limit(f.limit + 1);
  }

  const items = found.slice(0, f.limit);
  const last = items.at(-1);
  const lookups = await lookupsFor(items);
  const more = found.length > f.limit && last;
  return {
    items: items.map((t) => toTicketDTO(t, me, lookups)),
    nextCursor: !more ? null : byRelevance ? String(offset + f.limit) : `${last.updatedAt.getTime()}_${last.id}`,
  };
}
