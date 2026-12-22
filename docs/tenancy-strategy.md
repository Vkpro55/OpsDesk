# Tenancy strategy

How OpsDesk keeps one organization's data away from every other (ADR-002). Written so a reviewer can follow it without reading the code; file paths are under `server/src/`.

## The threat
Every org's tickets, messages, members and settings sit in the same MongoDB collections, the same Redis and the same Socket.io servers. One query that forgets `orgId`, one room joined without a check, or one cache key without the org, and Org B sees Org A's customers and conversations. Nothing else this app can get wrong is as bad, so isolation is built in at the lowest layer instead of left to each query.

## The design in one paragraph
The org comes only from the signed access token. A middleware checks the user is an **active** member of that org and stores `{ orgId, userId, role }` in a per-request box (AsyncLocalStorage). A Mongoose plugin on every org-owned model reads the box and adds `orgId` to every query, aggregation and write, and fails loudly when the box is empty. Indexes start with `orgId`. Socket rooms carry the org, and joining a ticket's room runs the same check as REST. Background jobs carry `orgId` in their payload and run inside the same box. Tests prove Org B can't read or change Org A's data on every route.

## 1. The org comes from the token, never the request
- `middleware/auth.ts` `auth`: verifies the JWT (HS256, 15-minute lifetime; the org is the `orgId` claim, signed by the server at login).
- `tenancy`: loads the membership `{ orgId, userId, status: 'active' }`. No active membership (removed, suspended, never joined) gives `401 UNAUTHENTICATED`, even with a valid token. Then it writes `{ orgId, userId, role }` into the request context (`middleware/requestContext.ts`).
- Nothing reads `orgId` from the body, params or query. Every request is parsed by a zod schema that has no `orgId` field: most are `.strict()` and refuse it with 400, the rest drop it (`orgSettings.test.ts` checks a body carrying another org's id).
- Switching orgs means a new login with another `orgSlug`, which signs a new token.

## 2. The request context (AsyncLocalStorage)
`requestContext` opens a box per request with a `requestId`; `tenancy` adds the org, user and role. Node's AsyncLocalStorage keeps that box visible through every `await` of that request, so services and models read it with `getContext()` instead of passing `orgId` around (and so can't pass the wrong one). Logs include the box too, so every log line carries the request's org.

Outside a request (jobs, scripts), `runAs({ orgId }, fn)` opens a box for that org. Gotcha: build and run a Mongoose query inside `runAs` (`.exec()`), because a query object awaited later runs outside the box.

## 3. The tenant plugin (`models/plugins/tenant.ts`)
Applied to every org-owned model: `Ticket`, `Message`, `TicketEvent`, `Counter` (ticket numbers per org), `Invite`, `Notification`, `Report`, `SavedView`, `AnalyticsDaily`. It adds a required `orgId` and these hooks:

| Operation | What the plugin does |
|---|---|
| `find*`, `findOne*`, `findById`, `count*`, `update*`, `delete*`, `distinct`, cursors, `populate` of these models | adds `where({ orgId })` from the context; strips `orgId` from any update, so a document can never be moved to another org |
| `aggregate` | puts `$match: { orgId }` first in the pipeline (also under `explain()`) |
| `save`, `create`, `validate` | fills in `orgId`, or throws `TENANT_MISMATCH` (500) if the document already carries another org's id |
| `insertMany` | the same check for every document |
| any of these with no org in the context | throws `TENANT_CONTEXT_MISSING` (500). A forgotten context fails loudly; it never returns every org's data |

**What it does not cover**, and how that is handled:
- `bulkWrite`, `replaceOne`, `estimatedDocumentCount`, `Model.collection.*` (the raw driver) and `watch()` have no hook. The app uses none of them (checked with grep; `estimatedDocumentCount` appears only in the seed script's summary line).
- `$lookup`, `$unionWith` and `$graphLookup` stages would read another collection without the filter. No pipeline uses them; the analytics pipelines (`utils/aggregations/`) read tickets only.
- Document methods (`doc.deleteOne()`, `doc.save()` on a loaded doc) act on a document that was already loaded through the plugin. `save` is checked again anyway.

New code that needs one of these must filter `orgId` by hand and get a cross-org test.

## 4. Models without the plugin
| Model | Why | How it stays safe |
|---|---|---|
| `Organization`, `User` | Global: a user can belong to several orgs | Looked up by the ids in the auth context only |
| `Membership` | Login and refresh look memberships up across orgs by `userId` | Every org-facing query filters `orgId` from the context by hand (`services/members.ts`, `tenancy`). Cross-org test in `members.test.ts` |
| `DeadLetter` | A failed job may belong to no org (a system sweep), and the worker writes it outside any request | Stores the job's `orgId`; requeue and discard filter `orgId` from the context by hand (`services/deadLetters.ts`). Cross-org tests in `jobs.test.ts` and `adminJobs.test.ts` |

## 5. Every `skipTenant` use
`setOptions({ skipTenant: true })` turns the plugin off for one query. Found with `grep -rn skipTenant server/src`:

| Where | Why it's needed | Why it's safe |
|---|---|---|
| `services/scheduled.ts` `checkSlaClocks` | The SLA breach check (every 15 s) has no org and must find due clocks in every org with one indexed query | It reads only `_id` and `orgId`. Each ticket is then changed by `markSla` inside `runAs({ orgId: ticket.orgId })`, so the write, its event and its notifications are scoped as usual. Test: `slaCheck.test.ts` "one run covers every org, and each change is written inside its own org" |
| `services/invites.ts` `findInvite` | The public invite routes have no org yet | The lookup is by `tokenHash`, unique across all orgs and known only to whoever holds the link. Accept then runs inside `runAs({ orgId: invite.orgId })` |
| `scripts/explain.ts` | Dev script that prints query plans for the breach scan | Never runs in the app; read-only |

## 6. Indexes start with `orgId`
Every index the app's queries use starts with `orgId` (for example `{ orgId, status, priority, updatedAt }`, `{ orgId, number }` unique, text `{ orgId, subject, description }`), so a query for one org never scans another's documents, and uniqueness is per org (ticket numbers restart at 1001 in each org). Checked with `explain()` on 100,000 tickets (`docs/explain/`).

The exceptions, on purpose:
- `{ sla.<clock>.state, sla.<clock>.dueAt }` and `{ …state, …warnAt }`: for the cross-org breach scan above (ADR-031).
- TTL indexes on `createdAt` (notifications, ticket events, reports): MongoDB deletes expired documents itself.
- `{ ticketId, seq }` unique on ticket events: ticket ids are global ObjectIds, and the ticket itself is org-scoped.
- `Membership { userId }`, `Invite { tokenHash }`, `DeadLetter { queue, jobId, jobCreatedAt }`: the global lookups in section 4 and 5.

## 7. Cross-org lookups look like missing ones
Asking for another org's ticket, member, view, notification, report, attachment, job or dead letter returns **404** (`TICKET_NOT_FOUND`, `MEMBER_NOT_FOUND`, …), never 403. The plugin simply finds nothing, so the answer is the same as for an id that doesn't exist, and an attacker can't even learn that the id is real. Within an org the same rule hides other customers' tickets: `findVisibleTicket` (`services/tickets.ts`) returns 404 when `canViewTicket` (`services/ticketPolicy.ts`) says no.

## 8. Sockets
- **Handshake** (`sockets/auth.ts`): the same token check and active-membership check as REST. A socket without a valid token is refused and joins nothing.
- **Rooms** carry the org or a ticket id that was checked:

| Room | Who joins | Check |
|---|---|---|
| `org:<orgId>:user:<userId>` | each socket, on connect | the handshake (org and user from the token). Per org, so a user in two orgs gets each org's notifications only on that org's sockets (T-004) |
| `org:<orgId>:staff` | agents, managers, owners, on connect | role from the membership |
| `ticket:<ticketId>` | after `ticket:join` | `findVisibleTicket`, the same check as `GET /tickets/:id`: plugin-scoped to the socket's org, and a customer only for their own ticket. The client sends a ticket id, never a room name |
| `ticket:<ticketId>:agents` | staff only, after `ticket:join` | as above, plus role. **Internal notes and their events go only here**, never to `ticket:<id>`, where customers are |

- Typing for an internal note is forwarded only to the agents room, and only if the sender is in it.
- A role change or removal disconnects the user's sockets in that org (`disconnectUser`), so they rejoin with the new role or not at all.
- Live events are built per audience (`sockets/emit.ts` `ticketMessages`): customers get public items only, also when replaying missed events.

## 9. Redis keys
Org data in Redis is keyed by org: `analytics:<orgId>:summary:<range>` (cache), `presence:<orgId>:<userId>:<socketId>`, `viewers:<orgId>:<ticketId>`, rate-limit keys `rl:<tier>:org:<orgId>` and `…:user:<userId>`. System keys hold no org data: the worker heartbeat, scheduled-run times, BullMQ's own keys. Refresh tokens are `refresh:<sha256 of the token>`: random, unique across orgs, and the stored session names its org.

## 10. Background jobs
- Every job payload carries `orgId` and `requestId`, stamped by `enqueue` from the request context, never from the caller (`jobs/queues.ts`; test `jobs.test.ts`).
- The worker runs each job inside a box with that `orgId` (`jobs/workers.ts`), so the plugin scopes the job's queries exactly like a request.
- Scheduled jobs have no org: they loop over orgs and do each org's work in `runAs({ orgId })` (`forEachOrg`, `services/scheduled.ts`). Only the breach check uses `skipTenant` (section 5).
- Queues are shared by every org. The Jobs screen (`services/jobs.ts`) shows whole-system counts (numbers only), and only lists, retries or discards jobs whose `data.orgId` is the caller's org; another org's job is a 404 (ADR-023).

## 11. The tests that prove it
Each tenant-scoped model and route has a cross-org test: an Org B user can't read, change or delete Org A's data.

| Test file | What it proves |
|---|---|
| `ticketModels.test.ts` | the plugin itself: Org B can't read, change or write into Org A tickets and messages; cursors stay in their org; ticket numbers and counters are per org; a write with another org's `orgId` throws |
| `tickets.test.ts` | customer A gets 404 for customer B's ticket; staff see both; Org B sees nothing; edits from Org B refused; customers never see internal notes |
| `ticketSearch.test.ts` | search never returns another org's tickets; a customer's search never matches internal notes |
| `members.test.ts` | Org B can't see, change or remove Org A members |
| `invites.test.ts` | invites per org; a member of another org can be invited without conflict |
| `orgSettings.test.ts` | `orgId` can never come from the body; Org B never sees or changes Org A's settings |
| `views.test.ts`, `notifications` (in `sockets.test.ts`), `reports.test.ts` | per user and per org: another user or org gets 404 |
| `attachments.test.ts` | a file on an internal note never reaches a customer |
| `slaSummary.test.ts`, `analytics.test.ts`, `aggregations.test.ts` | dashboards count only the caller's org |
| `slaCheck.test.ts`, `scheduled.test.ts` | cross-org jobs write each change inside its own org |
| `jobs.test.ts`, `adminJobs.test.ts` | jobs carry the context's org; the Jobs screen and dead letters are per org |
| `sockets.test.ts` | bad or forged tokens are refused; Org B can't join Org A's ticket; internal notes, their typing and replays reach staff only; a user in two orgs gets each org's notifications only on that org's socket |
| `rateLimit.test.ts` | one org using up its limit doesn't affect another |
