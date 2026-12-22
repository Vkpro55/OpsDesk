---
id: T-007
title: mongo-init fails when it runs again, and the API and worker don't start
type: bug
status: done
priority: P1
created: 2026-12-22
depends_on: []
decisions: []
---

## Context
`mongo-init` in docker-compose.yml runs `rs.initiate(...)` every time its container starts. On a volume whose replica set is already initialized, that throws `MongoServerError: already initialized` and mongosh exits 1. The API and the worker wait on `mongo-init` with `service_completed_successfully`, so `docker compose up -d` fails and they don't start.

When it runs again depends on the Compose version: Compose v5.3 re-runs it on every `up -d`; any version recreates it when its config or image changes (a new `mongo:latest` pulled on deploy, renaming the container).

## Steps to reproduce
`docker compose up -d mongo mongo-init redis server`, then `docker compose up -d --force-recreate mongo-init server`.

## Expected
`mongo-init` exits 0 and the API starts.

## Actual
`service "mongo-init" didn't complete successfully: exit 1`; log: `MongoServerError: already initialized`.

## Acceptance criteria
- [x] Reproduced in a scratch compose project (first run exit 0, second `up -d` exit 1)
- [x] `mongo-init` calls `rs.initiate` only when `rs.status()` throws: exit 0 on an initialized volume, on a second `up -d`, and on a fresh volume (which still becomes primary)

## Notes
- 2026-12-22: Found while adding the dev stack (11.3), whose container-name change would recreate `mongo-init` in production.
