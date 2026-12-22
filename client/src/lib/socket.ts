import { io, type Socket } from 'socket.io-client'
import { getAccessToken, refreshAccessToken } from './api'

let socket: Socket | undefined

export function getSocket(): Socket {
  if (socket) return socket
  const s = io({
    transports: ['websocket'],
    // A function: each reconnect needs the current token.
    auth: (cb) => cb({ token: getAccessToken() }),
  })
  let retried = false
  s.on('connect', () => {
    retried = false
  })
  // The server kicks on a role change: rejoin.
  s.on('disconnect', (reason) => {
    if (reason === 'io server disconnect') s.connect()
  })
  s.on('connect_error', () => {
    if (s.active || retried) return
    retried = true
    refreshAccessToken().then(
      () => s.connect(),
      () => {},
    )
  })
  socket = s
  return s
}

export function closeSocket() {
  socket?.disconnect()
  socket = undefined
}
