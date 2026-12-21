import { z, ZodError } from 'zod';
import { objectId } from '../middleware/validate.js';
import { Ticket } from '../models/ticket.js';
import { TicketEvent } from '../models/ticketEvent.js';
import { findVisibleTicket } from '../services/tickets.js';
import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import type { AppSocket } from './auth.js';
import { ticketMessages } from './emit.js';

export const userRoom = (userId: string) => `user:${userId}`;
export const staffRoom = (orgId: string) => `org:${orgId}:staff`;
export const ticketRoom = (ticketId: string) => `ticket:${ticketId}`;
export const agentsRoom = (ticketId: string) => `ticket:${ticketId}:agents`;

const joinPayload = z.object({
  ticketId: objectId,
  lastSeq: z.number().int().min(0).optional(),
});
const leavePayload = z.object({ ticketId: objectId });

type Ack = (
  res: { ok: true } | { error: { code: string; message: string } },
) => void;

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

const toAckError = (err: unknown) => {
  if (err instanceof AppError) return { code: err.code, message: err.message };
  if (err instanceof ZodError)
    return { code: 'VALIDATION_ERROR', message: 'Invalid payload' };
  logger.error({ err }, 'socket handler failed');
  return { code: 'INTERNAL_ERROR', message: 'Internal server error' };
};

// The client sends a ticket id, never a room name; the server builds the rooms
// after the same view check REST uses. Customers never enter the agents room.
export function registerRooms(socket: AppSocket) {
  const { userId, orgId, role } = socket.data;
  const isStaff = role !== 'customer';
  void socket.join(
    isStaff ? [userRoom(userId), staffRoom(orgId)] : userRoom(userId),
  );

  const handle =
    (fn: (data: unknown) => Promise<object | void> | void) =>
    async (data: unknown, ack?: Ack) => {
      const reply: Ack = typeof ack === 'function' ? ack : () => {};
      try {
        reply({ ok: true, ...(await fn(data)) });
      } catch (err) {
        reply({ error: toAckError(err) });
      }
    };

  socket.on(
    'ticket:join',
    handle(async (data) => {
      const { ticketId, lastSeq } = joinPayload.parse(data);
      await findVisibleTicket(ticketId, { userId, role });
      await socket.join(
        isStaff ? [ticketRoom(ticketId), agentsRoom(ticketId)] : ticketRoom(ticketId),
      );
      if (lastSeq !== undefined) return replay(ticketId, lastSeq, isStaff);
    }),
  );

  socket.on(
    'ticket:leave',
    handle(async (data) => {
      const { ticketId } = leavePayload.parse(data);
      await socket.leave(ticketRoom(ticketId));
      await socket.leave(agentsRoom(ticketId));
    }),
  );
}
