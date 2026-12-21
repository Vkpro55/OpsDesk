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

// Customers can't move status by hand, except reopening a resolved ticket.
const CUSTOMER_MOVES: Partial<Record<TicketStatus, readonly TicketStatus[]>> = {
  resolved: ['open'],
};

export const canTransition = (from: TicketStatus, to: TicketStatus) =>
  TRANSITIONS[from].includes(to);

// What this role may pick by hand; the UI shows only these "Move to" buttons.
export const allowedMoves = (from: TicketStatus, role: Role) =>
  role === 'customer' ? (CUSTOMER_MOVES[from] ?? []) : TRANSITIONS[from];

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
  if (!allowedMoves(from, role).includes(to))
    throw new AppError(
      'FORBIDDEN',
      403,
      'Customers can only reopen a resolved ticket.',
    );
}
