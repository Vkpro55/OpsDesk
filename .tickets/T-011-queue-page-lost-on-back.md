---
id: T-011
title: Back from a ticket returns to page 1 of the queue
type: bug
status: done
priority: P2
created: 2026-12-22
depends_on: []
decisions: []
---

## Context
The queue's Previous/Next cursor stack lived in component state. Opening a ticket unmounts the queue, so Back rebuilt it on page 1 and the agent lost their place.

## Steps to reproduce
`/tickets`, Next, open a ticket, press Back.

## Expected
Page 2, same rows.

## Actual
Page 1.

## Acceptance criteria
- [x] Failing e2e test first (`client/e2e/tickets.e2e.ts`: "Back from a ticket returns to the same page of the queue")
- [x] The cursor stack lives in the history entry (`location.state.pages`): Back restores it, browser Back also steps through pages, a filter change starts on page 1
