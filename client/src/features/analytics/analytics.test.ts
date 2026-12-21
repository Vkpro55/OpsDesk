import { expect, it } from 'vitest'
import { barPct, heatGrid, shareText, weekLabel } from './analytics'

it('labels weeks with ISO week numbers', () => {
  expect(weekLabel('2026-11-16')).toBe('W47')
  expect(weekLabel('2026-12-28')).toBe('W53')
  expect(weekLabel('2027-01-04')).toBe('W1')
})

it('builds the weekday × hour grid, Monday first', () => {
  const { grid, max } = heatGrid([
    { day: 1, hour: 10, count: 4 },
    { day: 7, hour: 23, count: 9 },
  ])
  expect(grid[0]![10]).toBe(4)
  expect(grid[6]![23]).toBe(9)
  expect(grid.flat().filter(Boolean)).toHaveLength(2)
  expect(max).toBe(9)
  expect(heatGrid([]).max).toBe(0)
})

it('bars and shares', () => {
  expect(barPct(25, 100)).toBe(25)
  expect(barPct(3, 0)).toBe(0)
  expect(shareText(94, 100)).toBe('94% of created')
  expect(shareText(0, 0)).toBe('Nothing created')
})
