import { expect, it } from 'vitest'
import { fileSize, initials, relativeDays, timeAgo } from './format'

it('timeAgo: minutes, then hours, then days', () => {
  const now = Date.parse('2026-12-01T12:00:00Z')
  expect(timeAgo('2026-12-01T11:59:40Z', now)).toBe('just now')
  expect(timeAgo('2026-12-01T11:55:00Z', now)).toBe('5 min ago')
  expect(timeAgo('2026-12-01T09:00:00Z', now)).toBe('3 h ago')
  expect(timeAgo('2026-11-29T12:00:00Z', now)).toBe('2 days ago')
})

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

it('fileSize: bytes, whole KB, one-decimal MB', () => {
  expect(fileSize(512)).toBe('512 B')
  expect(fileSize(186_368)).toBe('182 KB')
  expect(fileSize(2.4 * 1024 * 1024)).toBe('2.4 MB')
})
