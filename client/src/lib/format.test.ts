import { expect, it } from 'vitest'
import { initials } from './format'

it('initials: first letters of the first two words', () => {
  expect(initials('Neha Singh')).toBe('NS')
  expect(initials('  priya  ')).toBe('P')
  expect(initials('Anna Maria van Dijk')).toBe('AM')
  expect(initials('')).toBe('')
})
