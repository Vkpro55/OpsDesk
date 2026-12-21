import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { atLeast, useSession, type Session } from '../features/auth/session'
import { usePresence } from '../features/presence/usePresence'
import { canOpen, navFor } from '../features/staff/nav'
import { AwayTracker } from './AwayTracker'
import { HeaderSearch } from './HeaderSearch'
import { NotificationBell } from './NotificationBell'
import { Sidebar } from './Sidebar'

export function StaffLayout() {
  const { session } = useSession()
  const { pathname } = useLocation()

  if (!session) return <Navigate to="/signin" replace />

  if (!atLeast(session.role, 'agent')) return <Navigate to="/portal" replace />

  if (!canOpen(session.role, pathname)) return <Navigate to="/tickets" replace />

  return <Shell session={session} />
}

// Split out so socket hooks only run once the checks above passed.
function Shell({ session }: { session: Session }) {
  const presenceOf = usePresence()
  return (
    <div className="flex min-h-dvh">
      <AwayTracker />
      <Sidebar
        orgName={session.org.name}
        userName={session.user.name}
        role={session.role}
        status={presenceOf(session.user.id)}
        groups={navFor(session.role)}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-4 border-b border-border bg-surface px-6">
          <HeaderSearch />
          <span className="flex-1" />
          <NotificationBell />
        </header>
        <main className="flex min-w-0 flex-1 flex-col gap-6 p-8">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
