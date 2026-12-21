import { io, type Socket } from 'socket.io-client'
import { getAccessToken, refreshAccessToken } from './api'

// The app's only socket. Created on first use, which is always after sign-in
// (only signed-in pages use it). Same origin as the API, like /api.
let socket: Socket | undefined

export function getSocket(): Socket {
  if (socket) return socket
  const s = io({
    transports: ['websocket'],
    // A function, so every reconnect sends the current token, not the one from sign-in.
    auth: (cb) => cb({ token: getAccessToken() }),
  })
  // The server refused the handshake (token expired): refresh once, then retry.
  // If the refresh fails too, the session is over and the socket stays down.
  let retried = false
  s.on('connect', () => {
    retried = false
  })
  // The server drops sockets on a role change; reconnecting picks up the new
  // role's rooms. A removed member fails the handshake and the refresh and stays down.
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
