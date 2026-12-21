import type { Priority } from '../tickets/tickets'

export type AnalyticsRange = '7d' | '30d' | '90d'

// GET /analytics (docs/api.md). Dates are the org's local days, 'YYYY-MM-DD'.
export interface Analytics {
  range: AnalyticsRange
  from: string
  to: string
  timezone: string
  computedAt: string
  totals: { created: number; resolved: number; medianResolutionMin: number | null }
  byDay: { date: string; count: number }[]
  byCategory: { category: string; count: number }[]
  byPriority: { priority: Priority; count: number }[]
  slaTrend: { weekStart: string; resolved: number; met: number; compliance: number | null }[]
  agents: { userId: string; name: string | null; resolved: number; medianResolutionMin: number | null }[]
  heatmap: { day: number; hour: number; count: number }[]
}

// ISO week number of a Monday ('2026-11-16' → 'W47').
export function weekLabel(monday: string) {
  const d = new Date(`${monday}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 3) // that week's Thursday decides the ISO year
  const jan1 = Date.UTC(d.getUTCFullYear(), 0, 1)
  return `W${Math.floor((d.getTime() - jan1) / 86_400_000 / 7) + 1}`
}

// Share of the largest value, for bar lengths (0–100).
export const barPct = (n: number, max: number) => (max ? Math.round((n / max) * 100) : 0)

// 7 rows (Monday first) × 24 hours, and the busiest cell.
export function heatGrid(cells: Analytics['heatmap']) {
  const grid = Array.from({ length: 7 }, () => Array<number>(24).fill(0))
  for (const c of cells) grid[c.day - 1]![c.hour] = c.count
  return { grid, max: Math.max(0, ...cells.map((c) => c.count)) }
}

// "94% of created"
export const shareText = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}% of created` : 'Nothing created')
