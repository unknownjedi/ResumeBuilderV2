# Round 4 - full-app-e
Agent: full-app-e
Files reviewed: app/** (all pages, layouts and routes read or spot-checked; every mutating route), proxy.ts, next.config.ts, components/** (shell, ui, motion, documents), features/** (all api.ts normalizers and every direct-fetch consumer), shared/**, worker/** (index, bootstrap, scheduler, handlers), server/mcp/server.ts, server/queue/task-queue.ts, server/events/task-events.ts, server/security/{host-origin,ssrf,upload-guard}.ts, server/documents/{resume-renderer,preview-cache,rendered-html}.ts, server/db/client.ts, server/services/{jobs,applications,offers,interviews,calendar,personas,skill-gap,exclusions,analytics,notifications,overview,settings,watchlist,backup,maintenance,sources,source-repair,source-csv-import,diagnostics,language,job-language,seniority}.ts, server/connectors/{scrape-recipe,workday,rss-feed,bamboohr,lever}
Coverage: Whole-tree sweep in the prescribed order, with emphasis on (1) client api.ts/type normalizers vs the routes/services they parse, (2) the 598e029 diff (all new files read end-to-end: scrape-recipe, source-repair, source-csv-import, rendered-html, resume-content-budget, role-matching, relevance, resume-templates, resume-pages, Workday, MCP server, worker handlers), and (3) BUG-157..167 re-verification. Skipped in depth: tests/** (only the new tests as diff), components/ui primitives, some large connector internals (phenom, smartrecruiters, workable, breezy bodies read at a skim level), and the very long middle of server/services/{profile,search-profiles,resume,ats/refine}.ts that rounds 1-3 already covered.

## New bugs

### [P3] Job detail never returns match evidence, so the per-requirement evidence panel can never render
- Location: server/services/jobs.ts:2534-2755 (getJobDetail return - no `matchEvidence`/`evidence` field) vs features/job-discovery/types.ts:1414-1419 (`normalizeLatestMatch(rootMatchRaw, root.matchEvidence ?? root.evidence ?? rootMatch?.evidence)`), 1502-1510 (requirement evidence comes only from `r.evidence` or the latest match's evidence) and features/job-discovery/job-detail-view.tsx:1947-1993 (renders `req.evidence`, else "No detailed evidence excerpt stored for this requirement.")
- Confidence: high
- Details: `match_evidence` rows are written by the matcher (server/services/matching.ts:2500-2514) and are the only persisted explanation of why a requirement is supported/partial/ambiguous. `getJobDetail` returns the `match_runs` row (`latestMatch`) and the raw `job_requirements` rows, neither of which carries evidence (`job_requirements` has no evidence column - server/db/schema/jobs.ts:410-457). The client normalizer explicitly looks for `root.matchEvidence`, `root.evidence` or `latestMatch.evidence`; a repo-wide grep for `matchEvidence` finds it only in the client type file. Notably `/api/jobs/:id/match` does return `evidence` (matching.ts:2520-2537), but job-detail-view.tsx:409-436 discards that response and re-fetches the detail payload instead.
- Impact: every requirement accordion shows "No detailed evidence excerpt stored for this requirement." even when the matcher recorded linked facts/explanations, and the evidence chips never appear - a permanently misleading empty state in the match-explanation UI.
- Suggested check: create a search profile, analyze + match a job with supported requirements, GET /api/jobs/:id and assert no evidence exists anywhere in the payload while the UI shows the fallback text; compare with the POST /api/jobs/:id/match response which does contain evidence.

### [P3] Source test result drops the connector's real error and the sample-count/detected-format fields the client renders
- Location: app/api/sources/[id]/test/route.ts:15-21 vs server/services/sources.ts:776-788 (returns `{valid, validation, source}`) and features/job-sources/api.ts:320-378 (reads `message`, `sampleCount|jobCount|fetchedCount`, `detectedFormat|format`, `errorCode` from `root.result ?? root`); UI features/job-sources/sources-manager.tsx:1179-1210.
- Confidence: medium
- Details: the server returns `valid` plus a nested `validation` object (`{valid, errorCode?, errorMessage?, warnings?, ...}` - server/connectors/types.ts:80-87) and the updated `source`. The client normalizer looks for the diagnostics at the top level (or under `result`), never under `validation`. So on a failed test `ok` is false but `message` falls back to the generic "Source validation did not return supported job listings.", `errorCode` is always null, and `sampleCount`/`detectedFormat` are always null even when the connector produced them.
- Impact: the source test dialog/toast hides the actual failure reason (e.g. RESTRICTED_SOURCE, UNSUPPORTED_STRUCTURE, malformed JSON) and the "N listings · format" line can never render; users must guess why a source is failing. (The persisted source row does show lastErrorCode/detail after refresh, so the information exists elsewhere.)
- Suggested check: test a source whose connector returns `{valid:false, errorCode:"UNSUPPORTED_STRUCTURE", errorMessage:"..."}` and observe the client message is the generic fallback with errorCode null.

## Extensions of existing bugs

- BUG-153 also at searchJobs projection for: `descriptionSnippet`, `primarySourceType`, `seniorityMinYears`, `seniorityMaxYears`, `analysisVersion`, `analyzedAt`, `userStateNotes` (server/services/jobs.ts:2200-2287, 2317-2372) - all are read by normalizeJobListItem (features/job-discovery/types.ts:1171-1324) but never selected/returned; `seniority_min_years`/`seniority_max_years` columns exist in the jobs table (server/db/schema/jobs.ts:327-328).
- BUG-159 also at the Overview recommendation evidence bar: features/overview/types.ts:416-418 reads `requirementCounts ?? requirement_counts ?? evidenceCounts`, but getOverviewData never emits any of them (server/services/overview.ts:1437-1509, 1557-1609), so HorizontalEvidenceBar (features/overview/overview-workbench.tsx:157-199, 1397) can never render.

## Disputes

None. Re-checked BUG-157..167 against the code:
- 157: confirmed at server/services/applications.ts:1320-1376 (cover-letter/answer lookups filter jobId only) and 2782-2801 (requested resume version filtered by jobId only).
- 158: confirmed - ingestSourceBatch commits at worker/handlers/index.ts:695-714 before the bookkeeping transaction at 754-832; the catch at 880+ increments failures.
- 159: confirmed - computeNeedsAttention (overview.ts:678-982) has no profileNeedsReviewCount.
- 160: confirmed - resume-generation.ts:906-924 only checks skillItem.factId, never `name`.
- 161: confirmed - maintenance-cleanup.ts:107-118 sorts by filled/newest without considering verification state, then deletes the rest (245-253).
- 162: confirmed - app/api/events/route.ts:73 captures the sqlite handle once; restore/reset close it in-process.
- 163: confirmed - completeTaskFailure retry branch (task-queue.ts:716-744) leaves cancel_requested_at, and the queued claim branch (416-434) has no cancel filter.
- 164: confirmed - nothing reconciles source_runs/discovery_scans after a crash.
- 165: confirmed - pruning in server/events/task-events.ts:208-254 can delete unconsumed events of a live stream (horizon is only checked at connect, route.ts:120-152).
- 166: confirmed - no code deletes match_runs/match_evidence (grep finds no DELETE).
- 167: confirmed - ingestManualJob returns `duplicateCandidatesCreated` (jobs.ts:1948) while the client reads `duplicateCandidates` (features/job-discovery/api.ts:199-204).

## Not bugs / ruled out

- features/job-discovery/api.ts:395-425 `mergeDuplicateCandidate` reads `root.canonicalJobId`, but the route returns `{merged}` (app/api/duplicates/[id]/merge/route.ts:36-39). The value is unused by every caller, so there is no runtime impact - a dead return field, not a defect worth an entry.
- app/api/jobs/[id]/tailor-resume/route.ts:24 accepts `emphasizeFactIds` and never passes it to the service, but no UI code sends it (only the client wrapper declares it), so nothing breaks today.
- server/connectors/workday fetches a detail page for every list posting (no detail cap): bounded by WORKDAY_MAX_PAGES (25) x page limit (20) = 500 requests at concurrency 5, so it is heavy but bounded; not reported as an unbounded-work bug.
- MCP `generate_cover_letter` advertises length "detailed" (server/mcp/server.ts:1587); generateAndSaveCoverLetter accepts it (applications.ts:1485, 132), so no validation mismatch.
- server/documents/rendered-html.ts:114-128 literal-IP/localhost checks are intentionally shallow because DNS validation is the caller's job; the real gap (worker passes no lookup) is BUG-051.
- Workday redirect handling re-checks the final host against the myworkdayjobs allowlist (workday/index.ts:635-638) - correct.
- features/settings parseSettingsPayload matches the AppSettings shape field-for-field (ai.actionAnalysisCap/dailyAnalysisCap, ats.threshold, discovery.*, mcp.*, followup.*) - no mismatch found.
- Backup list/validate/restore/reset JSON shapes all match what backup-restore-panel.tsx parses (including manifest summaries and safety-backup filenames).

## Summary

- New: P0 0 - P1 0 - P2 0 - P3 2
- Extensions: 2 (BUG-153, BUG-159)
- Disputes: 0 (all of BUG-157..167 re-verified as valid)
- Confidence that no further bugs remain in this area: medium-low. The whole tree has now been swept four times and this round produced only contract-level P3s, but three very large services (profile, search-profiles, matching/refine internals) were only skimmed here and rely on earlier rounds' coverage.
