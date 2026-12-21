# explain() proof (step 8.4)

The heaviest queries, run against one org with **100,000 tickets** (`perf`, 148k messages) on a local MongoDB replica set.
The filters come from the app's own code: `ticketFilter` for the queue and search, run as an agent through the tenant plugin, and the breach job's filter for the SLA scan.

Run it yourself (it wipes the database in `MONGO_URL`, so point it at a scratch one):

```sh
cd server
MONGO_URL=mongodb://…/opsdesk_perf?… npm run seed:perf   # ~2 min
MONGO_URL=mongodb://…/opsdesk_perf?… npm run explain -- after
```

Full plans are in `before/` and `after/` (one JSON file per query, `executionStats`; lists longer than 20 items are cut). Times vary by a few ms between runs. In `before/`, `2c-search-page.json` is the query now called 2d; 2c (relevance) was added in the second run.

## Result (after)

| Query | Index used | Keys examined | Docs examined | Returned | Time |
|---|---|---|---|---|---|
| 1. Agent queue: open + in progress, by `updatedAt`, first page | `orgId_1_updatedAt_-1__id_-1` | 36 | 36 | 26 | 9 ms |
| 2a. Search: tickets `$text` "refund" + priority urgent + category billing | `orgId_1_subject_text_description_text` (TEXT) | 4,071 | 8,142 | 390 | 30 ms |
| 2b. Search: messages `$text` "refund" | `orgId_1_body_text` (TEXT) | 5,000 | 5,000 | 5,000 (cap) | 19 ms |
| 2c. Search: matched ids that pass the filters (default, relevance order) | `_id_` | 1,839 | 1,000 | 406 | 34 ms |
| 2d. Search: page by `updatedAt` (`sort=updated`) | `_id_` | 1,839 | 1,000 | 26 | 173 ms |
| 3. SLA breach scan, resolution clock (all orgs) | `sla.resolution.state_1_sla.resolution.dueAt_1` | 22 | 19 | 19 | 1 ms |
| 3. SLA breach scan, first-response clock (all orgs) | `sla.firstResponse.state_1_sla.firstResponse.dueAt_1` | 14 | 11 | 11 | 1 ms |

None of the plans has a collection scan. 25 tickets are returned per page; the queries ask for 26 to know whether there is a next page.

## Found and fixed: the SLA breach scan

**Before**, the breach query filtered `state ∈ {on_track, at_risk}`, `warnAt ≤ now` and `dueAt ≤ now`. The only cross-org index was `{state, warnAt}`, so MongoDB walked every clock already past its warning point (all at-risk tickets) and fetched each one to check `dueAt`:

| Query | Index used | Keys examined | Docs examined | Returned | Time |
|---|---|---|---|---|---|
| 3. SLA breach scan, resolution (before) | `sla.resolution.state_1_sla.resolution.warnAt_1` | 1,749 | 1,747 | 13 | 7 ms |
| 3. SLA breach scan, first response (before) | `sla.firstResponse.state_1_sla.firstResponse.warnAt_1` | 224 | 222 | 7 | 1 ms |

That is about 130 documents read per breach found. The job runs every 15 seconds and the cost grows with the number of at-risk tickets across all orgs.

**Fix** (ESR: equality on `state`, range on `dueAt`): new indexes `{sla.<clock>.state, sla.<clock>.dueAt}`. The breach query no longer filters on `warnAt`, because `dueAt ≤ now` already implies it. The warning query keeps `{state, warnAt}`. Now one document is read per breach found.

## Known costs, kept on purpose

- **2a, text search sorts in memory.** Relevance order (`textScore`) can't come from an index, and the priority and category checks run after the text match. Both are bounded: the text step reads at most 1,000 tickets. "refund" is one of the most common words in the seeded subjects, so this is close to the worst case.
- **2c/2d, the page over matched ids.** Search collects up to 1,000 ticket ids (subjects and descriptions first, then messages), then applies the other filters to them by `_id`. With `sort=updated` those ≤1,000 documents are sorted in memory (2d). The default with `q` is relevance (2c), which reads only ids and then fetches one page.
- **1, the queue relies on recent activity being open.** `{orgId, updatedAt, _id}` returns the page in order and skips the few resolved tickets near the top. An org whose most recent activity is all on resolved tickets would read more. `{orgId, status, updatedAt}` is the index to add if that ever shows up.
