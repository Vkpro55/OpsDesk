export const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

const DAY_MS = 86_400_000
const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })

// "2 days ago", "today", "in 5 days"
export const relativeDays = (iso: string, now = Date.now()) =>
  relative.format(Math.round((new Date(iso).getTime() - now) / DAY_MS), 'day')

// "just now", "5 min ago", "3 h ago", "yesterday", "4 days ago"
export function timeAgo(iso: string, now = Date.now()) {
  const mins = Math.floor((now - new Date(iso).getTime()) / 60_000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  if (mins < 24 * 60) return `${Math.floor(mins / 60)} h ago`
  return relativeDays(iso, now)
}

const dayMonth = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })

// "24 Nov"
export const shortDate = (iso: string) => dayMonth.format(new Date(iso))

// "24 Nov, 09:12"
export const dateTime = (iso: string) => `${shortDate(iso)}, ${clock.format(new Date(iso))}`

// "09:12" today, "24 Nov, 09:12" on other days
export function messageTime(iso: string, now = new Date()) {
  const date = new Date(iso)
  return date.toDateString() === now.toDateString() ? clock.format(date) : dateTime(iso)
}

// "512 B", "182 KB", "2.4 MB"
export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join('')
