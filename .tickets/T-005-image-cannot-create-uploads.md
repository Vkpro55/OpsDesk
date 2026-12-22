---
id: T-005
title: The server image crashes at startup: the node user can't create uploads/
type: bug
status: done
priority: P0
created: 2026-12-22
depends_on: []
decisions: [ADR-021]
---

## Context
The production image runs as `USER node`, but `/app` belongs to root. multer creates its destination (`UPLOAD_DIR`, default `uploads`) when the server starts, so `node dist/server.js` dies with `EACCES: mkdir 'uploads'`. With `restart: unless-stopped` the container restarts in a loop. In the image since attachments (6.4).

## Steps to reproduce
`docker build -t check ./server`, then run it with `NODE_ENV=production` and reachable MongoDB/Redis, as the image's own user.

## Expected
The API starts.

## Actual
`Error: EACCES: permission denied, mkdir 'uploads'`, exit code 1.

## Acceptance criteria
- [x] Reproduced with the built image as the `node` user (not a unit test: it's the image's file ownership)
- [x] The Dockerfile creates `/app/uploads` owned by `node`; a fresh named volume mounted there takes that ownership, so the API and the worker can share it

## Notes
- 2026-12-22: Found while adding the worker service to docker-compose.yml. Earlier container checks (11.2) ran as root, which hid it.
- 2026-12-22: Done - checked with API + worker containers sharing a new volume: attachment checked and downloaded, CSV export written by the worker and served by the API.
