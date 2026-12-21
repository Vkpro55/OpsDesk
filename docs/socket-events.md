# Socket events

Socket.io on the API server, same port. Websocket transport only (no long polling, so no sticky sessions). The Redis adapter delivers emits across API instances.

## Connecting

```ts
io(API_URL, { transports: ['websocket'], auth: (cb) => cb({ token: getAccessToken() }) });
```

- `auth.token` is the access JWT. Pass `auth` as a function so every reconnect sends the current token.
- The handshake verifies the token and loads the active membership. If either fails, the client gets `connect_error` with message `UNAUTHENTICATED` and no socket is created.
- An open socket outlives its 15-minute token. Removing a member or changing their role disconnects that member's sockets in the org at once (`disconnect` reason `io server disconnect`); on reconnect they get rooms for their current role.

## Rooms

| Room | Who joins | When | Receives |
|---|---|---|---|
| `user:<userId>` | every socket of that user | on connect | personal notifications |
| `org:<orgId>:staff` | agents, managers, owners | on connect | queue and dashboard updates |
| `ticket:<ticketId>` | anyone who may view the ticket | `ticket:join` | public replies, status, assignment |
| `ticket:<ticketId>:agents` | staff who may view the ticket | `ticket:join` | internal notes |

The client never names a room; it sends a ticket id and the server builds the room names after the same `canViewTicket` check REST uses. Customers are never put in an `:agents` room, so internal content sent only there can't reach them.

## Client → server

All take an acknowledgement callback. It gets `{ ok: true }` or `{ error: { code, message } }` (codes as in REST: `VALIDATION_ERROR`, `TICKET_NOT_FOUND`, `NOT_IN_TICKET`, `INTERNAL_ERROR`). Presence and typing events may be sent without one.

| Event | Payload | Effect |
|---|---|---|
| `ticket:join` | `{ ticketId, lastSeq? }` | Joins `ticket:<id>`, plus `ticket:<id>:agents` for staff. Not visible or not found → `TICKET_NOT_FOUND`, joins nothing. With `lastSeq`, the ack also carries what was missed (see "Resync"). |
| `ticket:leave` | `{ ticketId }` | Leaves both ticket rooms. |
| `typing:start` | `{ ticketId, channel: 'public' \| 'internal' }` | Tells the others in the ticket the sender is typing. Only after `ticket:join` (else `NOT_IN_TICKET`). Send at most every 3 s while typing; the indicator hides 5 s after the last one. |
| `presence:away` / `presence:active` | none | Marks this tab away (idle 5 min or hidden) or back. |
| `presence:list` | `{}` | Ack `{ ok: true, presence: { [userId]: 'online' \| 'away' } }`. Staff get the whole org; a customer only the assignees of their open tickets. Anyone missing is offline. |

## Server → client

Ticket events (the first four) are sent only after the database transaction commits; a change that rolls back sends nothing. One event per ticket event, carrying that event's `seq` (see "Ordering" below). `item` has the same shape as one entry of `GET /tickets/:id/messages`; `ticket` is the same DTO as `GET /tickets/:id` for that audience (customers never get `sla`).

| Event | Room | Payload | When |
|---|---|---|---|
| `message:created` | `ticket:<id>` | `{ ticketId, seq, item }` (`item.kind: 'message'`, with `authorName`) | public reply |
| `note:created` | `ticket:<id>:agents` | `{ ticketId, seq, item }` (`item.visibility: 'internal'`) | internal note |
| `ticket:updated` | staff view to `ticket:<id>:agents`; customer view to the rest of `ticket:<id>` | `{ ticketId, seq, item, ticket }` (`item.kind: 'event'`, with `actorName`) | any other ticket event: status, assignment, priority, category, merge, and (staff only) tags and links |
| `queue:updated` | `org:<orgId>:staff` | `{ ticketId, seq, ticket }` (staff view) | once after every change to a ticket, including creation |
| `typing:start` | `ticket:<id>` for `public`, `ticket:<id>:agents` for `internal`; never back to the sender | `{ ticketId, channel, userId, name }` | someone in the ticket sent `typing:start` |
| `presence:updated` | `org:<orgId>:staff`, plus `ticket:<id>` of each open ticket assigned to that user (for the customers) | `{ userId, status: 'online' \| 'away' \| 'offline' }` | a user's combined status changes |
| `notification:created` | `user:<userId>` (every tab of that user) | `{ notification }` (same shape as a `GET /notifications` item) | after commit, when a change notifies that user. Missed ones come from `GET /notifications` after a reconnect |
| `viewers:updated` | `ticket:<id>:agents` | `{ ticketId, viewers: [{ userId, name }] }` | a staff socket joins or leaves the ticket (customers aren't listed) |

## Ordering

`seq` increases by one per ticket event. A client applies a live event only when `seq === lastSeq + 1`; a lower `seq` is a duplicate. Any other jump means something was missed (for a customer, often an internal event they never get): resync.

## Resync

Rooms don't survive a dropped connection, so on every (re)connect, and on a gap in live events, the client sends `ticket:join` with the `lastSeq` it shows. The server joins the rooms first, then reads, so anything committed meanwhile arrives both live and in the replay; the client drops the duplicate by `seq`. The ack is one of:

| Ack | Meaning | Client does |
|---|---|---|
| `{ ok: true, seq, events: [{ event, payload }] }` | the missed events, oldest first, in exactly the shape they'd have arrived live; customers get public ones only | apply them in order, accepting gaps in this list (it is complete for this viewer), then set `lastSeq = seq` |
| `{ ok: true, resyncRequired: true }` | more than 200 missed, some already expired (7-day TTL), or `lastSeq` is ahead of the server | refetch the ticket and thread over REST |

Without `lastSeq` the ack is just `{ ok: true }`. Lists (staff queue, My tickets) don't replay: they refetch after a reconnect.

## Presence

Each socket keeps `presence:<orgId>:<userId>:<socketId>` in Redis (value `online` or `away`, 60 s TTL, refreshed every 25 s), so a crashed server's sockets expire on their own. A user is online if any tab is online, away if all are away, offline with none. Changes are announced only when that combined status changes, so a second tab or a reconnect is silent. Auto-assign prefers online agents and falls back to all active agents.

Viewers are a Redis set `viewers:<orgId>:<ticketId>` of `userId:socketId`; entries whose presence key expired are dropped when the set is next announced.
