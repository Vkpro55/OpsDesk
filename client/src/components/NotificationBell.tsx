import { useId, useRef, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import {
  downloadReport,
  NOTIFICATION_DOT,
  notificationLine,
  notificationTitle,
  type AppNotification,
} from '../features/notifications/notifications'
import { useNotifications } from '../features/notifications/useNotifications'
import { cn } from '../lib/cn'
import { timeAgo } from '../lib/format'

// A native popover: the browser handles Escape, clicking outside and the top layer.
export function NotificationBell() {
  const { items, unreadCount, read } = useNotifications()
  const panelId = useId()
  const panel = useRef<HTMLElement>(null)

  return (
    <>
      <button
        type="button"
        popoverTarget={panelId}
        aria-label={unreadCount ? `Notifications, ${unreadCount} unread` : 'Notifications'}
        className="relative grid size-10 place-items-center rounded-md bg-neutral-bg text-fg"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
        {unreadCount > 0 && (
          <span aria-hidden="true" className="absolute top-2 right-2 size-2 rounded-full bg-danger ring-2 ring-neutral-bg" />
        )}
      </button>

      <section
        ref={panel}
        id={panelId}
        popover="auto"
        aria-label="Notifications"
        className="fixed inset-auto top-16 right-4 m-0 w-[min(400px,calc(100vw-2rem))] flex-col rounded-lg border border-border bg-surface p-0 text-fg shadow-popover open:flex"
      >
        <div className="flex items-center border-b border-border px-4 py-3">
          <h2 className="flex-1 text-base font-semibold">Notifications</h2>
          <button
            type="button"
            disabled={!unreadCount}
            onClick={() => read('all')}
            className="text-label font-medium text-primary hover:text-primary-hover disabled:text-fg-disabled"
          >
            Mark all read
          </button>
        </div>
        <ul className="max-h-[70vh] overflow-y-auto">
          {items.map((n) => (
            <li key={n.id} className="border-b border-border">
              <Item
                n={n}
                onOpen={() => {
                  if (!n.readAt) read(n.id)
                  panel.current?.hidePopover()
                }}
              >
                <span
                  aria-hidden="true"
                  className={cn('mt-1.5 size-2 shrink-0 rounded-full', n.readAt ? 'bg-border-strong' : NOTIFICATION_DOT[n.type])}
                />
                <span className="flex flex-1 flex-col gap-0.5">
                  <span className={cn('text-sm text-fg', !n.readAt && 'font-medium')}>
                    {notificationTitle(n)}
                    {!n.readAt && <span className="sr-only"> (unread)</span>}
                  </span>
                  <span className="text-xs text-fg-muted">{notificationLine(n)}</span>
                </span>
                <span className="text-xs whitespace-nowrap text-fg-subtle">{timeAgo(n.createdAt)}</span>
              </Item>
            </li>
          ))}
        </ul>
        {items.length === 0 && <p className="px-4 pt-6 pb-2 text-center text-sm text-fg-muted">You're all caught up.</p>}
        <p className="px-4 py-3 text-center text-xs text-fg-subtle">Notifications older than 30 days are cleared.</p>
      </section>
    </>
  )
}

// A ticket notification opens the ticket; an export downloads its CSV.
function Item({ n, onOpen, children }: { n: AppNotification; onOpen: () => void; children: ReactNode }) {
  const className = cn('flex w-full gap-3 px-4 py-3 text-left no-underline', n.readAt ? 'bg-canvas' : 'bg-surface')
  if (n.type === 'report_ready')
    return (
      <button
        type="button"
        onClick={() => {
          onOpen()
          downloadReport(n).catch(() => alert("Couldn't download the export. It may be older than 7 days."))
        }}
        className={className}
      >
        {children}
      </button>
    )
  return (
    <Link to={`/tickets/${n.ticketId}`} onClick={onOpen} className={className}>
      {children}
    </Link>
  )
}
