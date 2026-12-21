import { type EventDoc, toEventDTO } from '../services/messages.js';
import { lookupsFor, type TicketDoc, toTicketDTO } from '../services/tickets.js';
import { logger } from '../utils/logger.js';
import { socketServer } from '../jobs/emitter.js';
import { agentsRoom, staffRoom, ticketRoom } from './rooms.js';

// toTicketDTO only varies by customer vs staff, so two views cover every socket.
const STAFF = { userId: '', role: 'agent' } as const;
const CUSTOMER = { userId: '', role: 'customer' } as const;

export interface SocketMessage {
  event: string;
  payload: { ticketId: string; seq: number; item: object; ticket?: object };
}

// What each audience receives for these ticket events, in seq order: one
// socket event per TicketEvent, carrying that event's seq. `item` has the
// shape of GET /tickets/:id/messages entries, `ticket` the REST DTO for that
// audience. Customers get public events only. Live emits and the reconnect
// replay both use this, so they can't drift apart.
export async function ticketMessages(ticket: TicketDoc, events: EventDoc[]) {
  const ticketId = ticket.id as string;
  const lookups = await lookupsFor(
    [ticket],
    events.map((e) => e.actorId),
  );
  const nameOf = (id: unknown) => (id ? (lookups.names.get(String(id)) ?? null) : null);
  const views = {
    staff: toTicketDTO(ticket, STAFF, lookups),
    customer: toTicketDTO(ticket, CUSTOMER, lookups),
  };
  const build = (e: EventDoc, view: object): SocketMessage => {
    const base = { ticketId, seq: e.seq };
    if (e.type === 'message.created')
      return {
        event: e.visibility === 'public' ? 'message:created' : 'note:created',
        payload: {
          ...base,
          item: { kind: 'message', ...(e.payload as object), authorName: nameOf(e.actorId) },
        },
      };
    return {
      event: 'ticket:updated',
      payload: {
        ...base,
        item: { kind: 'event', ...toEventDTO(e), actorName: nameOf(e.actorId) },
        ticket: view,
      },
    };
  };
  return {
    views,
    staff: events.map((e) => build(e, views.staff)),
    customer: events.filter((e) => e.visibility === 'public').map((e) => build(e, views.customer)),
  };
}

// Called through onCommit, so a rolled-back change is never sent. Staff are in
// both ticket rooms, so the customer view goes to the ticket room minus the
// agents room: each socket gets every event once, in order.
export async function emitTicketEvents(ticket: TicketDoc, events: EventDoc[]) {
  // The worker (autoclose) changes tickets too: it sends through the Redis emitter.
  const io = socketServer();
  if (!io) return;
  try {
    const ticketId = ticket.id as string;
    const { views, staff, customer } = await ticketMessages(ticket, events);
    const agents = io.to(agentsRoom(ticketId));
    const customers = io.to(ticketRoom(ticketId)).except(agentsRoom(ticketId));
    for (const m of staff) agents.emit(m.event, m.payload);
    for (const m of customer) customers.emit(m.event, m.payload);
    io.to(staffRoom(String(ticket.get('orgId')))).emit('queue:updated', {
      ticketId,
      seq: ticket.seq,
      ticket: views.staff,
    });
  } catch (err) {
    logger.error({ err }, 'socket emit failed');
  }
}
