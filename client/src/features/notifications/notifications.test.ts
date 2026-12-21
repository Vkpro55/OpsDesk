import { describe, expect, it } from 'vitest'
import { findMentions } from '../tickets/tickets'
import { addNotification, markRead, notificationLine, notificationTitle, type AppNotification } from './notifications'

const n = (id: string, over: Partial<AppNotification> = {}): AppNotification => ({
  id,
  type: 'assigned',
  ticketId: 't1',
  ticketNumber: 4827,
  subject: "Can't invite a teammate",
  actorName: 'Rahul Kumar',
  reportId: null,
  rowCount: null,
  readAt: null,
  createdAt: '2026-12-21T09:00:00Z',
  ...over,
})

describe('notifications', () => {
  it('titles name the actor, or not when auto-assigned', () => {
    expect(notificationTitle(n('1'))).toBe('Rahul Kumar assigned you #4827')
    expect(notificationTitle(n('1', { actorName: null }))).toBe('You were assigned #4827')
    expect(notificationTitle(n('1', { type: 'mentioned' }))).toBe('Rahul Kumar mentioned you in a note')
  })

  it('an export notification says how many tickets it holds', () => {
    const report = n('1', { type: 'report_ready', ticketId: null, ticketNumber: null, subject: null, actorName: null, reportId: 'r1', rowCount: 1204 })
    expect([notificationTitle(report), notificationLine(report)]).toEqual(['Your ticket export is ready', '1204 tickets · CSV · click to download'])
    expect(notificationLine({ ...report, rowCount: 1 })).toBe('1 ticket · CSV · click to download')
    expect(notificationLine(n('2'))).toBe("#4827 Can't invite a teammate")
  })

  it('a live notification goes on top and counts once, even if a refetch already has it', () => {
    const list = addNotification({ items: [n('1')], unreadCount: 1 }, n('2'))
    expect(list.items.map((i) => i.id)).toEqual(['2', '1'])
    expect(list.unreadCount).toBe(2)
    expect(addNotification(list, n('2'))).toBe(list)
  })

  it('marking one read leaves the rest; marking it again changes nothing; all clears the count', () => {
    const now = '2026-12-21T10:00:00Z'
    const list = { items: [n('1'), n('2'), n('3', { readAt: now })], unreadCount: 2 }
    const one = markRead(list, '1', now)
    expect(one.unreadCount).toBe(1)
    expect(markRead(one, '1', now).unreadCount).toBe(1)
    const all = markRead(one, 'all', now)
    expect(all.unreadCount).toBe(0)
    expect(all.items.every((i) => i.readAt)).toBe(true)
  })
})

describe('findMentions', () => {
  const staff = [
    { userId: 'raj', name: 'Raj' },
    { userId: 'rajk', name: 'Raj Kumar' },
    { userId: 'neha', name: 'Neha Singh' },
  ]

  it('matches full names, longest first, case-insensitive, at a word end', () => {
    expect(findMentions('@Raj Kumar can you retry?', staff)).toEqual(['rajk'])
    expect(findMentions('@raj and @neha singh, please look', staff).sort()).toEqual(['neha', 'raj'])
    expect(findMentions('@Rajesh is out; email raj@acme.com', staff)).toEqual([])
  })
})
