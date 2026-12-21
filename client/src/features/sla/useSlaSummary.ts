import { useCallback, useEffect, useState } from 'react'
import { useOnReconnect, useSocketEvent } from '../../hooks/useSocket'
import { get } from '../../lib/api'
import type { Range, SlaSummary } from './sla'

type State = { status: 'loading' } | { status: 'ready'; data: SlaSummary } | { status: 'error' }

// "Time left" moves with the clock, so refetch every minute too.
const TICK_MS = 60_000

// The SLA screen's data: refetched whenever a ticket in the org changes
// (queue:updated, which also carries the breach check's at-risk/breached moves).
// ponytail: one GET per ticket change; debounce if a busy org makes it chatty.
export function useSlaSummary(range: Range) {
  const [state, setState] = useState<State>({ status: 'loading' })

  const load = useCallback(
    () =>
      get<SlaSummary>(`/sla/summary?range=${range}`).then(
        (data) => setState({ status: 'ready', data }),
        () => setState((s) => (s.status === 'ready' ? s : { status: 'error' })),
      ),
    [range],
  )

  useEffect(() => {
    load()
    const timer = setInterval(load, TICK_MS)
    return () => clearInterval(timer)
  }, [load])
  useOnReconnect(load)
  useSocketEvent('queue:updated', load)

  return state
}
