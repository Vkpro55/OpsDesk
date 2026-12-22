---
id: T-004
title: A user in two orgs gets one org's notifications on the other org's socket
type: bug
status: done
priority: P1
created: 2026-12-22
depends_on: []
decisions: [ADR-002]
---

## Context
Every socket joined `user:<userId>`, a room with no org in it. Notifications (`notification:created`, including `report_ready`) are sent to that room. A user with memberships in two orgs, signed in to org A, therefore received org B's notifications live on the org-A socket: ticket number, subject and who acted. The org-A bell showed an org-B ticket that 404s when opened. A member removed from org B before an export finished still got its `report_ready` event.

## Steps to reproduce
User Priya is an agent in Acme and in Globex. She connects a socket with an Acme token. Globex's owner assigns her a Globex ticket.

## Expected
Only a socket signed in to Globex gets the notification.

## Actual
Her Acme socket gets it too.

## Acceptance criteria
- [x] A failing test reproduces it (`server/src/tests/sockets.test.ts`, "a user in two orgs gets each org's notifications only on that org's socket")
- [x] The personal room is per org and user: `org:<orgId>:user:<userId>`, used by the join, notifications, report_ready and `disconnectUser`

## Notes
- 2026-12-22: Found while writing docs/tenancy-strategy.md (11.5): every room name should carry the org.
- 2026-12-22: Done - `userRoom(orgId, userId)` in `server/src/sockets/rooms.ts`.
