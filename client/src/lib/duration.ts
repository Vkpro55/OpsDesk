// SLA durations: stored as business minutes, typed as "1d 2h 30m". dayMins = one business day.
const PATTERN = /^(?:(\d+)\s*d)?\s*(?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?$/i

export function parseDuration(text: string, dayMins: number): number | null {
  const match = PATTERN.exec(text.trim())
  if (!match || !text.trim()) return null
  const [, d = '0', h = '0', m = '0'] = match
  return Number(d) * dayMins + Number(h) * 60 + Number(m)
}

export function formatDuration(mins: number, dayMins: number): string {
  const d = Math.floor(mins / dayMins)
  const h = Math.floor((mins % dayMins) / 60)
  const m = mins % 60
  const parts = [d && `${d}d`, h && `${h}h`, m && `${m}m`].filter(Boolean)
  return parts.join(' ') || '0m'
}
