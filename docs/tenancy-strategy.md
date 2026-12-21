# Tenancy strategy

How OpsDesk keeps one org's data away from another (ADR-002).

## The org comes only from the auth context
`auth` verifies the JWT, then `tenancy` checks for an **active** membership and puts `{ orgId, userId, role }` into AsyncLocalStorage. Nothing reads `orgId` from the body, params or query.

## Tenant-scoped models: `tenantPlugin`
`models/plugins/tenant.ts` adds a required `orgId` and:
- **Reads, updates, deletes, counts:** adds `where({ orgId })` from the context, and strips any `orgId` from updates.
- **Aggregations:** prepends `$match: { orgId }`.
- **Create / save / insertMany:** fills in `orgId`, or throws `TENANT_MISMATCH` if the document carries another org's id. Runs on `validate` and `save`, so it fires before the required-field check and also when validation is skipped.
- **No org in context:** throws `TENANT_CONTEXT_MISSING`. Forgetting the context fails loudly; it never returns everything.

Models using it: `Invite`, `Ticket`, `Message`, `TicketEvent`, `Counter`, `Notification`, `Report`.

## Models without the plugin
| Model | Why | How it stays safe |
|---|---|---|
| `Organization`, `User` | Global: a user can belong to several orgs | Looked up by id from the auth context |
| `Membership` | Login and refresh look memberships up across orgs by `userId` | Every org-facing query filters `orgId` from the context by hand (`services/members.ts`, `tenancy` middleware). Covered by the cross-org test in `members.test.ts` |
| `DeadLetter` | A failed job may belong to no org (a system sweep), and the worker writes it outside any request | Stores the job's `orgId`; requeue and discard filter `orgId` from the context by hand (`services/deadLetters.ts`). Covered by the cross-org test in `jobs.test.ts` |

## `skipTenant` uses (audited)
| Where | Why it's safe |
|---|---|
| `services/scheduled.ts` `checkSlaClocks` | The SLA breach check has no org and must find due clocks in every org with one indexed query. It reads only `_id` and `orgId`; each ticket is then changed by `markSla` inside `runAs({ orgId: ticket.orgId })`, so the write, its event and its notifications are scoped as usual |
| `services/invites.ts` `findInvite` | Public invite routes have no org context. The lookup is by `tokenHash`, which is unique across all orgs and only known to whoever holds the link. Accept then runs inside `runAs({ orgId: invite.orgId })` |

## Running as an org without a request: `runAs`
`runAs({ orgId }, fn)` (`middleware/requestContext.ts`) runs `fn` with that org in the context, so the plugin scopes it. Used by invite accept; background jobs will use it with the `orgId` from the job payload.

## Scheduled jobs (no org of their own)
The scheduled jobs (autoclose, digest) carry no orgId. They read the list of orgs (`Organization` has no plugin) and do each org's work inside `runAs({ orgId })` (`forEachOrg` in `services/scheduled.ts`), so every ticket query is still scoped by the plugin. No `skipTenant` is needed. Each digest email job carries that org's orgId.

## Jobs screen (queues are global)
BullMQ queues are shared by every org: a job is not a tenant document, only its `data.orgId` says whose it is. `GET /admin/jobs` (`services/jobs.ts`) shows whole-system counts (numbers only, no ids or payloads) and scheduled-job status (time and OK/failed, not the per-org result counts). Every job row is filtered by `job.data.orgId === orgId` from the auth context, and retry or discard first loads the job and checks the same thing (another org's job is a 404). Dead letters come from `DeadLetter`, filtered by `orgId` by hand (it has no plugin). Scheduled jobs carry no orgId, so they never appear as rows. Heartbeat and last-run keys are system keys, not org data, so they have no orgId. See ADR-023.

## Tests
Every tenant-scoped model and route gets a cross-org test (Org A user cannot read or change Org B data): `members.test.ts`, `invites.test.ts`, `ticketModels.test.ts`, `tickets.test.ts`, `adminJobs.test.ts`.
