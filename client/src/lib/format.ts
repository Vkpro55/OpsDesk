export const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

const DAY_MS = 86_400_000
const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })

// "2 days ago", "today", "in 5 days"
export const relativeDays = (iso: string, now = Date.now()) =>
  relative.format(Math.round((new Date(iso).getTime() - now) / DAY_MS), 'day')

export const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join('')
