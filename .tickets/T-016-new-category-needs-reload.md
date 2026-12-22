---
id: T-016
title: A category added in Settings isn't offered on tickets until a reload
type: bug
status: done
priority: P3
created: 2026-12-22
depends_on: []
decisions: []
---

## Context
Ticket screens read categories from the session. Saving settings updated only the session's org name.

## Steps to reproduce
Settings, add a category, Save, open a ticket from the queue (no reload), open the Category dropdown.

## Expected
The new category is listed.

## Actual
It appears only after a page reload.

## Acceptance criteria
- [x] Failing e2e test first (`client/e2e/settings.e2e.ts`)
- [x] Saving settings also updates the session's categories
