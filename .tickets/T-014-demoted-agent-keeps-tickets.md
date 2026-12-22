---
id: T-014
title: Making an agent a customer leaves their open tickets assigned to them
type: bug
status: done
priority: P1
created: 2026-12-22
depends_on: []
decisions: []
---

## Context
Removing a member sends their open tickets back to Unassigned. Changing a staff member's role to customer did not, so their tickets stayed assigned to someone who can no longer work them, and no agent saw them as unassigned.

## Steps to reproduce
Members, set an agent with open tickets to Customer, then filter the queue by that assignee.

## Expected
Their open tickets are Unassigned, their open count is 0.

## Actual
The tickets keep the (now customer) assignee.

## Acceptance criteria
- [x] Failing test first (`server/src/tests/tickets.test.ts`, "making an agent a customer unassigns…"; e2e in `client/e2e/members.e2e.ts`)
- [x] `changeRole` saves the role and unassigns in one transaction when the new role is customer; staff-to-staff changes keep assignments
