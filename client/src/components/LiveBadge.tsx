import { useSocketConnected } from '../hooks/useSocket'
import { cn } from '../lib/cn'

// Green while the socket is up, so the person knows the screen updates by
// itself. After a reconnect that caught up on missed updates, it says so.
export function LiveBadge({ missed = 0 }: { missed?: number }) {
  const connected = useSocketConnected()
  const text = !connected
    ? 'Reconnecting…'
    : missed
      ? `Reconnected · ${missed} missed ${missed === 1 ? 'update' : 'updates'} synced`
      : 'Live'
  return (
    <span
      role="status"
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-label font-medium',
        connected ? 'bg-ok-bg text-ok-fg' : 'bg-neutral-bg text-neutral-fg',
      )}
    >
      <span aria-hidden="true" className={cn('size-2 rounded-full', connected ? 'bg-ok-fg' : 'bg-fg-subtle')} />
      {text}
    </span>
  )
}
