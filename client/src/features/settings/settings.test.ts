import { expect, it } from 'vitest'
import { dayMinutes, readDraft, toDraft, toPatch, type OrgSettings } from './settings'

const nineToSix = { open: '09:00', close: '18:00' }
const settings: OrgSettings = {
  name: 'Acme',
  timezone: 'Asia/Kolkata',
  businessHours: { mon: nineToSix, tue: nineToSix, wed: nineToSix, thu: nineToSix, fri: nineToSix, sat: null, sun: null },
  slaPolicies: [
    { priority: 'urgent', firstResponseMins: 60, resolutionMins: 240 },
    { priority: 'high', firstResponseMins: 120, resolutionMins: 540 },
    { priority: 'medium', firstResponseMins: 240, resolutionMins: 1620 },
    { priority: 'low', firstResponseMins: 540, resolutionMins: 2700 },
  ],
  categories: ['Billing', 'Bug'],
  autoAssignMode: 'least_loaded',
}

it('a business day is the longest open day; 9h by default, 540 if nothing is open', () => {
  expect(dayMinutes(settings.businessHours)).toBe(540)
  expect(dayMinutes({ ...settings.businessHours, sat: { open: '08:00', close: '20:00' } })).toBe(720)
  expect(dayMinutes({ ...settings.businessHours, mon: null, tue: null, wed: null, thu: null, fri: null })).toBe(540)
})

it('round trip: settings -> draft text -> patch gives the same minutes back', () => {
  const draft = toDraft(settings)
  expect(draft.sla.high).toEqual({ firstResponse: '2h', resolution: '1d' })
  expect(draft.sla.low).toEqual({ firstResponse: '1d', resolution: '5d' })

  const { patch, fieldErrors } = toPatch(draft, true)
  expect(fieldErrors).toEqual({})
  expect(patch).toEqual(settings)
})

it('only the owner sends name and timezone', () => {
  const { patch } = toPatch(toDraft(settings), false)
  expect(patch).not.toHaveProperty('name')
  expect(patch).not.toHaveProperty('timezone')
})

it('bad hours, bad durations and resolution < first response are field errors; nothing is sent', () => {
  const draft = toDraft(settings)
  draft.businessHours.mon = { open: '18:00', close: '09:00' }
  draft.sla.urgent = { firstResponse: '2h', resolution: '1h' }
  draft.sla.low = { firstResponse: 'soon', resolution: '' }

  const { patch, fieldErrors } = toPatch(draft, true)
  expect(patch).toBeUndefined()
  expect(Object.keys(fieldErrors).sort()).toEqual(
    ['hours.mon', 'low.firstResponse', 'low.resolution', 'urgent.resolution'].sort(),
  )
})

it('readDraft: an unticked day is closed; categories come from repeated fields', () => {
  const form = new FormData()
  form.set('mon.isOpen', 'on')
  form.set('mon.open', '10:00')
  form.set('mon.close', '16:00')
  form.append('categories', 'Billing')
  form.append('categories', 'Bug')
  const draft = readDraft(form)
  expect(draft.businessHours.mon).toEqual({ open: '10:00', close: '16:00' })
  expect(draft.businessHours.tue).toBeNull()
  expect(draft.categories).toEqual(['Billing', 'Bug'])
})
