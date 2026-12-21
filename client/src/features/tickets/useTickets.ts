import { useActionState, useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ApiError, get, patch, post } from '../../lib/api'
import { toFormErrors } from '../../lib/formErrors'
import type { Member, MemberList } from '../members/members'
import {
  candidatesUrl,
  createTicket,
  emptyNewTicket,
  emptyReply,
  PORTAL_TABS,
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
} from './tickets'

const fetchPage = (tab: PortalTab, cursor?: string) =>
  get<TicketPage>(ticketsUrl({ status: PORTAL_TABS[tab] }, cursor))

const useCounts = () => {
  const [counts, setCounts] = useState<StatusCounts>()
  useEffect(() => {
    get<StatusCounts>('/tickets/counts').then(setCounts, () => {})
  }, [])
  return counts
}

// Previous/Next keep a stack of cursors: the top one is the page on screen.
export function useStaffTickets(tab: StaffTab) {
  const counts = useCounts()
  const [cursors, setCursors] = useState<{ tab: StaffTab; stack: (string | undefined)[] }>({ tab, stack: [undefined] })
  const stack = cursors.tab === tab ? cursors.stack : [undefined]
  const cursor = stack.at(-1)
  const key = `${tab}|${cursor ?? ''}`
  const [page, setPage] = useState<{ key: string } & (TicketPage | { error: true })>()

  useEffect(() => {
    let live = true
    get<TicketPage>(ticketsUrl(STAFF_TABS[tab].query, cursor)).then(
      (p) => live && setPage({ key: `${tab}|${cursor ?? ''}`, ...p }),
      () => live && setPage({ key: `${tab}|${cursor ?? ''}`, error: true }),
    )
    return () => {
      live = false
    }
  }, [tab, cursor])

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
  const counts = useCounts()
  const [page, setPage] = useState<PageState>()
  const [loadingMore, setLoadingMore] = useState(false)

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

// Who a manager can pick in the assignee dropdown. GET /members is manager-only,
// so agents skip the fetch and only get "Assign to me" / "Unassign".
export function useAssignees(canReassign: boolean) {
  const [staff, setStaff] = useState<Pick<Member, 'userId' | 'name'>[]>([])
  useEffect(() => {
    if (!canReassign) return
    get<MemberList>('/members').then(
      ({ members }) => setStaff(members.filter((m) => m.role !== 'customer' && m.status === 'active')),
      () => {},
    )
  }, [canReassign])
  return staff
}
