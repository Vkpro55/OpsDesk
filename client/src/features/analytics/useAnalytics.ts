import { useCallback, useEffect, useState } from 'react'
import { useOnReconnect } from '../../hooks/useSocket'
import { get } from '../../lib/api'
import type { Analytics, AnalyticsRange } from './analytics'

type State = { status: 'loading' } | { status: 'ready'; data: Analytics } | { status: 'error' }

// The numbers change only when the precompute job runs (every 15 min), so a
// refetch every 5 minutes is plenty; the server answers from its cache.
const REFRESH_MS = 5 * 60_000

export function useAnalytics(range: AnalyticsRange) {
  const [state, setState] = useState<State>({ status: 'loading' })

  const load = useCallback(
    () =>
      get<Analytics>(`/analytics?range=${range}`).then(
        (data) => setState({ status: 'ready', data }),
        () => setState((s) => (s.status === 'ready' ? s : { status: 'error' })),
      ),
    [range],
  )

  useEffect(() => {
    load()
    const timer = setInterval(load, REFRESH_MS)
    return () => clearInterval(timer)
  }, [load])
  useOnReconnect(load)

  return state
}
