import { post } from '../../lib/api'
import { toFormErrors, type FormErrors } from '../../lib/formErrors'
import { outranks, ROLES, type Role } from '../auth/session'

export interface Member {
  id: string
  userId: string
  name: string
  email: string
  role: Role
  status: 'active' | 'suspended'
  openTicketCount: number
}

export interface PendingInvite {
  id: string
  email: string
  role: Role
  expiresAt: string
  createdAt: string
}

export interface MemberList {
  members: Member[]
  invites: PendingInvite[]
}

export type Tab = 'team' | 'customers'

const inTab =
  (tab: Tab) =>
  ({ role }: { role: Role }) =>
    (role === 'customer') === (tab === 'customers')

export const byTab = (list: MemberList, tab: Tab): MemberList => ({
  members: list.members.filter(inTab(tab)),
  invites: list.invites.filter(inTab(tab)),
})

// Same ladder as the server: you can only grant or manage roles below your own.
export const rolesBelow = (me: Role) => ROLES.filter((role) => outranks(me, role))

export interface InviteFormState extends FormErrors {
  values: { email?: string; role?: string }
  sentTo?: string
}

export const emptyInviteState: InviteFormState = { fieldErrors: {}, values: {} }

export async function sendInvite(form: FormData): Promise<InviteFormState> {
  const values = { email: String(form.get('email') ?? ''), role: String(form.get('role') ?? '') }
  try {
    await post('/members/invites', values)
    return { fieldErrors: {}, values: { role: values.role }, sentTo: values.email }
  } catch (err) {
    return { ...toFormErrors(err), values }
  }
}
