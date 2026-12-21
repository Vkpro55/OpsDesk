---
id: T-003
title: Warn at 80% of short SLA targets instead of at the due time
type: bug
status: done
priority: P2
created: 2026-12-21
depends_on: []
decisions: [ADR-025]
---

## Context
`newSla` rounded 80% of the target to whole minutes. For a 2-minute target that is round(1.6) = 2, so `warnAt` equalled `dueAt` and a ticket went straight from on track to breached, never at risk. Targets that are multiples of 5 minutes were not affected.

## Steps to reproduce
`newSla(start, { firstResponseMins: 2, resolutionMins: 2 }, calendar)`.

## Expected
`warnAt` is 96 s after `start`, `dueAt` 120 s.

## Actual
Both are 120 s after `start`.

## Acceptance criteria
- [x] A failing test reproduces it (`server/src/tests/sla.test.ts`, "a short target still warns at 80%…")
- [x] The warn point is not rounded (`addBusinessMinutes` takes fractional minutes)

## Notes
- 2026-12-21: Found in the 7.3 end-to-end demo (P1 target of 2 minutes).
- 2026-12-21: Done - `warnPart` in `server/src/services/sla.ts` no longer rounds.
