export type Presence = 'online' | 'away' | 'offline'

export const PRESENCE_LABEL: Record<Presence, string> = {
  online: 'Online',
  away: 'Away',
  offline: 'Offline',
}

export type TypingChannel = 'public' | 'internal'

export interface TypingEvent {
  ticketId: string
  channel: TypingChannel
  userId: string
  name: string
}

export interface Typer extends TypingEvent {
  until: number
}

// The sender repeats typing:start at most every 3s while typing; without a new
// one for 5s, the indicator goes away.
export const TYPING_SHOWN_MS = 5000
export const TYPING_EVERY_MS = 3000

export const addTyper = (typers: Typer[], e: TypingEvent, now: number): Typer[] => [
  ...typers.filter((t) => !(t.userId === e.userId && t.channel === e.channel && t.ticketId === e.ticketId)),
  { ...e, until: now + TYPING_SHOWN_MS },
]

export const activeTypers = (typers: Typer[], now: number) => typers.filter((t) => t.until > now)

// "Maya is typing…", "Maya and Rahul are typing…", "3 people are typing…".
// Notes say "writing a note" so nobody mistakes them for a reply on the way.
export function typingText(typers: Typer[], channel: TypingChannel): string | null {
  const names = [...new Set(typers.filter((t) => t.channel === channel).map((t) => t.name))]
  if (!names.length) return null
  const [doing, doingMany] =
    channel === 'internal' ? ['is writing a note', 'are writing notes'] : ['is typing', 'are typing']
  if (names.length === 1) return `${names[0]} ${doing}…`
  if (names.length === 2) return `${names[0]} and ${names[1]} ${doingMany}…`
  return `${names.length} people ${doingMany}…`
}
