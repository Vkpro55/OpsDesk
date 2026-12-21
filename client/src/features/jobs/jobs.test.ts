import { expect, it } from 'vitest'
import { backoffText, lastRunText, seconds, untilText } from './jobs'

const NOW = Date.parse('2026-12-21T10:00:00Z')

it('describes the real retry policy', () => {
  expect(backoffText({ attempts: 5, delaysMs: [2000, 4000, 8000, 16000] })).toBe(
    'Exponential backoff: 2s, 4s, 8s, 16s. After 5 failed attempts a job moves to Dead-letter.',
  )
  expect(seconds(400)).toBe('0.4s')
})

it('says when a retry or a scheduled job runs next and how the last run went', () => {
  expect(untilText('2026-12-21T10:00:16Z', NOW)).toBe('in 16s')
  expect(untilText('2026-12-21T10:03:00Z', NOW)).toBe('in 3 min')
  expect(untilText('2026-12-21T09:59:00Z', NOW)).toBe('now')
  expect(lastRunText({ at: '2026-12-21T07:00:00Z', ok: true, ms: 400 }, NOW)).toBe('OK · 0.4s · 3 h ago')
  expect(lastRunText({ at: '2026-12-21T09:55:00Z', ok: false, ms: 10 }, NOW)).toBe('Failed · 5 min ago')
  expect(lastRunText(null, NOW)).toBe('Not run yet')
})
