---
id: T-015
title: Settings accept a week with no open day and an empty category list
type: bug
status: done
priority: P1
created: 2026-12-22
depends_on: []
decisions: []
---

## Context
SLA math looks up to 400 days ahead for business hours. With every day closed it finds none and throws, so every new ticket failed with a 500. With no categories, the customer's New ticket form has nothing to pick and every ticket is refused.

## Steps to reproduce
Settings, untick every day (or remove every category), Save. Then file a ticket as a customer.

## Expected
Save is refused with a clear message.

## Actual
Saved; ticket creation then fails.

## Acceptance criteria
- [x] Failing tests first (`server/src/tests/orgSettings.test.ts`, `client/e2e/settings.e2e.ts`)
- [x] PATCH /org/settings: "Open at least one day." and "Keep at least one category." (400 VALIDATION_ERROR)
