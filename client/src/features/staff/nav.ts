import { atLeast, type Role } from '../auth/session'

export interface NavItem {
  label: string
  to: string
  minRole: Role
}

export interface NavGroup {
  name: string
  items: NavItem[]
}

// Only pages that exist.
const NAV: NavGroup[] = [
  { name: 'Support', items: [{ label: 'Tickets', to: '/tickets', minRole: 'agent' }] },
  {
    name: 'Insights',
    items: [
      { label: 'Analytics', to: '/analytics', minRole: 'manager' },
      { label: 'SLA', to: '/sla', minRole: 'manager' },
    ],
  },
  {
    name: 'Admin',
    items: [
      { label: 'Members', to: '/members', minRole: 'manager' },
      { label: 'Settings', to: '/settings', minRole: 'manager' },
      { label: 'Jobs', to: '/jobs', minRole: 'manager' },
    ],
  },
]

export const navFor = (role: Role): NavGroup[] =>
  NAV.map((group) => ({ ...group, items: group.items.filter((item) => atLeast(role, item.minRole)) })).filter(
    (group) => group.items.length > 0,
  )

const matches = (pathname: string, to: string) => pathname === to || pathname.startsWith(`${to}/`)

// Convenience only: the server's rbac is the real lock.
export const canOpen = (role: Role, pathname: string) =>
  NAV.every((group) => group.items.every((item) => !matches(pathname, item.to) || atLeast(role, item.minRole)))
