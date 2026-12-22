import { useState } from 'react'
import { MembersTable } from '../components/MembersTable'
import { PageHeader } from '../components/PageHeader'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { FormError } from '../components/ui/FormError'
import { Input } from '../components/ui/Input'
import { Select } from '../components/ui/Select'
import { Tabs } from '../components/ui/Tabs'
import { useSession, type Role } from '../features/auth/session'
import { byTab, rolesBelow, type Member, type Tab } from '../features/members/members'
import { useInviteForm, useMembers } from '../features/members/useMembers'
import { usePresence } from '../features/presence/usePresence'
import { capitalize } from '../lib/format'

export function Members() {
  const myRole = useSession().session!.role
  const presenceOf = usePresence()
  const { state, busy, actionError, reload, changeRole, remove, resend } = useMembers()
  const [tab, setTab] = useState<Tab>('team')

  const onRemove = (m: Member) => {
    if (confirm(`Remove ${m.name}? They'll be signed out at once.`)) remove(m.id)
  }

  return (
    <>
      <PageHeader
        title="Members"
        description="Managers can invite agents and customers. Only the owner can invite managers."
      />
      <InviteForm myRole={myRole} onSent={reload} />

      {state.status === 'error' && <FormError message="We couldn't load members. Refresh the page to try again." />}
      {state.status === 'ready' && (
        <>
          <Tabs
            label="Member type"
            active={tab}
            onChange={setTab}
            tabs={(['team', 'customers'] as const).map((id) => {
              const { members, invites } = byTab(state.list, id)
              return { id, label: capitalize(id), count: members.length + invites.length }
            })}
          />
          <FormError message={actionError} />
          <MembersTable
            {...byTab(state.list, tab)}
            myRole={myRole}
            presenceOf={presenceOf}
            busy={busy}
            onRoleChange={changeRole}
            onRemove={onRemove}
            onResend={resend}
          />
        </>
      )}

      <p className="text-xs text-fg-subtle">
        Removing someone signs them out at once. Their open tickets go back to Unassigned; their past messages keep their name.
      </p>
    </>
  )
}

function InviteForm({ myRole, onSent }: { myRole: Role; onSent: () => void }) {
  const { state, action, pending } = useInviteForm(onSent)

  return (
    <Card className="p-4">
      <form action={action} className="flex flex-col gap-3">
        <FormError message={state.formError} />
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-[1_1_280px]">
            <Input
              label="Email"
              name="email"
              type="email"
              required
              placeholder="name@company.com"
              defaultValue={state.values.email}
              error={state.fieldErrors.email}
            />
          </div>
          <label className="flex flex-[0_1_180px] flex-col gap-1 text-label font-medium">
            Role
            <Select name="role" defaultValue={state.values.role ?? 'agent'}>
              {rolesBelow(myRole).map((role) => (
                <option key={role} value={role}>
                  {capitalize(role)}
                </option>
              ))}
            </Select>
          </label>
          <Button type="submit" disabled={pending} className="mt-[22px]">
            {pending ? 'Sending…' : 'Send invite'}
          </Button>
        </div>
        {state.sentTo && (
          <p role="status" className="text-sm text-ok-fg">
            Invite sent to {state.sentTo}.
          </p>
        )}
      </form>
    </Card>
  )
}
