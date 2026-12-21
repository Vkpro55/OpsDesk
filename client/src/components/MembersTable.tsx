import { outranks, type Role } from '../features/auth/session'
import { rolesBelow, type Member, type PendingInvite } from '../features/members/members'
import type { Presence } from '../features/presence/presence'
import { cn } from '../lib/cn'
import { PresenceDot } from './PresenceDot'
import { capitalize, relativeDays } from '../lib/format'
import { Button } from './ui/Button'
import { Select } from './ui/Select'

interface Props {
  members: Member[]
  invites: PendingInvite[]
  myRole: Role
  presenceOf: (userId: string) => Presence
  busy: boolean
  onRoleChange: (id: string, role: Role) => void
  onRemove: (member: Member) => void
  onResend: (id: string) => void
}

const cell = 'border-b border-border p-3'

function Person({ name, detail }: { name: string; detail: string }) {
  return (
    <>
      <div className="font-medium">{name}</div>
      <div className="text-xs text-fg-subtle">{detail}</div>
    </>
  )
}

export function MembersTable({ members, invites, myRole, presenceOf, busy, onRoleChange, onRemove, onResend }: Props) {
  const grantable = rolesBelow(myRole)

  return (
    <div role="tabpanel" className="overflow-x-auto rounded-lg bg-surface shadow-card">
      <table className="w-full min-w-[720px] border-collapse text-left text-sm">
        <thead className="text-xs text-fg-subtle">
          <tr>
            {['Name', 'Role', 'Status', 'Open tickets'].map((heading) => (
              <th key={heading} className={cn(cell, 'font-medium')}>
                {heading}
              </th>
            ))}
            <th className={cell}>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {members.map((m) => {
            const manageable = outranks(myRole, m.role)
            return (
              <tr key={m.id}>
                <td className={cell}>
                  <Person name={m.name} detail={m.email} />
                </td>
                <td className={cell}>
                  <Select
                    aria-label={`Role for ${m.name}`}
                    value={m.role}
                    disabled={!manageable || busy}
                    onChange={(e) => onRoleChange(m.id, e.target.value as Role)}
                  >
                    {(manageable ? grantable : [m.role]).map((role) => (
                      <option key={role} value={role}>
                        {capitalize(role)}
                      </option>
                    ))}
                  </Select>
                </td>
                <td className={cn(cell, 'text-fg-muted')}>
                  {m.status === 'active' ? <PresenceDot status={presenceOf(m.userId)} /> : capitalize(m.status)}
                </td>
                <td className={cn(cell, 'text-fg-muted')}>{m.openTicketCount}</td>
                <td className={cn(cell, 'text-right')}>
                  {manageable && (
                    <Button variant="danger" disabled={busy} onClick={() => onRemove(m)}>
                      Remove
                    </Button>
                  )}
                </td>
              </tr>
            )
          })}
          {invites.map((invite) => (
            <tr key={invite.id}>
              <td className={cell}>
                <Person
                  name={invite.email}
                  detail={`Invited ${relativeDays(invite.createdAt)} · expires ${relativeDays(invite.expiresAt)}`}
                />
              </td>
              <td className={cell}>{capitalize(invite.role)}</td>
              <td className={cell}>
                <span className="inline-flex items-center gap-1.5 text-label text-fg-muted">
                  <span aria-hidden="true" className="size-2 rounded-full bg-border-strong" />
                  Invited
                </span>
              </td>
              <td className={cn(cell, 'text-fg-muted')}>—</td>
              <td className={cn(cell, 'text-right')}>
                {outranks(myRole, invite.role) && (
                  <Button variant="secondary" disabled={busy} onClick={() => onResend(invite.id)}>
                    Resend
                  </Button>
                )}
              </td>
            </tr>
          ))}
          {members.length + invites.length === 0 && (
            <tr>
              <td colSpan={5} className="p-6 text-center text-fg-muted">
                No one here yet. Send an invite above.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}
