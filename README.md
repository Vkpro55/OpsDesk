# OpsDesk

A multi-tenant support and ticketing platform. Each organization gets its own customers, agents, tickets and settings, completely isolated from every other organization. Customers and agents talk in real time inside a ticket, SLA clocks count only business hours, and background jobs send emails and webhooks, build reports and watch for breaches.

**Live:** app _(link to be added)_ · API health _(link to be added)_/api/v1/health/ready

## What it does
- **Tickets:** a state machine for status (open → in progress → waiting on customer → resolved → closed), manual or automatic assignment (round-robin or least-loaded), tags, merge and link, attachments checked in the background.
- **Real time (Socket.io):** replies, status changes, assignments, typing, presence and notifications appear without a refresh. Internal notes reach staff only, never customers. A dropped connection resyncs what it missed by sequence number.
- **Multi-tenancy:** the org comes only from the signed token, and a Mongoose plugin adds it to every query, aggregation and write ([how](docs/tenancy-strategy.md)).
- **SLA:** first-response and resolution targets per priority, in the org's business hours and timezone; at risk at 80%, breached at 100%; an SLA dashboard.
- **Background jobs (BullMQ):** emails, webhooks (signed, retried with backoff), CSV exports, attachment checks, SLA breach checks every 15 s, stale-ticket autoclose, daily digests, analytics precompute. Failed jobs go to a dead-letter list; a Jobs screen shows queues, retries and dead letters, with retry and discard.
- **Search and analytics:** full-text search over subjects, descriptions and replies, filters and saved views, fast on 100,000 tickets ([explain() proof](docs/explain/README.md)); volume, agent performance, SLA trend and a peak-hours heatmap from aggregation pipelines, precomputed and cached.
- **Production:** `/api/v1` with a v2 strategy, per-user and per-org rate limits, JSON logs with request ids end to end, Sentry, health checks, graceful shutdown, CI/CD to EC2.

## Architecture
```mermaid
flowchart LR
  B[Browser<br/>React + Socket.io client] -->|HTTPS| N[nginx]
  N -->|static files| C[client<br/>Vite build]
  N -->|/api/v1 REST<br/>/socket.io websocket| A[API<br/>Express + Socket.io]
  A --> M[(MongoDB<br/>replica set)]
  A --> R[(Redis)]
  A -->|enqueue jobs| R
  R -->|BullMQ queues| W[Worker<br/>job processors + schedules]
  W --> M
  W -->|Redis emitter| R
  R -->|Socket.io adapter| A
  W -->|email, webhooks| X[External services]
  A -.->|errors| S[Sentry]
  W -.->|errors| S
```
- **Redis** holds refresh tokens, presence, rate-limit counters, the analytics cache, the BullMQ queues, and the Socket.io adapter that lets any number of API servers deliver each other's events.
- **The worker** is a separate process from the same codebase (`node dist/worker.js`). It sends live events through Redis, so browsers connected to the API see job results at once.
- Request flow: `requestContext` (request id) → `auth` (JWT) → `tenancy` (active membership, org into AsyncLocalStorage) → `rbac` → `rateLimit` → zod validation → route → service → models (tenant plugin).

## Demo logins
Created by the seed script. Every password is `Password123!`.

| Org | Timezone | Owner | Manager | Agents | Customers |
|---|---|---|---|---|---|
| Acme Cloud | Asia/Kolkata | `owner@acme.test` | `manager@acme.test` | `agent1@acme.test` … `agent3@acme.test` | `customer1@acme.test` … `customer40@acme.test` |
| Globex Retail | Europe/London (open Saturdays) | `owner@globex.test` | `manager@globex.test` | `agent1@globex.test` … `agent3@globex.test` | `customer1@globex.test` … `customer40@globex.test` |
| Initech Labs | America/New_York | `owner@initech.test` | `manager@initech.test` | `agent1@initech.test` … `agent3@initech.test` | `customer1@initech.test` … `customer40@initech.test` |

Each org has 400 tickets spread over the last 60 days, with conversations, internal notes and SLA history. What each role can do: customers see and reply to their own tickets; agents work the queue; managers also assign anyone, see the SLA, Analytics and Jobs screens and change SLA settings; owners also manage members and org settings.

## Run it locally
You need Node 24 and Docker.

```bash
git clone <this repo> opsdesk && cd opsdesk

# 1. MongoDB (replica set) and Redis
docker compose up -d mongo mongo-init redis

# 2. Environment
cp server/.env.example server/.env
cp client/.env.example client/.env      # optional: Google sign-in, Sentry

# 3. Server: install and seed (the seed WIPES the database in MONGO_URL)
cd server
npm ci
npm run seed

# 4. Start the API and the worker (two terminals, both in server/)
npm run dev        # API on http://localhost:4000
npm run worker     # jobs and schedules

# 5. Client (another terminal, from the repo root)
cd client
npm ci
npm run dev        # http://localhost:5173 (proxies /api and /socket.io to :4000)
```
Open http://localhost:5173 and sign in with a demo login above.

To watch a job retry: point Acme's webhook at the built-in flaky endpoint (it answers 502 three times, then 200), reply on any ticket, then open Jobs as `manager@acme.test`.
```bash
TOKEN=$(curl -s localhost:4000/api/v1/auth/login -H 'content-type: application/json' \
  -d '{"email":"owner@acme.test","password":"Password123!"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).accessToken')
curl -X PATCH localhost:4000/api/v1/org/settings -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"webhookUrl":"http://localhost:4000/api/v1/dev/flaky-webhook?fails=3"}'
```

| Command | In | What |
|---|---|---|
| `npm test` | `server/` | integration tests against the local MongoDB and Redis (each file uses its own `opsdesk_test_*` database) |
| `npm test` | `client/` | unit tests |
| `npm run e2e` | `client/` | browser tests (Playwright, your installed Chrome): starts the API, worker and Vite on 4000/5173 (stop your own first), seeds `opsdesk_e2e` on the local MongoDB, then drives every page |
| `npm run lint`, `npm run typecheck` | both | ESLint, TypeScript |
| `npm run seed:perf` | `server/` | the demo data plus an org with 100,000 tickets (about 2 minutes) |
| `npm run explain -- <label>` | `server/` | query plans for the heaviest queries into `docs/explain/<label>/` (needs `seed:perf`) |
| `npm run build` | both | production build (`server/dist`, `client/dist`) |

## Documentation
| Doc | What's in it |
|---|---|
| [docs/api.md](docs/api.md) | every endpoint with role and rate tier, examples, every error code, versioning |
| [docs/socket-events.md](docs/socket-events.md) | rooms, every event and its payload, who receives it, reconnect and resync |
| [docs/tenancy-strategy.md](docs/tenancy-strategy.md) | how cross-org leakage is prevented, and the tests that prove it |
| [docs/deployment.md](docs/deployment.md) | services, environments, CI/CD, configuration, health checks, logging, Sentry, multiple API servers, graceful shutdown, backups |
| [docs/explain/README.md](docs/explain/README.md) | `explain()` output for the heaviest queries on 100,000 tickets |
| [docs/decisions.md](docs/decisions.md) | architecture decision records (ADR-001 …) |
| [docs/requirements.md](docs/requirements.md) | the project brief and submission checklist |
| [docs/frontend.md](docs/frontend.md) | client conventions: design tokens, layers, forms, real-time wiring |
| [CODING_STANDARDS.md](CODING_STANDARDS.md) | code rules for this repo |

## Repository layout
```
client/            React + TypeScript (Vite), Tailwind
  src/pages/       screens; features/ logic and hooks; components/ UI; lib/ api, socket, sentry
server/src/
  routes/          /api/v1 routers (validation + response shape)
  services/        business logic (tickets, sla.ts, members, analytics, …)
  models/          Mongoose models; plugins/tenant.ts adds orgId everywhere
  middleware/      requestContext, auth + tenancy + rbac, rateLimit, validate, errors
  sockets/         handshake auth, rooms and joins, presence, emits
  jobs/            queues, workers, schedules, processors, dead letters
  utils/aggregations/  analytics pipelines
  scripts/         seed, explain
docs/              the documents above
.github/workflows/ CI/CD
```
