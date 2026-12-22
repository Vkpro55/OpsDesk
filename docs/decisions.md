# Decisions

Key project decisions only. Max 60 words each. See decision-log skill.

## ADR-001: Stack fixed by the brief
- Date: 2026-10-15 · Status: Accepted (frontend framework superseded by ADR-015)
- Decision: Next.js (App Router) + Tailwind + socket.io-client; Node/Express + Socket.io; MongoDB replica set + Mongoose; Redis; BullMQ; JWT + refresh tokens + Google OAuth.
- Consequences: local dev needs a single-node replica set (docker-compose `--replSet rs0`); tests use `MongoMemoryReplSet`.

## ADR-002: Tenant isolation via Mongoose plugin + AsyncLocalStorage
- Date: 2026-10-15 · Status: Proposed
- Context: brief demands isolation at the query layer, not per-controller filters.
- Decision: global `tenantPlugin` injects `orgId` from ALS into every query/aggregate/write on tenant models; missing context throws. Opt-out only via explicit `skipTenant` option.
- Alternatives: per-org database (heavy ops, hard with 3+ orgs on Atlas free tier); repository wrapper (easy to bypass with raw Model calls).
- Consequences: all tenant indexes prefixed with `orgId`; cross-org tests mandatory; `skipTenant` usages are audited in `tenancy-strategy.md`.

## ADR-003: Language — server JavaScript (ESM), client TypeScript
- Date: 2026-10-15 · Status: Proposed
- Context: brief's folder tree shows `.js` server files and `.ts` client files.
- Decision: follow the brief. Server uses ESM + JSDoc where types help; client is TS.
- Alternatives: TS everywhere (stronger, but adds build step to server).

## ADR-004: Validation with zod
- Date: 2026-10-15 · Status: Proposed
- Decision: zod schemas per route in `backend/validators/`; one `validate({ body, query, params })` middleware. Same schemas reused for socket event payloads.

## ADR-005: Separate worker process
- Date: 2026-10-15 · Status: Proposed
- Decision: `backend/worker.js` runs BullMQ workers + job schedulers; API never processes jobs. Worker emits socket events via `@socket.io/redis-emitter`.
- Consequences: two deploy targets for backend; graceful shutdown implemented in both.

## ADR-006: Auth tokens
- Date: 2026-10-15 · Status: Proposed
- Decision: access JWT (15 min) held in client memory, sent as `Authorization` header and socket `auth.token`. Refresh token: opaque random, httpOnly+Secure+SameSite cookie, stored **hashed** in Redis with TTL, rotated on every use; reuse of an old token revokes the whole family. Google OAuth via `google-auth-library` (ID token verify).
- Alternatives: passport (more deps for one provider).

## ADR-007: Reconnection via per-ticket sequence + event log
- Date: 2026-10-15 · Status: Proposed
- Decision: `ticket.seq` incremented in the mutation transaction; `ticketEvents` stores each event (TTL 7d). Client rejoins with `lastSeq`, server replays filtered by visibility; gap too large → `ticket:resync_required` and client refetches.
- Alternatives: Socket.io connection-state recovery (doesn't work with redis adapter reliably and doesn't survive long outages); always refetch (simpler, but "silently diverge" risk on lists).

## ADR-008: Ticket state machine
- Date: 2026-10-15 · Status: Proposed
- Decision: transition table in `knowledge.md`, implemented as a single map in `services/ticketStateMachine.js`; illegal transition → `409 INVALID_STATUS_TRANSITION`.

## ADR-009: SLA clock pauses in `waiting_on_customer`
- Date: 2026-10-15 · Status: Proposed
- Context: industry norm; otherwise agents are penalised for customer silence.
- Decision: resolution SLA pauses while waiting on customer; first-response SLA stops at first public agent reply.
- Decision (calc): due dates are **computed and stored** (`sla.*DueAt`) at create/resume using a business-hours walker in org timezone (Luxon). Breach job queries by indexed due date instead of recomputing every ticket.

## ADR-010: Logging with pino, errors to Sentry
- Date: 2026-10-15 · Status: Proposed
- Decision: `pino` + `pino-http`; request ID from `X-Request-Id` or generated (`crypto.randomUUID`), stored in ALS, echoed in response header and error body, propagated to job data and socket handlers.

## ADR-011: Rate limiting with rate-limiter-flexible (Redis)
- Date: 2026-10-15 · Status: Proposed
- Decision: two limiters per request — `user:<id>` and `org:<id>` — with tiers: `read` (cheap), `write`, `expensive` (search, analytics, exports), `auth` (by IP). Returns `429 RATE_LIMITED` + `Retry-After`.

## ADR-012: API versioning strategy
- Date: 2026-10-15 · Status: Accepted (amended 2026-12-22, ticket 10.2)
- Decision: URL versioning. Route files are thin and version-specific, **services are shared**. Breaking change → new version only; v1 gets `Deprecation` + `Sunset` headers once v2 ships, and v1 calls are logged until the sunset date.
- Amendment: v1 routes live in `routes/*.ts` (there is no `routes/v1/` folder; moving them would be churn for nothing). v2, when it comes, goes in `routes/v2/` and mounts only the routers that change. What counts as breaking is listed in api.md "Versioning"; `tests/apiDocs.test.ts` fails when a route or error code is missing from api.md.

## ADR-013: Testing
- Date: 2026-10-15 · Status: Proposed
- Decision: Vitest + supertest + `MongoMemoryReplSet`; socket tests with real `socket.io-client`. Priority tests: tenancy leakage, internal-note isolation, state machine, SLA business-hours, job retry/DLQ.

## ADR-014: Job monitoring view
- Date: 2026-10-15 · Status: Proposed
- Decision: in-app owner/manager page backed by `GET /api/v1/admin/jobs` (BullMQ `getJobCounts`, failed list, retry/requeue actions). Skip Bull Board unless the custom view falls short.

## ADR-015: Frontend on Vite + React + TS instead of Next.js
- Date: 2026-10-21 · Status: Accepted
- Context: ADR-001 took Next.js App Router from the brief; user chose Vite.
- Decision: `client/` is a Vite React-TS SPA. Supersedes the frontend part of ADR-001.
- Alternatives: Next.js (the brief's stack; adds SSR/server routes we don't need since Express is the API).
- Consequences: may deviate from the brief's stated stack (grading risk accepted by user); client-side routing needs a router lib; SPA host needs a fallback to `index.html`.

## ADR-016: Invites and member management (ticket 3.1)
- Date: 2026-11-30 · Status: Accepted
- Decision: a role grants or manages only roles below it; managers may invite agents/customers (brief says owner-only member management; deliberate deviation). Accept logs the user in. An existing account proves itself with its password or matching Google email; an invite never sets a password. Removal is soft; re-invite reactivates.

## ADR-017: Membership filters orgId by hand, no tenant plugin
- Date: 2026-11-30 · Status: Accepted
- Context: login and refresh read memberships across orgs by `userId`.
- Decision: Membership stays global; every org-facing query passes `orgId` from the auth context explicitly.
- Consequences: a missed filter leaks, so each members route has a cross-org test. Listed in `tenancy-strategy.md`.

## ADR-018: SLA durations are business minutes; "1d" is one business day
- Date: 2026-12-01 · Status: Proposed (ticket 3.4; confirm before the Settings form is built)
- Context: SLA clocks run only in business hours, and business hours are set per weekday.
- Decision: store every SLA target as whole **business minutes**. "1h"/"3d" exist only in the Settings form. In the form, 1d = the org's longest open day (540 min with 09:00–18:00). Timezone is an IANA name; business hours are `{ mon..sun: { open, close } | null }`. Priorities stay `urgent|high|medium|low` in data; the UI labels them P1–P4 (medium = "Normal"). Name and timezone are owner-only: a non-owner sending them gets 403.
- Consequences: one unit for all SLA math in `sla.ts`. Changing hours later does not rescale stored minutes (540 may then display as "1d 1h"). New targets apply to new tickets only.

## ADR-019: Ticket numbers and round-robin pointer live in a tenant `Counter`
- Date: 2026-12-17 · Status: Accepted (ticket 4.1)
- Decision: tenant model `Counter { key: 'ticketNumber' | 'roundRobin', value }`, unique `{ orgId, key }`, bumped with an upserted `$inc` inside the mutation's transaction. `Organization.nextTicketNumber` removed.
- Alternatives: `$inc` on `Organization.nextTicketNumber` (one less model, but every ticket create writes the org doc).
- Consequences: ticket creates never write-conflict with a Settings save. Stored `number` = 1000 + counter value, so each org's first ticket is #1001.

## ADR-020: Agents see every ticket in their org
- Date: 2026-12-17 · Status: Accepted (ticket 4.3)
- Decision: `canViewTicket` in `services/ticketPolicy.ts`: staff (agent and above) see all org tickets; customers only those they requested. REST and sockets (M5) both call it. Hidden and missing tickets both return `404 TICKET_NOT_FOUND`.
- Alternatives: agents see assigned + unassigned only (the brief's wording; every reassignment would change who may view and force room kicks in M5).
- Consequences: teammates can cover each other's tickets; one branch in the policy.

## ADR-021: Attachments on local disk, uploaded with multer
- Date: 2026-12-21 · Status: Accepted (ticket 6.4)
- Decision: files are saved under `UPLOAD_DIR` (default `uploads/`) with random names; `multer` reads multipart on the existing create-ticket and post-message routes. A job checks magic bytes and marks each file ready or rejected. Downloads go through the API (`canViewTicket`).
- Alternatives: S3 with presigned uploads (two AWS SDK deps, bucket/IAM/CORS setup); raw-body uploads, one file per request (no dep).
- Consequences: the API and the worker must share `UPLOAD_DIR`; in a container it needs a mounted volume or files are lost on redeploy. Owner handles that in deployment.

## ADR-022: Stale tickets close automatically
- Date: 2026-12-21 · Status: Accepted (ticket 6.6)
- Decision: daily at 02:00 UTC, a ticket `waiting_on_customer` with no activity for 7 days, or `resolved` with no activity for 3 days, moves to `closed` through the state machine (event with `auto: 'stale'`, no actor). "Activity" is `lastActivityAt`: any change, reply or note restarts the wait.
- Alternatives: a separate `resolvedAt` (a note on a resolved ticket wouldn't delay the close); per-org local time (one scheduler per timezone).
- Consequences: the customer's 3-day Reopen window is the same rule. Digest (weekdays 08:30) and report-file cleanup (03:00) also run in UTC.

## ADR-023: The Jobs screen shows global counts and only the org's own jobs
- Date: 2026-12-21 · Status: Accepted (ticket 6.7)
- Decision: managers and owners see whole-system queue counts and worker/DB health. The Retrying, Dead-letter and Completed lists, and Retry now and Discard, cover only jobs whose `data.orgId` is their org. Scheduled jobs show the schedule, the next run and the last run's time and OK/failed, without result counts (those add up every org). Workers are counted by heartbeat keys (30 s expiry, written every 10 s). The page polls every 3 s.
- Alternatives: everything global (one manager could retry or read another org's jobs and errors); everything per org (counting per org means reading every job on each poll); a platform-admin role (none exists yet).
- Consequences: org rows come from the newest 500 jobs per queue and state, filtered in memory, so a busy system can hide older rows. Move to a per-org index if that happens.

## ADR-024: Business-hours math with Luxon, in services/sla.ts only
- Date: 2026-12-21 · Status: Accepted (ticket 7.1)
- Decision: `addBusinessMinutes` and `businessMinutesBetween` are pure functions over a calendar `{ timezone, hours (same shape as settings.businessHours), holidays: ['YYYY-MM-DD'] }`. Days and opening times are built in the org's timezone with Luxon (`luxon@3.7.2`, a direct dependency, approved by the user); durations are real elapsed time, so a window on a daylight-saving night counts the minutes the clock actually passes. A deadline that falls exactly on closing time stays there. A calendar with no open day throws after 400 days.
- Alternatives: hand-written offset math on `Intl` (no dependency, but daylight-saving gaps and overlaps by hand); date-fns + date-fns-tz (two packages).
- Consequences: no UTC-arithmetic shortcuts anywhere else; SLA deadlines (7.2) are computed once per ticket here and stored as dates.

## ADR-025: How SLA clocks move with the ticket
- Date: 2026-12-21 · Status: Accepted (ticket 7.2; settles the cases the guide leaves open)
- Decision: dates are computed by pure `newSla`/`nextSla` in `sla.ts` and saved in the same transaction as the change (`recordChanges`). Pausing stores `remainingMin` = business minutes left now (negative if late), so earlier pauses need no separate total; resuming sets `dueAt` = now + remaining and `warnAt` = when 80% of the target is used. Resolving or closing stops both clocks: resolution is `met` if on time, else `breached`; an unanswered first response stops too (`breached` if it was late). Reopening (resolved → open) resumes resolution with the minutes left at resolve. A priority change adds the difference between the new and old targets to the minutes left (the guide says "from creation time": the same result without pauses, and correct with them). The breach job, not each update, moves `on_track` → `at_risk` → `breached` over time.
- Alternatives: a new clock on reopen (a customer reopening would hand agents a fresh full target); recomputing from `createdAt` on a priority change (drops paused time).
- Consequences: org settings have no holidays yet (calendar holidays = []). Tickets created before 7.2 have no `sla` and are skipped.

## ADR-026: The SLA breach check runs every 15 seconds and writes a ticket event per crossing
- Date: 2026-12-21 · Status: Accepted (ticket 7.3)
- Decision: a job scheduler runs `checkSlaClocks` every 15 s (the guide says every minute). Breaches are handled before warnings, so a clock already past due goes straight to `breached`. Each crossing is one transaction: a `findOneAndUpdate` with the old state and the time in the filter, plus an internal `sla.at_risk`/`sla.breached` ticket event. That event takes the normal after-commit path: the staff ticket view and queue live, the bell, and webhooks. `sla_warning` goes to the assignee, or to the managers and owner when unassigned; `sla_breached` goes to the assignee and the managers and owner. `lastActivityAt` doesn't change.
- Alternatives: every minute (a 2-minute P1 target warns at 96 s, so a minute tick usually skips "at risk"); emit without an event (no seq, so the live view and replay couldn't order it).
- Consequences: up to 15 s of lag on a state change; about 4 indexed queries per run. Each crossing adds a line to the staff timeline. One run handles at most 500 tickets per clock and state; the rest wait for the next run.

## ADR-027: SLA progress is computed by the server, in exact business minutes
- Date: 2026-12-21 · Status: Accepted (ticket 7.4)
- Decision: every staff ticket response (REST and socket) adds `leftMin` and `usedPct` to each SLA clock, computed by `withProgress` in `sla.ts` with the org's calendar when the response is built. `toTicketDTO` gets that calendar from `lookupsFor`, the same lookup that loads names. The browser only formats (`features/sla/sla.ts`). `businessMinutesBetween` returns exact, fractional minutes (output rounded to 0.01), so short targets show true percentages. A clock stores `usedMin` when it stops, which gives "Met · 22m" and the average first response without recomputing. The SLA screen refetches `/sla/summary` on every `queue:updated` (the breach check emits one too) and every minute.
- Alternatives: business hours in the browser (two implementations that could disagree); whole minutes (a 2-minute target shows 100% at 1m42s).
- Consequences: one extra Organization read per ticket response. Times are shown in hours and minutes, not days ("26h"): a business day's length depends on the org. Tickets made before 7.4 have no `usedMin` and are left out of the average.

## ADR-028: Ticket filters and search in two steps
- Date: 2026-12-21 · Status: Accepted (ticket 8.1)
- Decision: `GET /tickets` parses its query string with one strict zod schema, and the Mongo filter is built from that parsed object only, so a crafted `?category[$ne]=x` is a 400. Search uses text indexes `{orgId, subject, description}` on tickets and `{orgId, body}` on messages. It runs in two steps: ticket text hits (best score first, with the other filters applied), then tickets whose messages match (customers: public messages only). The ids are combined, up to 1,000, and the list filter becomes `_id $in`. Relevance pages use an offset cursor; `sort=updated` keeps the `updatedAt_id` cursor. New indexes `{orgId, category, updatedAt:-1}` and `{orgId, tags, updatedAt:-1}` follow the list's real sort (the guide suggested `createdAt`). `slaState` takes only `at_risk` and `breached`, matching the counts strip.
- Alternatives: `$or: [{$text}, {_id: {$in}}]` in one query, as the guide suggested. MongoDB rejects it: the `orgId` prefix that the compound text index needs is removed from the `$or` branch because the tenant filter repeats it at the top level.
- Consequences: a search reads at most 5,000 messages and ranks at most 1,000 tickets. Tickets matched only by a reply rank after subject and description matches. Date filters take date-times with an offset, so the browser chooses the day boundaries in the user's timezone.

## ADR-029: Queue filters live in the URL; saved views store the same strings
- Date: 2026-12-21 · Status: Accepted (ticket 8.2)
- Decision: the staff queue's state is its URL query string, using `GET /tickets`'s own keys. A refresh keeps the filters, Back works, and links can be shared. A saved view (`SavedView`: orgId, userId, name, filters as a string map) stores that same object, validated with the list's own zod schema. My open, Unassigned, At risk and All open are fixed filter objects in the client, counted from `/tickets/counts`. Saved views get their counts from `GET /views`, using the list's filter builder (`ticketFilter`). The active tab is the view whose filters equal the URL's. A bare `/tickets` redirects to All open, and `?all` stands for "no filters". The date chip sends the user's local day boundaries as instants (to = start of the next day, exclusive).
- Alternatives: filter state in React only (lost on refresh, can't be shared); built-in views as database rows (they would need seeding for every user and could drift).
- Consequences: every queue event refetches the counts and one count per saved view (at most 20 per user). The CSV export still takes only status and me/none assignee. A view saved with dates keeps those exact dates. Search text can't be matched in the browser, so live updates only refresh rows already in search results.

## ADR-030: Seed data comes from the real SLA code and goes in with insertMany
- Date: 2026-12-21 · Status: Accepted (ticket 8.3)
- Decision: `npm run seed` (server) wipes the database in `MONGO_URL` and creates 3 orgs with different timezones and business hours. Each org gets an owner, a manager, 3 agents, 40 customers (`<role>@<slug>.test`, password `Password123!`) and 400 tickets over 60 days, mostly on weekdays between 10:00 and 17:00 local time. Each ticket's life (first reply, messages and notes, waiting, resolved, closed after 7 days) is replayed through `newSla`/`nextSla` and stopped at the present. Running clocks get the state the breach check would have set by now. Documents go in with `insertMany` inside `runAs`, so the tenant plugin still applies. `seed:perf` adds a `perf` org with 100,000 tickets in batches of 5,000 (`ordered: false`). Faker (dev dependency, user approved) uses a fixed seed. Dates are relative to the run time, so counts move a little between runs. The script refuses `NODE_ENV=production` unless given `--force`, and it isn't part of the build.
- Alternatives: `createTicket` for each ticket. It stamps the current time and fires socket emits, notifications and queue jobs for every row.
- Consequences: seeded tickets have no TicketEvents (they expire after 7 days anyway), so their timelines show only messages. Ticket `seq` starts at 0.

## ADR-031: The SLA breach scan gets its own { state, dueAt } index
- Date: 2026-12-21 · Status: Accepted (ticket 8.4)
- Decision: the breach job's query filters `state` and `dueAt` only; the warning query filters `state` and `warnAt`. Each has its own cross-org index: `{sla.<clock>.state, sla.<clock>.dueAt}` and `{sla.<clock>.state, sla.<clock>.warnAt}`. Found with explain() on 100,000 tickets: the old breach query also filtered `warnAt`, so the planner used the warnAt index and read every at-risk ticket (1,747 documents for 13 breaches). It now reads 19 documents for 19 breaches. Proof and plans are in `docs/explain/` (`npm run explain`).
- Alternatives: keep a single `{state, warnAt}` index (simpler, but the cost grows with the number of at-risk tickets across every org, every 15 s).
- Consequences: two more indexes on tickets, a little more work on each write. Text search still sorts by relevance in memory, bounded at 1,000 tickets (see docs/explain/README.md).

## ADR-032: Analytics pipelines run in MongoDB, with the org's timezone passed in
- Date: 2026-12-21 · Status: Accepted (ticket 9.1)
- Decision: there is one pipeline builder per report in `server/src/utils/aggregations/`: `volume` (per local day, category and priority), `agentPerformance` (resolved count and `$median` resolution time per assignee), `slaTrend` (weekly compliance, weeks start Monday local time) and `heatmap` (local weekday × hour). Each returns a pipeline array that runs with `Ticket.aggregate`, so the tenant plugin puts `$match { orgId }` first. Each then matches a date range on an indexed field: `createdAt` (new index `{orgId, createdAt}`) or `sla.resolution.metAt`. Resolution time is `sla.resolution.usedMin` (business minutes, written when the clock stops since 7.4, waiting on the customer not counted), so no new field is needed. Compliance has the same definition as the SLA screen.
- Exception to "convert timezones only in sla.js": day, week and hour buckets need the org's timezone inside MongoDB (`$dateToString`, `$dateTrunc`, `$hour` with `timezone`). Otherwise every ticket would have to be pulled into Node. The pipelines only take the timezone string; all business-hours math stays in sla.js.
- Consequences: `$median` needs MongoDB 7.0+ (local is 8.2). Medians are approximate (t-digest), so callers round them. On 100,000 tickets over 90 days each pipeline takes 0.16–0.72 s; 9.2 caches the results.

## ADR-033: Analytics are precomputed per local day; the cache is cleared when the job writes
- Date: 2026-12-21 · Status: Accepted (ticket 9.2)
- Decision: `analytics-precompute` runs every 15 minutes. For each org it recomputes yesterday and today with the 9.1 pipelines, plus any of the last 90 days without a row. It upserts `AnalyticsDaily` rows (unique `{orgId, date}`, so a rerun is harmless), then deletes `analytics:<orgId>:*` with SCAN. `GET /analytics` adds up the stored rows for the range. Medians (overall and per agent) are computed live, because daily medians can't be combined. The response is cached under `analytics:<orgId>:summary:<range>` (one key per range, not per report) with a 1-hour TTL as a safety net. `scanKeys` moved to `utils/redis.ts` (presence uses it too). Local-day math (`localDay`, `dayRange`, `lastDays`, `lastWeeksDays`, `weekOf`) lives in sla.ts.
- Today's numbers come from the job's row, not a live query (the guide suggested live). That way everything on the screen is as of the last job run, and clearing the cache when the job writes is exactly right.
- Measured on 100,000 tickets: the first job run (90-day backfill, 4 orgs) took 5.7 s, a normal run 0.25 s, a 90-day cache miss 0.95 s, a hit under 1 ms.
- Consequences:
  - Numbers can be up to 15 minutes old.
  - Edits to old tickets, such as a category change on a ticket created last week, show up only if the day is recomputed. Only yesterday and today are, so the backfill window doesn't repair old days.
  - A cache miss that finishes just after the job clears the cache stores the older numbers until the next run (`ponytail:` note).

## ADR-034: Rate limits per user and per org in Redis; per IP for auth
- Date: 2026-12-22 · Status: Accepted (ticket 10.1)
- Decision: `middleware/rateLimit.ts` uses `rate-limiter-flexible` (`RateLimiterRedis`, 60 s windows). It sits after `tenancy` in every signed-in router. `rateLimit()` picks read (GET) or write by method; `rateLimit('expensive')` is added on top for search, analytics and exports, so those also use up read/write budget. Each request consumes from the user's and the org's limiter; either refusing gives `429 RATE_LIMITED` with `Retry-After`. Auth routes are limited per IP (`req.ip`, so `TRUST_PROXY` must be the number of proxies in front of the API, 1 behind nginx, or every client shares the proxy's address). Sockets: `typing:start` and `ticket:join` have per-socket in-memory limits (a socket lives on one server); extra events are dropped and acked `RATE_LIMITED`.
- Alternatives: express-rate-limit with a Redis store (one key per limiter, so per user and per org need two middlewares and a store package); a hand-written INCR + EXPIRE counter (fine, but retry time and remaining points become our code).
- Consequences: if Redis is down the limiter lets requests through and logs a warning (fail open). Limits are off in tests except `rateLimit.test.ts`, because every test file logs in from 127.0.0.1.

## ADR-035: Sentry for errors only, reported from our own handlers, collecting no user data
- Date: 2026-12-22 · Status: Accepted (ticket 11.1)
- Decision: `@sentry/node` in the API and the worker (`src/instrument.ts`, first import of `server.ts` and `worker.ts`), `@sentry/react` in the client (`lib/sentry.ts`), `@sentry/vite-plugin` for source maps. Each is off unless its env var is set: `SENTRY_DSN` (API, worker), `VITE_SENTRY_DSN` (client build), `SENTRY_AUTH_TOKEN` + `SENTRY_ORG` + `SENTRY_PROJECT` (client build, upload then delete the `.map` files). Errors are reported by `captureError()` from: the central error handler (500s only), a job's final failure (the dead-letter handler, tagged with queue, job and the job's requestId/orgId), and socket handlers' internal errors. Every event is tagged with `requestId` and `orgId` from the request context and has `user.id`, so an event leads straight to its log lines.
- Sentry 11's own Express capture is turned off (`expressIntegration({ shouldHandleError: false })`): it reports at the throw site, before our handler, treats a `ZodError` (no status) as a 500, and has no requestId tag; then Dedupe dropped our tagged event. Found with a local fake ingest.
- Privacy: `dataCollection` turns off bodies, headers, cookies, query strings, job arguments, DB query data and local variables (typed `satisfies ExhaustiveDataCollection`, so an SDK update adding a category fails the build). `beforeSend` keeps only the request's method and URL and hides invite tokens in URLs. Users are sent as ids only.
- Consequences: no performance tracing (that needs `node --import`; `ponytail:` note in instrument.ts). The client bundle carries the Sentry SDK even without a DSN.
