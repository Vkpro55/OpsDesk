---
id: T-013
title: Merging a ticket drops its original request
type: bug
status: done
priority: P1
created: 2026-12-22
depends_on: []
decisions: []
---

## Context
A ticket's first message is its `description`, stored on the Ticket, not as a Message. Merge moved only Message docs, so the target never showed what the customer first wrote (or its attachments): "merged #1406 into this ticket (0 messages moved)".

## Steps to reproduce
Customer opens two tickets; an agent merges one into the other; open the target.

## Expected
The source's request appears in the target's thread at its original time, with its attachments.

## Actual
Only replies posted after creation move.

## Acceptance criteria
- [x] Failing server test first (`server/src/tests/tickets.test.ts`, merge test)
- [x] Inside the merge transaction the source's description becomes a public message on the target (requester as author, original time, its attachments); the moved count includes it
