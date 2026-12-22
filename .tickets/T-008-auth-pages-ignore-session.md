---
id: T-008
title: Signed in, the sign-in and sign-up pages still show their forms
type: bug
status: done
priority: P2
created: 2026-12-22
depends_on: []
decisions: []
---

## Context
`/signin` and `/signup` never looked at the session. A signed-in user who opened them, or pressed Back after signing in (the form pushed `/` on top of `/signin`), saw the sign-in form again.

## Steps to reproduce
Sign in, then press Back, or open `/signin`.

## Expected
You stay in the app.

## Actual
The sign-in form, while still signed in.

## Acceptance criteria
- [x] Failing e2e tests first (`client/e2e/auth.e2e.ts`: "signed in, the sign-in and sign-up pages send you to the app", "back after signing in does not show the sign-in form")
- [x] `GuestOnly` route around `/signin` and `/signup` redirects a session to `/`; auth forms navigate with `replace`
