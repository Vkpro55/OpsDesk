import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { FilterBar } from '../components/FilterBar'
import { LiveBadge } from '../components/LiveBadge'
import { PageHeader } from '../components/PageHeader'
import { SlaBadge } from '../components/SlaBadge'
import { StatusBadge } from '../components/StatusBadge'
import { Button } from '../components/ui/Button'
import { FormError } from '../components/ui/FormError'
import { Dropdown } from '../components/ui/Dropdown'
import { Input } from '../components/ui/Input'
import { Tabs } from '../components/ui/Tabs'
import { useSession } from '../features/auth/session'
import { builtInViews, DEFAULT_FILTERS, filtersFrom, list, pageSearch, sameFilters, type Filters } from '../features/tickets/filters'
import { priorityLabel, type Priority, type Status, type StatusCounts, type TicketQuery } from '../features/tickets/tickets'
import { deleteView, useSaveView, useStaff, useStaffTickets, useTicketExport } from '../features/tickets/useTickets'
import { capitalize, timeAgo } from '../lib/format'
import { cn } from '../lib/cn'

const STRIP: { label: string; value: (c: StatusCounts) => number | undefined; tone?: string }[] = [
  { label: 'Unassigned', value: (c) => c.unassigned },
  { label: 'Open', value: (c) => c.open },
  { label: 'In progress', value: (c) => c.in_progress },
  { label: 'Waiting on customer', value: (c) => c.waiting_on_customer },
  { label: 'SLA at risk', value: (c) => c.slaAtRisk, tone: 'text-warn-fg' },
  { label: 'Breached', value: (c) => c.slaBreached, tone: 'text-bad-fg' },
]

const PRIORITY_TONE: Record<Priority, string> = {
  urgent: 'bg-bad-bg text-bad-fg',
  high: 'bg-warn-bg text-warn-fg',
  medium: 'bg-neutral-bg text-neutral-fg',
  low: 'bg-neutral-bg text-neutral-fg',
}

const th = 'border-b border-border p-3 text-left text-xs font-medium text-fg-subtle'
const td = 'border-b border-border p-3'

// Filters live in the URL. A bare /tickets opens All open; "?all" means no filters.
export function Tickets() {
  const [params] = useSearchParams()
  if (!params.size) return <Navigate to={pageSearch(DEFAULT_FILTERS)} replace />
  return <Queue filters={filtersFrom(params)} />
}

function SaveViewForm({ filters, onSaved }: { filters: Filters; onSaved: () => void }) {
  const [state, action, pending] = useSaveView(filters, onSaved)
  return (
    <form action={action} className="flex flex-col gap-2">
      <Input label="View name" name="name" required maxLength={40} error={state.error} />
      <Button type="submit" disabled={pending}>
        {pending ? 'Saving…' : 'Save view'}
      </Button>
    </form>
  )
}

function Queue({ filters }: { filters: Filters }) {
  const navigate = useNavigate()
  const { session } = useSession()
  const meId = session!.user.id
  const staff = useStaff()
  const { counts, views, refreshViews, page, pageNumber, next, previous } = useStaffTickets(filters)
  const [exporting, startExport] = useTicketExport()
  const setFilters = (f: Filters) => navigate({ search: pageSearch(f) })

  const tabs = [...builtInViews(counts), ...(views ?? []).map((v) => ({ ...v, id: `view:${v.id}` }))]
  const active = tabs.find((t) => sameFilters(t.filters, filters))
  const savedId = active?.id.startsWith('view:') ? active.id.slice(5) : null
  // ponytail: the CSV export takes status and me/none assignee only; the other filters aren't applied to it.
  const exportQuery: TicketQuery = { status: list(filters.status) as Status[] }
  if (filters.assignee === 'me' || filters.assignee === 'none') exportQuery.assignee = filters.assignee

  return (
    <>
      <PageHeader
        title="Tickets"
        actions={
          <>
            <LiveBadge />
            <Button
              variant="secondary"
              disabled={exporting === 'sending'}
              onClick={() => startExport(exportQuery)}
              className="max-sm:hidden"
            >
              {exporting === 'sending' ? 'Starting export…' : 'Export CSV'}
            </Button>
          </>
        }
      />
      <p role="status" className="-mt-4 text-sm text-fg-muted empty:hidden">
        {exporting === 'started' && 'Exporting tickets. The bell will tell you when the CSV is ready.'}
        {exporting === 'failed' && "Couldn't start the export. Please try again."}
      </p>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {STRIP.map(({ label, value, tone }) => (
          <div key={label} className="flex flex-col gap-1 rounded-lg bg-surface p-4">
            <span className="text-xs text-fg-muted">{label}</span>
            <span className={cn('text-2xl font-semibold', tone)}>{(counts && value(counts)) ?? '—'}</span>
          </div>
        ))}
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end gap-x-2 border-b border-border">
          <div className="-mb-px">
            <Tabs
              label="Views"
              active={active?.id ?? ''}
              onChange={(id) => setFilters(tabs.find((t) => t.id === id)!.filters)}
              tabs={tabs.map((t) => ({ id: t.id, label: t.name, count: t.count ?? undefined }))}
            />
          </div>
          <Dropdown label="Save view" button="+ Save view" buttonClassName="h-10 px-3 text-label font-medium text-primary hover:text-primary-hover">
            {(close) => (
              <SaveViewForm
                filters={filters}
                onSaved={() => {
                  refreshViews()
                  close()
                }}
              />
            )}
          </Dropdown>
          {savedId && (
            <button
              type="button"
              onClick={() => deleteView(savedId).then(refreshViews, refreshViews)}
              className="h-10 px-3 text-label font-medium text-fg-muted hover:text-danger-fg"
            >
              Delete view
            </button>
          )}
        </div>
        <FilterBar filters={filters} onChange={setFilters} staff={staff} categories={session!.org.categories} meId={meId} />
      </div>

      {!page && (
        <p role="status" className="text-sm text-fg-subtle">
          Loading tickets…
        </p>
      )}
      {page && 'error' in page && <FormError message="We couldn't load tickets. Refresh the page to try again." />}
      {page && 'items' in page && (
        <>
          <div className="overflow-x-auto rounded-lg bg-surface">
            <table className="w-full min-w-225 border-collapse text-sm">
              <thead>
                <tr>
                  <th className={th}>ID</th>
                  <th className={th}>Subject</th>
                  <th className={th}>Status</th>
                  <th className={th}>Priority</th>
                  <th className={th}>Assignee</th>
                  <th className={th}>SLA</th>
                  <th className={th}>Updated</th>
                </tr>
              </thead>
              <tbody>
                {page.items.length === 0 && (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-fg-muted">
                      No tickets match these filters.
                    </td>
                  </tr>
                )}
                {page.items.map((t) => (
                  <tr key={t.id}>
                    <td className={cn(td, 'font-medium whitespace-nowrap')}>#{t.number}</td>
                    <td className={td}>
                      <Link to={`/tickets/${t.id}`} className="font-medium text-fg hover:text-primary">
                        {t.subject}
                      </Link>
                      {page.fresh?.includes(t.id) && (
                        <span className="ml-2 rounded bg-primary-soft px-1.5 py-0.5 text-xs font-medium text-primary">New</span>
                      )}
                      <div className="text-xs text-fg-subtle">
                        {t.requesterName ?? 'Unknown'} · {capitalize(t.category)}
                      </div>
                    </td>
                    <td className={cn(td, 'whitespace-nowrap')}>
                      <StatusBadge status={t.status} audience="staff" />
                    </td>
                    <td className={cn(td, 'whitespace-nowrap')}>
                      <span className={cn('rounded px-2 py-0.5 text-xs font-medium', PRIORITY_TONE[t.priority])}>
                        {priorityLabel(t.priority, 'staff')} · {priorityLabel(t.priority, 'customer')}
                      </span>
                    </td>
                    <td className={cn(td, 'whitespace-nowrap', !t.assigneeName && 'text-fg-subtle')}>
                      {t.assigneeName ?? 'Unassigned'}
                    </td>
                    <td className={cn(td, 'whitespace-nowrap')}>
                      <SlaBadge sla={t.sla} />
                    </td>
                    <td className={cn(td, 'whitespace-nowrap text-fg-subtle')}>{timeAgo(t.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex items-center gap-2">
            <span className="flex-1 text-xs text-fg-subtle">Page {pageNumber} · {filters.q ? 'best match first' : 'sorted by last update'}</span>
            <Button variant="secondary" onClick={previous} disabled={!previous}>
              Previous
            </Button>
            <Button variant="secondary" onClick={next} disabled={!next}>
              Next
            </Button>
          </div>
        </>
      )}
    </>
  )
}
