# Socket events

Socket.io on the API server, same port. Websocket transport only (no long polling, so no sticky sessions). The Redis adapter delivers emits across API instances.

## Connecting

```ts
io(API_URL, { transports: ['websocket'], auth: (cb) => cb({ token: getAccessToken() }) });
```

- `auth.token` is the access JWT. Pass `auth` as a function so every reconnect sends the current token.
- The handshake verifies the token and loads the active membership. If either fails, the client gets `connect_error` with message `UNAUTHENTICATED` and no socket is created.
- An open socket outlives its 15-minute token. Removing a member disconnects that member's sockets in the org at once (`disconnect` reason `io server disconnect`).

## Rooms

| Room | Who joins | When |
|---|---|---|
| `user:<userId>` | every socket of that user | on connect |

The client never names a room; the server joins it after its own checks.

## Events

None yet.
