import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { LiveBadge } from '../components/LiveBadge'
import { PageHeader } from '../components/PageHeader'
import { SlaBar } from '../components/SlaBadge'
import { FormError } from '../components/ui/FormError'
import { Select } from '../components/ui/Select'
import {
  changeText,
  minutes,
  percent,
  RANGES,
  timeLeft,
  type LiveSlaTicket,
  type Range,
} from '../features/sla/sla'
import { useSlaSummary } from '../features/sla/useSlaSummary'
import { priorityLabel } from '../features/tickets/tickets'
import { cn } from '../lib/cn'

const DEFINITION =
  'Compliance = resolved tickets finished by their due time ÷ all resolved tickets in the range. Business hours only.'

function Stat({ label, value, note, tone, title }: { label: string; value: string; note: string; tone?: string; title?: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-lg bg-surface p-4 shadow-card" title={title}>
      <span className="text-xs text-fg-muted">{label}</span>
      <span className={cn('text-3xl font-semibold', tone)}>{value}</span>
      <span className="text-xs text-fg-subtle">{note}</span>
    </div>
  )
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4 rounded-lg bg-surface p-5 shadow-card">
      <h2 className="text-[15px] leading-[22px] font-semibold">{title}</h2>
      {children}
    </section>
  )
}

function LiveList({ items, empty }: { items: LiveSlaTicket[]; empty: string }) {
  if (!items.length) return <p className="text-sm text-fg-muted">{empty}</p>
  return (
    <ul className="flex flex-col gap-4">
      {items.map((t) => (
        <li key={t.id}>
          <Link to={`/tickets/${t.id}`} className="flex flex-col gap-1.5 text-fg no-underline hover:text-fg">
            <span className="flex gap-2 text-sm">
              <span className="font-medium">#{t.number}</span>
              <span className="min-w-0 flex-1 truncate text-fg-muted">{t.subject}</span>
            </span>
            <SlaBar
              text={`${t.clock === 'firstResponse' ? 'First response' : 'Resolution'} · ${timeLeft(t.leftMin)}`}
              pct={Math.min(100, t.usedPct)}
              tone={t.state === 'breached' ? 'bad' : 'warn'}
            />
            <span className="text-xs text-fg-subtle">
              {t.assigneeName ?? 'Unassigned'} · {priorityLabel(t.priority, 'staff')}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  )
}

const th = 'py-2 text-xs font-medium text-fg-subtle'
const td = 'border-t border-border py-2.5'

export function Sla() {
  const [range, setRange] = useState<Range>('30d')
  const state = useSlaSummary(range)
  const days = RANGES.find((r) => r.id === range)!.days

  return (
    <>
      <PageHeader
        title="SLA"
        actions={
          <>
            <LiveBadge />
            <Select aria-label="Range" value={range} onChange={(e) => setRange(e.target.value as Range)}>
              {RANGES.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </Select>
          </>
        }
      />
      {state.status === 'error' && <FormError message="We couldn't load the SLA numbers. Refresh the page to try again." />}
      {state.status === 'ready' && (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Stat
              label="Compliance"
              value={percent(state.data.compliance)}
              note={changeText(state.data.compliance, state.data.previousCompliance, days)}
              title={DEFINITION}
            />
            <Stat label="At risk now" value={String(state.data.atRiskCount)} note="Past 80% of their target" tone="text-warn-fg" />
            <Stat label="Breached now" value={String(state.data.breachedCount)} note="Past 100%, still open" tone="text-bad-fg" />
            <Stat
              label="Avg first response"
              value={state.data.avgFirstResponseMin === null ? '—' : minutes(state.data.avgFirstResponseMin)}
              note="Business time"
            />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title="At risk">
              <LiveList items={state.data.atRisk} empty="Nothing at risk right now." />
            </Panel>
            <Panel title="Breached">
              <LiveList items={state.data.breached} empty="No open ticket is past its target." />
            </Panel>
          </div>

          <Panel title="Compliance by priority">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr>
                  <th className={th}>Priority</th>
                  <th className={cn(th, 'max-sm:hidden')}>Target</th>
                  <th className={cn(th, 'text-right')}>Resolved</th>
                  <th className={cn(th, 'text-right')}>Breached</th>
                  <th className={cn(th, 'text-right')} title={DEFINITION}>
                    Compliance
                  </th>
                </tr>
              </thead>
              <tbody>
                {state.data.byPriority.map((p) => (
                  <tr key={p.priority}>
                    <td className={cn(td, 'font-medium')}>
                      {priorityLabel(p.priority, 'staff')} · {priorityLabel(p.priority, 'customer')}
                    </td>
                    <td className={cn(td, 'text-fg-muted max-sm:hidden')}>
                      {minutes(p.firstResponseMins)} / {minutes(p.resolutionMins)}
                    </td>
                    <td className={cn(td, 'text-right')}>{p.resolved}</td>
                    <td className={cn(td, 'text-right')}>{p.breached}</td>
                    <td className={cn(td, 'text-right font-medium')}>{percent(p.compliance)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <span className="text-xs text-fg-subtle">{DEFINITION}</span>
          </Panel>
        </>
      )}
    </>
  )
}
