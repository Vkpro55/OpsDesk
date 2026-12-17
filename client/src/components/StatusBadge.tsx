import { statusLabel, type Audience, type Status } from '../features/tickets/tickets'
import { cn } from '../lib/cn'

const TONE: Record<Status, string> = {
  open: 'bg-info-bg text-info-fg',
  in_progress: 'bg-progress-bg text-progress-fg',
  waiting_on_customer: 'bg-warn-bg text-warn-fg',
  resolved: 'bg-ok-bg text-ok-fg',
  closed: 'bg-neutral-bg text-neutral-fg',
}

export function StatusBadge({ status, audience }: { status: Status; audience: Audience }) {
  return (
    <span className={cn('inline-flex h-6 shrink-0 items-center rounded px-2.5 text-label font-medium', TONE[status])}>
      {statusLabel(status, audience)}
    </span>
  )
}
