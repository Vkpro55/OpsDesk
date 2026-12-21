import { describe, expect, it } from 'vitest'
import { findMentions } from '../tickets/tickets'
import { addNotification, markRead, notificationTitle, type AppNotification } from './notifications'

const n = (id: string, over: Partial<AppNotification> = {}): AppNotification => ({
  id,
  type: 'assigned',
  ticketId: 't1',
  ticketNumber: 4827,
  subject: "Can't invite a teammate",
  actorName: 'Rahul Kumar',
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
