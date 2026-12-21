import { afterEach, expect, it, vi } from 'vitest'
import {
  candidatesUrl,
  createTicket,
  customerThread,
  priorityLabel,
  rankCandidates,
  STAFF_TABS,
  staffThread,
  statusLabel,
  tabCount,
  ticketsUrl,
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
  const counts: StatusCounts = {
    open: 1,
    in_progress: 2,
    waiting_on_customer: 1,
    resolved: 3,
    closed: 2,
    unassigned: 3,
    mine: 1,
  }
  expect(tabCount(counts, 'open')).toBe(4)
  expect(tabCount(counts, 'resolved')).toBe(5)
  expect(tabCount(counts, 'all')).toBe(9)
  expect(STAFF_TABS.all_open.count(counts)).toBe(4)
  expect(STAFF_TABS.mine.count(counts)).toBe(1)
})

it('staff queue URLs: open statuses, optional assignee and cursor', () => {
  expect(ticketsUrl(STAFF_TABS.unassigned.query)).toBe(
    '/tickets?status=open%2Cin_progress%2Cwaiting_on_customer&assignee=none',
  )
  expect(ticketsUrl(STAFF_TABS.all_open.query, 'c1')).toBe(
    '/tickets?status=open%2Cin_progress%2Cwaiting_on_customer&cursor=c1',
  )
})

it('staffThread: notes are marked, the requester is "Customer", status lines say who moved it', () => {
  const ticket = {
    description: 'It broke',
    createdAt: '2026-12-01T09:00:00Z',
    requesterId: 'cust',
    requesterName: 'Maya',
  } as Ticket
  const msg = (id: string, authorId: string, authorName: string, visibility: 'public' | 'internal') =>
    ({ kind: 'message', id, authorId, authorName, body: id, visibility, createdAt: '2026-12-01T09:30:00Z' }) as const
  const rows = staffThread(ticket, [
    msg('note', 'neha', 'Neha', 'internal'),
    msg('reply', 'neha', 'Neha', 'public'),
    {
      kind: 'event',
      id: 'e1',
      type: 'status.changed',
      payload: { from: 'open', to: 'in_progress' },
      actorName: 'Neha',
      createdAt: '2026-12-01T09:31:00Z',
    },
    msg('again', 'cust', 'Maya', 'public'),
  ])
  expect(
    rows.map((r) => (r.kind === 'message' ? [r.name, r.meta, r.note] : r.text)),
  ).toEqual([
    ['Maya', 'Customer', false],
    ['Neha', '', true],
    ['Neha', 'Agent', false],
    'Neha changed status Open → In progress',
    ['Maya', 'Customer', false],
  ])
})

it('staffThread: assignment lines for auto, take, hand over and unassign', () => {
  const ticket = { description: 'x', createdAt: '2026-12-01T09:00:00Z', requesterId: 'c' } as Ticket
  const ev = (id: string, actorName: string, payload: Record<string, unknown>) =>
    ({ kind: 'event', id, type: 'assignment.changed', payload, actorName, createdAt: '2026-12-01T09:01:00Z' }) as const
  const lines = staffThread(ticket, [
    ev('a', 'Maya', { to: 'r', toName: 'Rahul Kumar', auto: 'least_loaded' }),
    ev('b', 'Neha', { to: 'n', toName: 'Neha' }),
    ev('c', 'Priya', { to: 'r', toName: 'Rahul Kumar' }),
    ev('d', 'Priya', { to: null, toName: null }),
  ]).slice(1)
  expect(lines.map((r) => r.kind === 'activity' && r.text)).toEqual([
    'Auto-assigned to Rahul Kumar (least-loaded)',
    'Neha took the ticket',
    'Priya assigned the ticket to Rahul Kumar',
    'Priya unassigned the ticket',
  ])
})

it('staffThread: priority, category and tag edit lines', () => {
  const ticket = { description: 'x', createdAt: '2026-12-01T09:00:00Z', requesterId: 'c' } as Ticket
  const ev = (id: string, type: string, payload: Record<string, unknown>) =>
    ({ kind: 'event', id, type, payload, actorName: 'Neha', createdAt: '2026-12-01T09:01:00Z' }) as const
  const lines = staffThread(ticket, [
    ev('a', 'priority.changed', { from: 'medium', to: 'urgent' }),
    ev('b', 'category.changed', { from: 'technical', to: 'billing' }),
    ev('c', 'tags.changed', { added: ['vip', 'payments'], removed: [] }),
    ev('d', 'tags.changed', { added: ['refund'], removed: ['vip'] }),
  ]).slice(1)
  expect(lines.map((r) => r.kind === 'activity' && r.text)).toEqual([
    'Neha changed priority P3 → P1',
    'Neha changed category Technical → Billing',
    'Neha added tags vip, payments',
    'Neha added tag refund and removed tag vip',
  ])
})

it('staffThread: merge and link lines', () => {
  const ticket = { description: 'x', createdAt: '2026-12-01T09:00:00Z', requesterId: 'c' } as Ticket
  const ev = (id: string, type: string, payload: Record<string, unknown>) =>
    ({ kind: 'event', id, type, payload, actorName: 'Neha', createdAt: '2026-12-01T09:01:00Z' }) as const
  const lines = staffThread(ticket, [
    ev('a', 'ticket.merged', { into: 't', intoNumber: 1042 }),
    ev('b', 'ticket.merged_in', { from: 's', fromNumber: 1007, messages: 1 }),
    ev('c', 'ticket.linked', { ticketId: 'l', number: 1003 }),
  ]).slice(1)
  expect(lines.map((r) => r.kind === 'activity' && r.text)).toEqual([
    'Neha merged this ticket into #1042',
    'Neha merged #1007 into this ticket (1 message moved)',
    'Neha linked #1003 as related',
  ])
})

it('merge candidates: requester only and not closed; link: recent tickets', () => {
  expect(candidatesUrl('u1', 'merge')).toBe(
    '/tickets?requester=u1&status=open%2Cin_progress%2Cwaiting_on_customer%2Cresolved&limit=100',
  )
  expect(candidatesUrl('u1', 'link')).toBe('/tickets?limit=100')
})

it('rankCandidates: drops itself (and existing links when linking), searches number or subject, same requester first', () => {
  const t = (id: string, number: number, subject: string, requesterId = 'ann') =>
    ({ id, number, subject, requesterId }) as Ticket
  const me = { ...t('me', 1001, 'Login spins'), links: ['linked'] } as Ticket
  const items = [t('bob', 1048, 'Login broken', 'bob'), t('me', 1001, 'x'), t('linked', 1050, 'Login'), t('ann2', 1049, 'Refund')]
  const ids = (mode: 'merge' | 'link', q = '') => rankCandidates(me, items, q, mode).map((x) => x.id)

  expect(ids('link')).toEqual(['ann2', 'bob'])
  expect(ids('merge')).toEqual(['linked', 'ann2', 'bob'])
  expect(ids('merge', '#104')).toEqual(['ann2', 'bob'])
  expect(ids('merge', ' LOGIN ')).toEqual(['linked', 'bob'])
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
