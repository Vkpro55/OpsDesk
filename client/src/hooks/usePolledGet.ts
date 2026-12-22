import { useEffect, useReducer, useState } from 'react'
import { get } from '../lib/api'
import { useOnReconnect } from './useSocket'

type Loaded<T> = { url: string } & ({ status: 'ready'; data: T } | { status: 'error' })
export type Polled<T> = { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error' }

// Answers for a URL no longer shown are dropped.
export function usePolledGet<T>(url: string, everyMs: number) {
  const [state, setState] = useState<Loaded<T>>()
  const [tick, refresh] = useReducer((n: number) => n + 1, 0)

  useEffect(() => {
    let live = true
    const load = () =>
      get<T>(url).then(
        (data) => live && setState({ url, status: 'ready', data }),
        () => live && setState((s) => (s?.url === url && s.status === 'ready' ? s : { url, status: 'error' })),
      )
    load()
    const timer = setInterval(load, everyMs)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [url, everyMs, tick])
  useOnReconnect(refresh)

  const current: Polled<T> = state?.url === url ? state : { status: 'loading' }
  return { state: current, refresh }
}
