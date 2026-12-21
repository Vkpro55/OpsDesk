# Deployment

## Running more than one API server

Any number of API instances can run behind one load balancer. Nothing about a socket lives only in the memory of the server it's connected to.

**Delivery across servers: the Redis adapter.** Every instance attaches `@socket.io/redis-adapter` (`server/src/sockets/index.ts`). An emit to a room on one server is published through Redis, and each server delivers it to its own sockets in that room. A change saved through server A therefore reaches a browser connected to server B. Room membership is per server: it is rebuilt by `ticket:join` after every connect (see `socket-events.md`, "Resync").

**No sticky sessions: websocket only.** Server and client use `transports: ['websocket']`. Long polling sends a series of HTTP requests that must all hit the same server, which would need sticky sessions. A websocket is one long-lived connection, so it stays on whichever server accepted it. The load balancer can route every new connection anywhere.

What the proxy or load balancer in front must do for `/socket.io/`:
- Pass the websocket upgrade through (`Upgrade` and `Connection` headers, HTTP/1.1 to the API).
- Keep an idle connection open for at least 45 s. socket.io 4.8.4 pings every 25 s and gives up after 20 s more without an answer (engine.io 6.6.13 defaults), so a shorter idle timeout cuts healthy sockets.

**Presence survives a crash: expiring Redis keys.** Each socket writes `presence:<orgId>:<userId>:<socketId>` with a 60 s TTL and refreshes it every 25 s. Presence is read from Redis, never from one server's memory, so every instance sees the same answer. If a server dies without cleaning up, its keys stop being refreshed and expire within 60 s, with nobody deleting anything. From then on every read (`presence:list`, auto-assign's online check, a user's combined status) leaves those sockets out, and viewer lists drop them the next time they are announced. An expiry itself is not pushed as `presence:updated`: a screen still showing that user online corrects itself on its next `presence:list`, which clients send on every connect. The users' browsers reconnect to another server anyway, which writes fresh keys.

**The worker emits through Redis (M6).** The job worker holds no socket connections and has no HTTP server. It publishes through `@socket.io/redis-emitter` (`server/src/jobs/emitter.ts`) on the same Redis, and the API servers' adapter delivers those emits to browsers exactly like their own.

**Rolling deploy.** On `SIGTERM` an API server stops accepting new connections, then closes Socket.io (`closeSockets`): its clients are disconnected, and pending Redis work (presence, viewers, notifications) finishes before the Redis clients are closed. In-flight HTTP requests finish, then the process exits (`server/src/lifecycle/shutdown.ts`). Each disconnected browser reconnects on its own, and the load balancer sends it to a server that is still up. On that connect the client joins its ticket again with `lastSeq` and gets every event it missed in the gap, or is told to refetch over REST (`socket-events.md`, "Resync"). Lists and notifications refetch over REST. Nothing changes for the user beyond the "Reconnecting…" badge.
