---
id: T-019
title: My tickets forgets its tab on Back, and a failed "Show more" hides the whole list
type: bug
status: done
priority: P2
created: 2026-12-22
depends_on: []
decisions: []
---

## Context
The portal tab lived in component state, so Back from a ticket or a reload returned to Open. A failed "Show more" replaced the loaded tickets with the page-level load error.

## Steps to reproduce
Portal, All, open a ticket, Back. Or make the next-page request fail and press Show more.

## Expected
Back/reload keep the tab. A failed Show more keeps the list and says it couldn't load more.

## Actual
Open tab again; the list disappears behind "We couldn't load your tickets".

## Acceptance criteria
- [x] Failing e2e tests first (`client/e2e/portal.e2e.ts`)
- [x] Tab in `?tab=`; `useMyTickets` reports `moreFailed` instead of replacing the page
