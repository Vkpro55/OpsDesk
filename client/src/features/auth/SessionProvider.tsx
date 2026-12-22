import { useEffect, useState, type ReactNode } from 'react'
import { setErrorUser } from '../../lib/sentry'
import { restoreSession } from './actions'
import { SessionContext, type Session } from './session'

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [restored, setRestored] = useState(false)

  useEffect(() => {
    restoreSession().then((s) => {
      setSession(s)
      setRestored(true)
    })
  }, [])

  useEffect(() => setErrorUser(session), [session])

  if (!restored) return null
  return <SessionContext value={{ session, setSession }}>{children}</SessionContext>
}
