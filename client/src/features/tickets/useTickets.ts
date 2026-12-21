import { useActionState, useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useOnReconnect, useSocketEvent, useTicketChannel } from '../../hooks/useSocket'
import { ApiError, get, patch, post } from '../../lib/api'
import { toFormErrors } from '../../lib/formErrors'
import { useSession } from '../auth/session'
import {
  applyAttachmentUpdate,
  applyLiveEvent,
  applyReplay,
  candidatesUrl,
  matchesTab,
  upsertQueueRow,
  type AttachmentUpdate,
  type JoinAck,
  type LiveEvent,
  createTicket,
  emptyNewTicket,
  emptyReply,
  PORTAL_TABS,
  requestExport,
  sendReply,
  STAFF_TABS,
  ticketsUrl,
  type NewTicketState,
  type PortalTab,
  type RelateMode,
  type ReplyState,
  type StaffTab,
  type Status,
  type StatusCounts,
  type ThreadItem,
  type Ticket,
  type TicketEdit,
  type TicketPage,
  type TicketQuery,
} from './tickets'

const fetchPage = (tab: PortalTab, cursor?: string) =>
  get<TicketPage>(ticketsUrl({ status: PORTAL_TABS[tab] }, cursor))

const useCounts = () => {
  const [counts, setCounts] = useState<StatusCounts>()
  const refresh = useCallback(() => {
    get<StatusCounts>('/tickets/counts').then(setCounts, () => {})
  }, [])
  useEffect(refresh, [refresh])
  return [counts, refresh] as const
}

// Previous/Next keep a stack of cursors: the top one is the page on screen.
// queue:updated moves changed tickets in place; `fresh` marks rows that arrived live.
export function useStaffTickets(tab: StaffTab) {
  const [counts, refreshCounts] = useCounts()
  const meId = useSession().session!.user.id
  const [cursors, setCursors] = useState<{ tab: StaffTab; stack: (string | undefined)[] }>({ tab, stack: [undefined] })
  const stack = cursors.tab === tab ? cursors.stack : [undefined]
  const cursor = stack.at(-1)
  const key = `${tab}|${cursor ?? ''}`
  const [page, setPage] = useState<{ key: string; fresh?: string[] } & (TicketPage | { error: true })>()

  // ponytail: one counts query per queue event; debounce if busy orgs make it chatty.
  useSocketEvent<{ ticket: Ticket }>('queue:updated', ({ ticket }) => {
    setPage((prev) => {
      if (!prev || 'error' in prev || prev.key !== key) return prev
      const items = upsertQueueRow(prev.items, ticket, matchesTab(ticket, tab, meId), !cursor)
      const isNew = !prev.items.some((t) => t.id === ticket.id) && items.some((t) => t.id === ticket.id)
      return { ...prev, items, fresh: isNew ? [...(prev.fresh ?? []), ticket.id] : prev.fresh }
    })
    refreshCounts()
  })

  // Bumped after a reconnect, to refetch what queue events were missed.
  const [version, setVersion] = useState(0)
  useOnReconnect(() => {
    setVersion((v) => v + 1)
    refreshCounts()
  })

  useEffect(() => {
    let live = true
    get<TicketPage>(ticketsUrl(STAFF_TABS[tab].query, cursor)).then(
      (p) => live && setPage({ key: `${tab}|${cursor ?? ''}`, ...p }),
      () => live && setPage({ key: `${tab}|${cursor ?? ''}`, error: true }),
    )
    return () => {
      live = false
    }
  }, [tab, cursor, version])

  const current = page?.key === key ? page : undefined
  const nextCursor = current && 'items' in current ? current.nextCursor : null

  return {
    counts,
    page: current,
    pageNumber: stack.length,
    next: nextCursor ? () => setCursors({ tab, stack: [...stack, nextCursor] }) : undefined,
    previous: stack.length > 1 ? () => setCursors({ tab, stack: stack.slice(0, -1) }) : undefined,
  }
}

type PageState = { tab: PortalTab } & ({ items: Ticket[]; nextCursor: string | null } | { error: true })

// No cache library yet: switching tabs refetches.
export function useMyTickets(tab: PortalTab) {
  const [counts, refreshCounts] = useCounts()
  const [page, setPage] = useState<PageState>()
  const [loadingMore, setLoadingMore] = useState(false)

  const [version, setVersion] = useState(0)
  useOnReconnect(() => {
    setVersion((v) => v + 1)
    refreshCounts()
  })

  useEffect(() => {
    let live = true
    fetchPage(tab).then(
      (p) => live && setPage({ tab, ...p }),
      () => live && setPage({ tab, error: true }),
    )
    return () => {
      live = false
    }
  }, [tab, version])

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

// Export CSV on the queue: the job runs in the background; the bell brings the file.
export function useTicketExport() {
  const [state, setState] = useState<'idle' | 'sending' | 'started' | 'failed'>('idle')
  const start = (query: TicketQuery) => {
    setState('sending')
    requestExport(query).then(
      () => setState('started'),
      () => setState('failed'),
    )
  }
  return [state, start] as const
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

// Live: socket events apply on top of the REST state by seq (applyLiveEvent).
// The ref holds the latest state for socket handlers, which run outside render.
export function useTicket(id: string) {
  const [state, setState] = useState<TicketState>({ status: 'loading' })
  const latest = useRef(state)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string>()

  const show = useCallback((next: TicketState) => {
    latest.current = next
    setState(next)
  }, [])

  const reload = useCallback(
    () =>
      Promise.all([get<Ticket>(`/tickets/${id}`), get<{ items: ThreadItem[] }>(`/tickets/${id}/messages`)]).then(
        ([ticket, { items }]) => {
          const cur = latest.current
          // A socket event already moved us past this response: keep the newer state.
          if (cur.status === 'ready' && cur.ticket.id === ticket.id && cur.ticket.seq > ticket.seq) return
          show({ status: 'ready', ticket, items })
        },
        (err) => show({ status: err instanceof ApiError && err.status === 404 ? 'notFound' : 'error' }),
      ),
    [id, show],
  )

  useEffect(() => {
    reload()
  }, [reload])

  // How many updates the last reconnect caught up on, for the "Reconnected" pill.
  const [missed, setMissed] = useState(0)
  const ready = () => {
    const cur = latest.current
    return cur.status === 'ready' && cur.ticket.id === id ? cur : undefined
  }

  const resync = useTicketChannel<LiveEvent, JoinAck>(id, {
    lastSeq: () => ready()?.ticket.seq,
    onEvent: (event) => {
      const cur = ready()
      if (!cur) return
      const next = applyLiveEvent(cur, event)
      if (next === 'resync') resync()
      else if (next !== 'ignore') show({ status: 'ready', ...next })
    },
    onReplay: (ack, reconnected) => {
      const cur = ready()
      if (!cur) return
      const next = applyReplay(cur, ack)
      if (next === 'resync') return void reload()
      show({ status: 'ready', ticket: next.ticket, items: next.items })
      if (reconnected && next.missed) {
        setMissed(next.missed)
        setTimeout(() => setMissed(0), 6000)
      }
    },
  })

  useSocketEvent<AttachmentUpdate>('attachment:updated', (update) => {
    const cur = ready()
    if (cur && update.ticketId === id) show({ status: 'ready', ...applyAttachmentUpdate(cur, update) })
  })

  const [reply, replyAction, replying] = useActionState(async (_prev: ReplyState, form: FormData) => {
    const result = await sendReply(id, form)
    if (!result.formError && !Object.keys(result.fieldErrors).length) await reload()
    return result
  }, emptyReply)

  // Returns the error message, if any, for callers that show it in place (the merge dialog).
  async function run(change: () => Promise<unknown>) {
    setBusy(true)
    setActionError(undefined)
    let error: string | undefined
    try {
      await change()
    } catch (err) {
      error = toFormErrors(err).formError ?? 'Something went wrong. Please try again.'
    }
    setActionError(error)
    await reload()
    setBusy(false)
    return error
  }

  return {
    state,
    missed,
    reply,
    replyAction,
    replying,
    busy,
    actionError,
    move: (to: Status) => run(() => post(`/tickets/${id}/status`, { to })),
    assign: (assigneeId: string | null) => run(() => post(`/tickets/${id}/assign`, { assigneeId })),
    edit: (change: TicketEdit) => run(() => patch(`/tickets/${id}`, change)),
    relate: (mode: RelateMode, otherId: string) =>
      run(() =>
        mode === 'merge'
          ? post(`/tickets/${id}/merge`, { targetId: otherId })
          : post(`/tickets/${id}/links`, { ticketId: otherId }),
      ),
  }
}

type Candidates = { key: string } & ({ items: Ticket[] } | { error: true })

export function useCandidates(requesterId: string, mode: RelateMode) {
  const key = `${requesterId}|${mode}`
  const [page, setPage] = useState<Candidates>()
  useEffect(() => {
    let live = true
    get<TicketPage>(candidatesUrl(requesterId, mode)).then(
      (p) => live && setPage({ key: `${requesterId}|${mode}`, items: p.items }),
      () => live && setPage({ key: `${requesterId}|${mode}`, error: true }),
    )
    return () => {
      live = false
    }
  }, [requesterId, mode])
  return page?.key === key ? page : undefined
}

export interface StaffMember {
  userId: string
  name: string
}

// Active staff: managers pick assignees from it, everyone @mentions from it.
export function useStaff() {
  const [staff, setStaff] = useState<StaffMember[]>([])
  useEffect(() => {
    get<{ staff: StaffMember[] }>('/members/staff').then((res) => setStaff(res.staff), () => {})
  }, [])
  return staff
}
