import { expect, it } from 'vitest';
import { TICKET_STATUSES } from '../models/ticket.js';
import {
  assertTransition,
  canTransition,
} from '../services/ticketStateMachine.js';
import type { AppError } from '../utils/errors.js';

const legal = new Set([
  'open>in_progress',
  'open>resolved',
  'open>closed',
  'in_progress>waiting_on_customer',
  'in_progress>resolved',
  'in_progress>open',
  'waiting_on_customer>in_progress',
  'waiting_on_customer>resolved',
  'waiting_on_customer>closed',
  'resolved>open',
  'resolved>closed',
]);

const errorOf = (fn: () => void) => {
  try {
    fn();
  } catch (e) {
    return e as AppError;
  }
  throw new Error('expected a throw');
};

it('checks all 25 status pairs against the table', () => {
  for (const from of TICKET_STATUSES)
    for (const to of TICKET_STATUSES)
      expect(canTransition(from, to), `${from} -> ${to}`).toBe(
        legal.has(`${from}>${to}`),
      );
});

it('an illegal move throws 409 with the allowed moves', () => {
  const err = errorOf(() => assertTransition('in_progress', 'closed', 'owner'));
  expect([err.code, err.status]).toEqual(['INVALID_STATUS_TRANSITION', 409]);
  expect(err.details).toEqual({
    from: 'in_progress',
    to: 'closed',
    allowed: ['waiting_on_customer', 'resolved', 'open'],
  });
  expect(errorOf(() => assertTransition('closed', 'open', 'owner')).status).toBe(
    409,
  );
});

it('customers may only reopen a resolved ticket', () => {
  expect(() => assertTransition('resolved', 'open', 'customer')).not.toThrow();
  const err = errorOf(() => assertTransition('open', 'closed', 'customer'));
  expect([err.code, err.status]).toEqual(['FORBIDDEN', 403]);
  expect(() => assertTransition('open', 'closed', 'agent')).not.toThrow();
});
