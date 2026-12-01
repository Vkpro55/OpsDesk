import { afterEach, expect, it, vi } from 'vitest'
import { byTab, rolesBelow, sendInvite, type MemberList } from './members'

afterEach(() => vi.unstubAllGlobals())

it('rolesBelow follows the ladder: only the owner can grant manager, nobody grants owner', () => {
  expect(rolesBelow('owner')).toEqual(['manager', 'agent', 'customer'])
  expect(rolesBelow('manager')).toEqual(['agent', 'customer'])
  expect(rolesBelow('agent')).toEqual(['customer'])
})

it('byTab: customers (members and invites) go to Customers, everyone else to Team', () => {
  const m = (role: string) => ({ role }) as MemberList['members'][number]
  const i = (role: string) => ({ role }) as MemberList['invites'][number]
  const list = { members: [m('owner'), m('agent'), m('customer')], invites: [i('manager'), i('customer')] }

  expect(byTab(list, 'team').members.map((x) => x.role)).toEqual(['owner', 'agent'])
  expect(byTab(list, 'team').invites.map((x) => x.role)).toEqual(['manager'])
  expect(byTab(list, 'customers').members.map((x) => x.role)).toEqual(['customer'])
  expect(byTab(list, 'customers').invites.map((x) => x.role)).toEqual(['customer'])
})

const form = (fields: Record<string, string>) => {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) fd.set(k, v)
  return fd
}

it('sendInvite: success clears the email but keeps the role; INVITE_EXISTS lands on the email field', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ id: '1' }, { status: 201 })))
  const ok = await sendInvite(form({ email: 'dev@acme.com', role: 'agent' }))
  expect(ok).toEqual({ fieldErrors: {}, values: { role: 'agent' }, sentTo: 'dev@acme.com' })

  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ error: { code: 'INVITE_EXISTS', message: 'Pending already.' } }, { status: 409 })),
  )
  const taken = await sendInvite(form({ email: 'dev@acme.com', role: 'agent' }))
  expect(taken.fieldErrors.email).toBe('Pending already.')
  expect(taken.values).toEqual({ email: 'dev@acme.com', role: 'agent' })
})
