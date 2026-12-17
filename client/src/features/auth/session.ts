import { createContext, use } from 'react'

// Highest first, same order as the server's ROLES.
export const ROLES = ['owner', 'manager', 'agent', 'customer'] as const
export type Role = (typeof ROLES)[number]

export const atLeast = (role: Role, min: Role) => ROLES.indexOf(role) <= ROLES.indexOf(min)

export const outranks = (a: Role, b: Role) => ROLES.indexOf(a) < ROLES.indexOf(b)

// Role is for the UI only (what to show). The server checks it again on every request.
export interface Session {
  user: { id: string; email: string; name: string }
  org: { id: string; name: string; slug: string; categories: string[] }
  role: Role
}

interface SessionContextValue {
  session: Session | null
  setSession: (session: Session | null) => void
}

export const SessionContext = createContext<SessionContextValue | null>(null)

export function useSession() {
  const ctx = use(SessionContext)
  if (!ctx) throw new Error('useSession must be used inside <SessionProvider>')
  return ctx
}
