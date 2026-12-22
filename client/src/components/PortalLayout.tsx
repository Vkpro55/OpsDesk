import { Link, Navigate, Outlet, useLocation } from 'react-router-dom'
import { useSession } from '../features/auth/session'
import { cn } from '../lib/cn'
import { AwayTracker } from './AwayTracker'
import { SignOutButton } from './SignOutButton'
import { initials } from '../lib/format'

const linkClass = (active: boolean) =>
  cn(
    'flex h-10 items-center rounded-md px-3 text-sm',
    active ? 'bg-primary-soft font-medium text-primary-hover hover:text-primary-hover' : 'text-fg-muted hover:text-fg',
  )

export function PortalLayout() {
  const { session } = useSession()
  const { pathname } = useLocation()

  if (!session) return <Navigate to="/signin" replace />
  if (session.role !== 'customer') return <Navigate to="/tickets" replace />

  const onNew = pathname === '/portal/new'

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex min-h-16 flex-wrap items-center gap-x-6 gap-y-2 border-b border-border bg-surface px-6 py-3">
        <span className="flex items-center gap-2">
          <span className="grid size-7 place-items-center rounded-md bg-primary text-sm font-semibold text-on-primary">
            {initials(session.org.name).charAt(0)}
          </span>
          <span className="text-[15px] font-semibold">{session.org.name}</span>
        </span>
        <nav aria-label="Portal" className="flex flex-1 gap-1">
          <Link to="/portal" className={linkClass(!onNew)} aria-current={!onNew ? 'page' : undefined}>
            My tickets
          </Link>
          <Link to="/portal/new" className={linkClass(onNew)} aria-current={onNew ? 'page' : undefined}>
            New ticket
          </Link>
        </nav>
        <span className="flex items-center gap-2 text-sm">
          <span className="grid size-8 place-items-center rounded-full bg-primary-soft text-label font-medium text-primary-hover">
            {initials(session.user.name)}
          </span>
          {session.user.name}
        </span>
        <SignOutButton />
      </header>
      <AwayTracker />
      <Outlet />
    </div>
  )
}
