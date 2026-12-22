# API v1

Base path `/api/v1`. JSON in and out. Errors: `{ error: { code, message, details?, requestId } }`.
Auth: `Authorization: Bearer <accessToken>`. "Session" responses return `{ user, org, accessToken }` and set the `rt` refresh cookie.

**Rate limits** (per minute, counted in Redis across servers). Each request counts against both the user's and the org's limit; `auth` counts per IP.

| Tier | Routes | Per user | Per org |
|---|---|---|---|
| read | every signed-in GET | 300 | 3,000 |
| write | every signed-in POST/PATCH/DELETE | 60 | 600 |
| expensive | `GET /tickets?q=` (search), `GET /analytics`, `POST /reports/tickets`; counted on top of read or write | 20 | 100 |
| auth | `POST /auth/signup`, `/auth/login`, `/auth/google`, `/auth/refresh`, `/invites/:token/accept` | 10 per IP | – |

Every limited response carries `RateLimit-Remaining` (the lower of the user's and the org's). Over the limit: `429 RATE_LIMITED` with `Retry-After` (seconds).

## Health
| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/health/live` | public | Process is up |
| GET | `/health/ready` | public | Mongo + Redis reachable: 200 `{ status: 'ok', workers }` (`workers` = live job worker processes; 0 still counts as ready), else 503 |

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
| PATCH | `/members/:id` | `{ role }` (not `owner`) | `{ id, role }`. `403 OWNER_PROTECTED`, `403 FORBIDDEN`, `404 MEMBER_NOT_FOUND` |
| DELETE | `/members/:id` | – | 204. Soft delete (`status: 'removed'`), signs them out at once, and their open tickets go back to Unassigned (one `assignment.changed` event each), all in one transaction. Same errors as PATCH |
| POST | `/members/invites` | `{ email, role }` (not `owner`) | 201 invite. `403 FORBIDDEN`, `409 INVITE_EXISTS`, `409 ALREADY_MEMBER` (active or suspended member of this org; removed members can be re-invited) |
| POST | `/members/invites/:id/resend` | – | 200 invite. New link, new 7-day expiry, old link stops working. `404 INVITE_NOT_FOUND` |

| GET | `/members/staff` | – | **Agent and above.** `{ staff: [{ userId, name }] }`: active owners, managers and agents, by name. For @mentions and the assignee picker |

`:id` is the membership (or invite) id. Sending or resending an invite queues an `invite` email job (`email-notifications`); the worker makes the link, so the token is never stored or queued. Each send makes a new link and the old one stops working. Until an email provider is set up, the worker logs the email instead of sending it.

## Org settings (manager and above)
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/org/settings` | – | `{ name, timezone, businessHours, slaPolicies, categories, autoAssignMode, webhookUrl, webhookSecret }`. `webhookSecret` is sent to the owner only |
| PATCH | `/org/settings` | Any subset of the response fields except `webhookSecret`; unknown keys → 400 | 200 full settings. `403 FORBIDDEN` if a non-owner sends `name`, `timezone` or `webhookUrl`. `400 VALIDATION_ERROR` |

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
| POST | `/tickets/:id/merge` | `{ targetId }` | 200 the source ticket, now `closed` with `mergedInto`. Agent and above. One transaction: every message moves to the target, tags are combined, the source closes **through the state machine** (so an `in_progress` source gets `409 INVALID_STATUS_TRANSITION`; move it to open or resolved first), its assignee's open count drops, and events are written on both (`ticket.merged` `{ into, intoNumber }` + `status.changed` on the source, `ticket.merged_in` `{ from, fromNumber, messages }` on the target; all public). `400 INVALID_MERGE` (itself), `409 TICKET_CLOSED` (closed target), `409 MERGE_REQUESTER_MISMATCH` (different requesters: one customer's messages would show in another's ticket; link instead) |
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

## Invites (public)
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/invites/:token` | – | `{ email, role, expiresAt, hasAccount, org: { name }, invitedBy: { name } }`. `404 INVITE_NOT_FOUND` (unknown, expired or used) |
| POST | `/invites/:token/accept` | `{ name, password }` (new account), `{ password }` (existing account) or `{ idToken }` | 201 session. `401 INVALID_CREDENTIALS`, `403 INVITE_EMAIL_MISMATCH`, `404 INVITE_NOT_FOUND`, `409 ALREADY_MEMBER` |
