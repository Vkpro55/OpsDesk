import { type EventDoc, toEventDTO } from '../services/messages.js';
import { namesFor, type TicketDoc, toTicketDTO } from '../services/tickets.js';
import { logger } from '../utils/logger.js';
import { io } from './index.js';
import { agentsRoom, staffRoom, ticketRoom } from './rooms.js';

// toTicketDTO only varies by customer vs staff, so two views cover every socket.
const STAFF = { userId: '', role: 'agent' } as const;
const CUSTOMER = { userId: '', role: 'customer' } as const;

// The one place that routes ticket changes to sockets. Called through onCommit,
// so a rolled-back change is never sent. One socket event per TicketEvent, with
// that event's seq; items have the same shape as GET /tickets/:id/messages.
// Internal events go only to the agents room. Public ticket:updated is sent
// twice, staff view to the agents room and customer view to everyone else in
// the ticket room, so each socket gets it once and never sees fields REST hides.
export async function emitTicketEvents(ticket: TicketDoc, events: EventDoc[]) {
  if (!io) return;
  try {
    const ticketId = ticket.id as string;
    const names = await namesFor(
      [ticket],
      events.map((e) => e.actorId),
    );
    const nameOf = (id: unknown) => (id ? (names.get(String(id)) ?? null) : null);
    const asStaff = toTicketDTO(ticket, STAFF, names);
    const asCustomer = toTicketDTO(ticket, CUSTOMER, names);
    const agents = io.to(agentsRoom(ticketId));
    const customers = io.to(ticketRoom(ticketId)).except(agentsRoom(ticketId));

    for (const e of events) {
      const isPublic = e.visibility === 'public';
      if (e.type === 'message.created') {
        const payload = {
          ticketId,
          seq: e.seq,
          item: { kind: 'message', ...(e.payload as object), authorName: nameOf(e.actorId) },
        };
        if (isPublic) io.to(ticketRoom(ticketId)).emit('message:created', payload);
        else agents.emit('note:created', payload);
        continue;
      }
      const item = { kind: 'event', ...toEventDTO(e), actorName: nameOf(e.actorId) };
      agents.emit('ticket:updated', { ticketId, seq: e.seq, item, ticket: asStaff });
      if (isPublic)
        customers.emit('ticket:updated', { ticketId, seq: e.seq, item, ticket: asCustomer });
    }

    io.to(staffRoom(String(ticket.get('orgId')))).emit('queue:updated', {
      ticketId,
      seq: ticket.seq,
      ticket: asStaff,
    });
  } catch (err) {
    logger.error({ err }, 'socket emit failed');
  }
}
