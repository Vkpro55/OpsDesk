---
id: T-001
title: Stop log calls from writing their fields into the request context
type: bug
status: done
priority: P1
created: 2026-12-21
depends_on: []
decisions: []
---

## Context
The logger's `mixin` returned the live AsyncLocalStorage context. pino@10.4.0 merges each log call's fields into the mixin object (`Object.assign(mixinObject, mergeObject)`, `lib/proto.js:202`), so logging changed the context that tenancy reads `orgId` from.

## Steps to reproduce
Inside `runAs({ requestId: 'r1', orgId: 'org-a' })`, call `logger.info({ orgId: 'org-b' })`, then read `getContext()`.

## Expected
The context is unchanged: `{ requestId: 'r1', orgId: 'org-a' }`.

## Actual
`getContext().orgId` is `'org-b'`, and every logged field (`err`, …) stays in the context. No existing log call passed `orgId`, so no data leaked, but one such call would have switched the tenant for the rest of the request.

## Acceptance criteria
- [x] A failing test reproduces it (`server/src/tests/requestContext.test.ts`)
- [x] `mixin` returns a copy of the context

## Notes
- 2026-12-21: Found while testing job contexts in step 6.1 (job log fields appeared in `getContext()`).
- 2026-12-21: Done - `mixin: () => ({ ...getContext() })` in `server/src/utils/logger.ts`.
