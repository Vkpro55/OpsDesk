import { post } from '../../lib/api'
import { toFormErrors, type FormErrors } from '../../lib/formErrors'

export const STATUSES = ['open', 'in_progress', 'waiting_on_customer', 'resolved', 'closed'] as const
export type Status = (typeof STATUSES)[number]
export type Priority = 'urgent' | 'high' | 'medium' | 'low'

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
  assigneeId: string | null
  seq: number
  lastActivityAt: string
  createdAt: string
  updatedAt: string
}

export interface TicketPage {
  items: Ticket[]
  nextCursor: string | null
}

export type StatusCounts = Record<Status, number>

export type ThreadItem =
  | {
      kind: 'message'
      id: string
      authorId: string
      authorName: string | null
      body: string
      visibility: 'public' | 'internal'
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

// Same data, friendlier word for the person we're waiting on.
export const statusLabel = (status: Status, audience: Audience) =>
  audience === 'customer' && status === 'waiting_on_customer' ? 'Waiting on you' : STATUS_LABEL[status]

// The one place priorities get their labels: Low–Urgent for customers, P4–P1 for staff (ADR-018).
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

export type ThreadRow =
  | { kind: 'message'; id: string; mine: boolean; name: string; at: string; body: string }
  | { kind: 'activity'; id: string; text: string; at: string }

// What a customer sees: their description first, then messages and status changes, oldest first.
export function customerThread(ticket: Ticket, items: ThreadItem[], meId: string): ThreadRow[] {
  const rows: ThreadRow[] = [
    { kind: 'message', id: 'description', mine: true, name: 'You', at: ticket.createdAt, body: ticket.description },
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
      })
    } else if (item.type === 'status.changed') {
      const to = item.payload.to as Status
      rows.push({ kind: 'activity', id: item.id, text: `Status changed to ${statusLabel(to, 'customer')}`, at: item.createdAt })
    }
  }
  return rows
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '')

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
    const ticket = await post<Ticket>('/tickets', values)
    return { fieldErrors: {}, values, createdId: ticket.id }
  } catch (err) {
    return { ...toFormErrors(err), values }
  }
}

export interface ReplyState extends FormErrors {
  body?: string
}

export const emptyReply: ReplyState = { fieldErrors: {} }

export async function sendReply(ticketId: string, form: FormData): Promise<ReplyState> {
  const body = text(form, 'body')
  try {
    await post(`/tickets/${ticketId}/messages`, { body })
    return { fieldErrors: {} }
  } catch (err) {
    return { ...toFormErrors(err), body }
  }
}
