import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { filtersFrom, pageSearch } from '../features/tickets/filters'

// Search in the staff header. Typing waits 300 ms, then sets ?q= on the ticket
// queue (keeping its other filters); from another page it opens the queue.
export function HeaderSearch() {
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  const onQueue = pathname === '/tickets'
  const urlQ = onQueue ? (new URLSearchParams(search).get('q') ?? '') : ''
  const [value, setValue] = useState(urlQ)
  // Follow the URL when something else changes it (a tab, Clear all, Back).
  const [seen, setSeen] = useState(urlQ)
  if (urlQ !== seen) {
    setSeen(urlQ)
    setValue(urlQ)
  }

  useEffect(() => {
    const q = value.trim()
    if (q === urlQ) return
    const timer = setTimeout(() => {
      if (onQueue) {
        const filters = filtersFrom(new URLSearchParams(search))
        delete filters.q
        navigate({ search: pageSearch({ ...filters, ...(q && { q }) }) }, { replace: true })
      } else if (q) navigate(`/tickets${pageSearch({ q })}`)
    }, 300)
    return () => clearTimeout(timer)
  }, [value, urlQ, onQueue, search, navigate])

  return (
    <label className="flex h-10 max-w-120 flex-1 items-center gap-2 rounded-md border border-fg-subtle px-3 text-fg-subtle">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <circle cx="11" cy="11" r="8" />
        <path d="m21 21-4.3-4.3" />
      </svg>
      <input
        type="search"
        aria-label="Search tickets"
        placeholder="Search tickets"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        className="min-w-0 flex-1 bg-transparent text-base text-fg outline-none"
      />
    </label>
  )
}
