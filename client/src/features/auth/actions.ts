import { get, post, refreshAccessToken, setAccessToken } from '../../lib/api'
import { closeSocket } from '../../lib/socket'
import { toFormErrors, type FormErrors } from '../../lib/formErrors'
import type { Session } from './session'

const loadSession = async (accessToken: string) => {
  setAccessToken(accessToken)
  return get<Session>('/me')
}

export async function restoreSession(): Promise<Session | null> {
  try {
    await refreshAccessToken()
    return await get<Session>('/me')
  } catch {
    return null
  }
}

// ponytail: a failed logout call leaves the refresh cookie, so a reload signs back in.
export async function signOut() {
  await post('/auth/logout', {}).catch(() => {})
  setAccessToken(null)
  closeSocket()
}

export interface AuthFormState extends FormErrors {
  values: Record<string, string>
  session?: Session
}

export const emptyAuthState: AuthFormState = { fieldErrors: {}, values: {} }

const text = (form: FormData, key: string) => String(form.get(key) ?? '')

async function submit(path: string, body: object, values: Record<string, string>): Promise<AuthFormState> {
  try {
    const { accessToken } = await post<{ accessToken: string }>(path, body)
    const session = await loadSession(accessToken)
    return { fieldErrors: {}, values, session }
  } catch (err) {
    return { ...toFormErrors(err), values }
  }
}

export async function signIn(form: FormData): Promise<AuthFormState> {
  const values = { email: text(form, 'email') }
  const idToken = text(form, 'idToken')
  if (idToken) return submit('/auth/google', { idToken }, values)
  return submit('/auth/login', { ...values, password: text(form, 'password') }, values)
}

export async function signUp(form: FormData): Promise<AuthFormState> {
  const values = { orgName: text(form, 'orgName'), name: text(form, 'name'), email: text(form, 'email') }
  const idToken = text(form, 'idToken')
  if (idToken) {
    if (!values.orgName.trim()) {
      return { fieldErrors: { orgName: 'Enter your organization name first.' }, values }
    }
    return submit('/auth/google', { idToken, orgName: values.orgName }, values)
  }
  return submit('/auth/signup', { ...values, password: text(form, 'password') }, values)
}

export const acceptInvite =
  (token: string) =>
  async (form: FormData): Promise<AuthFormState> => {
    const values = { name: text(form, 'name') }
    const path = `/invites/${encodeURIComponent(token)}/accept`
    const idToken = text(form, 'idToken')
    if (idToken) return submit(path, { idToken }, values)
    return submit(path, { ...(values.name && values), password: text(form, 'password') }, values)
  }
