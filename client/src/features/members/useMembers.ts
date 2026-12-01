import { useActionState, useCallback, useEffect, useState } from 'react'
import { del, get, patch, post } from '../../lib/api'
import { toFormErrors } from '../../lib/formErrors'
import type { Role } from '../auth/session'
import { emptyInviteState, sendInvite, type InviteFormState, type MemberList } from './members'

type ListState = { status: 'loading' } | { status: 'ready'; list: MemberList } | { status: 'error' }

// No cache library yet: every change is followed by a fresh GET /members.
export function useMembers() {
  const [state, setState] = useState<ListState>({ status: 'loading' })
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string>()

  const reload = useCallback(
    () =>
      get<MemberList>('/members').then(
        (list) => setState({ status: 'ready', list }),
        () => setState({ status: 'error' }),
      ),
    [],
  )

  useEffect(() => {
    reload()
  }, [reload])

  async function run(change: () => Promise<unknown>) {
    setBusy(true)
    setActionError(undefined)
    try {
      await change()
    } catch (err) {
      setActionError(toFormErrors(err).formError ?? 'Something went wrong. Please try again.')
    }
    await reload()
    setBusy(false)
  }

  return {
    state,
    busy,
    actionError,
    reload,
    changeRole: (id: string, role: Role) => run(() => patch(`/members/${id}`, { role })),
    remove: (id: string) => run(() => del(`/members/${id}`)),
    resend: (id: string) => run(() => post(`/members/invites/${id}/resend`, {})),
  }
}

export function useInviteForm(onSent: () => void) {
  const [state, action, pending] = useActionState(async (_prev: InviteFormState, form: FormData) => {
    const result = await sendInvite(form)
    if (result.sentTo) onSent()
    return result
  }, emptyInviteState)
  return { state, action, pending }
}
