import { useEffect, useState } from 'react'
import { ApiError, get } from '../../lib/api'

export interface InvitePreview {
  email: string
  role: string
  expiresAt: string
  hasAccount: boolean
  org: { name: string }
  invitedBy: { name: string }
}

type InviteState =
  | { status: 'loading' }
  | { status: 'ready'; invite: InvitePreview }
  | { status: 'error'; notFound: boolean }

export function useInvite(token: string): InviteState {
  const [state, setState] = useState<InviteState>({ status: 'loading' })

  useEffect(() => {
    let current = true
    get<InvitePreview>(`/invites/${encodeURIComponent(token)}`)
      .then((invite) => current && setState({ status: 'ready', invite }))
      .catch(
        (err) =>
          current && setState({ status: 'error', notFound: err instanceof ApiError && err.status === 404 }),
      )
    return () => {
      current = false
    }
  }, [token])

  return state
}
