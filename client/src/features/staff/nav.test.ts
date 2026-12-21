import { expect, it } from 'vitest'
import { canOpen, navFor } from './nav'

const labels = (role: Parameters<typeof navFor>[0]) => navFor(role).flatMap((g) => g.items.map((i) => i.label))

it('agents see Support only; managers and the owner also see Admin', () => {
  expect(labels('agent')).toEqual(['Tickets'])
  expect(navFor('agent').map((g) => g.name)).toEqual(['Support'])
  expect(labels('manager')).toEqual(['Tickets', 'Analytics', 'SLA', 'Members', 'Settings', 'Jobs'])
  expect(labels('owner')).toEqual(['Tickets', 'Analytics', 'SLA', 'Members', 'Settings', 'Jobs'])
  expect(canOpen('agent', '/analytics')).toBe(false)
  expect(labels('customer')).toEqual([])
})

it('canOpen follows the same rules, including sub-paths', () => {
  expect(canOpen('agent', '/tickets')).toBe(true)
  expect(canOpen('agent', '/members')).toBe(false)
  expect(canOpen('agent', '/members/123')).toBe(false)
  expect(canOpen('manager', '/members')).toBe(true)
  expect(canOpen('customer', '/tickets')).toBe(false)
})
