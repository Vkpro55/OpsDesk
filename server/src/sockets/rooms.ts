import { z, ZodError } from 'zod';
import { objectId } from '../middleware/validate.js';
import { Ticket } from '../models/ticket.js';
import { TicketEvent } from '../models/ticketEvent.js';
import { User } from '../models/user.js';
import { presenceKey } from '../services/presence.js';
import { findVisibleTicket } from '../services/tickets.js';
import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import redis from '../utils/redis.js';
import { captureError } from '../utils/sentry.js';
import type { AppSocket } from './auth.js';
import { ticketMessages } from './emit.js';
import { io, track } from './index.js';

// One per org and user: a user in two orgs must not get org B's events on an org-A socket (T-004).
export const userRoom = (orgId: string, userId: string) => `org:${orgId}:user:${userId}`;
export const staffRoom = (orgId: string) => `org:${orgId}:staff`;
export const ticketRoom = (ticketId: string) => `ticket:${ticketId}`;
export const agentsRoom = (ticketId: string) => `ticket:${ticketId}:agents`;

const joinPayload = z.object({
  ticketId: objectId,
  lastSeq: z.number().int().min(0).optional(),
});
const leavePayload = z.object({ ticketId: objectId });
const typingPayload = z.object({
  ticketId: objectId,
  channel: z.enum(['public', 'internal']),
});

type Ack = (
  res: { ok: true } | { error: { code: string; message: string } },
) => void;

const toAckError = (err: unknown) => {
  if (err instanceof AppError) return { code: err.code, message: err.message };
  if (err instanceof ZodError)
    return { code: 'VALIDATION_ERROR', message: 'Invalid payload' };
  logger.error({ err }, 'socket handler failed');
  captureError(err);
  return { code: 'INTERNAL_ERROR', message: 'Internal server error' };
};

// Every client → server event answers through its ack: `{ ok: true, ...result }`
// or `{ error: { code, message } }`, codes as in REST.
export const withAck =
  (fn: (data: unknown) => Promise<object | void> | void) =>
  async (data: unknown, ack?: Ack) => {
    const reply: Ack = typeof ack === 'function' ? ack : () => {};
    try {
      reply({ ok: true, ...(await fn(data)) });
    } catch (err) {
      reply({ error: toAckError(err) });
    }
  };

const REPLAY_LIMIT = 200;

// What a rejoining client missed since lastSeq. Runs after the socket joined the
// rooms, so anything committed from here on also arrives live; the client drops
// the duplicate by seq. Too many, or some already expired (7-day TTL on
// TicketEvent), and the client refetches over REST instead.
async function replay(ticketId: string, lastSeq: number, isStaff: boolean) {
  const ticket = await Ticket.findById(ticketId);
  const missed = ticket!.seq - lastSeq;
  if (missed < 0 || missed > REPLAY_LIMIT) return { resyncRequired: true };
  const events = await TicketEvent.find({
    ticketId,
    seq: { $gt: lastSeq, $lte: ticket!.seq },
  }).sort({ seq: 1 });
  if (events.length !== missed) return { resyncRequired: true };
  const { staff, customer } = await ticketMessages(ticket!, events);
  return { seq: ticket!.seq, events: isStaff ? staff : customer };
}

// Who has the ticket open: a set of "<userId>:<socketId>" per ticket, sent to
// the agents room on every change. A crashed server never removes its entries,
// but its presence keys expire, so entries without one are dropped here.
const viewersKey = (orgId: string, ticketId: string) => `viewers:${orgId}:${ticketId}`;

async function announceViewers(orgId: string, ticketId: string) {
  const key = viewersKey(orgId, ticketId);
  const entries = await redis.smembers(key);
  const alive = entries.length
    ? await redis.mget(
        entries.map((e) => {
          const [userId, socketId] = e.split(':');
          return presenceKey(orgId, userId!, socketId!);
        }),
      )
    : [];
  const gone = entries.filter((_, i) => alive[i] === null);
  if (gone.length) await redis.srem(key, ...gone);
  const userIds = [
    ...new Set(entries.filter((_, i) => alive[i] !== null).map((e) => e.split(':')[0]!)),
  ];
  const users = userIds.length ? await User.find({ _id: { $in: userIds } }).select('name') : [];
  io?.to(agentsRoom(ticketId)).emit('viewers:updated', {
    ticketId,
    viewers: users.map((u) => ({ userId: u.id as string, name: u.name })),
  });
}

// Viewers are a nice-to-have: a Redis hiccup must not fail a join or leave.
const updateViewers = (orgId: string, ticketId: string, write: () => Promise<unknown>) =>
  track(
    (async () => {
      try {
        await write();
        await announceViewers(orgId, ticketId);
      } catch (err) {
        logger.error({ err }, 'viewers update failed');
      }
    })(),
  );

// The client sends a ticket id, never a room name; the server builds the rooms
// after the same view check REST uses. Customers never enter the agents room.
export function registerRooms(socket: AppSocket, presenceReady: Promise<unknown>) {
  const { userId, orgId, role, name } = socket.data;
  const isStaff = role !== 'customer';
  const me = `${userId}:${socket.id}`;
  void socket.join(
    isStaff ? [userRoom(orgId, userId), staffRoom(orgId)] : userRoom(orgId, userId),
  );

  socket.on(
    'ticket:join',
    withAck(async (data) => {
      const { ticketId, lastSeq } = joinPayload.parse(data);
      await findVisibleTicket(ticketId, { userId, role });
      await socket.join(
        isStaff ? [ticketRoom(ticketId), agentsRoom(ticketId)] : ticketRoom(ticketId),
      );
      await presenceReady;
      await updateViewers(orgId, ticketId, () => redis.sadd(viewersKey(orgId, ticketId), me));
      if (lastSeq !== undefined) return replay(ticketId, lastSeq, isStaff);
    }),
  );

  socket.on(
    'ticket:leave',
    withAck(async (data) => {
      const { ticketId } = leavePayload.parse(data);
      await socket.leave(ticketRoom(ticketId));
      await socket.leave(agentsRoom(ticketId));
      await updateViewers(orgId, ticketId, () => redis.srem(viewersKey(orgId, ticketId), me));
    }),
  );

  // Rooms are still listed while disconnecting (gone by 'disconnect').
  socket.on('disconnecting', () => {
    for (const room of socket.rooms) {
      const ticketId = /^ticket:([0-9a-f]{24})$/.exec(room)?.[1];
      if (ticketId)
        void updateViewers(orgId, ticketId, () => redis.srem(viewersKey(orgId, ticketId), me));
    }
  });

  // Forwarded only inside a room the sender is in. A note being typed goes to
  // the agents room only, which customers are never in.
  socket.on(
    'typing:start',
    withAck(async (data) => {
      const { ticketId, channel } = typingPayload.parse(data);
      const room = channel === 'internal' ? agentsRoom(ticketId) : ticketRoom(ticketId);
      if (!socket.rooms.has(room))
        throw new AppError('NOT_IN_TICKET', 403, 'Join the ticket first.');
      socket.to(room).emit('typing:start', { ticketId, channel, userId, name });
    }),
  );
}
