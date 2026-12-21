import { describe, expect, it } from 'vitest'
import { activeTypers, addTyper, TYPING_SHOWN_MS, typingText, type TypingEvent } from './presence'

const ev = (name: string, channel: TypingEvent['channel'] = 'public', ticketId = 't1'): TypingEvent => ({
  ticketId,
  channel,
  userId: name,
  name,
})

describe('typing indicators', () => {
  it('a repeat from the same person and channel extends the old entry instead of adding one', () => {
    let t = addTyper([], ev('Maya'), 0)
    t = addTyper(t, ev('Maya'), 3000)
    expect(t).toHaveLength(1)
    expect(t[0]!.until).toBe(3000 + TYPING_SHOWN_MS)
  })

  it('keeps a reply and a note from the same person apart', () => {
    const t = addTyper(addTyper([], ev('Maya'), 0), ev('Maya', 'internal'), 0)
    expect(typingText(t, 'public')).toBe('Maya is typing…')
    expect(typingText(t, 'internal')).toBe('Maya is writing a note…')
  })

  it('expires entries after the shown window', () => {
    const t = addTyper([], ev('Maya'), 0)
    expect(activeTypers(t, TYPING_SHOWN_MS - 1)).toHaveLength(1)
    expect(activeTypers(t, TYPING_SHOWN_MS)).toHaveLength(0)
  })

  it('names one or two people, counts more', () => {
    const at = (...names: string[]) => names.reduce((t, n) => addTyper(t, ev(n), 0), [] as ReturnType<typeof addTyper>)
    expect(typingText([], 'public')).toBeNull()
    expect(typingText(at('Maya', 'Rahul'), 'public')).toBe('Maya and Rahul are typing…')
    expect(typingText(at('Maya', 'Rahul', 'Ana'), 'public')).toBe('3 people are typing…')
    expect(typingText(at('Maya', 'Rahul'), 'internal')).toBeNull()
  })
})
