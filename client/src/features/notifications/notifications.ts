import { download } from '../../lib/download'

export type NotificationType = 'assigned' | 'mentioned' | 'sla_warning' | 'sla_breached' | 'reply' | 'report_ready'

export interface AppNotification {
  id: string
  type: NotificationType
  // Ticket notifications. Null on report_ready.
  ticketId: string | null
  ticketNumber: number | null
  subject: string | null
  actorName: string | null
  // report_ready only.
  reportId: string | null
  rowCount: number | null
  readAt: string | null
  createdAt: string
}

export interface NotificationList {
  items: AppNotification[]
  unreadCount: number
}

export const NOTIFICATION_DOT: Record<NotificationType, string> = {
  sla_breached: 'bg-danger',
  sla_warning: 'bg-warn-dot',
  assigned: 'bg-primary',
  mentioned: 'bg-progress-fg',
  reply: 'bg-info-dot',
  report_ready: 'bg-ok-fg',
}

export function notificationTitle(n: AppNotification) {
  const who = n.actorName ?? 'Someone'
  switch (n.type) {
    case 'assigned':
      return n.actorName ? `${n.actorName} assigned you #${n.ticketNumber}` : `You were assigned #${n.ticketNumber}`
    case 'mentioned':
      return `${who} mentioned you in a note`
    case 'reply':
      return `${who} replied`
    case 'sla_warning':
      return `SLA at risk on #${n.ticketNumber}`
    case 'sla_breached':
      return `SLA breached on #${n.ticketNumber}`
    case 'report_ready':
      return 'Your ticket export is ready'
  }
}

// The second line: the ticket, or what the export holds.
export const notificationLine = (n: AppNotification) =>
  n.type === 'report_ready'
    ? `${n.rowCount} ${n.rowCount === 1 ? 'ticket' : 'tickets'} · CSV · click to download`
    : `#${n.ticketNumber} ${n.subject}`

export const downloadReport = (n: AppNotification) =>
  download(`/reports/${n.reportId}/download`, `tickets-${n.createdAt.slice(0, 10)}.csv`)

// The panel shows the newest 30, like GET /notifications. A live event that the
// list already has (refetched after a reconnect) is not counted twice.
export const addNotification = (list: NotificationList, n: AppNotification): NotificationList =>
  list.items.some((i) => i.id === n.id)
    ? list
    : { items: [n, ...list.items].slice(0, 30), unreadCount: list.unreadCount + (n.readAt ? 0 : 1) }

export function markRead(list: NotificationList, id: string | 'all', now: string): NotificationList {
  const hit = (n: AppNotification) => !n.readAt && (id === 'all' || n.id === id)
  const changed = list.items.filter(hit).length
  return {
    items: list.items.map((n) => (hit(n) ? { ...n, readAt: now } : n)),
    unreadCount: id === 'all' ? 0 : Math.max(list.unreadCount - changed, 0),
  }
}
