import { useCallback, useEffect, useRef, useState } from 'react'
import { emit, isConnected, request, useOnConnect, useOnReconnect, useSocketEvent } from '../../hooks/useSocket'
import {
  activeTypers,
  addTyper,
  TYPING_EVERY_MS,
  type Presence,
  type Typer,
  type TypingChannel,
  type TypingEvent,
} from './presence'

// Staff get everyone in the org; a customer only their assigned agents. Returns
// a lookup: anyone not listed is offline. `reloadKey` refetches the list (a
// customer's ticket getting a new assignee).
export function usePresence(reloadKey?: string | null) {
  const [map, setMap] = useState<Record<string, Presence>>({})

  const load = useCallback(() => {
    request<{ presence?: Record<string, Presence> }>('presence:list').then(
      (res) => res.presence && setMap(res.presence),
      () => {},
    )
  }, [])

  useEffect(() => {
    if (isConnected()) load()
  }, [load, reloadKey])
  useOnConnect(load)
  useSocketEvent<{ userId: string; status: Presence }>('presence:updated', ({ userId, status }) =>
    setMap((m) => ({ ...m, [userId]: status })),
  )

  return useCallback((userId: string | null | undefined): Presence => (userId && map[userId]) || 'offline', [map])
}

const IDLE_MS = 5 * 60_000
const ACTIVITY = ['pointerdown', 'pointermove', 'keydown', 'scroll'] as const

// Away after 5 minutes without input or while the tab is hidden; back on input.
// The server starts every connection as online, so "away" is repeated after a reconnect.
export function useAwayTracker() {
  const away = useRef(false)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const set = (next: boolean) => {
      if (next === away.current) return
      away.current = next
      emit(next ? 'presence:away' : 'presence:active')
    }
    const active = () => {
      if (document.hidden) return
      set(false)
      clearTimeout(timer)
      timer = setTimeout(() => set(true), IDLE_MS)
    }
    const visibility = () => (document.hidden ? set(true) : active())

    active()
    document.addEventListener('visibilitychange', visibility)
    for (const e of ACTIVITY) window.addEventListener(e, active, { passive: true })
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', visibility)
      for (const e of ACTIVITY) window.removeEventListener(e, active)
    }
  }, [])

  useOnReconnect(() => {
    if (away.current) emit('presence:away')
  })
}

// Who else is typing on this ticket, and notify(channel) to call on every keystroke.
export function useTyping(ticketId: string, meId: string) {
  const [typers, setTypers] = useState<Typer[]>([])

  useSocketEvent<TypingEvent>('typing:start', (e) => {
    if (e.userId !== meId) setTypers((t) => addTyper(t, e, Date.now()))
  })

  // Drop each indicator when its 5 seconds run out.
  useEffect(() => {
    if (!typers.length) return
    const soonest = Math.min(...typers.map((t) => t.until))
    const timer = setTimeout(
      () => setTypers((t) => activeTypers(t, Date.now())),
      Math.max(soonest - Date.now(), 0) + 50,
    )
    return () => clearTimeout(timer)
  }, [typers])

  const sent = useRef<Record<TypingChannel, number>>({
    public: 0,
    internal: 0,
  })
  const notify = useCallback(
    (channel: TypingChannel) => {
      const now = Date.now()
      if (now - sent.current[channel] < TYPING_EVERY_MS) return
      sent.current[channel] = now
      emit('typing:start', { ticketId, channel })
    },
    [ticketId],
  )

  return { typers: typers.filter((t) => t.ticketId === ticketId), notify }
}

export interface Viewer {
  userId: string
  name: string
}

// Staff only: who has this ticket open right now (the server sends it to the agents room).
export function useViewers(ticketId: string) {
  const [state, setState] = useState<{ ticketId: string; viewers: Viewer[] }>()
  useSocketEvent<{ ticketId: string; viewers: Viewer[] }>('viewers:updated', (e) => {
    if (e.ticketId === ticketId) setState(e)
  })
  return state?.ticketId === ticketId ? state.viewers : []
}
