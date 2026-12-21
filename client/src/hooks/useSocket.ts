import { useEffect, useRef, useSyncExternalStore } from 'react'
import { getSocket } from '../lib/socket'

const subscribe = (onChange: () => void) => {
  const s = getSocket()
  s.on('connect', onChange)
  s.on('disconnect', onChange)
  return () => {
    s.off('connect', onChange)
    s.off('disconnect', onChange)
  }
}

export const useSocketConnected = () => useSyncExternalStore(subscribe, () => getSocket().connected)

// Calls the latest handler, so callers can pass an inline function.
function useLatest<T>(value: T) {
  const ref = useRef(value)
  useEffect(() => {
    ref.current = value
  })
  return ref
}

export function useSocketEvent<T>(event: string, handler: (payload: T) => void) {
  const latest = useLatest(handler)
  useEffect(() => {
    const s = getSocket()
    const listener = (payload: T) => latest.current(payload)
    s.on(event, listener)
    return () => {
      s.off(event, listener)
    }
  }, [event, latest])
}

const TICKET_EVENTS = ['message:created', 'note:created', 'ticket:updated']

// In the ticket's rooms while mounted. onEvent gets that ticket's events.
// Rooms don't survive a dropped connection, so every reconnect joins again and
// calls onResync: events sent while offline were missed.
export function useTicketChannel<T extends { ticketId: string }>(
  ticketId: string,
  onEvent: (payload: T) => void,
  onResync: () => void,
) {
  const latest = useLatest({ onEvent, onResync })
  useEffect(() => {
    const s = getSocket()
    const join = () => s.emit('ticket:join', { ticketId })
    const rejoin = () => {
      join()
      latest.current.onResync()
    }
    const listener = (event: string, payload: T) => {
      if (TICKET_EVENTS.includes(event) && payload?.ticketId === ticketId) latest.current.onEvent(payload)
    }
    if (s.connected) join()
    s.on('connect', rejoin)
    s.onAny(listener)
    return () => {
      s.off('connect', rejoin)
      s.offAny(listener)
      if (s.connected) s.emit('ticket:leave', { ticketId })
    }
  }, [ticketId, latest])
}
