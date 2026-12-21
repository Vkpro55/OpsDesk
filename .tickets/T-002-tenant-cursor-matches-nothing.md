---
id: T-002
title: Make tenant-scoped cursors return the org's documents
type: bug
status: done
priority: P1
created: 2026-12-21
depends_on: []
decisions: [ADR-002]
---

## Context
The tenant plugin's query hook added `{ orgId }` as a string. `find` and `count` cast it to an ObjectId, but with mongoose@9.11.3 a `Query#cursor()` did not, so every cursor over a tenant model matched nothing, even inside the right org context. It failed closed (no rows, no leak). Only the 6.5 CSV export uses a cursor.

## Steps to reproduce
Inside `runAs({ orgId })`, create a ticket, then iterate `Ticket.find().lean().cursor()`.

## Expected
The ticket is returned; another org's tickets are not.

## Actual
The cursor yields nothing, while `Ticket.countDocuments()` returns 1.

## Acceptance criteria
- [x] A failing test reproduces it (`server/src/tests/ticketModels.test.ts`, "a cursor sees its own org's tickets…")
- [x] The plugin adds `orgId` as an ObjectId

## Notes
- 2026-12-21: Found while building the ticket export (step 6.5): the report had 0 rows.
- 2026-12-21: Done - `this.where({ orgId: new Types.ObjectId(...) })` in `server/src/models/plugins/tenant.ts`.
