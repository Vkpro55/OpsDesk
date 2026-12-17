import type { Role } from '../models/membership.js';
import type { TICKET_STATUSES } from '../models/ticket.js';
import { AppError } from '../utils/errors.js';

export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const TRANSITIONS: Record<TicketStatus, readonly TicketStatus[]> = {
  open: ['in_progress', 'resolved', 'closed'],
  in_progress: ['waiting_on_customer', 'resolved', 'open'],
  waiting_on_customer: ['in_progress', 'resolved', 'closed'],
  resolved: ['open', 'closed'],
  closed: [],
};

export const canTransition = (from: TicketStatus, to: TicketStatus) =>
  TRANSITIONS[from].includes(to);

export function assertTransition(
  from: TicketStatus,
  to: TicketStatus,
  role: Role,
) {
  if (!canTransition(from, to))
    throw new AppError(
      'INVALID_STATUS_TRANSITION',
      409,
      `A ticket can't move from ${from} to ${to}.`,
      { from, to, allowed: TRANSITIONS[from] },
    );
  if (role === 'customer' && !(from === 'resolved' && to === 'open'))
    throw new AppError(
      'FORBIDDEN',
      403,
      'Customers can only reopen a resolved ticket.',
    );
}
