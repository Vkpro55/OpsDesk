# Socket events

Socket.io on the API server, same port, path `/socket.io`. Websocket transport only: no long polling, so no sticky sessions. Every API instance shares rooms through the Redis adapter (see `docs/deployment.md`, "Running more than one API server").

## Connecting

```ts
io(API_URL, { transports: ['websocket'], auth: (cb) => cb({ token: getAccessToken() }) });
```

- `auth.token` is the access JWT. Pass `auth` as a function so every reconnect sends the current token.
- The handshake verifies the token and loads the active membership. If either fails, the client gets `connect_error` with message `UNAUTHENTICATED` and joins nothing. Refresh the token (`POST /auth/refresh`) once and connect again.
- An open socket outlives its 15-minute token. Removing a member or changing their role disconnects that member's sockets in the org at once (`disconnect` reason `io server disconnect`). Socket.io does not reconnect after that reason by itself: call `socket.connect()`. On reconnect the member gets rooms for their current role, or `UNAUTHENTICATED` if removed.
- Every other drop reconnects by itself. Rooms don't survive it: see "Resync".

## Rooms

| Room | Who is in it | Joined | Receives |
|---|---|---|---|
| `org:<orgId>:user:<userId>` | every socket of that user signed in to that org (a user in two orgs has one room per org) | on connect | `notification:created` |
| `org:<orgId>:staff` | agents, managers, owners | on connect | `queue:updated`, `presence:updated` |
| `ticket:<ticketId>` | anyone who may view the ticket | `ticket:join` | public ticket events, public `typing:start`, the assignee's `presence:updated` |
| `ticket:<ticketId>:agents` | staff who may view the ticket | `ticket:join` | staff ticket events (notes included), internal `typing:start`, `viewers:updated` |

The client never names a room. It sends a ticket id, and the server builds the room names after the same `canViewTicket` check REST uses. Customers are never put in an `:agents` room, so anything sent only there can't reach them.

## Events

C→S = client to server, S→C = server to client. The shapes in the Payload column (`item`, `ticket`, `notification`) are under "Shapes".

| Event | Direction | Payload | Received by | Ack |
|---|---|---|---|---|
| `ticket:join` | C→S | `{ ticketId, lastSeq? }` | – | `{ ok: true }`. With `lastSeq`: `{ ok: true, seq, events }` or `{ ok: true, resyncRequired: true }` (see "Resync"). Not visible or not found: `TICKET_NOT_FOUND`, and nothing is joined |
| `ticket:leave` | C→S | `{ ticketId }` | – | `{ ok: true }` |
| `typing:start` | C→S | `{ ticketId, channel: 'public' \| 'internal' }` | – | `{ ok: true }`. Not joined to that channel's room: `NOT_IN_TICKET` (a customer sending `internal` always gets this) |
| `presence:away` | C→S | none | – | none. This tab is idle (5 min without input) or hidden |
| `presence:active` | C→S | none | – | none. This tab is in use again |
| `presence:list` | C→S | `{}` | – | `{ ok: true, presence: { [userId]: 'online' \| 'away' } }`. Staff get the whole org; a customer gets only the assignees of their open tickets. Anyone not listed is offline |
| `message:created` | S→C | `{ ticketId, seq, item }` (`item.kind: 'message'`) | `ticket:<id>` | – |
| `note:created` | S→C | `{ ticketId, seq, item }` (`item.kind: 'message'`, `visibility: 'internal'`) | `ticket:<id>:agents` | – |
| `ticket:updated` | S→C | `{ ticketId, seq, item, ticket }` (`item.kind: 'event'`) | staff view to `ticket:<id>:agents`; customer view to the rest of `ticket:<id>`, public events only | – |
| `queue:updated` | S→C | `{ ticketId, seq, ticket }` (staff view) | `org:<orgId>:staff`, once after every change to a ticket, creation included | – |
| `typing:start` | S→C | `{ ticketId, channel, userId, name }` | `ticket:<id>` for `public`, `ticket:<id>:agents` for `internal`; never the sender | – |
| `presence:updated` | S→C | `{ userId, status: 'online' \| 'away' \| 'offline' }` | `org:<orgId>:staff`, plus `ticket:<id>` of each open ticket assigned to that user (for its customer) | – |
| `viewers:updated` | S→C | `{ ticketId, viewers: [{ userId, name }] }` | `ticket:<id>:agents`, when a staff socket joins or leaves the ticket. Includes the receiver | – |
| `notification:created` | S→C | `{ notification }` | `org:<orgId>:user:<userId>`: every tab of that user in the notification's org | – |
| `attachment:updated` | S→C | `{ ticketId, messageId, attachmentId, status: 'ready' \| 'rejected' }` (`messageId` null for files sent with the description) | `ticket:<id>:agents` for files on internal notes, else `ticket:<id>`. Sent by the worker. No `seq`: it is not a ticket event and isn't replayed; a client that missed it sees the status on its next REST load | – |

**Acks.** Every client→server event except `presence:away` and `presence:active` answers through an acknowledgement callback: `{ ok: true, ... }` or `{ error: { code, message } }`. Codes are as in REST: `VALIDATION_ERROR` (bad payload), `TICKET_NOT_FOUND`, `NOT_IN_TICKET`, `RATE_LIMITED`, `INTERNAL_ERROR`. Sending without a callback is allowed; the answer is dropped.

**Limits.** Per socket: `typing:start` 10 and `ticket:join` 20 per 10 s. Extra events are dropped without running, and their ack gets `RATE_LIMITED`.

**When.** Ticket events (`message:created`, `note:created`, `ticket:updated`, `queue:updated`) and `notification:created` are sent only after the database transaction commits; a change that rolls back sends nothing. Each ticket event is one socket event carrying that event's `seq`.

**Typing.** Send `typing:start` at most every 3 s while the user types. Receivers hide the indicator 5 s after the last one. There is no `typing:stop`.

## Shapes

**Message item**, the same as a `GET /tickets/:id/messages` entry:
`{ kind: 'message', id, ticketId, authorId, authorName, body, visibility: 'public' | 'internal', mentions: [userId], attachments: [{ id, name, contentType, size, status }], createdAt }`

**Event item:** `{ kind: 'event', id, seq, type, payload, visibility, actorId, actorName, createdAt }`.

| `type` | `payload` | Customers get it |
|---|---|---|
| `ticket.created` | `{ number, subject }` | yes |
| `status.changed` | `{ from, to, auto? }`. `auto: 'stale'` = closed by the scheduled autoclose (no actor; sent by the worker through the Redis emitter) | yes |
| `assignment.changed` | `{ from, to, toName, auto? }` (user ids; `auto` is the auto-assign mode) | yes |
| `priority.changed`, `category.changed` | `{ from, to }` | yes |
| `ticket.merged` | `{ into, intoNumber }` (this ticket was merged away and closed) | yes |
| `ticket.merged_in` | `{ from, fromNumber, messages }` (another ticket's messages moved in) | yes |
| `tags.changed` | `{ added, removed }` | no |
| `ticket.linked` | `{ ticketId, number }` | no |
| `sla.at_risk`, `sla.breached` | `{ clock: 'firstResponse' \| 'resolution' }`. The breach check moved that SLA clock (80% used, or past due). No actor; sent by the worker through the Redis emitter, with the ticket's new `sla` | no |

**Ticket view:** `{ id, number, subject, description, status, priority, category, tags, requesterId, requesterName, assigneeId, assigneeName, mergedInto, links, allowedMoves, seq, lastActivityAt, createdAt, updatedAt, sla }`. It is the same as `GET /tickets/:id` for that audience, without `related`; customers never get `sla`; staff get its progress fields (`leftMin`, `usedPct`) as of the emit, like REST. After `ticket.merged`, `ticket.merged_in` or `ticket.linked`, refetch the ticket to get `related`.

**Notification:** `{ id, type, ticketId, ticketNumber, subject, actorName, readAt, createdAt }`. The same as a `GET /notifications` item.

## Ordering

`seq` goes up by one per ticket event. Apply a live event only when `seq === lastSeq + 1`. A lower `seq` is a duplicate: drop it. Any other jump means something was missed (for a customer, often an internal event they never get): resync.

## Resync

Rooms don't survive a dropped connection. So on every (re)connect, and on a gap in live events, the client sends `ticket:join` with the `lastSeq` it shows. The server joins the rooms first and then reads, so anything committed in between arrives both live and in the replay; the client drops the duplicate by `seq`. The ack is one of:

| Ack | Meaning | Client does |
|---|---|---|
| `{ ok: true, seq, events: [{ event, payload }] }` | The missed events, oldest first, in exactly the shape they'd have arrived live. Customers get public ones only | Apply them in order, accepting gaps in this list (it is complete for this viewer), then set `lastSeq = seq` |
| `{ ok: true, resyncRequired: true }` | More than 200 missed, some already expired (7-day TTL), or `lastSeq` is ahead of the server | Refetch the ticket and thread over REST |

Without `lastSeq` the ack is just `{ ok: true }`. Lists (staff queue, My tickets) and notifications don't replay: refetch them over REST after a reconnect.

## A working client, step by step

1. Connect with `auth` as a function. On `UNAUTHENTICATED`, refresh the token once and connect again.
2. Load the ticket and thread over REST and keep `ticket.seq` as `lastSeq`. Send `ticket:join` with `{ ticketId, lastSeq }`.
3. Apply `message:created`, `note:created` and `ticket:updated` by the ordering rule. Replace the ticket with `ticket` when an event carries one.
4. On every `connect` after the first, join again with `lastSeq` and apply the ack ("Resync"). Refetch lists and `GET /notifications`.
5. Send `ticket:leave` when the ticket screen closes.

## Presence

Each socket keeps `presence:<orgId>:<userId>:<socketId>` in Redis. The value is `online` or `away`, with a 60 s TTL refreshed every 25 s, so a crashed server's sockets expire on their own. A user is online if any tab is online, away if all are away, and offline with none. A change is announced only when that combined status changes, so a second tab or a reconnect is silent. Auto-assign prefers online agents and falls back to all active agents.

Viewers are a Redis set `viewers:<orgId>:<ticketId>` of `userId:socketId`. Entries whose presence key expired are dropped the next time the set is announced.
