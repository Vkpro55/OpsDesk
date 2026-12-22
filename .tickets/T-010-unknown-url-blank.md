---
id: T-010
title: An unknown address shows a blank page
type: bug
status: done
priority: P3
created: 2026-12-22
depends_on: []
decisions: []
---

## Context
`App.tsx` had no catch-all route, so a mistyped or old link rendered nothing at all.

## Steps to reproduce
Open `/no-such-page`.

## Expected
A not-found page with a way back.

## Actual
A white page.

## Acceptance criteria
- [x] Failing e2e test first: "an unknown address shows a not-found page"
- [x] `path="*"` renders `NotFound` (AuthLayout, link to `/`)
