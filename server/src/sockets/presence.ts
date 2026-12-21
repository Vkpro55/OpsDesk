import { randomUUID } from 'node:crypto';
import { asyncLocalStorage } from '../middleware/requestContext.js';
import { Ticket } from '../models/ticket.js';
import {
  orgPresence,
  PRESENCE_TTL_SECONDS,
  presenceKey,
  userPresence,
  type Presence,
} from '../services/presence.js';
import { OPEN_STATUSES } from '../services/tickets.js';
import { logger } from '../utils/logger.js';
import redis from '../utils/redis.js';
import type { AppSocket } from './auth.js';
import { io, track } from './index.js';
import { staffRoom, ticketRoom, withAck } from './rooms.js';

const REFRESH_MS = 25_000;

// Staff see everyone in the org. A customer sees only the agent handling their
// open tickets, through those tickets' rooms (minus staff, who already got it).
async function announce(orgId: string, userId: string, status: Presence) {
  if (!io) return;
  const payload = { userId, status };
  io.to(staffRoom(orgId)).emit('presence:updated', payload);
  const tickets = await Ticket.find({
    assigneeId: userId,
    status: { $in: OPEN_STATUSES },
  }).select('_id');
  if (tickets.length)
    io.to(tickets.map((t) => ticketRoom(t.id as string)))
      .except(staffRoom(orgId))
      .emit('presence:updated', payload);
}

// One user's changes run one at a time, so two tabs closing together announce
// "offline" once. Across servers a rare duplicate is possible; clients just set
// the status, so it's harmless.
const queues = new Map<string, Promise<unknown>>();
function inTurn(id: string, fn: () => Promise<void>) {
  const next = (queues.get(id) ?? Promise.resolve()).then(fn);
  queues.set(id, next);
  void next.finally(() => queues.get(id) === next && queues.delete(id));
  return next;
}

// Keeps this socket's presence key alive and announces the user's status when
// it changes (first tab opened, last tab closed, away/back). Returns a promise
// that settles once the key exists, so viewers can rely on it.
export function registerPresence(socket: AppSocket) {
  const { orgId, userId, role } = socket.data;
  const key = presenceKey(orgId, userId, socket.id);
  let state: 'online' | 'away' = 'online';
  const save = () => redis.set(key, state, 'EX', PRESENCE_TTL_SECONDS);

  // connect/disconnect run outside an event handler, so build the context here.
  const change = (write: () => Promise<unknown>) =>
    track(
      inTurn(`${orgId}:${userId}`, () =>
        asyncLocalStorage.run({ requestId: randomUUID(), ...socket.data }, async () => {
          try {
            const before = await userPresence(orgId, userId);
            await write();
            const after = await userPresence(orgId, userId);
            if (after !== before) await announce(orgId, userId, after);
          } catch (err) {
            logger.error({ err }, 'presence update failed');
          }
        }),
      ),
    );

  const ready = change(save);
  const refresh = setInterval(() => void save().catch(() => {}), REFRESH_MS);

  socket.on('presence:away', () => {
    state = 'away';
    void change(save);
  });
  socket.on('presence:active', () => {
    state = 'online';
    void change(save);
  });
  socket.on('disconnect', () => {
    clearInterval(refresh);
    void change(() => redis.del(key));
  });

  // userId -> online | away; anyone missing is offline.
  socket.on(
    'presence:list',
    withAck(async () => {
      const all = await orgPresence(orgId);
      if (role !== 'customer') return { presence: all };
      const assignees = await Ticket.distinct('assigneeId', {
        requesterId: userId,
        assigneeId: { $ne: null },
        status: { $in: OPEN_STATUSES },
      });
      const mine = assignees.map(String).filter((id) => all[id]);
      return { presence: Object.fromEntries(mine.map((id) => [id, all[id]])) };
    }),
  );

  return ready;
}
