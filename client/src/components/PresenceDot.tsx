import { PRESENCE_LABEL, type Presence } from '../features/presence/presence'
import { cn } from '../lib/cn'

const DOT: Record<Presence, string> = {
  online: 'bg-ok-fg',
  away: 'bg-warn-border',
  offline: 'bg-border-strong',
}

// A colored dot, with the word next to it unless `label` is false (then it's in the tooltip).
export function PresenceDot({
  status,
  label = true,
  className,
}: {
  status: Presence
  label?: boolean
  className?: string
}) {
  return (
    <span
      className={cn('inline-flex items-center gap-1.5 text-label text-fg-muted', className)}
      title={PRESENCE_LABEL[status]}
    >
      <span aria-hidden="true" className={cn('size-2 shrink-0 rounded-full', DOT[status])} />
      <span className={cn(!label && 'sr-only')}>{PRESENCE_LABEL[status]}</span>
    </span>
  )
}
