import { expect, it } from 'vitest'
import { builtInViews, chipText, dayOf, dayStart, filtersFrom, matchesFilters, queueUrl, sameFilters } from './filters'
import type { StatusCounts, Ticket } from './tickets'

const t = (over: Partial<Ticket> = {}) =>
  ({
    status: 'open',
    priority: 'urgent',
    category: 'billing',
    tags: ['vip', 'refund'],
    assigneeId: null,
    createdAt: '2026-12-10T10:00:00.000Z',
    sla: null,
    ...over,
  }) as Ticket

it('reads only known, non-empty filters from the URL', () => {
  expect(filtersFrom(new URLSearchParams('status=open&priority=&cursor=9&all=&q=refund'))).toEqual({ status: 'open', q: 'refund' })
  expect(queueUrl({ priority: 'urgent', category: 'billing' }, 'c1')).toBe('/tickets?priority=urgent&category=billing&cursor=c1')
})

it('compares filters ignoring key and list order', () => {
  expect(sameFilters({ status: 'open,in_progress', priority: 'urgent' }, { priority: 'urgent', status: 'in_progress,open' })).toBe(true)
  expect(sameFilters({ status: 'open' }, { status: 'open', assignee: 'me' })).toBe(false)
})

it('built-in views take their counts from the counts endpoint', () => {
  const c = { open: 1, in_progress: 2, waiting_on_customer: 1, resolved: 3, closed: 2, unassigned: 3, mine: 1, slaAtRisk: 5 } as StatusCounts
  expect(builtInViews(c).map((v) => [v.name, v.count])).toEqual([
    ['My open', 1],
    ['Unassigned', 3],
    ['At risk', 5],
    ['All open', 4],
  ])
})

it('decides whether a live-updated ticket belongs in the list', () => {
  expect(matchesFilters(t(), { status: 'open,in_progress', priority: 'urgent', category: 'billing', tags: 'vip' }, 'me')).toBe(true)
  expect(matchesFilters(t(), { tags: 'vip,other' }, 'me')).toBe(false)
  expect(matchesFilters(t({ assigneeId: 'me' }), { assignee: 'me' }, 'me')).toBe(true)
  expect(matchesFilters(t({ assigneeId: 'me' }), { assignee: 'none' }, 'me')).toBe(false)
  expect(matchesFilters(t(), { createdFrom: '2026-12-11T00:00:00.000Z' }, 'me')).toBe(false)
  expect(matchesFilters(t(), { createdTo: '2026-12-11T00:00:00.000Z' }, 'me')).toBe(true)
  expect(matchesFilters(t(), { q: 'refund' }, 'me')).toBeNull()

  const clock = (state: string, metAt: string | null = null) => ({ state, metAt })
  const sla = (fr: object, res: object) => ({ sla: { firstResponse: fr, resolution: res } }) as Partial<Ticket>
  const atRisk = t(sla(clock('met', 'x'), clock('at_risk')))
  const both = t(sla(clock('breached'), clock('at_risk')))
  expect(matchesFilters(atRisk, { slaState: 'at_risk' }, 'me')).toBe(true)
  expect(matchesFilters(both, { slaState: 'at_risk' }, 'me')).toBe(false)
  expect(matchesFilters(both, { slaState: 'breached' }, 'me')).toBe(true)
  expect(matchesFilters({ ...both, status: 'resolved' }, { slaState: 'breached' }, 'me')).toBe(false)
})

it('date inputs map to local day boundaries, "to" exclusive', () => {
  const from = dayStart('2026-12-10')
  const to = dayStart('2026-12-19', 1)
  expect(dayOf(from)).toBe('2026-12-10')
  expect(dayOf(to, 1)).toBe('2026-12-19')
  expect(Date.parse(to) - Date.parse(from)).toBeGreaterThanOrEqual(9.9 * 86_400_000)
})

it('chip text', () => {
  const names = new Map([['u1', 'Neha Singh']])
  const f = { status: 'open,in_progress', priority: 'urgent,high', assignee: 'u1', slaState: 'at_risk' }
  expect(chipText('status', f, names, 'me')).toBe('Status: Open, In progress')
  expect(chipText('priority', f, names, 'me')).toBe('Priority: P1, P2')
  expect(chipText('assignee', f, names, 'me')).toBe('Assignee: Neha Singh')
  expect(chipText('slaState', f, names, 'me')).toBe('SLA: At risk')
  expect(chipText('category', f, names, 'me')).toBeNull()
})
