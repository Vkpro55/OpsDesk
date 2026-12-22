import type { TicketSla } from '../sla/sla'
import { post, postForm } from '../../lib/api'
import { download } from '../../lib/download'
import { toFormErrors, type FormErrors } from '../../lib/formErrors'
import { capitalize } from '../../lib/format'

export const STATUSES = ['open', 'in_progress', 'waiting_on_customer', 'resolved', 'closed'] as const
export type Status = (typeof STATUSES)[number]
export type Priority = 'urgent' | 'high' | 'medium' | 'low'

export interface Attachment {
  id: string
  name: string
  contentType: string
  size: number
  status: 'processing' | 'ready' | 'rejected'
}

export interface Ticket {
  id: string
  number: number
  subject: string
  description: string
  status: Status
  priority: Priority
  category: string
  tags: string[]
  requesterId: string
  requesterName: string | null
  assigneeId: string | null
  assigneeName: string | null
  allowedMoves: Status[]
  mergedInto: string | null
  links: string[]
  // Only GET /tickets/:id sends this.
  related?: { mergedInto: TicketRef | null; links: TicketRef[] }
  seq: number
  lastActivityAt: string
  attachments: Attachment[]
  createdAt: string
  updatedAt: string
  sla?: TicketSla | null
}

export type TicketRef = Pick<Ticket, 'id' | 'number' | 'subject' | 'status'>

export type TicketEdit = Partial<Pick<Ticket, 'priority' | 'category' | 'tags'>>

export interface TicketPage {
  items: Ticket[]
  nextCursor: string | null
}

export type StatusCounts = Record<Status, number> & { unassigned: number; mine: number; slaAtRisk?: number; slaBreached?: number }

export type ThreadItem =
  | {
      kind: 'message'
      id: string
      authorId: string
      authorName: string | null
      body: string
      visibility: 'public' | 'internal'
      attachments: Attachment[]
      createdAt: string
    }
  | {
      kind: 'event'
      id: string
      type: string
      payload: Record<string, unknown>
      actorName: string | null
      createdAt: string
    }

export type Audience = 'customer' | 'staff'

const STATUS_LABEL: Record<Status, string> = {
  open: 'Open',
  in_progress: 'In progress',
  waiting_on_customer: 'Waiting on customer',
  resolved: 'Resolved',
  closed: 'Closed',
}

export const statusLabel = (status: Status, audience: Audience) =>
  audience === 'customer' && status === 'waiting_on_customer' ? 'Waiting on you' : STATUS_LABEL[status]

export const PRIORITIES: { value: Priority; label: string; code: string }[] = [
  { value: 'low', label: 'Low', code: 'P4' },
  { value: 'medium', label: 'Normal', code: 'P3' },
  { value: 'high', label: 'High', code: 'P2' },
  { value: 'urgent', label: 'Urgent', code: 'P1' },
]

export const priorityLabel = (priority: Priority, audience: Audience) => {
  const p = PRIORITIES.find((x) => x.value === priority)!
  return audience === 'customer' ? p.label : p.code
}

export const PORTAL_TABS = {
  open: ['open', 'in_progress', 'waiting_on_customer'],
  resolved: ['resolved', 'closed'],
  all: STATUSES,
} satisfies Record<string, readonly Status[]>

export type PortalTab = keyof typeof PORTAL_TABS

export const tabCount = (counts: StatusCounts, tab: PortalTab) =>
  PORTAL_TABS[tab].reduce((sum, status) => sum + counts[status], 0)

export interface TicketQuery {
  status: readonly Status[]
  assignee?: 'me' | 'none'
}


export const ticketsUrl = ({ status, assignee }: TicketQuery, cursor?: string) =>
  `/tickets?${new URLSearchParams({ status: status.join(','), ...(assignee && { assignee }), ...(cursor && { cursor }) })}`

export interface LiveEvent {
  ticketId: string
  seq: number
  item?: ThreadItem
  ticket?: Ticket
}

// Only GET /tickets/:id carries `related`.
const REFETCH_EVENTS = ['ticket.merged', 'ticket.merged_in', 'ticket.linked']

type Live = { ticket: Ticket; items: ThreadItem[] }

export interface AttachmentUpdate {
  ticketId: string
  messageId: string | null
  attachmentId: string
  status: Attachment['status']
}

const setStatus = (list: Attachment[], u: AttachmentUpdate) =>
  list.map((a) => (a.id === u.attachmentId ? { ...a, status: u.status } : a))

export function applyAttachmentUpdate({ ticket, items }: Live, u: AttachmentUpdate): Live {
  if (!u.messageId) return { ticket: { ...ticket, attachments: setStatus(ticket.attachments, u) }, items }
  return {
    ticket,
    items: items.map((i) => (i.kind === 'message' && i.id === u.messageId ? { ...i, attachments: setStatus(i.attachments, u) } : i)),
  }
}

const needsRefetch = (e: LiveEvent) => e.item?.kind === 'event' && REFETCH_EVENTS.includes(e.item.type)

// Keep this seq: one change emits several.
const step = ({ ticket, items }: Live, e: LiveEvent): Live => ({
  ticket: { ...(e.ticket ?? ticket), seq: e.seq, related: ticket.related },
  items: e.item && !items.some((i) => i.id === e.item!.id) ? [...items, e.item] : items,
})

// A seq gap means missed events: resync.
export function applyLiveEvent(current: Live, e: LiveEvent): Live | 'ignore' | 'resync' {
  if (e.seq <= current.ticket.seq) return 'ignore'
  if (e.seq !== current.ticket.seq + 1 || needsRefetch(e)) return 'resync'
  return step(current, e)
}

export type JoinAck =
  | { ok: true; seq?: number; events?: { event: string; payload: LiveEvent }[]; resyncRequired?: true }
  | { error: { code: string; message: string } }

// Replay gaps are hidden internal events: fine.
export function applyReplay(current: Live, ack: JoinAck): (Live & { missed: number }) | 'resync' {
  if ('error' in ack || ack.resyncRequired) return 'resync'
  let next = current
  let missed = 0
  for (const { payload: e } of ack.events ?? []) {
    if (e.seq <= next.ticket.seq) continue
    if (needsRefetch(e)) return 'resync'
    next = step(next, e)
    missed++
  }
  if (ack.seq !== undefined && ack.seq > next.ticket.seq) next = { ...next, ticket: { ...next.ticket, seq: ack.seq } }
  return { ...next, missed }
}


// belongs null: search results, update in place.
export function upsertQueueRow(items: Ticket[], t: Ticket, belongs: boolean | null, firstPage: boolean) {
  const old = items.find((i) => i.id === t.id)
  if (old && old.seq >= t.seq) return items
  if (belongs === null) return items.map((i) => (i.id === t.id ? t : i))
  const rest = items.filter((i) => i.id !== t.id)
  return belongs && firstPage ? [t, ...rest] : rest
}

export type RelateMode = 'merge' | 'link'

// ponytail: Link finds only the 100 newest; query the server's `q` for older ones.
export const candidatesUrl = (requesterId: string, mode: RelateMode) =>
  `/tickets?${new URLSearchParams(
    mode === 'merge'
      ? { requester: requesterId, status: 'open,in_progress,waiting_on_customer,resolved', limit: '100' }
      : { limit: '100' },
  )}`

export function rankCandidates(ticket: Ticket, items: Ticket[], search: string, mode: RelateMode) {
  const q = search.trim().toLowerCase().replace(/^#/, '')
  return items
    .filter((t) => t.id !== ticket.id && (mode === 'merge' || !ticket.links.includes(t.id)))
    .filter((t) => !q || String(t.number).startsWith(q) || t.subject.toLowerCase().includes(q))
    .sort((a, b) => Number(b.requesterId === ticket.requesterId) - Number(a.requesterId === ticket.requesterId))
}

export type ThreadRow =
  | { kind: 'message'; id: string; mine: boolean; name: string; at: string; body: string; attachments: Attachment[] }
  | { kind: 'activity'; id: string; text: string; at: string }

export function customerThread(ticket: Ticket, items: ThreadItem[], meId: string): ThreadRow[] {
  const rows: ThreadRow[] = [
    {
      kind: 'message',
      id: 'description',
      mine: true,
      name: 'You',
      at: ticket.createdAt,
      body: ticket.description,
      attachments: ticket.attachments,
    },
  ]
  for (const item of items) {
    if (item.kind === 'message') {
      const mine = item.authorId === meId
      rows.push({
        kind: 'message',
        id: item.id,
        mine,
        name: mine ? 'You' : (item.authorName ?? 'Support'),
        at: item.createdAt,
        body: item.body,
        attachments: item.attachments,
      })
    } else if (item.type === 'status.changed') {
      const { from, to, auto } = item.payload as { from: Status; to: Status; auto?: string }
      const text = auto ? autoCloseText(from) : `Status changed to ${statusLabel(to, 'customer')}`
      rows.push({ kind: 'activity', id: item.id, text, at: item.createdAt })
    }
  }
  return rows
}

export const autoCloseText = (from: Status) =>
  from === 'resolved' ? 'Closed automatically 3 days after it was resolved' : 'Closed automatically after 7 days without a reply'

export const slaEventText = (type: 'sla.at_risk' | 'sla.breached', payload: unknown) =>
  `${(payload as { clock: string }).clock === 'firstResponse' ? 'First response' : 'Resolution'} SLA ${type === 'sla.at_risk' ? 'at risk: 80% of the target used' : 'breached'}`

export type StaffRow =
  | {
      kind: 'message'
      id: string
      name: string
      meta: string
      note: boolean
      at: string
      body: string
      attachments: Attachment[]
    }
  | { kind: 'activity'; id: string; text: string; at: string }

export function staffThread(ticket: Ticket, items: ThreadItem[]): StaffRow[] {
  const requester = ticket.requesterName ?? 'Customer'
  const rows: StaffRow[] = [
    {
      kind: 'message',
      id: 'description',
      name: requester,
      meta: 'Customer',
      note: false,
      at: ticket.createdAt,
      body: ticket.description,
      attachments: ticket.attachments,
    },
  ]
  for (const item of items) {
    if (item.kind === 'message') {
      const note = item.visibility === 'internal'
      rows.push({
        kind: 'message',
        id: item.id,
        name: item.authorName ?? 'Unknown',
        meta: note ? '' : item.authorId === ticket.requesterId ? 'Customer' : 'Agent',
        note,
        at: item.createdAt,
        body: item.body,
        attachments: item.attachments,
      })
    } else if (item.type === 'status.changed') {
      const { from, to, auto } = item.payload as { from: Status; to: Status; auto?: string }
      rows.push({
        kind: 'activity',
        id: item.id,
        text: auto
          ? autoCloseText(from)
          : `${item.actorName ?? 'Someone'} changed status ${statusLabel(from, 'staff')} → ${statusLabel(to, 'staff')}`,
        at: item.createdAt,
      })
    } else if (item.type === 'assignment.changed') {
      rows.push({ kind: 'activity', id: item.id, text: assignmentText(item.actorName, item.payload), at: item.createdAt })
    } else if (item.type === 'sla.at_risk' || item.type === 'sla.breached') {
      rows.push({ kind: 'activity', id: item.id, text: slaEventText(item.type, item.payload), at: item.createdAt })
    } else if (EVENT_LINES[item.type]) {
      rows.push({
        kind: 'activity',
        id: item.id,
        text: `${item.actorName ?? 'Someone'} ${EVENT_LINES[item.type](item.payload)}`,
        at: item.createdAt,
      })
    }
  }
  return rows
}

const listOf = (word: string, items: string[]) => `${word} ${items.length > 1 ? 'tags' : 'tag'} ${items.join(', ')}`

const EVENT_LINES: Record<string, (payload: Record<string, unknown>) => string> = {
  'ticket.merged': ({ intoNumber }) => `merged this ticket into #${intoNumber}`,
  'ticket.merged_in': ({ fromNumber, messages }) =>
    `merged #${fromNumber} into this ticket (${messages} ${messages === 1 ? 'message' : 'messages'} moved)`,
  'ticket.linked': ({ number }) => `linked #${number} as related`,
  'priority.changed': ({ from, to }) =>
    `changed priority ${priorityLabel(from as Priority, 'staff')} → ${priorityLabel(to as Priority, 'staff')}`,
  'category.changed': ({ from, to }) => `changed category ${capitalize(String(from))} → ${capitalize(String(to))}`,
  'tags.changed': ({ added, removed }) =>
    [
      (added as string[]).length && listOf('added', added as string[]),
      (removed as string[]).length && listOf('removed', removed as string[]),
    ]
      .filter(Boolean)
      .join(' and '),
}

function assignmentText(actorName: string | null, payload: Record<string, unknown>) {
  const { toName, auto } = payload as { toName: string | null; auto?: string }
  const actor = actorName ?? 'Someone'
  if (auto) return `Auto-assigned to ${toName} (${auto.replace('_', '-')})`
  if (!toName) return `${actor} unassigned the ticket`
  return toName === actorName ? `${actor} took the ticket` : `${actor} assigned the ticket to ${toName}`
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '')

export const MAX_FILES = 5
export const MAX_FILE_BYTES = 10 * 1024 * 1024
export const FILE_ACCEPT = '.png,.jpg,.jpeg,.pdf,.txt'

// Mirrors the server's upload rules.
export function fileProblem(files: { name: string; size: number }[]) {
  if (files.length > MAX_FILES) return `Attach up to ${MAX_FILES} files.`
  const wrong = files.find((f) => !/\.(png|jpe?g|pdf|txt)$/i.test(f.name))
  if (wrong) return `${wrong.name}: attach PNG, JPG, PDF or TXT files only.`
  const big = files.find((f) => f.size > MAX_FILE_BYTES)
  if (big) return `${big.name} is over 10 MB.`
}

// An empty input sends a nameless File.
const chosenFiles = (form: FormData) =>
  form.getAll('files').filter((f): f is File => f instanceof File && f.name !== '')

const multipart = (fields: Record<string, string | string[]>, files: File[]) => {
  const body = new FormData()
  for (const [key, value] of Object.entries(fields)) for (const v of [value].flat()) body.append(key, v)
  for (const f of files) body.append('files', f)
  return body
}

export const downloadAttachment = (ticketId: string, attachment: Attachment) =>
  download(`/tickets/${ticketId}/attachments/${attachment.id}`, attachment.name)

export const requestExport = ({ status, assignee }: TicketQuery) =>
  post<{ id: string; status: 'pending' }>('/reports/tickets', { status, ...(assignee && { assignee }) })

export interface NewTicketState extends FormErrors {
  values: Record<string, string>
  createdId?: string
}

export const emptyNewTicket: NewTicketState = { fieldErrors: {}, values: {} }

export async function createTicket(form: FormData): Promise<NewTicketState> {
  const values = {
    subject: text(form, 'subject'),
    category: text(form, 'category'),
    priority: text(form, 'priority'),
    description: text(form, 'description'),
  }
  try {
    const ticket = await postForm<Ticket>('/tickets', multipart(values, chosenFiles(form)))
    return { fieldErrors: {}, values, createdId: ticket.id }
  } catch (err) {
    return { ...toFormErrors(err), values }
  }
}

export interface ReplyState extends FormErrors {
  body?: string
}

export const emptyReply: ReplyState = { fieldErrors: {} }

// The customer form sends no visibility.
export async function sendReply(ticketId: string, form: FormData): Promise<ReplyState> {
  const body = text(form, 'body')
  const visibility = text(form, 'visibility') || 'public'
  const mentions = form.getAll('mentions').map(String)
  try {
    await postForm(`/tickets/${ticketId}/messages`, multipart({ body, visibility, mentions }, chosenFiles(form)))
    return { fieldErrors: {} }
  } catch (err) {
    return { ...toFormErrors(err), body }
  }
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Longest names first: "@Raj Kumar" isn't "@Raj".
export function findMentions(body: string, staff: { userId: string; name: string }[]) {
  let text = body
  const ids: string[] = []
  for (const s of [...staff].sort((a, b) => b.name.length - a.name.length)) {
    const tag = new RegExp(`@${escapeRegExp(s.name)}(?![\\p{L}\\p{N}])`, 'giu')
    const next = text.replace(tag, (m) => ' '.repeat(m.length))
    if (next !== text) ids.push(s.userId)
    text = next
  }
  return ids
}
