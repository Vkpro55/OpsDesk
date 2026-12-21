import { z, ZodError } from 'zod';
import { objectId } from '../middleware/validate.js';
import { findVisibleTicket } from '../services/tickets.js';
import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import type { AppSocket } from './auth.js';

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
    (fn: (data: unknown) => Promise<void> | void) =>
    async (data: unknown, ack?: Ack) => {
      const reply: Ack = typeof ack === 'function' ? ack : () => {};
      try {
        await fn(data);
        reply({ ok: true });
      } catch (err) {
        reply({ error: toAckError(err) });
      }
    };

  socket.on(
    'ticket:join',
    handle(async (data) => {
      const { ticketId } = joinPayload.parse(data);
      await findVisibleTicket(ticketId, { userId, role });
      await socket.join(
        isStaff ? [ticketRoom(ticketId), agentsRoom(ticketId)] : ticketRoom(ticketId),
      );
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
