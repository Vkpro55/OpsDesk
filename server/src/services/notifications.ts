import { Types } from 'mongoose';
import { config } from '../config/config.js';
import { emitToRoom } from '../jobs/emitter.js';
import { enqueue } from '../jobs/queues.js';
import { Membership } from '../models/membership.js';
import { NOTIFICATION_TYPES, Notification } from '../models/notification.js';
import { User } from '../models/user.js';
import { track } from '../sockets/index.js';
import { userRoom } from '../sockets/rooms.js';
import { AppError } from '../utils/errors.js';
import { sendEmail } from './email.js';
import { logger } from '../utils/logger.js';
import type { EventDoc } from './messages.js';
import { type TicketDoc, viewer } from './tickets.js';

type NotificationType = (typeof NOTIFICATION_TYPES)[number];
type NotificationDoc = InstanceType<typeof Notification>;

interface TicketEventLike {
  type: string;
  payload: unknown;
  visibility: string;
  actorId?: unknown;
}

export interface Pending {
  userId: string;
  type: NotificationType;
  actorId: string | null;
}

// Who gets told about these ticket events. Nobody is notified of their own action.
// - assigned: the new assignee (auto-assign has no actor to name)
// - mentioned: everyone @mentioned in a message
// - reply: the assignee, when the requester replies
// - sla_warning: the assignee, or the managers (owner included) when unassigned
// - sla_breached: the assignee and the managers
export function notificationsFor(
  ticket: { requesterId: unknown; assigneeId?: unknown },
  events: TicketEventLike[],
  managers: string[] = [],
): Pending[] {
  const out: Pending[] = [];
  for (const e of events) {
    if (e.type === 'sla.at_risk' || e.type === 'sla.breached') {
      const assignee = ticket.assigneeId ? [String(ticket.assigneeId)] : [];
      const to = e.type === 'sla.at_risk' && assignee.length ? assignee : [...assignee, ...managers];
      for (const userId of new Set(to))
        out.push({ userId, type: e.type === 'sla.at_risk' ? 'sla_warning' : 'sla_breached', actorId: null });
      continue;
    }
    const actor = e.actorId ? String(e.actorId) : null;
    const p = e.payload as { to?: string | null; auto?: string; mentions?: string[] };
    const add = (userId: string, type: NotificationType, actorId = actor) => {
      if (userId !== actor) out.push({ userId, type, actorId });
    };
    if (e.type === 'assignment.changed' && p.to) add(p.to, 'assigned', p.auto ? null : actor);
    if (e.type !== 'message.created') continue;
    for (const m of new Set(p.mentions ?? [])) add(m, 'mentioned');
    const assignee = ticket.assigneeId ? String(ticket.assigneeId) : null;
    if (e.visibility === 'public' && assignee && actor === String(ticket.requesterId))
      add(assignee, 'reply');
  }
  return out;
}

export const toNotificationDTO = (n: NotificationDoc) => ({
  id: n.id as string,
  type: n.type,
  ticketId: n.data!.ticketId ? String(n.data!.ticketId) : null,
  ticketNumber: n.data!.ticketNumber ?? null,
  subject: n.data!.subject ?? null,
  actorName: n.data!.actorName ?? null,
  reportId: n.data!.reportId ? String(n.data!.reportId) : null,
  rowCount: n.data!.rowCount ?? null,
  readAt: n.readAt,
  createdAt: n.createdAt,
});

// Saves the notifications, then pushes each to its user's sockets. Called
// after commit, like every emit. A failure is logged: the ticket change stands.
export function notifyTicketEvents(ticket: TicketDoc, events: EventDoc[]) {
  if (!events.some((e) => e.type.startsWith('sla.')) && !notificationsFor(ticket, events).length) return;
  track(
    (async () => {
      try {
        // Membership has no tenant plugin (ADR-017): filter orgId by hand.
        const managers = events.some((e) => e.type.startsWith('sla.'))
          ? (
              await Membership.find({
                orgId: ticket.get('orgId'),
                role: { $in: ['owner', 'manager'] },
                status: 'active',
              }).select('userId')
            ).map((m) => String(m.userId))
          : [];
        const pending = notificationsFor(ticket, events, managers);
        if (!pending.length) return;
        const actors = await User.find({
          _id: { $in: pending.map((p) => p.actorId).filter(Boolean) },
        }).select('name');
        const nameOf = (id: string | null) =>
          actors.find((u) => u.id === id)?.name ?? null;
        const saved = await Notification.insertMany(
          pending.map((p) => ({
            userId: new Types.ObjectId(p.userId),
            type: p.type,
            data: {
              ticketId: ticket._id,
              ticketNumber: ticket.number,
              subject: ticket.subject,
              actorName: nameOf(p.actorId),
            },
          })),
        );
        for (const n of saved) {
          emitToRoom(userRoom(String(n.get('orgId')), String(n.userId)), 'notification:created', { notification: toNotificationDTO(n) });
          await enqueue('email-notifications', 'notification', { notificationId: n.id as string }, {
            jobId: `notification-email_${n.id}`,
          });
        }
      } catch (err) {
        logger.error({ err }, 'notify failed');
      }
    })(),
  );
}

// The same wording as the bell (client notificationTitle).
export function notificationTitle(n: { type: string; data?: { ticketNumber?: number | null; actorName?: string | null } | null }) {
  const number = n.data!.ticketNumber;
  const who = n.data!.actorName ?? 'Someone';
  switch (n.type) {
    case 'assigned':
      return n.data!.actorName ? `${who} assigned you #${number}` : `You were assigned #${number}`;
    case 'mentioned':
      return `${who} mentioned you in a note`;
    case 'reply':
      return `${who} replied on #${number}`;
    case 'sla_warning':
      return `SLA at risk on #${number}`;
    case 'report_ready':
      return 'Your ticket export is ready';
    default:
      return `SLA breached on #${number}`;
  }
}

// Email processor, in the notification's org context. Skips what was already
// emailed (a retry) and people no longer active in the org.
export async function emailNotification(notificationId: string) {
  const n = await Notification.findById(notificationId);
  if (!n || n.emailedAt) return 'skipped';
  const orgId = String(n.get('orgId'));
  const [user, active] = await Promise.all([
    User.findById(n.userId).select('email'),
    Membership.exists({ orgId, userId: n.userId, status: 'active' }),
  ]);
  if (!user || !active) return 'skipped: not an active member';
  await sendEmail({
    to: user.email,
    template: 'notification',
    data: {
      title: notificationTitle(n),
      ticketLine: `#${n.data!.ticketNumber} ${n.data!.subject}`,
      link: `${config.clientUrl}/tickets/${String(n.data!.ticketId)}`,
    },
  });
  await Notification.updateOne({ _id: n._id }, { emailedAt: new Date() });
  return 'sent';
}

const LIST_LIMIT = 30;

export async function listNotifications() {
  const { userId } = viewer();
  const [items, unreadCount] = await Promise.all([
    Notification.find({ userId }).sort({ createdAt: -1 }).limit(LIST_LIMIT),
    Notification.countDocuments({ userId, readAt: null }),
  ]);
  return { items: items.map(toNotificationDTO), unreadCount };
}

export async function markAllRead() {
  const { userId } = viewer();
  await Notification.updateMany({ userId, readAt: null }, { readAt: new Date() });
}

export async function markRead(id: string) {
  const { userId } = viewer();
  const n = await Notification.findOne({ _id: id, userId });
  if (!n)
    throw new AppError('NOTIFICATION_NOT_FOUND', 404, 'Notification not found.');
  if (!n.readAt) await Notification.updateOne({ _id: id }, { readAt: new Date() });
}
