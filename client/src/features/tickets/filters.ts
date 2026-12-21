import { capitalize, shortDate } from '../../lib/format'
import { PORTAL_TABS, PRIORITIES, statusLabel, type Priority, type Status, type StatusCounts, type Ticket } from './tickets'

// The queue's filters are GET /tickets query parameters, kept in the page URL as
// they are: a refresh keeps them, Back works, a link can be shared, and a saved
// view stores the same object.
export const FILTER_KEYS = ['status', 'priority', 'assignee', 'category', 'tags', 'createdFrom', 'createdTo', 'slaState', 'q'] as const
export type FilterKey = (typeof FILTER_KEYS)[number]
export type Filters = Partial<Record<FilterKey, string>>

// Known keys with a value; anything else in the URL is ignored.
export const filtersFrom = (params: URLSearchParams): Filters =>
  Object.fromEntries(FILTER_KEYS.flatMap((k) => (params.get(k) ? [[k, params.get(k)!]] : [])))

export const list = (value?: string) => (value ? value.split(',') : [])

// Same filters whatever the order of keys or of list items.
const canonical = (f: Filters) =>
  JSON.stringify(FILTER_KEYS.map((k) => (f[k] ? list(f[k]).sort().join(',') : '')))
export const sameFilters = (a: Filters, b: Filters) => canonical(a) === canonical(b)

// The page's own query string. No filters at all is "?all", because a bare
// /tickets opens the default view (All open).
export const pageSearch = (f: Filters) => (Object.keys(f).length ? `?${new URLSearchParams(f)}` : '?all')

// With search text, best match first; the server's cursor works for either order.
export const queueUrl = (f: Filters, cursor?: string) =>
  `/tickets?${new URLSearchParams({ ...f, ...(cursor && { cursor }) })}`

const OPEN = PORTAL_TABS.open.join(',')

export interface View {
  id: string
  name: string
  filters: Filters
  count: number | null | undefined
}

// Built-in views are fixed filter objects, not rows on the server.
export const builtInViews = (c?: StatusCounts): View[] => [
  { id: 'mine', name: 'My open', filters: { status: OPEN, assignee: 'me' }, count: c?.mine },
  { id: 'unassigned', name: 'Unassigned', filters: { status: OPEN, assignee: 'none' }, count: c?.unassigned },
  { id: 'at_risk', name: 'At risk', filters: { status: OPEN, slaState: 'at_risk' }, count: c?.slaAtRisk },
  {
    id: 'all_open',
    name: 'All open',
    filters: { status: OPEN },
    count: c && PORTAL_TABS.open.reduce((sum, s) => sum + c[s], 0),
  },
]
export const DEFAULT_FILTERS: Filters = { status: OPEN }

// <input type="date"> value (the user's own day) ↔ the instant the server filters on.
// createdTo is exclusive, so "to 19 Dec" is sent as the start of 20 Dec.
export const dayStart = (day: string, plusDays = 0) => {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(y!, m! - 1, d! + plusDays).toISOString()
}
const pad = (n: number) => String(n).padStart(2, '0')
export const dayOf = (iso: string, minusDays = 0) => {
  const d = new Date(iso)
  d.setDate(d.getDate() - minusDays)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const running = (t: Ticket, state: 'at_risk' | 'breached') =>
  [t.sla?.firstResponse, t.sla?.resolution].some((c) => c?.state === state && !c.metAt)

// Does a live-updated ticket belong in this list? null = can't tell here (search text).
export function matchesFilters(t: Ticket, f: Filters, meId: string): boolean | null {
  if (f.q) return null
  const open = (PORTAL_TABS.open as readonly Status[]).includes(t.status)
  const assignee = f.assignee === 'me' ? meId : f.assignee === 'none' ? null : f.assignee
  return (
    (!f.status || list(f.status).includes(t.status)) &&
    (!f.priority || list(f.priority).includes(t.priority)) &&
    (!f.assignee || t.assigneeId === assignee) &&
    (!f.category || t.category === f.category) &&
    list(f.tags).every((tag) => t.tags.includes(tag)) &&
    (!f.createdFrom || t.createdAt >= f.createdFrom) &&
    (!f.createdTo || t.createdAt < f.createdTo) &&
    (!f.slaState ||
      (open &&
        (f.slaState === 'breached' ? running(t, 'breached') : running(t, 'at_risk') && !running(t, 'breached'))))
  )
}

// The chip's text when its filter is set, e.g. "Status: Open, In progress".
export function chipText(key: FilterKey, f: Filters, names: Map<string, string>, meId: string): string | null {
  const v = f[key]
  switch (key) {
    case 'status':
      return v ? `Status: ${list(v).map((s) => statusLabel(s as Status, 'staff')).join(', ')}` : null
    case 'priority':
      return v ? `Priority: ${list(v).map((p) => PRIORITIES.find((x) => x.value === (p as Priority))?.code ?? p).join(', ')}` : null
    case 'assignee':
      return v ? `Assignee: ${v === 'me' || v === meId ? 'Me' : v === 'none' ? 'Unassigned' : (names.get(v) ?? 'Someone')}` : null
    case 'category':
      return v ? `Category: ${capitalize(v)}` : null
    case 'tags':
      return v ? `Tags: ${list(v).join(', ')}` : null
    case 'createdFrom':
      if (!f.createdFrom && !f.createdTo) return null
      return `Created: ${f.createdFrom ? shortDate(f.createdFrom) : '…'} – ${f.createdTo ? shortDate(new Date(Date.parse(f.createdTo) - 1).toISOString()) : 'now'}`
    case 'slaState':
      return v ? `SLA: ${v === 'breached' ? 'Breached' : 'At risk'}` : null
    default:
      return null
  }
}
