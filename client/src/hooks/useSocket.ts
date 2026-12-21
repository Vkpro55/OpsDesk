import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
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

// Runs fn when the socket comes back after being down (not on the first connect).
function onReconnect(s: ReturnType<typeof getSocket>, fn: (reconnected: boolean) => void) {
  let wasDown = false
  const down = () => {
    wasDown = true
  }
  const up = () => {
    fn(wasDown)
    wasDown = false
  }
  s.on('disconnect', down)
  s.on('connect', up)
  return () => {
    s.off('disconnect', down)
    s.off('connect', up)
  }
}

// Lists are cheap to reload and complex to replay: refetch them after a reconnect.
export function useOnReconnect(fn: () => void) {
  const latest = useLatest(fn)
  useEffect(() => onReconnect(getSocket(), (reconnected) => reconnected && latest.current()), [latest])
}

// Every connect, including the first one if the socket wasn't up at mount.
export function useOnConnect(fn: () => void) {
  const latest = useLatest(fn)
  useEffect(() => onReconnect(getSocket(), () => latest.current()), [latest])
}

export const emit = (event: string, payload?: unknown) => getSocket().emit(event, payload)

// Client → server events answer through an ack: { ok: true, ... } or { error }.
// Rejects after 10s (or when offline long enough); callers retry on connect.
export const request = <T>(event: string, payload: unknown = {}) =>
  getSocket().timeout(10_000).emitWithAck(event, payload) as Promise<T>

export const isConnected = () => getSocket().connected

const TICKET_EVENTS = ['message:created', 'note:created', 'ticket:updated']

interface ChannelHandlers<E, A> {
  // The seq the screen shows, or undefined while it's still loading.
  lastSeq: () => number | undefined
  onEvent: (payload: E) => void
  // The join acknowledgement after a resync; `reconnected` = the socket had dropped.
  onReplay: (ack: A, reconnected: boolean) => void
}

// In the ticket's rooms while mounted. Rooms don't survive a dropped
// connection, so every connect joins again with lastSeq and the server replays
// what was missed. Returns resync(), for a gap in live events.
export function useTicketChannel<E extends { ticketId: string }, A>(ticketId: string, handlers: ChannelHandlers<E, A>) {
  const latest = useLatest(handlers)

  const resync = useCallback(
    (reconnected = false) => {
      const s = getSocket()
      if (!s.connected) return // the next connect resyncs
      s.timeout(10_000)
        .emitWithAck('ticket:join', { ticketId, lastSeq: latest.current.lastSeq() })
        .then(
          (ack: A) => latest.current.onReplay(ack, reconnected),
          () => {},
        )
    },
    [ticketId, latest],
  )

  useEffect(() => {
    const s = getSocket()
    const listener = (event: string, payload: E) => {
      if (TICKET_EVENTS.includes(event) && payload?.ticketId === ticketId) latest.current.onEvent(payload)
    }
    if (s.connected) s.emit('ticket:join', { ticketId })
    const stop = onReconnect(s, resync)
    s.onAny(listener)
    return () => {
      stop()
      s.offAny(listener)
      if (s.connected) s.emit('ticket:leave', { ticketId })
    }
  }, [ticketId, resync, latest])

  return resync
}
