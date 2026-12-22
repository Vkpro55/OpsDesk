---
id: T-018
title: Analytics and SLA ranges are lost on reload/Back, and a slow answer can show the wrong range
type: bug
status: done
priority: P2
created: 2026-12-22
depends_on: []
decisions: []
---

## Context
Both screens kept the range in component state and set data from whichever request finished last. Reload or Back went back to 30 days; switching 90d → 7d while 90d was slow showed 90-day numbers under "Last 7 days".

## Steps to reproduce
Analytics, pick Last 7 days, reload. Or slow the network, pick 90 days then 7 days.

## Expected
The range survives reload/Back; the numbers always match the selected range.

## Actual
Back to 30 days; the slower, older answer wins.

## Acceptance criteria
- [x] Failing e2e tests first (`client/e2e/analytics.e2e.ts`)
- [x] Range in `?range=`; one `usePolledGet` hook replaces `useAnalytics` and `useSlaSummary` and drops answers for a URL no longer shown
