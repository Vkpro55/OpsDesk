import { clockBar, slaBadge, type Tone, type TicketSla } from '../features/sla/sla'
import { cn } from '../lib/cn'

const BADGE: Record<Tone, string> = {
  ok: 'bg-ok-bg text-ok-fg',
  warn: 'bg-warn-bg text-warn-fg',
  bad: 'bg-bad-bg text-bad-fg',
  neutral: 'bg-neutral-bg text-neutral-fg',
}
const TEXT: Record<Tone, string> = { ok: 'text-ok-fg', warn: 'text-warn-fg', bad: 'text-bad-fg', neutral: 'text-fg-muted' }
const BAR: Record<Tone, string> = { ok: 'bg-ok-fg', warn: 'bg-warn-dot', bad: 'bg-danger', neutral: 'bg-fg-subtle' }

// The queue's SLA column: "12m left", "Breached 12m", "Paused", "Met".
export function SlaBadge({ sla }: { sla: TicketSla | null | undefined }) {
  const badge = slaBadge(sla)
  if (!badge) return <span className="text-fg-subtle">—</span>
  return <span className={cn('inline-flex h-6 items-center rounded px-2.5 text-label font-medium', BADGE[badge.tone])}>{badge.text}</span>
}

// A labelled progress bar: the ticket sidebar and the SLA screen's lists.
export function SlaBar({ label, text, pct, tone }: { label?: string; text: string; pct: number; tone: Tone }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex justify-between gap-2 text-xs">
        {label && <span className="text-fg-muted">{label}</span>}
        <span className={cn('font-medium', TEXT[tone])}>{text}</span>
      </div>
      <div className="h-1.5 rounded-full bg-neutral-bg" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={label ?? text}>
        <div className={cn('h-1.5 rounded-full', BAR[tone])} style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

// Both clocks of a ticket, for the sidebar.
export function SlaBars({ sla }: { sla: TicketSla }) {
  return (
    <>
      {(['firstResponse', 'resolution'] as const).map((name) => {
        const bar = clockBar(sla[name])
        return (
          <SlaBar key={name} label={name === 'firstResponse' ? 'First response' : 'Resolution'} text={bar.label} pct={bar.pct} tone={bar.tone} />
        )
      })}
    </>
  )
}
