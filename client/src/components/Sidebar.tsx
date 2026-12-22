import { NavLink } from 'react-router-dom'
import type { Presence } from '../features/presence/presence'
import type { NavGroup } from '../features/staff/nav'
import { PresenceDot } from './PresenceDot'
import { cn } from '../lib/cn'
import { capitalize, initials } from '../lib/format'
import { SignOutButton } from './SignOutButton'

interface Props {
  orgName: string
  userName: string
  role: string
  status: Presence
  groups: NavGroup[]
}

const itemClass = ({ isActive }: { isActive: boolean }) =>
  cn(
    'flex h-10 items-center rounded-md px-3 text-sm',
    isActive
      ? 'bg-primary-soft font-medium text-primary-hover hover:text-primary-hover'
      : 'text-fg-muted hover:bg-canvas hover:text-fg',
  )

export function Sidebar({ orgName, userName, role, status, groups }: Props) {
  return (
    <nav
      aria-label="Main"
      className="sticky top-0 flex h-dvh w-60 shrink-0 flex-col gap-6 border-r border-border bg-surface px-3 py-4"
    >
      <div className="flex items-center gap-2 px-1">
        <span className="grid size-7 shrink-0 place-items-center rounded-md bg-primary text-sm font-semibold text-on-primary">
          {initials(orgName).charAt(0)}
        </span>
        <span className="truncate text-[15px] leading-[22px] font-semibold">{orgName}</span>
      </div>

      {groups.map((group) => (
        <div key={group.name} className="flex flex-col gap-0.5">
          <span className="px-3 pb-1 text-overline font-semibold tracking-[0.04em] text-fg-subtle uppercase">
            {group.name}
          </span>
          {group.items.map((item) => (
            <NavLink key={item.to} to={item.to} className={itemClass}>
              {item.label}
            </NavLink>
          ))}
        </div>
      ))}

      <div className="mt-auto flex items-center gap-2 border-t border-border px-1 pt-3">
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-primary-soft text-label font-medium text-primary-hover">
          {initials(userName)}
        </span>
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-medium">{userName}</span>
          <span className="flex items-center gap-1 text-xs text-fg-subtle">
            {capitalize(role)} · <PresenceDot status={status} className="text-xs text-fg-subtle" />
          </span>
        </div>
        <SignOutButton className="ml-auto shrink-0 px-2" />
      </div>
    </nav>
  )
}
