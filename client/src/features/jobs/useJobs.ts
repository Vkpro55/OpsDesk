import { useCallback, useEffect, useState } from 'react'
import { del, get, post } from '../../lib/api'
import { toFormErrors } from '../../lib/formErrors'
import type { JobsOverview, QueueTab } from './jobs'

type State = { status: 'loading' } | { status: 'ready'; data: JobsOverview } | { status: 'error' }

// Polled: jobs change in the worker, which has no socket events for this screen.
const POLL_MS = 3000

export function useJobs() {
  const [state, setState] = useState<State>({ status: 'loading' })
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string>()

  const load = useCallback(
    () =>
      get<JobsOverview>('/admin/jobs').then(
        (data) => setState({ status: 'ready', data }),
        () => setState((s) => (s.status === 'ready' ? s : { status: 'error' })),
      ),
    [],
  )

  useEffect(() => {
    load()
    const timer = setInterval(load, POLL_MS)
    return () => clearInterval(timer)
  }, [load])

  // A dead-letter row's id is its dead-letter record, which the server finds under 'dead-letter'.
  async function act(tab: QueueTab, row: { id: string; queue: string }, action: 'retry' | 'discard') {
    const path = `/admin/jobs/${tab === 'deadLetter' ? 'dead-letter' : row.queue}/${encodeURIComponent(row.id)}`
    setBusy(true)
    setActionError(undefined)
    try {
      await (action === 'retry' ? post(`${path}/retry`, {}) : del(path))
    } catch (err) {
      setActionError(toFormErrors(err).formError ?? 'Something went wrong. Please try again.')
    }
    await load()
    setBusy(false)
  }

  return { state, busy, actionError, act }
}
