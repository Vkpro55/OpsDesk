import { Link, useSearchParams } from 'react-router-dom'
import { PageHeader } from '../components/PageHeader'
import { StatusBadge } from '../components/StatusBadge'
import { Button, LinkButton } from '../components/ui/Button'
import { FormError } from '../components/ui/FormError'
import { Tabs } from '../components/ui/Tabs'
import { PORTAL_TABS, tabCount, type PortalTab } from '../features/tickets/tickets'
import { useMyTickets } from '../features/tickets/useTickets'
import { capitalize, timeAgo } from '../lib/format'

const EMPTY: Record<PortalTab, string> = {
  open: "You have no open tickets. Need help? Open a new one and we'll get back to you.",
  resolved: 'No resolved tickets yet.',
  all: "You haven't opened any tickets yet.",
}

export function MyTickets() {
  const [params, setParams] = useSearchParams()
  const asked = params.get('tab')
  const tab: PortalTab = asked && asked in PORTAL_TABS ? (asked as PortalTab) : 'open'
  const { counts, page, loadingMore, loadMore, moreFailed } = useMyTickets(tab)

  return (
    <main className="mx-auto flex w-full max-w-220 flex-col gap-6 px-4 py-8">
      <PageHeader title="My tickets" actions={<LinkButton to="/portal/new">New ticket</LinkButton>} />

      {counts && (
        <Tabs
          label="Ticket status"
          active={tab}
          onChange={(id) => setParams({ tab: id })}
          tabs={(['open', 'resolved', 'all'] as const).map((id) => ({
            id,
            label: capitalize(id),
            count: tabCount(counts, id),
          }))}
        />
      )}

      {!page && (
        <p role="status" className="text-sm text-fg-subtle">
          Loading your tickets…
        </p>
      )}
      {page && 'error' in page && <FormError message="We couldn't load your tickets. Refresh the page to try again." />}
      {page && 'items' in page && (
        <>
          {page.items.length === 0 ? (
            <p className="rounded-lg bg-surface px-5 py-8 text-center text-sm text-fg-muted">{EMPTY[tab]}</p>
          ) : (
            <ul className="flex flex-col rounded-lg bg-surface">
              {page.items.map((t) => (
                <li key={t.id} className="border-b border-border last:border-b-0">
                  <Link
                    to={`/portal/tickets/${t.id}`}
                    className="flex items-center gap-4 px-5 py-4 text-fg hover:bg-canvas hover:text-fg"
                  >
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="truncate font-medium">{t.subject}</span>
                      <span className="text-label text-fg-subtle">
                        #{t.number} · Updated {timeAgo(t.lastActivityAt)}
                      </span>
                    </span>
                    <StatusBadge status={t.status} audience="customer" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {moreFailed && <FormError message="We couldn't load more tickets. Try again." />}
          {page.nextCursor && (
            <Button variant="secondary" onClick={loadMore} disabled={loadingMore} className="self-center">
              {loadingMore ? 'Loading…' : 'Show more'}
            </Button>
          )}
        </>
      )}
    </main>
  )
}
