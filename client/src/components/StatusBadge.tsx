import { statusLabel, type Audience, type Status } from '../features/tickets/tickets'
import { cn } from '../lib/cn'

const TONE: Record<Status, string> = {
  open: 'bg-info-bg text-info-fg',
  in_progress: 'bg-progress-bg text-progress-fg',
  waiting_on_customer: 'bg-neutral-bg text-neutral-fg',
  resolved: 'bg-ok-bg text-ok-fg',
  closed: 'bg-neutral-bg text-neutral-fg',
}

// "Waiting on you" is amber for the customer (their move); staff see it neutral, as in the designs.
const tone = (status: Status, audience: Audience) =>
  audience === 'customer' && status === 'waiting_on_customer' ? 'bg-warn-bg text-warn-fg' : TONE[status]

export function StatusBadge({ status, audience }: { status: Status; audience: Audience }) {
  return (
    <span className={cn('inline-flex h-6 shrink-0 items-center rounded px-2.5 text-label font-medium', tone(status, audience))}>
      {statusLabel(status, audience)}
    </span>
  )
}
