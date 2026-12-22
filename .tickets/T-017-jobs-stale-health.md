---
id: T-017
title: Jobs screen shows stale health as current when a refresh fails
type: bug
status: done
priority: P3
created: 2026-12-22
depends_on: []
decisions: []
---

## Context
The Jobs screen polls every 3 s. A failed poll after the first load kept the old data with no sign, so "MongoDB up · Redis up · Workers 1" stayed on screen while the API was failing.

## Steps to reproduce
Open Jobs, then make GET /admin/jobs fail.

## Expected
The last data stays, with a note that it couldn't be refreshed; the note goes away on the next good poll.

## Actual
Nothing changes.

## Acceptance criteria
- [x] Failing e2e test first (`client/e2e/jobs.e2e.ts`)
- [x] `useJobs` marks ready data `stale` on a failed poll; Jobs shows "We couldn't refresh the jobs. Showing the last data we loaded."
