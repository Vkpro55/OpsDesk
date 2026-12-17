import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { atLeast, useSession } from '../features/auth/session'
import { canOpen, navFor } from '../features/staff/nav'
import { Sidebar } from './Sidebar'

export function StaffLayout() {
  const { session } = useSession()
  const { pathname } = useLocation()

  if (!session) return <Navigate to="/signin" replace />

  if (!atLeast(session.role, 'agent')) return <Navigate to="/portal" replace />

  if (!canOpen(session.role, pathname)) return <Navigate to="/tickets" replace />

  return (
    <div className="flex min-h-dvh">
      <Sidebar
        orgName={session.org.name}
        userName={session.user.name}
        role={session.role}
        groups={navFor(session.role)}
      />
      <main className="flex min-w-0 flex-1 flex-col gap-6 p-8">
        <Outlet />
      </main>
    </div>
  )
}
