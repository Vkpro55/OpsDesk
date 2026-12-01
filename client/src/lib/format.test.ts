import { expect, it } from 'vitest'
import { initials, relativeDays } from './format'

it('relativeDays rounds to whole days in both directions', () => {
  const now = Date.parse('2026-12-01T12:00:00Z')
  expect(relativeDays('2026-11-29T12:00:00Z', now)).toBe('2 days ago')
  expect(relativeDays('2026-12-06T10:00:00Z', now)).toBe('in 5 days')
  expect(relativeDays('2026-12-01T09:00:00Z', now)).toBe('today')
})

it('initials: first letters of the first two words', () => {
  expect(initials('Neha Singh')).toBe('NS')
  expect(initials('  priya  ')).toBe('P')
  expect(initials('Anna Maria van Dijk')).toBe('AM')
  expect(initials('')).toBe('')
})
