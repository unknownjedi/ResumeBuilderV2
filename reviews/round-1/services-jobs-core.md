# Round 1 - services jobs core (jobs, discovery, sources, watchlist)

Agent: services-jobs-core
Files reviewed: server/services/jobs.ts, server/services/discovery.ts, server/services/sources.ts, server/services/watchlist.ts
Coverage: all four assigned files read end-to-end (including the truncated tails), plus supporting code needed to verify claims: server/db/schema/jobs.ts, server/db/schema/applications.ts, server/db/schema/ops.ts, server/db/client.ts (FTS triggers/indexes), server/queue/task-queue.ts, worker/handlers/index.ts (ingest call sites), app/api/jobs/route.ts, app/api/jobs/import/route.ts, app/api/watchlist/*, app/api/duplicates/auto-resolve/route.ts, features/job-discovery/discover-workbench.tsx, features/job-discovery/watchlist-panel.tsx, personal-job-copilot-spec-v1.4.md §7.7-7.8, and tests/unit/slice3-discovery.test.ts. Read-only review: no builds or tests were run, so all findings are static-analysis claims with a suggested verification scenario.

## New bugs

### [P1] Bulk duplicate auto-resolve merges pairs the spec allows only after human review
- Location: server/services/jobs.ts:3414-3532 (autoResolveDuplicateCandidates), app/api/duplicates/auto-resolve/route.ts:12-18, features/job-discovery/duplicate-review-dialog.tsx:226-256/436-439
- Confidence: high
- Details: `job_duplicate_candidates` only ever receives non-exact pairs: exact company + normalized title + compatible location (jobs.ts:975-1004, matchMethod `exact_company_title_location`) and fuzzy title/description (jobs.ts:1006-1037, matchMethod `fuzzy_title_description`). Exact source ID and exact job-specific URL are already auto-merged earlier in `ingestSourceBatch` (jobs.ts:1256-1551), so every row in the candidate table is exactly the class the spec says must be reviewed. `autoResolveDuplicateCandidates` selects every `proposed` row and calls `mergeDuplicateCandidate` unconditionally. Spec v1.4 §7.8 (personal-job-copilot-spec-v1.4.md:668-675): "Only an exact source identifier within the same source, or an exact canonicalized application URL, may be merged automatically", "Company + title + location matching is not sufficient to auto-merge", "Fuzzy matches must not be auto-merged in MVP". The merge re-parents applications, resume drafts/versions, cover letters, application answers, match runs and requirements (jobs.ts:3135-3185) and deletes duplicate requirements/compensation/state rows.
- Impact: one click silently merges distinct requisitions that merely share company/title/location or similar descriptions. Applications and generated documents for one posting are attached to another, duplicate requirements/overrides are deleted, and there is no unmerge in the UI. The UI label "Auto-resolve all (keep latest created)" makes this look safe.
- Suggested check: create two distinct requisitions at the same company with identical titles/locations but different teams (or two different jobs with high description similarity), let a candidate be proposed, POST /api/duplicates/auto-resolve, and assert that only exact URL/source-ID pairs are auto-merged; non-exact pairs must stay proposed.

### [P1] Closure closes a job after a single missing complete snapshot (spec requires two)
- Location: server/services/jobs.ts:1680-1727 (closure loop 1699-1726), 1145 (`possiblyClosedCount` hardcoded to 0), 1729-1739 (return); test expectation changed at tests/unit/slice3-discovery.test.ts:246-259
- Confidence: high
- Details: The working tree replaced the two-stage closure logic (first miss -> `possibly_closed` with `missing_run_count=1`; second miss after the refresh interval -> `closed`) with an unconditional `record_status = 'closed'` on the first miss. Spec v1.4 §7.7 (personal-job-copilot-spec-v1.4.md:648-654): a job missing from one successful complete snapshot becomes `possibly_closed`, and may become `closed` only after absence from two consecutive complete snapshots separated by the source's refresh interval. The schema still has the `possibly_closed` record/job status (server/db/schema/jobs.ts:64-69, 393-397), `recomputeCanonicalJobStatusSync` still handles it (jobs.ts:1104-1125), and `IngestBatchResult.possiblyClosedCount` is still part of the contract, but nothing can ever set it now. The unit test was edited to assert immediate closure, so the regression is encoded as expected behaviour.
- Impact: one transient empty/truncated-but-marked-complete snapshot (connector pagination bug, ATS returning 200 with an empty JSON list, a page that silently yields no items) closes every unseen job for that source. Because `searchJobs` now hides `closed` jobs by default (jobs.ts:2103-2107), the whole board disappears from Discover after one bad scan; statuses and `closedCount` are wrong until a later scan reopens them, and application-linked jobs are marked closed too. The scrape-recipe truncation issue found in the worker/connectors area is exactly such a trigger.
- Suggested check: ingest a complete snapshot with one job, then a complete empty snapshot; assert the job is `possibly_closed` (not `closed`), and only after a second empty snapshot at least one refresh interval later is it `closed`.

### [P2] searchJobs total and page size are wrong when exclusion rules hide rows
- Location: server/services/jobs.ts:2289-2305 (JS exclusion filter after SQL LIMIT/OFFSET), 2375-2381 (`total = countRow.total - excludedHiddenCount`)
- Confidence: high
- Details: SQL applies LIMIT/OFFSET first and the exclusion matcher then drops rows from that page only. `countRow.total` counts every matching row, including excluded ones on all pages, but `excludedHiddenCount` is only the hidden count of the current page. Offset is in pre-filter space, so pages can also return fewer than `limit` items.
- Impact: with hidden jobs spread across pages the reported total changes from page to page and never matches the real visible count (e.g. 100 matches, 10 hidden overall, 2 hidden on page 1 -> total 98; 5 hidden on page 2 -> total 95). The Discover pagination (features/job-discovery/discover-workbench.tsx:254, 295) jumps/inconsists, and users see short pages.
- Suggested check: seed 100 jobs, exclude 10 with a Never Show rule, call `searchJobs({searchProfileId, limit:50, offset:0})` then offset 50; assert total is 90 both times and item counts are 50/40.

### [P2] ensureManualSourceSync adopts any "manual" source, including discovery feed sources
- Location: server/services/jobs.ts:1745-1797 (SELECT ... WHERE source_type='manual' ORDER BY created_at ASC LIMIT 1 at 1749-1756), server/services/discovery.ts:442-497 (ensureDiscoveryFeedSource inserts `sourceType: "manual"` at 468)
- Confidence: high
- Details: Discovery feed provenance sources are created with `sourceType: "manual"` and `sourceIdentifier: discovery-feed-<provider>`. `ensureManualSourceSync` selects the oldest source of type `manual`; if a discovery scan ran before the first manual import, the feed source is selected and the `manual-imports` row is never created. All manual imports then get their source records and `primary_source_id` on a disabled 43,200-minute feed source. A user-created manual source is picked the same way.
- Impact: wrong provenance for every manual import (shown as "Discovery Feed (Remotive)" instead of Manual Imports), one source row shared by unrelated imports, and deleting/archiving that feed source affects manual imports. The dedicated Manual Imports source never exists.
- Suggested check: run a discovery scan (or insert a discovery feed source), then ingest a manual job; assert its source id is `manual-imports` and that a Manual Imports row exists.

### [P2] Reactivating an archived source keeps its old approval/rejection state
- Location: server/services/sources.ts:490-522 (update in the archived-existing branch of createSource)
- Confidence: high
- Details: The reactivation branch preserves `approvalStatus`, `origin`, `discoveredViaScanId`, `consecutiveFailures`, `lastError*`, `lastAttemptAt`/`lastSuccessAt`, and wipes `companyId` when the input does not provide one. A source archived after being rejected (or left pending) is reactivated with `enabled: true` and `healthState: "untested"` but `approval_status` still `rejected`/`pending`.
- Impact: the source looks enabled in the UI but `enqueueAllSourceRuns` only selects `enabled=true AND approval_status='approved'` (sources.ts:1050-1055), so it is silently never scanned on schedule; manual scans still work, which makes the failure confusing. Old failure counters and error text also reappear.
- Suggested check: create a source, set approval to rejected, archive it (deleteSource), re-create it with the same type/identifier; assert approvalStatus is approved (or at least reset) and the scheduler enqueues it.

### [P2] Watchlist autoScan=false still creates an enabled, approved, daily source
- Location: server/services/watchlist.ts:315-329 (watchlistSettings always sets `promotionMode: "auto_enable"` and `defaultIntervalMinutes >= 1440`), 388-427 (enable/approval block only runs when `existing.autoScan` is true)
- Confidence: high
- Details: `upsertDiscoveredCompanySource` uses the passed settings; with `promotionMode: auto_enable` it inserts `enabled: true`, `approvalStatus: "approved"`, `healthState: "untested"` (sources.ts:2093-2129). The `if (existing.autoScan)` block only re-applies values that are already set. So autoScan=false has no effect for a newly resolved company, and toggling autoScan off later and re-resolving also leaves the existing source enabled.
- Impact: users who disable auto-scan still get the company board scanned on a daily interval; the toggle is effectively ignored (the only difference is an `updatedAt` write), wasting network/worker time and creating jobs the user did not ask for.
- Suggested check: create a watchlist entry with `autoScan: false`, resolve it, and assert the attached source is disabled or not approved; then set autoScan true, resolve, and assert enabled.

### [P2] Manual imports never get a match run, so the default "eligible" filter hides them
- Location: server/services/jobs.ts:2159-2162 (`mr.hard_filter_status = ?`), 1804-1958 (ingestManualJob never calls recomputeMatchesForJob or enqueues job.match), features/job-discovery/discover-workbench.tsx:153-154 (default filter "eligible")
- Confidence: medium
- Details: `matchStatus=eligible` compiles to `mr.hard_filter_status = 'eligible'`. The LEFT JOIN yields NULL for jobs with no `match_runs` row, and `NULL = 'eligible'` is false. Manual imports (and jobs ingested through `handleJobNormalize`) do not compute matches; only source.fetch, discovery, analyze and the explicit match route do. The UI treats a missing run as eligible elsewhere (hardFilterPassed defaults to true when null, and the list item's `match` is null), so the filter is inconsistent with the rest of the contract.
- Impact: "Import job" appears to do nothing in Discover: the job is hidden by the default filter immediately after import and only reachable through the detail redirect or by switching to All matches. Users may re-import, creating duplicates.
- Suggested check: import a job via POST /api/jobs/import, then GET /api/jobs?matchStatus=eligible&searchProfileId=...; assert it is returned (either compute a baseline match on import or treat NULL as pending/eligible in the filter).

### [P2] Duplicate detection is O(n^2) per ingest, inside the write transaction
- Location: server/services/jobs.ts:1140-1177 (preloads every active job with full description on each batch), 952-1041 (detectDuplicateCandidatesForJobSync tokenizes each existing job per pair at 1006-1011), 1396-1409 and 1663-1668 (called per changed/new job), 1046-1090 (runJobDeduplicationPass full pass is O(n^2))
- Confidence: medium
- Details: For each new/updated job every same-company active job is compared; `tokenizeForSimilarity(existingJob.description_text)` is recomputed for each pair (line 1010), and title tokens at line 1006 for every same-company job. There is no memoization, index or cap. Discovery calls `ingestSourceBatch` once per source group, each re-loading all active jobs. With 5k jobs and 100 new postings this is hundreds of thousands of full-description tokenizations while holding BEGIN IMMEDIATE.
- Impact: large libraries or big boards make ingestion take minutes and block all web/worker writes; memory spikes from holding every description twice (DB snapshot plus JS array).
- Suggested check: seed 5k jobs for one company, ingest 100 new ones, and measure duration/lock time; it should stay bounded (e.g. tokenize each existing job once per pass and cache, or cap candidate comparisons).

### [P2] canonicalizeJobSpecificUrl accepts listing/search pages as job-specific, so distinct jobs share an externalId and overwrite each other
- Location: server/services/jobs.ts:428-530 (heuristic; only exact GENERIC_PORTAL_PATHS and a few two-segment suffixes are rejected), used for manual externalId at 1880-1886 and URL auto-merge at 1455-1462
- Confidence: medium
- Details: e.g. `https://www.linkedin.com/jobs/search/?keywords=engineer`: path `/jobs/search` is not in GENERIC_PORTAL_PATHS, `keywords` is not in JOB_SPECIFIC_QUERY_PARAMS, and `segments[1]` is "search", so the URL is returned as job-specific. Category/listing pages such as `/careers/engineering` pass too. In `ingestManualJob` the URL hash becomes the source externalId; a second import from the same listing URL with a different pasted JD finds the existing source record (branch 1) and overwrites the first job's title/company/description/hash (jobs.ts:1326-1395). For aggregator source_url values, branch 2 can attach a new posting to whichever job previously claimed the listing URL.
- Impact: silent job data corruption / lost postings when users import from search or category pages (pasting JD text from LinkedIn/Naukri is an explicitly supported workflow).
- Suggested check: import two different pasted JDs with the same non-job reference URL; assert two jobs exist (or the URL is rejected as non-specific), not one overwritten job.

### [P3] enqueueDiscoveryScan performs three writes without a transaction
- Location: server/services/discovery.ts:1265-1310 (insert scan, enqueueTask, update scan.taskId); dedupe branch at 1243-1263
- Confidence: medium
- Details: There is no outer transaction. If `enqueueTask` throws (DB busy/full) after the scan row is inserted, a `queued` scan row with no task stays forever. In the dedupe branch, if an active task exists but its scan row cannot be read, the function falls through, creates a new scan, and `enqueueTask` returns the existing task; the new scan is then permanently queued and the requested parameters are ignored.
- Impact: stale queued scans in the UI; a requested scan (profile/region/queries) never runs while the API reports success/deduplicated.
- Suggested check: stub enqueueTask to throw once and assert no orphan scan row; simulate an active task whose resource scan is missing and assert no new scan is created.

### [P3] Watchlist edits do not invalidate the previous resolution
- Location: server/services/watchlist.ts:235-273 (update only companyName/normalized/website/autoScan/notes), 388-437 (resolution uses the row read at entry)
- Confidence: high
- Details: Renaming the company or changing the website keeps `sourceId`, `status: "resolved"`, `lastResolvedAt`, and the old source stays enabled/scanning. The entry then claims a resolved board for a different company until the user manually clicks Run now; with autoScan on, the old company's board keeps producing jobs under the new watchlist name.
- Impact: misleading UI and jobs attributed to the wrong watchlist entry; the old source keeps scanning.
- Suggested check: resolve Acme, update companyName to Beta, and assert status returns to pending / sourceId cleared (or the old source is disabled).

### [P3] date_conflict_json grows without bound
- Location: server/services/jobs.ts:700-739 (`values` appended per distinct sourceId+postedAt), stored at 1352-1353 and 3297-3298, parsed at 2307-2315 and 2714-2721
- Confidence: medium
- Details: Every source that reports a materially different posted date appends an entry; there is no cap, no cleanup, and no per-source replacement (only exact sourceId+postedAt dedupe). A source that corrects a date by more than a day, or several sources reporting different dates, keep growing the array. The JSON is parsed for every job in search results and detail.
- Impact: slow growth of job rows and list payloads; eventually large JSON parsing per request and bloated backups.
- Suggested check: ingest the same source with 100 materially different posted dates; assert the values array is capped (or replaced) rather than 100 entries.

### [P3] An archived source blocks watchlist resolution permanently
- Location: server/services/sources.ts:2043-2051 (archived match returns already_exists with source null), server/services/watchlist.ts:396-410 (marks failed); listSources hides archived rows at sources.ts:380-385
- Confidence: medium
- Details: If the company's source was archived (`deleteSource` on a source with history), `upsertDiscoveredCompanySource` returns `{reason:"already_exists", source:null}` for every future resolution. The watchlist entry becomes `failed` with "could not be attached (already_exists)" and there is no unarchive path from the watchlist UI; archived sources are hidden by default.
- Impact: re-adding a previously removed company to the watchlist can never resolve again without knowing about `includeArchived=true` and manually reactivating the source.
- Suggested check: archive a company source, re-add the watchlist entry, resolve; assert either the archived source is reactivated or the error explains how to recover.

### [P3] updateSource can clear required baseUrl/sourceIdentifier of a fetchable source
- Location: server/services/sources.ts:585-671 (nextBaseUrl/nextIdentifier computed without the createSource required-field checks at 440-466)
- Confidence: high
- Details: `UpdateSourceSchema` allows baseUrl and sourceIdentifier to be null. A generic_career_page/scrape_recipe/rss/json source can lose baseUrl, or a greenhouse/lever/ashby source can lose both, while remaining enabled/approved and fetchable. `enqueueSourceRun` only checks the source type, not the configuration.
- Impact: the source keeps getting scheduled and fails on every scan (incrementing failures until auto-disabled) instead of being rejected at update time.
- Suggested check: PATCH a generic_career_page source with baseUrl null; assert 400 (or that it is disabled), not a stored enabled source that fails on scan.

### [P3] postedSince/firstSeenSince compare ISO strings lexicographically without normalizing
- Location: server/services/jobs.ts:2119-2129 (`j.employer_posted_at >= ?`, `j.first_seen_at >= ?`), app/api/jobs/route.ts:88-115 (only Date.parse is checked)
- Confidence: medium
- Details: Stored timestamps are UTC `toISOString()` values, but the filter value is passed through unchanged. A valid timestamp with an offset (`2026-01-01T00:00:00+05:30`) or a date-only value is compared as text, not time. `...T00:00:00+05:30` sorts after `2025-12-31T20:00:00.000Z` even though it is earlier in time, so jobs posted in between are wrongly excluded.
- Impact: date filters silently include/exclude the wrong jobs when a caller (MCP/API) sends a non-Z timestamp.
- Suggested check: ingest a job with employer_posted_at 2025-12-31T20:00Z, call `searchJobs({postedSince:"2026-01-01T00:00:00+05:30"})`; assert it is returned (normalize both sides via Date).

## Extensions of existing bugs (not new)
- None: reviews/BUG_LIST.md currently has no entries.

## Not bugs / ruled out
- SQL injection in searchJobs/ingestSourceBatch/mergeDuplicateCandidate: all dynamic values are bound parameters; ORDER BY comes from a fixed switch; IN placeholders are generated from array length.
- FTS5 query injection: `buildSafeFtsQuery` strips quotes/brackets/operators and wraps tokens in quoted prefixes; the MATCH value is bound.
- SSRF in resolveCompanyCareerPortal: every fetch goes through `safeFetchPublicUrl`, which validates each redirect hop, and restricted/aggregator domains are skipped; URL syntax validation is not the only gate.
- Unique-constraint handling in mergeDuplicateCandidate: applications (checked and aborted on conflict), user_job_states (merged by precedence), job_compensation_overrides (kept/deleted), job_duplicate_candidates (re-pointed/deduped) and job_requirements (stable_signature dedupe) are covered; match_runs has no unique index.
- FTS external-content join: `job_fts` is declared with `content='jobs', content_rowid='rowid'` (server/db/client.ts:963-989), so `JOIN job_fts ON job_fts.rowid = j.rowid` and the delete command used after a merge are consistent.
- `serializeSourceRow.lastErrorMessage`: job_sources has no `last_error_message` column, so aliasing it to `lastErrorDetail` is not a bug.
- SOURCE_REFRESH_RULES covers every SOURCE_TYPES member (16/16), so `rule.minMinutes` cannot be undefined.
- `createWatchlistEntry` returning the existing row for a duplicate normalized company is intentional idempotency and is asserted by tests/unit/career-ops-discovery.test.ts:474-475.
- `listWatchlist`'s per-row getSourceById is an N+1, but N is bounded by the user's watchlist and each lookup is indexed; not a real defect.
- `ingestSourceBatch` itself is wrapped in `sqlite.transaction(...).immediate()`, so its multi-step writes are atomic; the missing-transaction finding is only for the discovery enqueue path.
- `mergeDateConflict` keeping the existing posted date as canonical on conflict is a documented policy choice, not a bug by itself.

## Summary
- Counts by severity: P1 = 2, P2 = 7, P3 = 6 (15 new findings).
- Confidence that this area has no further undiscovered bugs: medium-low (~55%). All four files were read end-to-end and the main state machines (ingest/merge/closure, source approval, watchlist resolve, discovery scan) were traced against the schema and call sites, but several findings are heuristic/edge-case claims that need runtime tests to confirm severity, and the discovery/sources network paths have many branches that static reading cannot fully exercise.
