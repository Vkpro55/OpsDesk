---
id: T-009
title: No way to sign out, and the live connection would outlive the session
type: bug
status: done
priority: P1
created: 2026-12-22
depends_on: []
decisions: []
---

## Context
`POST /auth/logout` existed, but no screen called it: on a shared computer the next person stays signed in as you. Signing out also has to close the app's one socket: it is created once and kept, so it would stay in the old user's rooms and deliver their live events to whoever signs in next in that tab.

## Steps to reproduce
Sign in as staff or a customer and look for a way out.

## Expected
A "Sign out" control that ends the session (cookie revoked, reload stays signed out) and closes the socket.

## Actual
None.

## Acceptance criteria
- [x] Failing e2e test first: "sign out ends the session and closes the live connection" (fails without `closeSocket`)
- [x] `SignOutButton` in the staff sidebar and the portal header; `signOut()` calls logout, clears the token and closes the socket

## Notes
- The design has no sign-out control; it sits next to the user's name in both layouts.
