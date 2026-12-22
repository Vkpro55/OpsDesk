---
id: T-012
title: A malformed ticket URL shows a load error instead of "not found"
type: bug
status: done
priority: P3
created: 2026-12-22
depends_on: []
decisions: []
---

## Context
The API answers 400 for an id that isn't an ObjectId. `useTicket` mapped only 404 to the not-found state, so `/tickets/not-an-id` told the user to refresh, which never helps.

## Steps to reproduce
Open `/tickets/not-an-id` (staff) or `/portal/tickets/not-an-id` (customer).

## Expected
"Ticket not found" with a way back.

## Actual
"We couldn't load this ticket. Refresh the page to try again."

## Acceptance criteria
- [x] Failing e2e test first (`client/e2e/ticket-detail.e2e.ts`)
- [x] `useTicket` treats 400 like 404; the v1 response is unchanged
