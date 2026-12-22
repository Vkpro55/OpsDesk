import { useSearchParams } from 'react-router-dom'
import { PageHeader } from '../components/PageHeader'
import { Panel, Stat } from '../components/Panel'
import { FormError } from '../components/ui/FormError'
import { Select } from '../components/ui/Select'
import { barPct, heatGrid, shareText, weekLabel, type Analytics as AnalyticsData } from '../features/analytics/analytics'
import { minutes, percent, RANGES } from '../features/sla/sla'
import { priorityLabel } from '../features/tickets/tickets'
import { usePolledGet } from '../hooks/usePolledGet'
import { cn } from '../lib/cn'
import { capitalize, timeAgo } from '../lib/format'

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
// The precompute job runs every 15 min.
const REFRESH_MS = 5 * 60_000

function Bars({ rows, empty }: { rows: { label: string; value: string; pct: number }[]; empty: string }) {
  if (!rows.length) return <p className="text-sm text-fg-muted">{empty}</p>
  return (
    <ul className="flex flex-col gap-2.5">
      {rows.map((r) => (
        <li key={r.label} className="flex flex-col gap-1">
          <span className="flex justify-between text-label">
            <span>{r.label}</span>
            <span className="text-fg-muted">{r.value}</span>
          </span>
          <span className="block h-1.5 rounded-full bg-neutral-bg">
            <span className="block h-1.5 rounded-full bg-primary" style={{ width: `${r.pct}%` }} />
          </span>
        </li>
      ))}
    </ul>
  )
}

const th = 'py-1.5 text-xs font-medium text-fg-subtle'
const td = 'border-t border-border py-2'

export function Analytics() {
  const [params, setParams] = useSearchParams()
  const range = RANGES.find((r) => r.id === params.get('range'))?.id ?? '30d'
  const { state } = usePolledGet<AnalyticsData>(`/analytics?range=${range}`, REFRESH_MS)
  const label = RANGES.find((r) => r.id === range)!.label

  return (
    <>
      <PageHeader
        title="Analytics"
        actions={
          <>
            {state.status === 'ready' && (
              <span className="text-xs text-fg-subtle">Pre-computed · refreshed {timeAgo(state.data.computedAt)}</span>
            )}
            <Select aria-label="Range" value={range} onChange={(e) => setParams({ range: e.target.value })}>
              {RANGES.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </Select>
          </>
        }
      />
      {state.status === 'loading' && (
        <p role="status" className="text-sm text-fg-subtle">
          Loading analytics…
        </p>
      )}
      {state.status === 'error' && <FormError message="We couldn't load analytics. Refresh the page to try again." />}
      {state.status === 'ready' &&
        (() => {
          const d = state.data
          const maxDay = Math.max(0, ...d.byDay.map((x) => x.count))
          const every = Math.ceil(d.byDay.length / 15) // at most ~15 day labels
          const maxCategory = Math.max(0, ...d.byCategory.map((x) => x.count))
          const maxPriority = Math.max(0, ...d.byPriority.map((x) => x.count))
          const heat = heatGrid(d.heatmap)
          return (
            <>
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                <Stat label="Tickets created" value={d.totals.created.toLocaleString()} note={label} />
                <Stat label="Resolved" value={d.totals.resolved.toLocaleString()} note={shareText(d.totals.resolved, d.totals.created)} />
                <Stat
                  label="Median resolution"
                  value={d.totals.medianResolutionMin === null ? '—' : minutes(d.totals.medianResolutionMin)}
                  note="Business time, waiting on customer not counted"
                />
                <Stat label="Satisfaction" value="—" note="Survey not built yet" />
              </div>

              <Panel title="Tickets created per day">
                <div className="flex h-40 items-end gap-1" role="img" aria-label={`Tickets created per day, ${label.toLowerCase()}`}>
                  {d.byDay.map((x, i) => {
                    const today = i === d.byDay.length - 1
                    return (
                      <div key={x.date} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1" title={`${x.date}: ${x.count}`}>
                        {d.byDay.length <= 31 && <span className="text-[11px] text-fg-subtle">{x.count}</span>}
                        <span
                          className={cn('w-full rounded-t', today ? 'bg-primary' : 'bg-primary/30')}
                          style={{ height: `${barPct(x.count, maxDay) * 0.75}%` }}
                        />
                        <span className="h-4 text-[11px] text-fg-subtle">
                          {(d.byDay.length - 1 - i) % every === 0 ? Number(x.date.slice(8)) : ''}
                        </span>
                      </div>
                    )
                  })}
                </div>
              </Panel>

              <div className="grid gap-4 lg:grid-cols-3">
                <Panel title="By category">
                  <Bars
                    empty="No tickets in this range."
                    rows={d.byCategory.map((x) => ({ label: capitalize(x.category), value: String(x.count), pct: barPct(x.count, maxCategory) }))}
                  />
                </Panel>
                <Panel title="By priority">
                  <Bars
                    empty="No tickets in this range."
                    rows={d.byPriority.map((x) => ({
                      label: `${priorityLabel(x.priority, 'staff')} · ${priorityLabel(x.priority, 'customer')}`,
                      value: String(x.count),
                      pct: barPct(x.count, maxPriority),
                    }))}
                  />
                </Panel>
                <Panel title="SLA compliance by week">
                  <Bars
                    empty="Nothing resolved in the last 8 weeks."
                    rows={d.slaTrend.map((w) => ({
                      label: weekLabel(w.weekStart),
                      value: percent(w.compliance),
                      pct: Math.round((w.compliance ?? 0) * 100),
                    }))}
                  />
                </Panel>
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                <Panel title="Agent performance">
                  <table className="w-full border-collapse text-sm">
                    <thead>
                      <tr className="text-left">
                        <th className={th}>Agent</th>
                        <th className={cn(th, 'text-right')}>Resolved</th>
                        <th className={cn(th, 'text-right')}>Median time</th>
                        <th className={cn(th, 'text-right')}>CSAT</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.agents.length === 0 && (
                        <tr>
                          <td colSpan={4} className={cn(td, 'text-fg-muted')}>
                            Nothing resolved in this range.
                          </td>
                        </tr>
                      )}
                      {d.agents.map((a) => (
                        <tr key={a.userId}>
                          <td className={cn(td, 'font-medium')}>{a.name ?? 'Former member'}</td>
                          <td className={cn(td, 'text-right')}>{a.resolved}</td>
                          <td className={cn(td, 'text-right')}>{a.medianResolutionMin === null ? '—' : minutes(a.medianResolutionMin)}</td>
                          <td className={cn(td, 'text-right text-fg-subtle')}>—</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <span className="text-xs text-fg-subtle">CSAT shows "—" until the satisfaction survey is built.</span>
                </Panel>

                <Panel title={`Peak hours (${d.timezone})`}>
                  <div className="flex flex-col gap-0.75" role="img" aria-label="Tickets created by weekday and hour; darker is busier">
                    {heat.grid.map((hours, day) => (
                      <div key={day} className="flex items-center gap-0.75">
                        <span className="w-8 shrink-0 text-[11px] text-fg-subtle">{WEEKDAYS[day]}</span>
                        {hours.map((n, hour) => (
                          <span
                            key={hour}
                            title={`${WEEKDAYS[day]} ${String(hour).padStart(2, '0')}:00 · ${n}`}
                            className={cn('h-5 min-w-0 flex-1 rounded-[3px]', n ? 'bg-primary' : 'bg-neutral-bg')}
                            style={n ? { opacity: 0.15 + 0.85 * (n / heat.max) } : undefined}
                          />
                        ))}
                      </div>
                    ))}
                    <div className="flex justify-between pl-8.75 text-[11px] text-fg-subtle">
                      <span>00:00</span>
                      <span>06:00</span>
                      <span>12:00</span>
                      <span>18:00</span>
                      <span>23:00</span>
                    </div>
                  </div>
                </Panel>
              </div>
            </>
          )
        })()}
    </>
  )
}
