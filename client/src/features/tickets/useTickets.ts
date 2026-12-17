import { useActionState, useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ApiError, get, post } from '../../lib/api'
import { toFormErrors } from '../../lib/formErrors'
import {
  createTicket,
  emptyNewTicket,
  emptyReply,
  PORTAL_TABS,
  sendReply,
  type NewTicketState,
  type PortalTab,
  type ReplyState,
  type StatusCounts,
  type ThreadItem,
  type Ticket,
  type TicketPage,
} from './tickets'

const fetchPage = (tab: PortalTab, cursor?: string) =>
  get<TicketPage>(`/tickets?${new URLSearchParams({ status: PORTAL_TABS[tab].join(','), ...(cursor && { cursor }) })}`)

type PageState = { tab: PortalTab } & ({ items: Ticket[]; nextCursor: string | null } | { error: true })

// No cache library yet: switching tabs refetches.
export function useMyTickets(tab: PortalTab) {
  const [counts, setCounts] = useState<StatusCounts>()
  const [page, setPage] = useState<PageState>()
  const [loadingMore, setLoadingMore] = useState(false)

  useEffect(() => {
    get<StatusCounts>('/tickets/counts').then(setCounts, () => {})
  }, [])

  useEffect(() => {
    let live = true
    fetchPage(tab).then(
      (p) => live && setPage({ tab, ...p }),
      () => live && setPage({ tab, error: true }),
    )
    return () => {
      live = false
    }
  }, [tab])

  const current = page?.tab === tab ? page : undefined

  async function loadMore() {
    if (!current || 'error' in current || !current.nextCursor) return
    setLoadingMore(true)
    try {
      const next = await fetchPage(tab, current.nextCursor)
      setPage({ tab, items: [...current.items, ...next.items], nextCursor: next.nextCursor })
    } catch {
      setPage({ tab, error: true })
    }
    setLoadingMore(false)
  }

  return { counts, page: current, loadingMore, loadMore }
}

export function useNewTicket() {
  const navigate = useNavigate()
  return useActionState(async (_prev: NewTicketState, form: FormData) => {
    const result = await createTicket(form)
    if (result.createdId) navigate(`/portal/tickets/${result.createdId}`)
    return result
  }, emptyNewTicket)
}

type TicketState =
  | { status: 'loading' }
  | { status: 'ready'; ticket: Ticket; items: ThreadItem[] }
  | { status: 'notFound' }
  | { status: 'error' }

export function useTicket(id: string) {
  const [state, setState] = useState<TicketState>({ status: 'loading' })
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string>()

  const reload = useCallback(
    () =>
      Promise.all([get<Ticket>(`/tickets/${id}`), get<{ items: ThreadItem[] }>(`/tickets/${id}/messages`)]).then(
        ([ticket, { items }]) => setState({ status: 'ready', ticket, items }),
        (err) => setState({ status: err instanceof ApiError && err.status === 404 ? 'notFound' : 'error' }),
      ),
    [id],
  )

  useEffect(() => {
    reload()
  }, [reload])

  const [reply, replyAction, replying] = useActionState(async (_prev: ReplyState, form: FormData) => {
    const result = await sendReply(id, form)
    if (!result.formError && !Object.keys(result.fieldErrors).length) await reload()
    return result
  }, emptyReply)

  async function reopen() {
    setBusy(true)
    setActionError(undefined)
    try {
      await post(`/tickets/${id}/status`, { to: 'open' })
    } catch (err) {
      setActionError(toFormErrors(err).formError)
    }
    await reload()
    setBusy(false)
  }

  return { state, reply, replyAction, replying, reopen, busy, actionError }
}
