# API v1

Base path `/api/v1`. JSON in and out (two routes also take `multipart/form-data`, see [Attachments](#attachments)). Times are ISO 8601 UTC. Ids are 24-character hex strings. Every request is validated: unknown or bad fields get `400 VALIDATION_ERROR`.

- **Auth:** `Authorization: Bearer <accessToken>` (a JWT, valid 15 minutes). Session responses (signup, login, Google, invite accept) return `{ user, org, accessToken }` and set the `rt` refresh cookie (httpOnly, path `/api/v1/auth`). `POST /auth/refresh` swaps it for a new access token and a new cookie.
- **Roles:** owner > manager > agent > customer. "Min role" below means that role and every role above it. The org always comes from the token, never from the request.
- **Request id:** every response has `x-request-id` (send your own to use it); errors carry it as `error.requestId`, and the server logs it on every line.
- **Errors:** `{ error: { code, message, details, requestId } }` with the HTTP status. `details` is `{}` unless the code says otherwise. All codes are in [Errors](#errors).

## Rate limits
Per minute, counted in Redis, so the limit holds across API servers. Each request counts against both the user's and the org's limit; `auth` counts per IP.

| Tier | Routes | Per user | Per org |
|---|---|---|---|
| read | every signed-in GET | 300 | 3,000 |
| write | every signed-in POST/PATCH/DELETE | 60 | 600 |
| expensive | `GET /tickets?q=` (search), `GET /analytics`, `POST /reports/tickets`; counted on top of read or write | 20 | 100 |
| auth | `POST /auth/signup`, `/auth/login`, `/auth/google`, `/auth/refresh`, `/invites/:token/accept` | 10 per IP | – |

Every limited response carries `RateLimit-Remaining` (the lower of the user's and the org's). Over the limit: `429 RATE_LIMITED` with `Retry-After` (seconds). Socket events have their own limits (see socket-events.md).

## Endpoint index
"public" = no token. Details, bodies and errors are in the section for each group below.

| Method | Path | Min role | Tier |
|---|---|---|---|
| GET | `/health/live` | public | – |
| GET | `/health/ready` | public | – |
| POST | `/auth/signup` | public | auth |
| POST | `/auth/login` | public | auth |
| POST | `/auth/google` | public | auth |
| POST | `/auth/refresh` | `rt` cookie | auth |
| POST | `/auth/logout` | `rt` cookie | – |
| GET | `/me` | customer | read |
| GET | `/invites/:token` | public | – |
| POST | `/invites/:token/accept` | public | auth |
| GET | `/members` | manager | read |
| PATCH | `/members/:id` | manager | write |
| DELETE | `/members/:id` | manager | write |
| POST | `/members/invites` | manager | write |
| POST | `/members/invites/:id/resend` | manager | write |
| GET | `/members/staff` | agent | read |
| GET | `/org/settings` | manager | read |
| PATCH | `/org/settings` | manager (some fields owner) | write |
| POST | `/tickets` | customer | write |
| GET | `/tickets` | customer | read (+ expensive with `q`) |
| GET | `/tickets/counts` | customer | read |
| GET | `/tickets/:id` | customer | read |
| PATCH | `/tickets/:id` | agent | write |
| GET | `/tickets/:id/messages` | customer | read |
| POST | `/tickets/:id/messages` | customer | write |
| GET | `/tickets/:id/attachments/:attachmentId` | customer | read |
| POST | `/tickets/:id/status` | customer (reopen only) | write |
| POST | `/tickets/:id/assign` | agent | write |
| POST | `/tickets/:id/merge` | agent | write |
| POST | `/tickets/:id/links` | agent | write |
| GET | `/views` | agent | read |
| POST | `/views` | agent | write |
| DELETE | `/views/:id` | agent | write |
| GET | `/notifications` | customer | read |
| POST | `/notifications/read-all` | customer | write |
| POST | `/notifications/:id/read` | customer | write |
| POST | `/reports/tickets` | agent | write + expensive |
| GET | `/reports/:id/download` | agent | read |
| GET | `/sla/summary` | manager | read |
| GET | `/analytics` | manager | read + expensive |
| GET | `/admin/jobs` | manager | read |
| POST | `/admin/jobs/:queue/:id/retry` | manager | write |
| DELETE | `/admin/jobs/:queue/:id` | manager | write |
| POST | `/dev/jobs/sleep` | customer, dev only | – |
| POST | `/dev/flaky-webhook` | public, dev only | – |
| GET | `/dev/boom` | public, dev only | – |
| GET | `/dev/slow` | public, dev only | – |

## Examples
Sign up (a new org and its owner):
```http
POST /api/v1/auth/signup
Content-Type: application/json

{ "orgName": "Acme", "name": "Olga Owner", "email": "olga@acme.com", "password": "correct-horse" }
```
```json
201 Created
Set-Cookie: rt=…; Path=/api/v1/auth; HttpOnly; Secure; SameSite=Lax

{
  "user": { "id": "6b29f7cc2e2ac5003c42ceaa", "email": "olga@acme.com", "name": "Olga Owner" },
  "org": { "id": "6b29f7cb2e2ac5003c42cea4", "name": "Acme", "slug": "acme" },
  "accessToken": "eyJhbGciOiJIUzI1NiIs…"
}
```

Create a ticket (as a customer):
```http
POST /api/v1/tickets
Authorization: Bearer eyJhbGciOiJIUzI1NiIs…

{ "subject": "Invoice shows the wrong VAT", "description": "Invoice #2291 charges 20%, we're zero-rated.", "category": "billing", "priority": "high" }
```
```json
201 Created

{
  "id": "6b2a01d9cf542a1a8c4e7b10", "number": 1001, "subject": "Invoice shows the wrong VAT",
  "description": "Invoice #2291 charges 20%, we're zero-rated.", "status": "open", "priority": "high",
  "category": "billing", "tags": [], "requesterId": "6b29f7d8cf542a1a8c4e7ac2", "requesterName": "Cara Customer",
  "assigneeId": null, "assigneeName": null, "mergedInto": null, "links": [], "allowedMoves": [], "attachments": [],
  "seq": 1, "lastActivityAt": "2026-12-22T05:10:00.000Z", "createdAt": "2026-12-22T05:10:00.000Z",
  "updatedAt": "2026-12-22T05:10:00.000Z"
}
```
Staff get the same ticket plus `sla`, and `allowedMoves` from the state machine.

List, then the next page:
```http
GET /api/v1/tickets?status=open,in_progress&assignee=me&limit=2
GET /api/v1/tickets?status=open,in_progress&assignee=me&limit=2&cursor=1797916200000_6b2a01d9cf542a1a8c4e7b10
```
```json
200 OK
RateLimit-Remaining: 297

{ "items": [ { "id": "6b2a01d9cf542a1a8c4e7b10", "number": 1001, "…": "…" }, { "…": "…" } ],
  "nextCursor": "1797916200000_6b2a01d9cf542a1a8c4e7b10" }
```

Reply with an internal note that mentions a colleague:
```http
POST /api/v1/tickets/6b2a01d9cf542a1a8c4e7b10/messages

{ "body": "@Neha Singh can you check the VAT setup?", "visibility": "internal", "mentions": ["6b29f7cc2e2ac5003c42ceab"] }
```
```json
201 Created

{ "message": { "kind": "message", "id": "6b2a02a1cf542a1a8c4e7b21", "authorId": "6b29f7cc2e2ac5003c42ceaa",
               "authorName": "Olga Owner", "body": "@Neha Singh can you check the VAT setup?", "visibility": "internal",
               "mentions": ["6b29f7cc2e2ac5003c42ceab"], "attachments": [], "createdAt": "2026-12-22T05:12:00.000Z" },
  "ticket": { "id": "6b2a01d9cf542a1a8c4e7b10", "seq": 2, "…": "…" } }
```

A move the state machine refuses:
```http
POST /api/v1/tickets/6b2a01d9cf542a1a8c4e7b10/status

{ "to": "closed" }
```
```json
409 Conflict

{ "error": { "code": "INVALID_STATUS_TRANSITION", "message": "A ticket can't move from in_progress to closed.",
             "details": { "from": "in_progress", "to": "closed", "allowed": ["waiting_on_customer", "resolved", "open"] },
             "requestId": "f8877d82-d796-458a-97db-daba646c154a" } }
```

Over a rate limit:
```json
429 Too Many Requests
Retry-After: 37
RateLimit-Remaining: 0

{ "error": { "code": "RATE_LIMITED", "message": "Too many requests. Try again shortly.", "details": {},
             "requestId": "0f1c…" } }
```

## Health
| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/health/live` | public | Process is up |
| GET | `/health/ready` | public | Mongo + Redis reachable: 200 `{ status: 'ok', workers }` (`workers` = live job worker processes; 0 still counts as ready), else 503 `{ status: 'error' }`. From the moment the server gets `SIGTERM`: 503 `{ status: 'shutting_down' }` while in-flight requests finish |

## Auth
| Method | Path | Auth | Body | Response |
|---|---|---|---|---|
| POST | `/auth/signup` | public | `{ orgName, name, email, password }` | 201 session. `409 EMAIL_TAKEN` |
| POST | `/auth/login` | public | `{ email, password, orgSlug? }` | 200 session. `401 INVALID_CREDENTIALS`, `403 NO_ORG_ACCESS` |
| POST | `/auth/google` | public | `{ idToken, orgName? }` | 201 (with `orgName`, new org) or 200 session |
| POST | `/auth/refresh` | `rt` cookie | – | 200 `{ accessToken }`, rotates the cookie. `401 INVALID_REFRESH_TOKEN` |
| POST | `/auth/logout` | `rt` cookie | – | 204 |
| GET | `/me` | any member | – | `{ user, org: { id, name, slug, categories }, role }` |

## Members (manager and above)
A role can only grant or manage roles **below** its own (owner > manager > agent > customer). The owner can never be changed or removed.

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/members` | – | `{ members: [{ id, userId, name, email, role, status, openTicketCount }], invites: [{ id, email, role, expiresAt, createdAt }] }`. Removed members are left out |
| PATCH | `/members/:id` | `{ role }` (not `owner`) | `{ id, role }`. Making someone a customer also sends their open tickets back to Unassigned, in one transaction. `403 OWNER_PROTECTED`, `403 FORBIDDEN`, `404 MEMBER_NOT_FOUND` |
| DELETE | `/members/:id` | – | 204. Soft delete (`status: 'removed'`), signs them out at once, and their open tickets go back to Unassigned (one `assignment.changed` event each), all in one transaction. Same errors as PATCH |
| POST | `/members/invites` | `{ email, role }` (not `owner`) | 201 invite. `403 FORBIDDEN`, `409 INVITE_EXISTS`, `409 ALREADY_MEMBER` (active or suspended member of this org; removed members can be re-invited) |
| POST | `/members/invites/:id/resend` | – | 200 invite. New link, new 7-day expiry, old link stops working. `404 INVITE_NOT_FOUND` |
| GET | `/members/staff` | – | **Agent and above.** `{ staff: [{ userId, name }] }`: active owners, managers and agents, by name. For @mentions and the assignee picker |

`:id` is the membership (or invite) id. Sending or resending an invite queues an `invite` email job (`email-notifications`); the worker makes the link, so the token is never stored or queued. Each send makes a new link and the old one stops working. Until an email provider is set up, the worker logs the email instead of sending it.

## Org settings (manager and above)
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/org/settings` | – | `{ name, timezone, businessHours, slaPolicies, categories, autoAssignMode, webhookUrl, webhookSecret }`. `webhookSecret` is sent to the owner only |
| PATCH | `/org/settings` | Any subset of the response fields except `webhookSecret`; unknown keys → 400 | 200 full settings. `403 FORBIDDEN` if a non-owner sends `name`, `timezone` or `webhookUrl`. `400 VALIDATION_ERROR`, also for a week with no open day (SLA clocks could never run) or an empty `categories` (customers couldn't file a ticket) |

- `timezone`: IANA `Area/Location` name or `UTC` (offsets like `+05:30` are refused).
- `businessHours`: `{ mon..sun: { open: 'HH:MM', close: 'HH:MM' } | null }` in the org's timezone; `null` = closed; close after open.
- `slaPolicies`: exactly one per priority `urgent|high|medium|low`: `{ priority, firstResponseMins, resolutionMins }`. Whole **business** minutes > 0, resolution ≥ first response. New targets apply to new tickets only.
- `categories`: up to 50 unique (case-insensitive) names, 1–40 chars.
- `autoAssignMode`: `off|round_robin|least_loaded`. Applied on `POST /tickets` to active agents (not managers or owners): round-robin takes turns in `userId` order; least-loaded picks the lowest `openTicketCount`. No active agent → the ticket stays unassigned.
- `webhookUrl`: `https` URL (`http` also allowed outside production), up to 2000 chars, or `null` to turn webhooks off. Setting it the first time makes `webhookSecret` (64 hex chars); it is kept when the URL changes or is turned off. See [Webhooks](#webhooks).

## Tickets (any member)
Customers see and list only tickets they requested; agents, managers and owners see every ticket in the org (ADR-020).

| Method | Path | Body / query | Response |
|---|---|---|---|
| POST | `/tickets` | `{ subject, description, category, priority?, requesterId? }` | 201 ticket. `priority`: `urgent\|high\|medium\|low` (default `medium`). `category` must be one of the org's categories, else `400 INVALID_CATEGORY`. `requesterId`: staff only (ignored for customers), an active customer of the org, else `400 INVALID_REQUESTER`; omitted = the caller. Also takes multipart with files (see Attachments). The ticket has `attachments` (files sent with the description) |
| GET | `/tickets` | `?limit=1..100` (default 25) `&cursor=` and these filters, all optional and combined with AND: `status`, `priority` (comma-separated lists, match any); `assignee=me\|none\|<userId>`; `requester=<userId>` (staff only; ignored for customers); `category`; `tags` (comma-separated, ticket must have all); `createdFrom`, `createdTo` (ISO date-time with offset; from inclusive, to exclusive); `slaState=at_risk\|breached` (staff only, ignored for customers; same rule as the counts strip); `q` (search text, 1–200 chars); `sort=relevance\|updated` | `{ items: [ticket], nextCursor }`. Default order: newest `updatedAt` first; with `q`, best match first unless `sort=updated`. Pass `nextCursor` back as `cursor` (with the same filters); `null` = last page. `q` matches words in the subject, description and replies (customers: public replies only; staff: internal notes too), up to 1,000 tickets. Unknown parameters or values → 400 |
| GET | `/tickets/counts` | – | `{ open, in_progress, waiting_on_customer, resolved, closed, unassigned, mine }`: counts of the tickets the caller can see, from one aggregation. `unassigned` and `mine` count open, in-progress and waiting tickets only. Staff also get `slaAtRisk` and `slaBreached`: open tickets with a running SLA clock at risk / breached (a ticket counts once, as breached if any clock is) |
| GET | `/tickets/:id` | – | ticket plus `related: { mergedInto: ref \| null, links: [ref] }`, where ref = `{ id, number, subject, status }`, listing only tickets the caller may open. `404 TICKET_NOT_FOUND` if missing **or** not visible to the caller |
| PATCH | `/tickets/:id` | `{ priority?, category?, tags? }` (at least one; anything else, e.g. `status`, → 400) | 200 ticket. Agent and above (customers `403 FORBIDDEN`). `category` must be one of the org's categories (`400 INVALID_CATEGORY`). `tags`: up to 20, each 1–30 chars, sent whole (replaces the list), trimmed, lowercased and de-duplicated. One event per field that actually changed: `priority.changed` / `category.changed` `{ from, to }` (public), `tags.changed` `{ added, removed }` (internal). Nothing changed = no event. Status only moves through `/status` |

Ticket: `{ id, number, subject, description, status, priority, category, tags, requesterId, requesterName, assigneeId, assigneeName, mergedInto, links, allowedMoves, seq, lastActivityAt, createdAt, updatedAt }`, plus `sla` for staff only. Numbers start at 1001 per org. `allowedMoves`: the statuses the caller may move it to by hand (staff: the state machine's moves; customers: `['open']` on a resolved ticket, else `[]`).

`sla` (staff only; `null` on tickets made before SLA tracking): `{ firstResponse: { targetMin, warnAt, dueAt, metAt, state, usedMin, leftMin, usedPct }, resolution: { …same, remainingMin } }`. Minutes are business minutes (may be fractional); `usedMin` is set when a clock stops; `leftMin` (negative = over) and `usedPct` are computed by the server as of the response, `null` once the clock has stopped (a paused clock shows what it had left); `warnAt` is when 80% of the target is used. `state` is `on_track|at_risk|breached|met|paused`. First response is met by the first public staff reply (not a note). Resolution pauses in `waiting_on_customer` (`remainingMin` = business minutes left, negative if late) and resumes from there; both stop on `resolved`/`closed`, and a reopened ticket resumes resolution. A priority change moves both targets by the difference between the old and new policy (see ADR-025).

### Conversation and status
All of these return `404 TICKET_NOT_FOUND` when the caller can't see a ticket involved.

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/tickets/:id/messages` | – | `{ items }`, oldest first. Each item is `{ kind: 'message', id, authorId, authorName, body, visibility, mentions, attachments, createdAt }` or an activity line `{ kind: 'event', id, seq, type, payload, actorId, actorName, createdAt }`. **Customers get public items only** |
| POST | `/tickets/:id/messages` | `{ body, visibility?: 'public'\|'internal', mentions?: [userId] }` | 201 `{ message, ticket }`. `403 FORBIDDEN` (customer sends `internal`), `400 INVALID_MENTION` (not active staff of the org), `409 TICKET_CLOSED`. Also takes multipart with files (see Attachments) |
| GET | `/tickets/:id/attachments/:attachmentId` | – | 200 the file, as a download (`Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`). `404 ATTACHMENT_NOT_FOUND` (no such file, or a customer asking for one on an internal note), `404 TICKET_NOT_FOUND` (can't view the ticket), `409 ATTACHMENT_NOT_READY` (still being checked, or rejected) |
| POST | `/tickets/:id/status` | `{ to }` | 200 ticket. `409 INVALID_STATUS_TRANSITION` with `details: { from, to, allowed }`; `403 FORBIDDEN` if a customer does anything but reopen a resolved ticket |
| POST | `/tickets/:id/assign` | `{ assigneeId: userId \| null }` | 200 ticket. Agent and above. Agents may only take an unassigned ticket (`assigneeId` = themselves) or unassign their own; anything else `403 FORBIDDEN`. Managers and owners may assign anyone. `400 INVALID_ASSIGNEE` (not active staff of the org), `409 TICKET_CLOSED`. Same assignee = no-op, no event |
| POST | `/tickets/:id/merge` | `{ targetId }` | 200 the source ticket, now `closed` with `mergedInto`. Agent and above. One transaction: every message moves to the target, the source's description (with its attachments) is added to the target as a public message from the requester at its original time, tags are combined, the source closes **through the state machine** (so an `in_progress` source gets `409 INVALID_STATUS_TRANSITION`; move it to open or resolved first), its assignee's open count drops, and events are written on both (`ticket.merged` `{ into, intoNumber }` + `status.changed` on the source, `ticket.merged_in` `{ from, fromNumber, messages }` on the target, `messages` counting the description; all public). `400 INVALID_MERGE` (itself), `409 TICKET_CLOSED` (closed target), `409 MERGE_REQUESTER_MISMATCH` (different requesters: one customer's messages would show in another's ticket; link instead) |
| POST | `/tickets/:id/links` | `{ ticketId }` | 200 ticket. Agent and above. Adds each ticket to the other's `links`, no status change, one internal `ticket.linked` `{ ticketId, number }` event on each. Already linked = no-op. `400 INVALID_LINK` (itself) |

Automatic moves on a **public** reply: customer on `waiting_on_customer` → `in_progress`, customer on `resolved` → `open`, staff on `open` → `in_progress`. Every change bumps `ticket.seq` and writes one event per change (`message.created`, `status.changed`, `assignment.changed`) in the same transaction; a note's event is `internal`, status and assignment events are `public`. `assignment.changed` payload: `{ from, to, toName, auto? }` (`auto` = the mode, on auto-assign at create).

`openTicketCount` on a membership = that person's assigned tickets in `open`, `in_progress` or `waiting_on_customer`. It moves in the same transaction as every assignment and status change (resolving lowers it, reopening raises it).

### Attachments
`POST /tickets` and `POST /tickets/:id/messages` take `multipart/form-data` as well as JSON: the same fields as form fields (repeat `mentions` for several), plus up to 5 files in the field `files`. Allowed: `.png`, `.jpg`/`.jpeg`, `.pdf`, `.txt`, up to 10 MB each. Errors: `400 UNSUPPORTED_FILE_TYPE` (`details.file`), `413 FILE_TOO_LARGE`, `400 TOO_MANY_FILES`. A request that fails keeps no file.

Attachment: `{ id, name, contentType, size, status }`. `status` starts `processing`; an `attachment-processing` job reads the file's first bytes and sets `ready`, or `rejected` (and deletes the file) when they don't match the type its extension claims. The result is pushed as `attachment:updated` (see socket-events.md). Files on internal notes follow the note: customers never see or download them.

## Saved views (agent and above, own only)
A view is a name plus the ticket list's filters, stored as the same strings `GET /tickets` takes in its query string. Each user sees and deletes only their own.
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/views` | – | `{ items: [{ id, name, filters, count }] }`, oldest first. `count`: tickets matching the view now (`null` if its filters no longer parse) |
| POST | `/views` | `{ name, filters }` | 201 `{ id, name, filters }`. `name` 1–40 chars; `filters` keys `status, priority, assignee, requester, category, tags, createdFrom, createdTo, slaState, q` with string values the list accepts, else 400. `409 VIEW_NAME_TAKEN` (same name, same user), `409 TOO_MANY_VIEWS` (20 per user) |
| DELETE | `/views/:id` | – | 204. `404 VIEW_NOT_FOUND` if missing or someone else's |

## Notifications (any member, own only)
The user comes from the token; nobody can read or mark another user's notifications. Created after the ticket change commits, also sent live as `notification:created` (see socket-events.md). Deleted after 30 days (TTL).

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/notifications` | – | `{ items, unreadCount }`, newest 30. Item: `{ id, type, ticketId, ticketNumber, subject, actorName, reportId, rowCount, readAt, createdAt }`; `type` is `assigned`, `mentioned`, `reply` (the requester replied on your ticket), `sla_warning`, `sla_breached` (M7), or `report_ready` (your export is done: `reportId` and `rowCount` set, the ticket fields null; ticket types have `reportId`/`rowCount` null). `actorName` is null for auto-assignment |
| POST | `/notifications/read-all` | – | 204 |
| POST | `/notifications/:id/read` | – | 204. `404 NOTIFICATION_NOT_FOUND` (not yours or gone) |

Sent when: a ticket is assigned to you by someone else (or auto-assigned), you're in a message's `mentions`, or the requester replies publicly on a ticket assigned to you. Never for your own action. Each notification is also emailed once, through the `email-notifications` queue, if you are still an active member when the job runs.

## Reports (agent and above)
| Method | Path | Body | Response |
|---|---|---|---|
| POST | `/reports/tickets` | `{ status?: [status], assignee?: 'me'\|'none', requester?: userId }` (the ticket list's filters) | 202 `{ id, status: 'pending' }` at once. A `report-generation` job writes the CSV, then sends you a `report_ready` notification |
| GET | `/reports/:id/download` | – | 200 `text/csv` download (`tickets-YYYY-MM-DD.csv`). `404 REPORT_NOT_FOUND` (not yours, another org, or older than 7 days), `409 REPORT_NOT_READY` |

CSV columns: Number, Subject, Status, Priority, Category, Tags (space-separated), Requester, Assignee, Created, Updated, Last activity (ISO UTC), in ticket-number order. Every cell is quoted; a cell starting with `= + - @` gets a leading `'` so spreadsheets don't run it as a formula.

## SLA (manager and above)
| Method | Path | Query | Response |
|---|---|---|---|
| GET | `/sla/summary` | `range=7d\|30d\|90d` (default `30d`) | `{ range, from, compliance, previousCompliance, resolved, atRiskCount, breachedCount, avgFirstResponseMin, atRisk: [item], breached: [item], byPriority: [{ priority, firstResponseMins, resolutionMins, resolved, breached, compliance }] }` |

Compliance = resolved (or closed) tickets in the range whose resolution clock stopped on time (state `met`, pauses included) ÷ all of them; `null` when none. `previousCompliance` is the same for the range before. `avgFirstResponseMin`: average business minutes to the first public staff reply (or the stop), for first responses in the range. Live lists: open tickets whose running clock is at risk / breached, each under its worst clock (breached first, then least time left), 20 at most: item = `{ id, number, subject, priority, assigneeName, clock: 'firstResponse'|'resolution', state, leftMin, usedPct }`. Targets in `byPriority` are the current policy.

## Analytics (manager and above)
| Method | Path | Query | Response |
|---|---|---|---|
| GET | `/analytics` | `range=7d\|30d\|90d` (default `30d`) | `{ range, from, to, timezone, computedAt, totals: { created, resolved, medianResolutionMin }, byDay: [{ date, count }], byCategory: [{ category, count }], byPriority: [{ priority, count }], slaTrend: [{ weekStart, resolved, met, compliance }], agents: [{ userId, name, resolved, medianResolutionMin }], heatmap: [{ day, hour, count }] }` |

The range is whole local days (the org's timezone), ending today. `from`, `to`, `byDay[].date` and `slaTrend[].weekStart` are `YYYY-MM-DD`. Counts come from the `analytics-precompute` job (every 15 min), so they can be up to 15 minutes old. Created counts are by creation day; resolved, SLA and agent counts are by the day the resolution clock stopped. `slaTrend` always covers the last 8 weeks (Monday starts), `compliance` is `null` for a week with nothing resolved. Medians are business minutes (waiting on the customer not counted), computed when the response is built, `null` when there's nothing to measure. `heatmap`: `day` 1 = Monday … 7 = Sunday, local hour 0–23, empty cells left out. The response is cached in Redis under `analytics:<orgId>:summary:<range>` until the job next writes (1 hour at most); header `X-Cache: hit|miss`. `computedAt` is when this response was built.

## Admin: jobs (manager and above)
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/admin/jobs` | – | 200 `{ health: { mongo, redis, workers }, totals: { waiting, active, retrying, dead, completed }, queues: [{ name, waiting, active, retrying, dead, completed }], scheduled: [{ id, every, lastRun: { at, ok, ms } \| null, nextRun }], backoff: { attempts, delaysMs }, retrying: [{ id, queue, name, attemptsMade, attempts, error, nextTryAt }], deadLetter: [{ id, queue, name, attemptsMade, error, failedAt }], completed: [{ id, queue, name, attemptsMade, attempts, error, finishedAt }] }` |
| POST | `/admin/jobs/:queue/:id/retry` | – | 204. A retrying job runs now; for `:queue` = `dead-letter`, `:id` is a `deadLetter[].id` and the job is requeued with a fresh retry budget |
| DELETE | `/admin/jobs/:queue/:id` | – | 204. A retrying job is removed; a dead letter is marked discarded |

Counts (`totals`, `queues`) cover every org: queues are shared. The `retrying`, `deadLetter` and `completed` rows, and the actions, are only your org's jobs (newest 500 per queue are checked; at most 100 rows each). Retrying = waiting for another try after a failure. Completed jobs are kept 24 h. Errors: `404 JOB_NOT_FOUND` (no such job, or another org's), `409 JOB_NOT_RETRYING` (it already ran, or isn't waiting for a retry), `409 DEAD_LETTER_RESOLVED`, `404 DEAD_LETTER_NOT_FOUND`.

## Webhooks
When `webhookUrl` is set, every ticket event (the same events as the timeline, internal notes included) is POSTed to it after the change commits, one `webhook-delivery` job per event. The URL and secret are read when the job runs.

Body: `{ id, type, createdAt, ticket: { id, number }, seq, visibility, actorId, payload }` (`id` is the ticket event id).

Headers:
- `X-OpsDesk-Signature: sha256=<hex>`: HMAC-SHA256 of the raw body with `webhookSecret`. Check it against the raw bytes, before parsing, with a constant-time compare.
- `X-OpsDesk-Event`: the event type, e.g. `ticket.created`.
- `X-OpsDesk-Delivery`: the same on every retry of one delivery; use it to drop repeats.

Any 2xx answer is success. Anything else, a network error, or no answer within 10 s is retried 5 times in all (waiting 2, 4, 8, 16 s), then the delivery goes to the dead letters. Redirects are not followed. In production the URL may not resolve to a private, loopback or link-local address.

## Development only (not mounted when `NODE_ENV=production`)
| Method | Path | Body | Response |
|---|---|---|---|
| POST | `/dev/jobs/sleep` | `{ ms?: 0..60000 }` (default 5000) | 202 `{ jobId, requestId }`. Adds a `dev.sleep` job to `report-generation`, to watch the worker log it with this requestId and to try a shutdown mid-job |
| POST | `/dev/flaky-webhook?key=&fails=` | any (no auth) | 502 for the first `fails` (0..20, default 3) calls with this `key` (default `default`), then 200. Point `webhookUrl` here to watch the worker retry a delivery. Counts live in memory until the server restarts |
| GET | `/dev/slow?ms=` | – | 200 `{ ms }` after `ms` (0..60000, default 5000) milliseconds. To watch a shutdown wait for an in-flight request |
| GET | `/dev/boom` | – | Always `500 INTERNAL_ERROR`. Throws on purpose, to check that the error reaches Sentry tagged with the same `requestId` as the response and the log line |

## Invites (public)
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/invites/:token` | – | `{ email, role, expiresAt, hasAccount, org: { name }, invitedBy: { name } }`. `404 INVITE_NOT_FOUND` (unknown, expired or used) |
| POST | `/invites/:token/accept` | `{ name, password }` (new account), `{ password }` (existing account) or `{ idToken }` | 201 session. `401 INVALID_CREDENTIALS`, `403 INVITE_EMAIL_MISMATCH`, `404 INVITE_NOT_FOUND`, `409 ALREADY_MEMBER` |

## Errors
Every error has this body: `{ error: { code, message, details, requestId } }`. Match on `code` and the status, not on `message` (written for people, may change). "Socket" codes come back in a socket event's ack, not over HTTP.

| Code | Status | When |
|---|---|---|
| `VALIDATION_ERROR` | 400 | The body, params or query don't match the schema (`details` = the list of issues), or unknown fields were sent. Also an invite accept missing what that invite needs |
| `BAD_UPLOAD` | 400 | The multipart upload is malformed (`message` says how) |
| `UNSUPPORTED_FILE_TYPE` | 400 | A file isn't `.png`, `.jpg`/`.jpeg`, `.pdf` or `.txt` (`details.file`) |
| `TOO_MANY_FILES` | 400 | More than 5 files in one request |
| `INVALID_CATEGORY` | 400 | The category isn't one of the org's categories |
| `INVALID_REQUESTER` | 400 | `requesterId` isn't an active customer of the org |
| `INVALID_ASSIGNEE` | 400 | `assigneeId` isn't active staff of the org |
| `INVALID_MENTION` | 400 | A mentioned user isn't active staff of the org |
| `INVALID_MERGE` | 400 | A ticket can't be merged into itself |
| `INVALID_LINK` | 400 | A ticket can't be linked to itself |
| `UNAUTHENTICATED` | 401 | Missing, bad or expired access token, or the membership is no longer active |
| `INVALID_CREDENTIALS` | 401 | Wrong email or password (login, invite accept) |
| `INVALID_REFRESH_TOKEN` | 401 | Missing, expired, revoked or reused refresh cookie (a reused one also ends that session) |
| `INVALID_GOOGLE_TOKEN` | 401 | Google rejected the ID token |
| `GOOGLE_EMAIL_UNVERIFIED` | 401 | The Google account's email isn't verified |
| `FORBIDDEN` | 403 | The caller's role may not do this (also: a customer sending an internal note, a non-owner changing owner-only settings) |
| `NO_ORG_ACCESS` | 403 | The user has no active membership in the org they're signing in to |
| `OWNER_PROTECTED` | 403 | The owner's role can't be changed and the owner can't be removed |
| `INVITE_EMAIL_MISMATCH` | 403 | The Google account's email isn't the invited email |
| `NOT_IN_TICKET` | 403 | Socket: `typing:start` for a ticket the socket hasn't joined |
| `ROUTE_NOT_FOUND` | 404 | No such method and path |
| `NO_ACCOUNT` | 404 | Google sign-in without `orgName` for an email that has no account |
| `TICKET_NOT_FOUND` | 404 | No such ticket, or the caller can't see it (another org's tickets look the same as missing ones) |
| `ATTACHMENT_NOT_FOUND` | 404 | No such file on the ticket, or a customer asking for a file on an internal note |
| `MEMBER_NOT_FOUND` | 404 | No such membership in the org |
| `INVITE_NOT_FOUND` | 404 | Unknown, expired or already used invite |
| `VIEW_NOT_FOUND` | 404 | No such saved view, or someone else's |
| `NOTIFICATION_NOT_FOUND` | 404 | No such notification, or someone else's |
| `REPORT_NOT_FOUND` | 404 | No such export, someone else's, or older than 7 days |
| `JOB_NOT_FOUND` | 404 | No such job, or another org's |
| `DEAD_LETTER_NOT_FOUND` | 404 | No such dead letter, or another org's |
| `EMAIL_TAKEN` | 409 | Signup with an email that already has an account |
| `ALREADY_MEMBER` | 409 | The invited email is already an active or suspended member |
| `INVITE_EXISTS` | 409 | A pending invite for this email already exists (resend it instead) |
| `TICKET_CLOSED` | 409 | Replying to, assigning or merging into a closed ticket |
| `INVALID_STATUS_TRANSITION` | 409 | The state machine doesn't allow this move (`details: { from, to, allowed }`) |
| `MERGE_REQUESTER_MISMATCH` | 409 | The two tickets have different requesters |
| `ATTACHMENT_NOT_READY` | 409 | The file is still being checked, or was rejected |
| `REPORT_NOT_READY` | 409 | The export hasn't finished yet |
| `VIEW_NAME_TAKEN` | 409 | The user already has a view with this name |
| `TOO_MANY_VIEWS` | 409 | The user already has 20 views |
| `JOB_NOT_RETRYING` | 409 | The job isn't waiting for a retry (it already ran) |
| `DEAD_LETTER_RESOLVED` | 409 | The dead letter was already requeued or discarded |
| `FILE_TOO_LARGE` | 413 | A file is over 10 MB |
| `RATE_LIMITED` | 429 | Over a rate limit (`Retry-After` header). Socket: an event over its per-socket limit, dropped |
| `TENANT_CONTEXT_MISSING` | 500 | Bug guard: a tenant query ran without an org in the request context |
| `TENANT_MISMATCH` | 500 | Bug guard: a write tried to save a document under another org |
| `INTERNAL_ERROR` | 500 | Anything unexpected. Outside production `details.stack` has the stack trace; report the `requestId` |

## Versioning
How the API changes without breaking clients (ADR-012):

- The version is in the URL: everything here is `/api/v1`.
- **Not breaking, goes into v1:** a new endpoint, a new optional request field, a new response field, a new error code on a new failure. Clients must ignore fields they don't know.
- **Breaking, only in v2:** removing or renaming a field, changing its type or meaning, making an optional field required, changing a status code or an error code for an existing case, changing defaults (page size, sort).
- v2 is mounted next to v1 (`/api/v2`), only for the routers that change; the rest of v2 points at the v1 routers. Route files are thin: they validate and shape the request and response for their version. Business logic stays in `services/`, shared by both versions, so v1 and v2 always run the same rules.
- When v2 ships, every v1 response gets `Deprecation: true` and `Sunset: <date>` (at least 3 months later), plus a `Link` to the v2 docs, and the server logs each v1 call with its route and client so we know who still has to move. v1 is removed after the sunset date.
- Socket events follow the same rule: add fields freely; a breaking change gets a new event name.
