# Deployment

How OpsDesk runs in production, how a change gets there, and how it is watched. The hosting itself (EC2, nginx, TLS, DNS) is set up by the owner outside this repo.

## Services
| Service | What it is | Where it runs |
|---|---|---|
| API | `server/`, `node dist/server.js`: Express REST under `/api/v1` plus Socket.io on the same port (4000) | Docker image `opsdesk-server` on EC2 (`server` in docker-compose.yml) |
| Worker | `server/`, `node dist/worker.js`: BullMQ job processors and schedules; no HTTP server | Same image, other command (`worker` in docker-compose.yml, same environment as the API). Without it, emails, webhooks, exports, attachment checks, SLA breach checks, autoclose, digests and analytics don't run (the API still works) |
| Client | `client/`, the Vite build served by `serve -s dist` on port 3000 | Docker image `opsdesk-client` on EC2 (`client`) |
| MongoDB | Replica set `rs0` (transactions need one) | `mongo` container on EC2 (`mongo-init` runs `rs.initiate` once) |
| Redis | Refresh tokens, presence, caches, rate limits, the Socket.io adapter, BullMQ queues; `maxmemory-policy noeviction` so queued jobs are never dropped | `redis` container on EC2 |
| Reverse proxy | nginx in front of the client and API, with websocket upgrade for `/socket.io/` | EC2, managed by the owner |

The API and the worker share `UPLOAD_DIR` (attachments and exports, ADR-021) through the `uploads` named volume, mounted at `/app/uploads` in both. The image creates that folder owned by `node` (the user the app runs as), and a new volume takes that ownership. Back it up with the database: it holds every attachment.

## Environments
| | Local development | Dev (deployed) | Production |
|---|---|---|---|
| Deployed from | – | push to `develop` | push to `main` |
| Runs | `docker compose up -d mongo mongo-init redis`, then `npm run dev` (server, client) and `npm run worker` | docker-compose.yml in `~/opsdesk-dev` on EC2, images `:dev` | docker-compose.yml in `~/opsdesk` on EC2, images `:latest` |
| Database, Redis, uploads | `opsdesk` on the local replica set; tests use their own `opsdesk_test_*` databases | own Mongo, Redis and volumes (compose project `opsdesk-dev`) | own Mongo, Redis and volumes (compose project `opsdesk`) |
| Host ports (API, client, Mongo, Redis) | 4000, 5173, 27017, 6379 | 4001, 3001, 27018, 6380 | 4000, 3000, 27017, 6379 |
| Data | `npm run seed` (wipes the database; 3 orgs, every role) | seed data, from a checkout through an SSH tunnel (the image has no seed script): `ssh -N -L 27018:localhost:27018 -L 6380:localhost:6380 <ec2>`, then in `server/`: `MONGO_URL='mongodb://admin:password123@localhost:27018/opsdesk?authSource=admin&directConnection=true' REDIS_PORT=6380 npm run seed` | real data; the seed refuses `NODE_ENV=production` without `--force` |
| `NODE_ENV` | `development` (pretty logs, `/api/v1/dev` routes mounted) | `production`, so dev runs the real build | `production` (JSON logs, no dev routes) |
| `SENTRY_ENVIRONMENT` | `development` | `dev` | `production` |

Both deployed stacks run from the same docker-compose.yml on the same EC2 host. Its defaults are production; the dev folder overrides them in a `.env` that Compose reads for `${...}` values. Each stack's secrets and URLs go in a `server.env` next to it (optional; loaded into the API and the worker; see Configuration).

Setting up dev on EC2, once:
```sh
mkdir ~/opsdesk-dev && cd ~/opsdesk-dev
cp ~/opsdesk/docker-compose.yml .
cat > .env <<EOF
TAG=dev
NAME_PREFIX=dev-
API_PORT=4001
CLIENT_PORT=3001
MONGO_HOST_PORT=27018
REDIS_HOST_PORT=6380
EOF
cat > server.env <<EOF
CLIENT_URL=https://<dev domain>
JWT_SECRET=<a long random value, not the production one>
TRUST_PROXY=1
SENTRY_ENVIRONMENT=dev
EOF
```
Then point the dev domain in nginx at ports 3001 (client) and 4001 (`/api`, `/socket.io/`), and push `develop`. Needs Docker Compose 2.24 or newer (`env_file` with `required: false`). CI does not copy docker-compose.yml: after changing it, copy it to both folders.

## CI/CD (`.github/workflows/ci-cd.yaml`)
On every push to `main` (production) or `develop` (dev); one run at a time per branch:
1. **lint** and **test** (in parallel): ESLint and `tsc`; then `npm test` for the server and the client. The test job runs Redis as a service container and starts MongoDB 8.2 as a single-node replica set in a step (transactions need one, and a service container cannot pass `--replSet`).
2. **build-server**, **build-client**: build both Docker images and push them to Docker Hub as `:latest` (main) or `:dev` (develop), and `:<commit sha>`.
3. **deploy**: SSH to EC2, `cd ~/opsdesk` (main) or `~/opsdesk-dev` (develop), `docker compose pull`, `docker compose up -d`, `docker image prune -f`.

A failed step stops the run, so a lint error, type error or failing test never deploys. To roll back, deploy an earlier `:<sha>` tag.

## Configuration
Server (environment of the API and the worker; defaults in `server/src/config/config.ts`):

| Variable | What | Default |
|---|---|---|
| `NODE_ENV` | `production` in production | `development` |
| `PORT` | API port | 4000 |
| `MONGO_URL` | MongoDB URL, replica set (`directConnection=true` for one node) | local |
| `REDIS_HOST`, `REDIS_PORT` | Redis | `localhost`, 6379 |
| `JWT_SECRET` | signs access tokens; **must** be set to a long random value in production | a dev value |
| `CLIENT_URL` | the client's origin, for Socket.io CORS and links in emails | `http://localhost:5173` |
| `GOOGLE_CLIENT_ID` | Google sign-in (the ID token's audience); unset = every Google sign-in fails with `INVALID_GOOGLE_TOKEN` | – |
| `UPLOAD_DIR` | attachments and CSV exports; shared by API and worker | `uploads` |
| `TRUST_PROXY` | proxies in front of the API; **1 behind nginx**, or every client shares nginx's IP for rate limits | 0 |
| `SENTRY_DSN` | error tracking; unset = off | – |
| `SENTRY_ENVIRONMENT` | Sentry environment tag; `dev` on the dev stack, which also runs `NODE_ENV=production` | `NODE_ENV` |

Client (read at **build** time, so they must be present where the image is built): `VITE_GOOGLE_CLIENT_ID` (unset hides the Google button), `VITE_SENTRY_DSN` (unset = no error tracking), and `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT` to upload source maps.

## Health checks
- `GET /api/v1/health/live`: 200 while the process runs. For "restart if dead".
- `GET /api/v1/health/ready`: 200 `{ status: 'ok', workers }` when MongoDB and Redis answer; 503 `{ status: 'error' }` when either doesn't, and 503 `{ status: 'shutting_down' }` from `SIGTERM` on. For "send traffic here". `workers` counts live worker processes (each writes a heartbeat key every 10 s), so a missing worker is visible without failing the API.
- The Jobs screen (`/admin/jobs`, managers) shows the same health plus queue counts, retries and dead letters.

## Logging and request IDs
- pino writes one JSON line per event to stdout (`docker logs`); in development it is pretty-printed and also written to `server/logs/app.log`. Level `info` (`debug` in development). Authorization headers, cookies, passwords and tokens are redacted.
- Every request gets a `requestId` (or keeps the `x-request-id` it was sent). It is returned in the `x-request-id` header and in every error body, and every log line written while serving the request carries it with `orgId` and `userId` (AsyncLocalStorage). Jobs carry the `requestId` of the request that queued them, so a job's log lines and the request that caused it share one id.
- To trace a report: take the `requestId` from the error the user saw (or from Sentry), then search the logs for it.

## Error tracking (Sentry)
On when `SENTRY_DSN` (API, worker) and `VITE_SENTRY_DSN` (client) are set (ADR-035). Reported: unexpected 500s, jobs that failed their last attempt, socket handler errors, uncaught client errors. Each event is tagged with `requestId` and `orgId` and the user's id, so it leads to the log lines. No bodies, headers, cookies, query strings or names are sent. `GET /api/v1/dev/boom` (development only) throws on purpose to check the setup.

## Running more than one API server

Any number of API instances can run behind one load balancer. Nothing about a socket lives only in the memory of the server it's connected to.

**Delivery across servers: the Redis adapter.** Every instance attaches `@socket.io/redis-adapter` (`server/src/sockets/index.ts`). An emit to a room on one server is published through Redis, and each server delivers it to its own sockets in that room. A change saved through server A therefore reaches a browser connected to server B. Room membership is per server: it is rebuilt by `ticket:join` after every connect (see `socket-events.md`, "Resync").

**No sticky sessions: websocket only.** Server and client use `transports: ['websocket']`. Long polling sends a series of HTTP requests that must all hit the same server, which would need sticky sessions. A websocket is one long-lived connection, so it stays on whichever server accepted it. The load balancer can route every new connection anywhere.

What the proxy or load balancer in front must do for `/socket.io/`:
- Pass the websocket upgrade through (`Upgrade` and `Connection` headers, HTTP/1.1 to the API).
- Keep an idle connection open for at least 45 s. socket.io 4.8.4 pings every 25 s and gives up after 20 s more without an answer (engine.io 6.6.13 defaults), so a shorter idle timeout cuts healthy sockets.

**Presence survives a crash: expiring Redis keys.** Each socket writes `presence:<orgId>:<userId>:<socketId>` with a 60 s TTL and refreshes it every 25 s. Presence is read from Redis, never from one server's memory, so every instance sees the same answer. If a server dies without cleaning up, its keys stop being refreshed and expire within 60 s, with nobody deleting anything. From then on every read (`presence:list`, auto-assign's online check, a user's combined status) leaves those sockets out, and viewer lists drop them the next time they are announced. An expiry itself is not pushed as `presence:updated`: a screen still showing that user online corrects itself on its next `presence:list`, which clients send on every connect. The users' browsers reconnect to another server anyway, which writes fresh keys.

**The worker emits through Redis (M6).** The job worker holds no socket connections and has no HTTP server. It publishes through `@socket.io/redis-emitter` (`server/src/jobs/emitter.ts`) on the same Redis, and the API servers' adapter delivers those emits to browsers exactly like their own.

## Graceful shutdown
Both processes handle `SIGTERM` (and `SIGINT`). Each also sets a 25 s timer (`server/src/lifecycle/forceExit.ts`); if closing takes longer, it logs why and exits 1. That is just under the 30 s the host waits before killing it (`stop_grace_period: 30s` in docker-compose.yml). Keep the host's grace period above 25 s.

**API** (`server/src/lifecycle/shutdown.ts`), in this order:
1. `/health/ready` answers 503 `shutting_down`, so the load balancer stops sending traffic.
2. `server.close()`: no new connections; in-flight requests finish.
3. Socket.io closes (`closeSockets`): clients are disconnected, and pending Redis work (presence, viewers, notifications) finishes.
4. Queues, MongoDB, Redis and Sentry close, once the last request is done.
5. Exit 0 (1 if something failed).

**Worker** (`server/src/worker.ts`): `worker.close()` stops taking jobs and waits for the active ones, then the heartbeat, dead letters, queues, MongoDB, Redis and Sentry close, and the process exits 0. A worker killed outright (`kill -9`, a crash, the 25 s timer) loses nothing: its jobs' locks expire (30 s) and BullMQ's stalled-job check gives them to a worker again. Processors are idempotent, so a second run is safe. A job longer than 25 s is cut off by the timer and runs again the same way.

**Checked on 2026-12-22** with the server image in Linux containers (`docker stop -t 30` sends SIGTERM; `docker kill` sends SIGKILL):

| Test | Result |
|---|---|
| `GET /dev/slow?ms=10000`, SIGTERM to the API 2 s in | the request got 200 at 10.0 s, then "API stopped", exit code 0; `docker stop` took 10 s |
| 20 s `dev.sleep` job, SIGTERM to the worker 3 s in | "worker stopping" at 04:32:50, "dev.sleep finished" and "job completed" at 04:33:07, "worker stopped", exit code 0; `docker stop` took 17 s |
| 20 s job, SIGKILL to the worker about 4 s in, then restart | exit code 137; the job started again at 04:34:59 (lock expired, stalled check) and completed at 04:35:19 |

`server/src/tests/shutdown.test.ts` checks the API order on every test run: readiness 503 at once, new connections refused, the in-flight request answered 200, then exit 0.

**Rolling deploy.** Each browser disconnected in step 3 reconnects on its own, and the load balancer sends it to a server that is still up. On that connect the client joins its ticket again with `lastSeq` and gets every event it missed in the gap, or is told to refetch over REST (`socket-events.md`, "Resync"). Lists and notifications refetch over REST. Nothing changes for the user beyond the "Reconnecting…" badge.

## Backups
Not set up yet (guide step 11.4): the plan is a scheduled `mongodump --archive --gzip` of the production database to private storage, plus a recorded restore into a fresh database with matching ticket counts. Redis holds no data that can't be rebuilt except queued jobs and refresh sessions (users sign in again).
