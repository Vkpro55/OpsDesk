import { expect, it } from 'vitest'
import { formatDuration, parseDuration } from './duration'

const DAY = 540 // 09:00-18:00

it('parses d/h/m in any combination; a day is one business day', () => {
  expect(parseDuration('1h', DAY)).toBe(60)
  expect(parseDuration('3d', DAY)).toBe(1620)
  expect(parseDuration('1d 2h 30m', DAY)).toBe(540 + 150)
  expect(parseDuration(' 90M ', DAY)).toBe(90)
  expect(parseDuration('2d4h', DAY)).toBe(1320)
})

it('rejects anything that is not d/h/m', () => {
  for (const bad of ['', '  ', '1', '1.5h', '1w', 'h', '-1h', '1h 1d'])
    expect(parseDuration(bad, DAY)).toBeNull()
})

it('formats back with the biggest units first', () => {
  expect(formatDuration(60, DAY)).toBe('1h')
  expect(formatDuration(540, DAY)).toBe('1d')
  expect(formatDuration(1620, DAY)).toBe('3d')
  expect(formatDuration(690, DAY)).toBe('1d 2h 30m')
  expect(formatDuration(540, 480)).toBe('1d 1h') // hours shortened after saving
})
