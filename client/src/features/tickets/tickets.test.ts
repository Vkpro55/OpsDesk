import { afterEach, expect, it, vi } from 'vitest'
import {
  createTicket,
  customerThread,
  priorityLabel,
  statusLabel,
  tabCount,
  type StatusCounts,
  type ThreadItem,
  type Ticket,
} from './tickets'

afterEach(() => vi.unstubAllGlobals())

it('waiting_on_customer reads "Waiting on you" to the customer only', () => {
  expect(statusLabel('waiting_on_customer', 'customer')).toBe('Waiting on you')
  expect(statusLabel('waiting_on_customer', 'staff')).toBe('Waiting on customer')
  expect(statusLabel('in_progress', 'customer')).toBe('In progress')
})

it('priorities: customers see Low–Urgent, staff see P4–P1', () => {
  expect(priorityLabel('medium', 'customer')).toBe('Normal')
  expect(priorityLabel('urgent', 'staff')).toBe('P1')
  expect(priorityLabel('low', 'staff')).toBe('P4')
})

it('tab counts: Open + Resolved = All', () => {
  const counts: StatusCounts = { open: 1, in_progress: 2, waiting_on_customer: 1, resolved: 3, closed: 2 }
  expect(tabCount(counts, 'open')).toBe(4)
  expect(tabCount(counts, 'resolved')).toBe(5)
  expect(tabCount(counts, 'all')).toBe(9)
})

it('customerThread: description first, own messages as "You", status changes as activity lines', () => {
  const ticket = { description: 'It broke', createdAt: '2026-12-01T09:00:00Z' } as Ticket
  const items: ThreadItem[] = [
    { kind: 'event', id: 'e1', type: 'ticket.created', payload: {}, actorName: 'Ann', createdAt: '2026-12-01T09:00:00Z' },
    {
      kind: 'message',
      id: 'm1',
      authorId: 'agent1',
      authorName: 'Neha Singh',
      body: 'On it',
      visibility: 'public',
      createdAt: '2026-12-01T09:30:00Z',
    },
    {
      kind: 'event',
      id: 'e2',
      type: 'status.changed',
      payload: { from: 'in_progress', to: 'waiting_on_customer' },
      actorName: 'Neha Singh',
      createdAt: '2026-12-01T09:31:00Z',
    },
    {
      kind: 'message',
      id: 'm2',
      authorId: 'me',
      authorName: 'Ann',
      body: 'Logs attached',
      visibility: 'public',
      createdAt: '2026-12-01T10:00:00Z',
    },
  ]
  const rows = customerThread(ticket, items, 'me')
  expect(rows.map((r) => (r.kind === 'message' ? `${r.name}: ${r.body}` : r.text))).toEqual([
    'You: It broke',
    'Neha Singh: On it',
    'Status changed to Waiting on you',
    'You: Logs attached',
  ])
})

const form = (fields: Record<string, string>) => {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) fd.set(k, v)
  return fd
}

it('createTicket: returns the new id; INVALID_CATEGORY lands on the category field', async () => {
  const fields = { subject: 'Refund', category: 'billing', priority: 'high', description: 'Where is it?' }
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ id: 't1' }, { status: 201 })))
  expect((await createTicket(form(fields))).createdId).toBe('t1')

  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({ error: { code: 'INVALID_CATEGORY', message: 'Pick a category from the list.' } }, { status: 400 }),
    ),
  )
  const bad = await createTicket(form(fields))
  expect(bad.fieldErrors.category).toBe('Pick a category from the list.')
  expect(bad.values).toEqual(fields)
})
