100000 tickets in org "perf".

| Query | Index used | Plan | Keys examined | Docs examined | Returned | Time | Flags |
|---|---|---|---|---|---|---|---|
| 1. Agent queue (open + in progress, by updatedAt) | orgId_1_updatedAt_-1__id_-1 | LIMIT → FETCH → IXSCAN | 36 | 36 | 26 | 7 ms | ok |
| 2a. Search: tickets $text + priority + category | orgId_1_subject_text_description_text | PROJECTION_DEFAULT → SORT → FETCH → TEXT_MATCH → TEXT_OR → IXSCAN | 4071 | 8142 | 390 | 51 ms | in-memory SORT |
| 2b. Search: messages $text | orgId_1_body_text | LIMIT → PROJECTION_SIMPLE → TEXT_MATCH → FETCH → IXSCAN | 5000 | 5000 | 5000 | 25 ms | ok |
| 2c. Search: list page over matched ids | _id_ | SORT → FETCH → IXSCAN | 1839 | 1000 | 26 | 137 ms | in-memory SORT |
| 3. SLA breach scan (resolution) | sla.resolution.state_1_sla.resolution.warnAt_1 | LIMIT → PROJECTION_SIMPLE → FETCH → IXSCAN | 1749 | 1747 | 13 | 7 ms | ok |
| 3. SLA breach scan (firstResponse) | sla.firstResponse.state_1_sla.firstResponse.warnAt_1 | LIMIT → PROJECTION_SIMPLE → FETCH → IXSCAN | 224 | 222 | 7 | 1 ms | ok |
