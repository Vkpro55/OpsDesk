---
id: T-006
title: CSV export download is a 500 when UPLOAD_DIR is relative
type: bug
status: done
priority: P1
created: 2026-12-22
depends_on: []
decisions: [ADR-021]
---

## Context
`reportPath` builds the file path with `join(config.uploadDir, …)`. With the default `UPLOAD_DIR=uploads` that path is relative, and `res.sendFile` refuses relative paths: `GET /reports/:id/download` answers 500 in development and production. Attachments were fine (`resolve`). Tests use an absolute temp folder, so they never hit it.

## Steps to reproduce
Run with `UPLOAD_DIR` unset, export tickets, download the report.

## Expected
200 with the CSV.

## Actual
500 `INTERNAL_ERROR`; log: `path must be absolute or specify root to res.sendFile`.

## Acceptance criteria
- [x] A failing test reproduces it (`server/src/tests/config.test.ts`: a relative `UPLOAD_DIR` must become absolute)
- [x] `config.uploadDir` is resolved to an absolute path once, so every user of it gets one

## Notes
- 2026-12-22: Found by the same container check as T-005.
