// SLA wording for badges, bars and the SLA screen. The server sends leftMin and
// usedPct per clock: no business-hours math here (it lives in server sla.ts).

export type ClockState = 'on_track' | 'at_risk' | 'breached' | 'met' | 'paused'
export type Tone = 'ok' | 'warn' | 'bad' | 'neutral'

export interface SlaClock {
  targetMin: number
  warnAt: string
  dueAt: string
  metAt: string | null
  state: ClockState
  usedMin: number | null
  // Null once the clock has stopped (met or late).
  leftMin: number | null
  usedPct: number | null
}

export interface TicketSla {
  firstResponse: SlaClock
  resolution: SlaClock & { remainingMin: number | null }
}

// "12m", "1h 26m", "26h" (business time, so no days: a day's length is the org's).
export function minutes(m: number) {
  const abs = Math.round(Math.abs(m))
  const h = Math.floor(abs / 60)
  const rest = abs % 60
  if (!h) return `${rest}m`
  return rest && h < 10 ? `${h}h ${rest}m` : `${h}h`
}

// "38m left" / "12m over"
export const timeLeft = (leftMin: number) => (leftMin < 0 ? `${minutes(leftMin)} over` : `${minutes(leftMin)} left`)

// The queue's SLA column: the one thing to act on first.
export function slaBadge(sla: TicketSla | null | undefined): { text: string; tone: Tone } | null {
  if (!sla) return null
  const running = [sla.firstResponse, sla.resolution].filter((c) => c.leftMin !== null && c.state !== 'paused')
  const over = running.filter((c) => c.state === 'breached').sort((a, b) => a.leftMin! - b.leftMin!)[0]
  if (over) return { text: `Breached ${minutes(over.leftMin!)}`, tone: 'bad' }
  const next = running.sort((a, b) => a.leftMin! - b.leftMin!)[0]
  if (next) return { text: timeLeft(next.leftMin!), tone: next.state === 'at_risk' ? 'warn' : 'neutral' }
  if (sla.resolution.state === 'paused') return { text: 'Paused', tone: 'neutral' }
  return sla.resolution.state === 'met' ? { text: 'Met', tone: 'ok' } : { text: 'Breached', tone: 'bad' }
}

// One bar in the ticket sidebar: "Met · 22m", "82% · 1h 26m left", "Paused · 3h left".
export function clockBar(c: SlaClock): { label: string; pct: number; tone: Tone } {
  if (c.leftMin === null)
    return c.state === 'met'
      ? { label: `Met · ${minutes(c.usedMin ?? 0)}`, pct: 100, tone: 'ok' }
      : { label: `Late · ${minutes((c.usedMin ?? c.targetMin) - c.targetMin)} over`, pct: 100, tone: 'bad' }
  const pct = Math.min(100, Math.max(0, c.usedPct ?? 0))
  if (c.state === 'paused') return { label: `Paused · ${timeLeft(c.leftMin)}`, pct, tone: 'neutral' }
  if (c.leftMin < 0) return { label: `Breached · ${timeLeft(c.leftMin)}`, pct: 100, tone: 'bad' }
  return { label: `${c.usedPct}% · ${timeLeft(c.leftMin)}`, pct, tone: c.state === 'at_risk' ? 'warn' : 'neutral' }
}

// "92.4%", or "—" when nothing was resolved in the range.
export const percent = (rate: number | null) => (rate === null ? '—' : `${(rate * 100).toFixed(1)}%`)

// "+1.8 pts vs previous 30 days"
export function changeText(now: number | null, before: number | null, days: number) {
  if (now === null || before === null) return `No resolved tickets to compare in the previous ${days} days`
  const pts = (now - before) * 100
  return `${pts >= 0 ? '+' : '−'}${Math.abs(pts).toFixed(1)} pts vs previous ${days} days`
}

export type Range = '7d' | '30d' | '90d'
export const RANGES: { id: Range; label: string; days: number }[] = [
  { id: '7d', label: 'Last 7 days', days: 7 },
  { id: '30d', label: 'Last 30 days', days: 30 },
  { id: '90d', label: 'Last 90 days', days: 90 },
]

export interface LiveSlaTicket {
  id: string
  number: number
  subject: string
  priority: 'urgent' | 'high' | 'medium' | 'low'
  assigneeName: string | null
  clock: 'firstResponse' | 'resolution'
  state: 'at_risk' | 'breached'
  leftMin: number
  usedPct: number
}

// GET /sla/summary
export interface SlaSummary {
  range: Range
  compliance: number | null
  previousCompliance: number | null
  resolved: number
  atRiskCount: number
  breachedCount: number
  avgFirstResponseMin: number | null
  atRisk: LiveSlaTicket[]
  breached: LiveSlaTicket[]
  byPriority: {
    priority: LiveSlaTicket['priority']
    firstResponseMins: number
    resolutionMins: number
    resolved: number
    breached: number
    compliance: number | null
  }[]
}
