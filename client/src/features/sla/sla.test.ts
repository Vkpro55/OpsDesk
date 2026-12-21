import { expect, it } from 'vitest'
import { changeText, clockBar, minutes, percent, slaBadge, type SlaClock, type TicketSla } from './sla'

const clock = (c: Partial<SlaClock>): SlaClock => ({
  targetMin: 120,
  warnAt: '',
  dueAt: '',
  metAt: null,
  state: 'on_track',
  usedMin: null,
  leftMin: 100,
  usedPct: 17,
  ...c,
})
const sla = (fr: Partial<SlaClock>, res: Partial<SlaClock>): TicketSla => ({
  firstResponse: clock(fr),
  resolution: { ...clock(res), remainingMin: null },
})
const stopped = (state: 'met' | 'breached', usedMin: number) => ({ state, usedMin, leftMin: null, usedPct: null, metAt: 'x' })

it('formats business minutes', () => {
  expect([minutes(12), minutes(86), minutes(245), minutes(-72), minutes(1565)]).toEqual(['12m', '1h 26m', '4h 5m', '1h 12m', '26h'])
})

it('the queue badge shows the most urgent clock', () => {
  expect(slaBadge(null)).toBeNull()
  expect(slaBadge(sla({ state: 'breached', leftMin: -12 }, { leftMin: 200 }))).toEqual({ text: 'Breached 12m', tone: 'bad' })
  expect(slaBadge(sla(stopped('met', 20), { state: 'at_risk', leftMin: 86 }))).toEqual({ text: '1h 26m left', tone: 'warn' })
  expect(slaBadge(sla({ leftMin: 38 }, { leftMin: 300 }))).toEqual({ text: '38m left', tone: 'neutral' })
  expect(slaBadge(sla(stopped('met', 20), { state: 'paused', leftMin: 90 }))).toEqual({ text: 'Paused', tone: 'neutral' })
  expect(slaBadge(sla(stopped('met', 20), stopped('met', 100)))).toEqual({ text: 'Met', tone: 'ok' })
  expect(slaBadge(sla(stopped('met', 20), stopped('breached', 300)))).toEqual({ text: 'Breached', tone: 'bad' })
})

it('sidebar bars say what happened or what is left', () => {
  expect(clockBar(clock(stopped('met', 22)))).toEqual({ label: 'Met · 22m', pct: 100, tone: 'ok' })
  expect(clockBar(clock({ state: 'at_risk', leftMin: 86, usedPct: 82 }))).toEqual({ label: '82% · 1h 26m left', pct: 82, tone: 'warn' })
  expect(clockBar(clock({ state: 'breached', leftMin: -12, usedPct: 110 }))).toEqual({ label: 'Breached · 12m over', pct: 100, tone: 'bad' })
  expect(clockBar(clock({ state: 'paused', leftMin: 180, usedPct: 25 }))).toEqual({ label: 'Paused · 3h left', pct: 25, tone: 'neutral' })
  expect(clockBar(clock(stopped('breached', 150)))).toEqual({ label: 'Late · 30m over', pct: 100, tone: 'bad' })
})

it('compliance and its change', () => {
  expect(percent(0.924)).toBe('92.4%')
  expect(percent(null)).toBe('—')
  expect(changeText(0.924, 0.906, 30)).toBe('+1.8 pts vs previous 30 days')
  expect(changeText(0.5, 0.75, 7)).toBe('−25.0 pts vs previous 7 days')
  expect(changeText(0.5, null, 30)).toBe('No resolved tickets to compare in the previous 30 days')
})
