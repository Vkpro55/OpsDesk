import { Link, Navigate, Outlet, useLocation } from 'react-router-dom'
import { atLeast, useSession } from '../features/auth/session'
import { canOpen, navFor } from '../features/staff/nav'
import { AuthLayout } from './AuthLayout'
import { Sidebar } from './Sidebar'

export function StaffLayout() {
  const { session } = useSession()
  const { pathname } = useLocation()

  if (!session) return <Navigate to="/signin" replace />

  if (!atLeast(session.role, 'agent')) {
    return (
      <AuthLayout
        title="This area is for your support team"
        subtitle={`You're signed in to ${session.org.name} as a customer.`}
        footer={<Link to="/signin">Sign in with another account</Link>}
      />
    )
  }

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
