# Bug List (canonical)

Master list of confirmed findings from the strict code-review cycles.

Rules for review agents:
- Read this file first. Do NOT re-report a bug that is already listed here (same root cause counts as duplicate, even if worded differently or found in another call site).
- Review only: never edit source code. The only file you may write is your own findings file, assigned in your brief.
- One entry per distinct root cause. If the same bug appears in N places, list all locations inside one entry.
- Only report real defects: wrong behavior, security holes, data loss/corruption, race conditions, leaks, contract mismatches, missing validation that matters, broken error handling, incorrect edge cases. No style nits, no "consider adding a comment".
- Every entry needs: severity, exact location(s) `path:line`, what is wrong, why it is wrong (evidence from code), and what can go wrong at runtime.

Severity scale:
- P0: security hole, data loss/corruption, crash of a core flow, silently wrong financial/legal output.
- P1: major feature broken or wrong under realistic input; serious inconsistency.
- P2: medium: wrong under edge cases, leak, misleading UI, missing validation with limited blast radius.
- P3: low: minor incorrectness, robustness gap, test/CI issue.

Status values: `open` (confirmed by main agent), `disputed` (agent claims it, main agent disagrees), `duplicate`, `fixed` (only after a fix cycle; not used during review-only rounds).

Counts: 177 of 177 entries fixed (174 review findings + 3 regressions found during verification). All reopened items and regressions were closed in the 2026-12-08 follow-up cycle.

## Fix cycle - 2026-12-08

All 174 findings were fixed across 3 orchestrated waves (11 implementation agents on disjoint file sets plus an integration pass). Verification at the end of the cycle:

- `npm run typecheck` (app + worker): PASS
- `npm run lint`: PASS (0 errors, 0 warnings)
- `npm test`: 70 files / 473 tests PASS
- Full regression tests were added per bug (`tests/unit/fix-*.test.ts`) and existing suites were updated where behavior intentionally changed.

Integration notes:

- BUG-020 was completed in the integration pass (watchlist `autoScan` is now passed into source upsert and toggling it off pauses the linked discovery source).
- BUG-063 now also accepts `?lastEventId=` on the server events route, so a new SSE leader replays the takeover gap.
- BUG-083: the claim PATCH route/service now accept an explicit `verificationStatus`, not only `userEditedState`.
- BUG-143: a central fact-reference cleanup runs on every fact delete/merge (claims, drafts, cover letters, answers, persona items, bullet variants, match evidence); immutable versions are no longer re-validated against the mutable catalog on export.
- BUG-144: applying a reviewed AI update now runs the page-budget fit before persisting.
- BUG-155: `job_requirements` stores the selected `evidence_link_ids_json` (additive migration) and the PATCH response returns them.
- BUG-171: unsupported `emphasizeFactIds` now returns an explicit `400 EMPHASIZE_FACTS_UNSUPPORTED` instead of silently ignoring the request; the client type no longer advertises it.
- BUG-152: the delete dialog copy and disabled state now match the server's actual refusal for versioned drafts.
- BUG-103: the misleading worker health came from heartbeat age during long tasks; an independent heartbeat timer now keeps it fresh while a handler runs.

## Follow-up cycle - 2026-12-08 (reopened items + regressions)

Six findings whose primary location had been fixed still reproduced at a secondary
call site, and the first fix commit introduced three regressions. All nine are now
fixed and covered by `tests/unit/fix-reopened.test.ts` and
`tests/unit/fix-reopened-races.test.ts`.

- BUG-037: the resumes list matched every `resource.updated` event; it now uses
  `isResumeListRefreshEvent` (resume resource, `resume.*` task, or `document.export`).
- BUG-041: `server/security/bounded-process.ts` provides bounded execution with
  SIGTERM -> SIGKILL -> forced settlement; the hiring-agent run route and the
  hiring-agent probe route both use it instead of `execFile({ timeout })`.
- BUG-084: `loadDraft` captures edit/save epochs and discards a response that a
  local edit or newer save overtook (`isReloadPayloadStale`); it still refreshes
  server-rendered preview HTML without touching the unsaved buffer.
- BUG-097: `OpenAiCompatibleProvider` no longer forwards its default `fetch` to
  `safeFetchPublicUrl`, so the production path uses the address-pinned transport.
- BUG-125: cover-letter creation and answer-bank saves re-check inside a
  `BEGIN IMMEDIATE` transaction; a concurrently inserted letter is updated (or
  its user edit preserved) instead of duplicated.
- BUG-150: the `pjc://jobs/{id}` MCP resource resolves the effective search
  profile before hydrating the job detail.
- BUG-175: `scripts/mcp-server.mjs` imports `node:path`; `npm run mcp` completes
  an initialize + tools/list handshake (22 tools).
- BUG-176: balanced-JSON collection is a single stack pass; a 120 KB truncated
  transcript that previously took ~2.2 s now completes in milliseconds.
- BUG-177: read/dismiss state is persisted to `notification_receipts` (before
  retention prunes the row) and re-applied when refresh recreates a still
  applicable alert; receipts are dropped when the condition is retracted.


---

## Index

| ID | Sev | Area | Location | Summary | Status |
|----|-----|------|----------|---------|--------|
| BUG-001 | P1 | scripts/e2e | scripts/run-playwright-tests.mjs:27-47 | E2E runs on the real app data dir and resets it | fixed |
| BUG-002 | P1 | connectors/scrape-recipe | server/connectors/scrape-recipe/index.ts:1759 | Always claims a complete snapshot; truncation mass-closes jobs | fixed |
| BUG-003 | P2 | worker | worker/index.ts:544-550 | Unhandled rejection from completion bookkeeping can kill the worker | fixed |
| BUG-004 | P2 | worker | worker/index.ts:612-655 | Shutdown requeues a running task and closes SQLite under it | fixed |
| BUG-005 | P2 | worker/scheduler | worker/scheduler.ts:21-33 | RSS/JSON feed sources are never refreshed by the scheduler | fixed |
| BUG-006 | P2 | scripts/restore | scripts/restore-local.mjs:68-91 | CLI restore skips manifest/file/DB-checksum validation | fixed |
| BUG-007 | P2 | scripts/restore | scripts/restore-local.mjs:93-107 | CLI restore deletes live data before copying; no rollback | fixed |
| BUG-008 | P2 | worker/mcp | worker/mcp-http-supervisor.ts:181-199 | DB can reopen during maintenance; worker keeps pre-restore inode | fixed |
| BUG-009 | P3 | tests | worker/, tests/unit | No tests for worker loop, MCP supervisor, source.fetch handler | fixed |
| BUG-010 | P3 | tests | tests/unit/v2-ats-refinement-packet.test.ts:282 | Tautological assertion (can never fail) | fixed |
| BUG-011 | P3 | tests | tests/unit/slice5-resume-applications.test.ts:449-469 | PDF test silently skipped; leaks PLAYWRIGHT_BROWSERS_PATH | fixed |
| BUG-012 | P3 | scripts/mcp | scripts/mcp-server.mjs:39-44 | HTTP shutdown can hang on keep-alive clients | fixed |
| BUG-013 | P3 | scripts/run-local | scripts/run-local.mjs:12,127-136 | SIGKILL after 1.5s vs worker's 5s drain budget | fixed |
| BUG-014 | P3 | scripts | scripts/setup-pdf-browser.mjs:44, scripts/run-playwright-tests.mjs:41 | Windows .cmd spawn without shell:true | fixed |
| BUG-015 | P1 | services/jobs | server/services/jobs.ts:3414-3532 | Auto-resolve merges non-exact duplicate pairs (spec forbids) | fixed |
| BUG-016 | P1 | services/jobs | server/services/jobs.ts:1680-1727 | Closure after one missing complete snapshot (spec requires two) | fixed |
| BUG-017 | P2 | services/jobs | server/services/jobs.ts:2289-2305, 2375-2381 | total/page size wrong when exclusions hide rows | fixed |
| BUG-018 | P2 | services/jobs | server/services/jobs.ts:1745-1797 | ensureManualSourceSync can adopt discovery feed source | fixed |
| BUG-019 | P2 | services/sources | server/services/sources.ts:490-522 | Reactivated archived source keeps rejected/pending approval | fixed |
| BUG-020 | P2 | services/watchlist | server/services/watchlist.ts:315-329, 388-427 | autoScan=false still creates enabled daily source | fixed |
| BUG-021 | P2 | services/jobs | server/services/jobs.ts:2159-2162 | Manual imports get no match run; default eligible filter hides them | fixed |
| BUG-022 | P2 | services/jobs | server/services/jobs.ts:952-1041, 1140-1177 | O(n^2) duplicate detection inside write transaction | fixed |
| BUG-023 | P2 | services/jobs | server/services/jobs.ts:428-530, 1455-1462, 1880-1886 | Listing/search URLs treated as job-specific; jobs overwrite each other | fixed |
| BUG-024 | P3 | services/discovery | server/services/discovery.ts:1265-1310 | enqueueDiscoveryScan writes without a transaction | fixed |
| BUG-025 | P3 | services/watchlist | server/services/watchlist.ts:235-273, 388-437 | Editing watchlist entry does not invalidate prior resolution | fixed |
| BUG-026 | P3 | services/jobs | server/services/jobs.ts:700-739 | date_conflict_json grows without bound | fixed |
| BUG-027 | P3 | services/sources | server/services/sources.ts:2043-2051 | Archived source blocks watchlist resolution permanently | fixed |
| BUG-028 | P3 | services/sources | server/services/sources.ts:585-671 | updateSource can clear required baseUrl/sourceIdentifier | fixed |
| BUG-029 | P3 | services/jobs | server/services/jobs.ts:2119-2129 | postedSince/firstSeenSince compare ISO strings lexicographically | fixed |
| BUG-030 | P2 | features/overview | features/overview/overview-workbench.tsx:557-572, 727 | Debounced SSE refresh fires stale profile closure | fixed |
| BUG-031 | P2 | features/job-discovery | features/job-discovery/manual-import-dialog.tsx:120-170 | Link-preview race overwrites newer input; survives close | fixed |
| BUG-032 | P2 | features/applications | features/applications/applications-workbench.tsx:1138-1150 | Child panels keep state across application switches | fixed |
| BUG-033 | P2 | features/job-discovery | features/job-discovery/manual-import-dialog.tsx:137-152 | Preview-then-import loses posted date, salary, apply URL | fixed |
| BUG-034 | P3 | features/job-discovery | features/job-discovery/discover-workbench.tsx:916 | "Posting date unknown" filter is a no-op | fixed |
| BUG-035 | P3 | features/applications | features/applications/applications-workbench.tsx:226-238 | Inspector ignores pipeline status filter | fixed |
| BUG-036 | P3 | features | features/job-discovery/discover-workbench.tsx:456-489 | Optimistic rollback restores whole-list snapshot | fixed |
| BUG-037 | P3 | features/applications | features/applications/applications-workbench.tsx:190-204 | SSE handler refetches list on every resource.updated | fixed |
| BUG-038 | P3 | features/job-sources | features/job-sources/sources-manager.tsx:794-802 | Pagination index clamped only at render time | fixed |
| BUG-039 | P3 | features/job-discovery | features/job-discovery/discover-workbench.tsx:235-277 | In-flight fetch under old filters overwrites list | fixed |
| BUG-040 | P1 | server/ai | server/ai/providers/json-extract.ts:305-313 | Permissive tailoring schema accepts envelopes as empty success | fixed |
| BUG-041 | P2 | server/ai | server/ai/providers/cli-provider.ts:551-560 | CLI timeout never escalates to SIGKILL | fixed |
| BUG-042 | P2 | server/ai | server/ai/workflows/generate-materials.ts:1668-1774 | Cover-letter factuality rejects numeric job title/company tokens | fixed |
| BUG-043 | P2 | server/ai | server/ai/providers/json-extract.ts:23-86 | JSON extraction tries only the first bracket candidate | fixed |
| BUG-044 | P2 | server/ai | server/ai/providers/cli-provider.ts:200-262 | Agentic CLIs run untrusted content without tool/sandbox restriction | fixed |
| BUG-045 | P3 | server/ai | server/ai/workflows/parse-resume.ts:127-129 | Skill-key normalization differs from profile service; duplicate skills | fixed |
| BUG-046 | P3 | server/ai | server/ai/schemas/job-analysis.ts:53; resume-import.ts:109-115 | Unbounded AI collections persisted inside one transaction | fixed |
| BUG-047 | P3 | server/ai | server/ai/providers/openai-compatible.ts:187-194 | Abort during body read misreported as INVALID_OUTPUT | fixed |
| BUG-048 | P3 | server/ai | server/ai/workflows/generate-materials.ts:2440-2537 | ai_required answers silently fall back when model returns none | fixed |
| BUG-049 | P3 | server/ai | server/ai/providers/openai-compatible.ts:108-155 | SSRF validation bypassed by redirects in OpenAI-compatible provider | fixed |
| BUG-050 | P3 | server/ai | server/ai/providers/cli-provider.ts:525-531 | Windows .cmd CLI shims detected but cannot spawn | fixed |
| BUG-051 | P1 | connectors | server/connectors/scrape-recipe/index.ts:1625-1635 | rendered_dom scraping bypasses SSRF DNS validation | fixed |
| BUG-052 | P2 | connectors | server/connectors/scrape-recipe/index.ts:693-714 | RSC extraction can scan unbounded multi-MB windows (CPU hang) | fixed |
| BUG-053 | P2 | connectors | server/connectors/rss-feed/index.ts:428-434 | Windowed feeds claim complete snapshots; rolled-off jobs closed | fixed |
| BUG-054 | P3 | connectors | server/connectors/smartrecruiters/index.ts:227-233, 627-648 | Invalid totalFound falls back to page length; one page marked complete | fixed |
| BUG-055 | P3 | connectors | server/connectors/workable/index.ts:307-310 (and 4 others) | Deferred detail enrichment never happens; same slice re-fetched | fixed |
| BUG-056 | P3 | connectors | server/connectors/scrape-recipe/index.ts:905-919 | parseRecipeDate epoch-seconds branch can never succeed | fixed |
| BUG-057 | P3 | connectors | server/connectors/generic-careers/index.ts:95-123 | JSON-LD JobPosting in ItemList/non-@graph containers not collected | fixed |
| BUG-058 | P2 | components/shell | components/shell/notification-bell.tsx:136-138 | Application notifications link to nonexistent /applications/<id> (404) | fixed |
| BUG-059 | P2 | components/shell | components/shell/sse-provider.tsx:457-465 | SSE leader survives bfcache restore with closed EventSource | fixed |
| BUG-060 | P3 | components/shell | components/shell/notification-bell.tsx:128 | /settings?tab=sources deep links never open the sources tab | fixed |
| BUG-061 | P3 | components/shell | components/shell/nav-items.ts:68-76 | Job detail pages highlight "Overview" in nav and title | fixed |
| BUG-062 | P3 | app pages | app/(workspace)/jobs/[id]/page.tsx:9 | Dynamic route params decoded twice | fixed |
| BUG-063 | P3 | components/shell | components/shell/sse-provider.tsx:217-330 | SSE leader failover drops events from the takeover gap | fixed |
| BUG-064 | P3 | components/shell | components/shell/notification-bell.tsx:182-254 | Notification polling can overwrite fresher state after read/dismiss | fixed |
| BUG-065 | P3 | app/api | app/api/settings/embeddings/download/route.ts:65,108,149 | Racy "download in progress" guard allows concurrent downloads | fixed |
| BUG-066 | P3 | app/api | app/api/restore/route.ts, sources/import-csv/route.ts, profile/import/route.ts | Unbounded request bodies buffered before size checks | fixed |
| BUG-067 | P3 | app/api | app/api/notifications/route.ts:23-25 | State-changing GET ?refresh=1 without origin check | fixed |
| BUG-068 | P3 | app/api | app/api/jobs/_helpers.ts (handleJobError); app/api/sources/import-csv/route.ts:73-85 | Error mapping echoes internals; CSV failures all labeled 400 | fixed |
| BUG-069 | P1 | services/applications | server/services/applications.ts:1320-1376 | Explicit material exclusions ignored in frozen snapshot | fixed |
| BUG-070 | P1 | services/applications | server/services/applications.ts:1282-1449 | Re-transition to applied overwrites immutable snapshot | fixed |
| BUG-071 | P2 | services/applications | server/services/applications.ts:225-243 | Answer-row dedupe keeps stale map entries; drops answers | fixed |
| BUG-072 | P2 | services/applications | server/services/applications.ts:187-193; answer-bank.ts:91-98 | Non-Latin question text normalizes to empty key | fixed |
| BUG-073 | P2 | services/applications | server/services/applications.ts:790-800, 1286-1296, 2803-2815 | "Latest resume version" ordered by per-draft versionNumber | fixed |
| BUG-074 | P2 | services/notifications | server/services/notifications.ts:340-359 | Offer-deadline notification vanishes on deadline day | fixed |
| BUG-075 | P2 | services/notifications | server/services/notifications.ts:278-430, 492-532 | Dedupe keys include mutable state; stale notifications never retracted | fixed |
| BUG-076 | P2 | services/applications | server/services/applications.ts:2672-2697, 3023; packet routes | Non-ASCII packet filename crashes header construction | fixed |
| BUG-077 | P3 | services/offers | server/services/offers.ts:303-314 | Annualized total labeled with original pay period | fixed |
| BUG-078 | P3 | services/applications | server/services/applications.ts:122, 1283 | appliedAt stored without date validation | fixed |
| BUG-079 | P3 | services/analytics | server/services/analytics.ts:612-637 | Weekly trend skips events when appliedAt is null | fixed |
| BUG-080 | P3 | services/applications | server/services/applications.ts:1735-1834 | Cover-letter generation overwrites concurrent edits, resets state | fixed |
| BUG-081 | P1 | features/resume-builder | features/resume-builder/resume-studio.tsx:1298-1828 | Dirty flag cleared before awaited saves; failed save loses edits | fixed |
| BUG-082 | P2 | features/resume-builder | features/resume-builder/resume-studio.tsx:1114-1119 | Autosave blocked while any bullet empty (empties are stripped anyway) | fixed |
| BUG-083 | P2 | features/resume-builder | features/resume-builder/resume-studio.tsx:1310-1383 | Claim PATCH ignores client verificationStatus | fixed |
| BUG-084 | P2 | features/resume-builder | features/resume-builder/resume-studio.tsx:1052-1123 | Overlapping autosaves can apply stale responses/writes | fixed |
| BUG-085 | P2 | features/resume-builder | features/resume-builder/resume-studio.tsx:1018-1050 | Unload flush has unbounded keepalive body; failures swallowed | fixed |
| BUG-086 | P2 | features/career-profile | features/career-profile/career-profile-workbench.tsx:119-295 | Persona selection has no request ordering; late response used | fixed |
| BUG-087 | P2 | features/career-profile | features/career-profile/career-profile-workbench.tsx:214-265 | Persona curation full-list PUT loses rapid toggles | fixed |
| BUG-088 | P2 | features/search-profiles | features/search-profiles/search-profiles-workbench.tsx:412-533 | Profile switch race: Save writes A's form into B | fixed |
| BUG-089 | P2 | features/search-profiles | features/search-profiles/search-profiles-workbench.tsx:566-587 | Non-atomic profile creation; retry duplicates it | fixed |
| BUG-090 | P2 | features/settings | features/settings/settings-workbench.tsx:1088-1445 | Settings saveable before load; overwrites with defaults | fixed |
| BUG-091 | P3 | features/search-profiles | features/search-profiles/search-profiles-workbench.tsx:710-764 | Optimistic rollback restores stale whole-list snapshot | fixed |
| BUG-092 | P3 | features/search-profiles | features/search-profiles/exclusions-panel.tsx:74-115 | Profile-scoped panels keep previous profile's data | fixed |
| BUG-093 | P3 | features/resume-builder | features/resume-builder/resume-studio.tsx:1519-1746 | Load failures swallowed as "no matching bullets"; exclusions skipped | fixed |
| BUG-094 | P3 | features/settings | features/settings/backup-restore-panel.tsx:459-522 | After restore/reset only part of client state refreshed | fixed |
| BUG-095 | P3 | features/career-profile | features/career-profile/import-review-panel.tsx:462-542 | Second import can run while first is processing | fixed |
| BUG-096 | P1 | services/backup | server/services/backup.ts:888-901, 1003-1020, 1070-1073 | Restore rollback destroys the failing target's original data | fixed |
| BUG-097 | P2 | server/security | server/security/ssrf.ts:428, 439-445 | DNS-rebinding SSRF: validated addresses discarded before fetch | fixed |
| BUG-098 | P2 | services/maintenance | server/services/maintenance.ts:199-205, 374-415 | Maintenance state has no crash recovery; can stick forever | fixed |
| BUG-099 | P3 | server/documents | server/documents/preview-cache.ts (pdf.js load task) | pdf.js loading-task leak on failed preview parse | fixed |
| BUG-100 | P3 | server/security | server/security/ssrf.ts (redirect handling) | Cross-origin redirect forwards headers/body | fixed |
| BUG-101 | P3 | server/mcp | server/mcp/server.ts (prepare_application) | MCP prepare_application mutates before status validation | fixed |
| BUG-102 | P3 | services/maintenance | server/services/maintenance.ts (promotion vs claim) | Maintenance promotion vs worker claim TOCTOU | fixed |
| BUG-103 | P3 | worker health | worker health reporting | Worker health misleading during >60s tasks | fixed |
| BUG-104 | P3 | server/security | server/security/redaction.ts | Query-secret redaction gaps | fixed |
| BUG-105 | P1 | services/ats | server/services/ats/parse-integrity.ts:21-22, 83-89, 139-149 | Right-aligned dates misread as multi-column; clean resumes fail parse gate | fixed |
| BUG-106 | P1 | services/ats | server/services/ats/refine.ts:1680-1688; ai/resume-content-budget.ts:135-186 | Page-budget fitting deletes user-locked bullets/entries | fixed |
| BUG-107 | P2 | services/matching | server/services/matching.ts:390-462 | US state abbreviations parsed as country codes | fixed |
| BUG-108 | P2 | services/matching | server/services/matching.ts:1244-1261 | Years-of-experience satisfied by unrelated tenure | fixed |
| BUG-109 | P2 | services/ats | server/services/ats/lexical-bm25.ts:222-223, 356-359 | Empty must-have/preferred groups score 100 into composite | fixed |
| BUG-110 | P3 | services/ats | server/services/ats/evaluator.ts:472-542 | Parse-gate failure overwritten by skill-gap diagnosis | fixed |
| BUG-111 | P3 | services/seniority | server/services/seniority.ts:118-119 | Company-age guard in years extraction can never fire | fixed |
| BUG-112 | P3 | services/matching | server/services/matching.ts:437 | Hyphenated city names split as location separators | fixed |
| BUG-113 | P3 | services/matching | server/services/matching.ts:277 | New Hampshire stored as "newhampshire" | fixed |
| BUG-114 | P3 | services/matching | server/services/matching.ts:446-452 | "Remote - Worldwide" not unrestricted when country code present | fixed |
| BUG-115 | P3 | services/ats | server/services/ats/refine.ts:1642-1647, 2018-2024 | AI refinement can re-introduce persona-excluded facts | fixed |
| BUG-116 | P3 | services/ats | server/services/ats/refine.ts:1248-1263 | AI bullet merge leaves user-locked bullets with stale sortOrder | fixed |
| BUG-117 | P2 | services/skill-gap | server/services/skill-gap.ts:281-298, 328-336 | Requirement mentions counted as jobs; share exceeds 100% | fixed |
| BUG-118 | P2 | services/personas | server/services/personas.ts:912-914; ai/schemas/resume-generation.ts:640-642 | Metric guard accepts fabricated currency magnitude | fixed |
| BUG-119 | P3 | services/skill-gap | server/services/skill-gap.ts:167-173, 261-262 | Rejected/archived skills treated as covered | fixed |
| BUG-120 | P3 | services/skill-gap | server/services/skill-gap.ts:224-232, 282-283 | Ignores orphaned requirements and priority overrides | fixed |
| BUG-121 | P3 | services/exclusions | server/services/exclusions.ts:266-270; jobs.ts:2292-2302 | Source exclusions never match in job search | fixed |
| BUG-122 | P3 | services/exclusions | server/services/exclusions.ts:121-196 | Duplicate exclusion: update 500s, create returns existing | fixed |
| BUG-123 | P3 | services/exclusions | server/services/exclusions.ts:64-84, 113-120 | Non-Latin exclusion values normalize to empty | fixed |
| BUG-124 | P3 | services/resumes | server/services/resumes.ts:905-989; ai/schemas/resume-generation.ts:816-824 | Duplicate summary claim IDs not rejected | fixed |
| BUG-125 | P3 | services/resumes | server/services/resumes.ts:1828-1968 | Concurrent tailoring can create duplicate drafts | fixed |
| BUG-126 | P3 | services/search-profiles | server/services/search-profiles.ts:1153-1671 | Write commits before match recompute; failure after write | fixed |
| BUG-127 | P3 | services/resumes | server/services/resumes.ts:2313-2429 | Claim evidence can come from another entry; validator rejects doc | fixed |
| BUG-128 | P1 | server/ai | server/ai/resume-content-budget.ts:248-254, 294-295 | Content budget deletes heading-only sections | fixed |
| BUG-129 | P2 | services/role-matching | server/services/role-matching.ts:84-93, 153-173 | Compound role variants never match (Full Stack vs Fullstack) | fixed |
| BUG-130 | P2 | services/sources | server/services/source-repair.ts:1565-1579; source-csv-import.ts:799-812 | URL/config changes keep stale ETag/Last-Modified | fixed |
| BUG-131 | P2 | services/sources | server/services/source-repair.ts:1437-1461, 1509-1592 | ATS re-detection persisted without checking board is live | fixed |
| BUG-132 | P2 | services/sources | server/services/source-csv-import.ts:544-597, 785-812 | Re-import overwrites config metadata with explicit nulls | fixed |
| BUG-133 | P2 | services/sources | server/services/source-csv-import.ts:799-812 | CSV update resets health but keeps failure counters/errors | fixed |
| BUG-134 | P2 | services/sources | server/services/source-repair.ts:221-228, 277-323 | ReDoS from robots.txt patterns | fixed |
| BUG-135 | P2 | services/sources | server/services/source-repair.ts:1512-1515, 1565-1579 | Repair can throw UNIQUE constraint error when reclassifying | fixed |
| BUG-136 | P3 | services/sources | server/services/source-repair.ts:340-391 | Restricted-domain/robots checks cover only first URL, not redirects | fixed |
| BUG-137 | P3 | services/sources | server/services/source-csv-import.ts:44-100 | Unterminated quote silently swallows rest of CSV | fixed |
| BUG-138 | P3 | services/sources | server/services/source-csv-import.ts:51-82 | CSV line-ending handling: CRLF in quotes, lone CR | fixed |
| BUG-139 | P3 | server/ai | server/ai/relevance.ts:20-26 | tokenizeKeywords keeps sentence punctuation, losing matches | fixed |
| BUG-140 | P3 | services/sources | server/services/source-repair.ts:539-549, 1316-1348 | Repair counts JSON-LD postings with a more permissive walker | fixed |
| BUG-141 | P2 | services/settings | server/services/settings.ts:69-311; no consumer | Scheduled-backup toggle saved but nothing schedules a backup | fixed |
| BUG-142 | P2 | services/search-profiles | server/services/search-profiles.ts:1374-1415; db/client.ts:514-634 | Deleting a profile cascades away drafts, cover letters, answers | fixed |
| BUG-143 | P2 | services/profile | server/services/profile.ts:1483-2585 (delete/merge paths) | Dangling evidence refs make drafts unsaveable/unexportable | fixed |
| BUG-144 | P3 | services/ats | server/services/ats/refine.ts:1926-2162; resumes.ts:2123-2239 | AI-update apply bypasses the page-budget guard | fixed |
| BUG-145 | P3 | connectors | server/connectors/scrape-recipe/index.ts:1353-1420 | embedded_json + cursor pagination stops after page 1 | fixed |
| BUG-146 | P3 | connectors | server/connectors/generic-careers/index.ts:504-520 | JSON-LD postings without id/url collide on externalId | fixed |
| BUG-147 | P3 | connectors | server/connectors/phenom/index.ts:730-763; worker/handlers:544-556 | Cursor "0" on empty page causes repeated re-fetches | fixed |
| BUG-148 | P3 | services/settings | server/services/settings.ts:240-287 | One invalid persisted field reverts every setting to defaults | fixed |
| BUG-149 | P3 | services/overview | server/services/overview.ts:270-275, 1057-1070 vs worker/scheduler.ts:21-33 | Schedulable source-type lists drifted between Overview and worker | fixed |
| BUG-150 | P3 | services/jobs | server/services/jobs.ts:1913-1914, 2618-2634 | Manual import returns detail without the requested profile | fixed |
| BUG-151 | P2 | components/shell | components/shell/command-palette.tsx:140-168 | Command palette job search never returns results (company vs companyName) | fixed |
| BUG-152 | P3 | features/resume-builder | features/resume-builder/resumes-list-view.tsx:322-354; resumes.ts:2515-2554 | Delete dialog promises versions preserved, but delete is refused | fixed |
| BUG-153 | P3 | services/jobs | server/services/jobs.ts:2200-2373; features/job-discovery/api.ts:94-124 | List response lacks fields; duplicate/source badges never appear | fixed |
| BUG-154 | P3 | server/ai | server/ai/providers/cli-provider.ts:114-164 | CLI argument tokenizer eats backslashes (Windows paths) | fixed |
| BUG-155 | P2 | app/api | app/api/jobs/[id]/requirements/[requirementId]/route.ts:28-123 | evidenceLinkIds validated and echoed but never persisted | fixed |
| BUG-156 | P3 | services/ats | server/services/ats/refine.ts:1194-1266 vs generate-materials.ts:1252-1307 | AI-refined content persisted verified vs needs_review | fixed |
| BUG-157 | P3 | services/applications | server/services/applications.ts:1320-1376, 2782-2942 | Snapshot/packet accept materials from another search profile | fixed |
| BUG-158 | P3 | worker | worker/handlers/index.ts:695-1027 | source.fetch commits ingest before bookkeeping; failure marks source failed | fixed |
| BUG-159 | P3 | features/overview | features/overview/types.ts:723-739; server/services/overview.ts:905-925, 1557-1609 | "Career facts need review" item can never render | fixed |
| BUG-160 | P3 | server/ai | server/ai/schemas/resume-generation.ts:906-924; resume-renderer.ts:280-284 | Skill item labels bypass factuality validation | fixed |
| BUG-161 | P3 | services/maintenance | server/services/maintenance-cleanup.ts:82-127, 244-253 | Legacy cleanup dedupe ignores verification state | fixed |
| BUG-162 | P2 | app/api/events | app/api/events/route.ts:73, 155-172; backup.ts:970, 1120-1124 | SSE keeps closed SQLite handle after restore/reset; UI stays "connected" | fixed |
| BUG-163 | P3 | server/queue | server/queue/task-queue.ts:416-434, 686-783 | Cancellation doesn't stick across a failed attempt | fixed |
| BUG-164 | P3 | worker | worker/handlers/index.ts:468-493; discovery.ts:1385-1416, 1944-1961 | Crash-orphaned "running" source runs/scans never reconciled | fixed |
| BUG-165 | P3 | app/api/events | app/api/events/route.ts:120-172; task-events.ts:208-254 | Live SSE client falling behind retention silently loses events | fixed |
| BUG-166 | P3 | services/matching | server/services/matching.ts:2399-2638; no pruning | match_runs/match_evidence grow without bound | fixed |
| BUG-167 | P3 | features/job-discovery | features/job-discovery/api.ts:199-204 vs jobs.ts:1942-1957 | Import contract mismatch: duplicateCandidates vs duplicateCandidatesCreated | fixed |
| BUG-168 | P3 | server/security | server/security/ssrf.ts:159-258 | IPv6 SSRF blocklist misses 6to4 and IPv4-translated ranges | fixed |
| BUG-169 | P3 | ops/retention | worker/index.ts:513-523; task-events.ts:208-254 | Operational history grows without bound; only task_events pruned | fixed |
| BUG-170 | P3 | services/sources | server/services/sources.ts:2028-2130 | upsertDiscoveredCompanySource check-then-insert race | fixed |
| BUG-171 | P3 | app/api | app/api/jobs/[id]/tailor-resume/route.ts:24, 75-77 | emphasizeFactIds accepted and silently ignored | fixed |
| BUG-172 | P3 | server/mcp | server/mcp/server.ts:241-273, 745-777 | Audit-write failure turns a successful MCP tool call into an error | fixed |
| BUG-173 | P3 | services/jobs | server/services/jobs.ts:2534-2755; features/job-discovery/types.ts:1414-1510 | Job detail never returns match evidence; panel always empty | fixed |
| BUG-174 | P3 | app/api | app/api/sources/[id]/test/route.ts:15-21; features/job-sources/api.ts:320-378 | Source test response drops diagnostics the client renders | fixed |
| BUG-175 | P1 | scripts/mcp | scripts/mcp-server.mjs:55 | `path` used without import; `npm run mcp` crashes | fixed |
| BUG-176 | P3 | server/ai | server/ai/providers/json-extract.ts:69 | collectBalancedJsonCandidates is O(n^2) on truncated output | fixed |
| BUG-177 | P3 | worker/retention | worker/retention.ts:21, 165-169; notifications refresh | Read notifications deleted then re-inserted as unread | fixed |

## Entries

## BUG-001 - [P1] E2E suite runs against the real app data dir and then resets it
- Area: scripts/e2e
- Location: scripts/run-playwright-tests.mjs:27-47; destructive step at tests/e2e/slice6-release-gates.spec.ts:70-90
- Found by: round-1 / worker-scripts-tests
- Status: fixed (fix cycle 2026-12-08)
- Details: `resolveAppDataDir()` returns the real OS data dir unless APP_DATA_DIR is exported, and passes it to Playwright. The release-gate spec clicks the Danger Zone "Delete all local data" flow, which POSTs /api/data/reset (no test-mode guard), after mutating the workspace (profile edits, sources, applications).
- Impact: `npm run test:e2e` overwrites and then wipes the developer's real workspace. A pre_reset safety archive exists, but recovery is manual.
- Suggested check: assert the runner uses a fresh mkdtemp APP_DATA_DIR per run.

## BUG-002 - [P1] Scrape-recipe always reports a complete snapshot, so truncated scans mass-close jobs
- Area: connectors/scrape-recipe
- Location: server/connectors/scrape-recipe/index.ts:1757-1764 (`isCompleteSnapshot: true` unconditionally); consumers worker/handlers/index.ts:537-539, 708, 752-832; closure at server/services/jobs.ts:1680-1727
- Found by: round-1 / worker-scripts-tests
- Status: fixed (fix cycle 2026-12-08)
- Details: `collectRecipeItems()` stops early on RECIPE_MAX_ITEMS (2000), RECIPE_MAX_PAGES (20)/recipe max_pages, malformed page, or a page with no new items (lines 1413, 1665), yet fetch() still returns isCompleteSnapshot: true. The worker ANDs it into allPagesCompleteSnapshot and passes it to ingestSourceBatch, whose closure rule (now immediate) closes every source record missing from the batch. The `suspiciousZero` guard only covers zero-job batches, not truncated non-empty ones.
- Impact: a large board or one transient bad page silently closes all jobs beyond the truncation point; they only reopen on a later scan.
- Suggested check: recipe that breaks on page 2; assert isCompleteSnapshot === false and no closure after ingest.

## BUG-003 - [P2] Worker loop crash: completion bookkeeping exceptions escape as an unhandled rejection
- Area: worker
- Location: worker/index.ts:345-370 (completeTaskSuccess/Failure, markTaskCancelled outside protection), worker/index.ts:544-550 (`await activeTaskPromise` with no try), worker/bootstrap.ts:43 (loop completion never handled)
- Found by: round-1 / worker-scripts-tests
- Status: fixed (fix cycle 2026-12-08)
- Details: completion helpers are SQLite writes that can throw (SQLITE_BUSY after 5s busy_timeout, SQLITE_FULL, I/O). If `completeTaskSuccess` throws, the catch calls `completeTaskFailure`, which can throw too; executeTask rejects; runLoop rejects; `loopDone` is never awaited in production, so Node's default unhandled-rejection=throw terminates the process.
- Impact: one transient DB error at task completion kills the worker; on a full disk it crash-loops.
- Suggested check: make the sqlite handle throw on the completion write and run startWorker.

## BUG-004 - [P2] Graceful shutdown requeues a still-running task and closes SQLite under its handler
- Area: worker
- Location: worker/index.ts:612-619 (bounded wait), 632-655 (releaseWorkerLeases then closeDatabase); server/queue/task-queue.ts:987-1011
- Found by: round-1 / worker-scripts-tests
- Status: fixed (fix cycle 2026-12-08)
- Details: after shutdownDrainMs (5s) the race resolves even if the handler is still pending; `releaseWorkerLeases` sets the task back to queued and decrements attempts, then the DB is closed while the handler still runs. On restart the task runs again although the first run may already have committed side effects.
- Impact: duplicate non-idempotent side effects (exports, backups, source runs, drafts) after Ctrl+C during a long task, plus handler errors on a closed connection.
- Suggested check: handler sleeping past the drain window; count duplicate side effects after restart.

## BUG-005 - [P2] Scheduler never refreshes RSS/JSON feed sources
- Area: worker/scheduler
- Location: worker/scheduler.ts:21-33 (SCHEDULED_SOURCE_TYPES omits rss_feed, json_feed; adzuna too)
- Found by: round-1 / worker-scripts-tests
- Status: fixed (fix cycle 2026-12-08)
- Details: rss_feed/json_feed are fetchable (FETCHABLE_SOURCE_TYPES in server/services/sources.ts), have refresh rules/defaults, are exposed in the UI and included by the web-side due scan, but the always-on worker scheduler skips them forever.
- Impact: feed sources only update when the Overview page is opened or the user presses Run; background refresh never happens.
- Suggested check: enabled/approved rss_feed source past its interval; runSchedulerTick should enqueue it.

## BUG-006 - [P2] CLI restore accepts archives that the in-app restore rejects
- Area: scripts/restore
- Location: scripts/restore-local.mjs:68-91 vs server/services/backup.ts:740-834
- Found by: round-1 / worker-scripts-tests
- Status: fixed (fix cycle 2026-12-08)
- Details: the server validator parses the manifest with a zod schema, rejects unmanifested files, requires manifested files to exist and match sha256, and verifies the staged DB against manifest.dbChecksumSha256. The CLI only JSON.parses the manifest and iterates manifest.files: a missing/empty manifest passes, extra files (including database/app.sqlite) are copied, and the DB checksum is never compared.
- Impact: `node scripts/restore-local.mjs --file` can restore a tampered/corrupt archive that the app itself would refuse.
- Suggested check: archive with DB + manifest.json `{}`; CLI restores, validateBackupArchive rejects.

## BUG-007 - [P2] CLI restore deletes live data before copying, with no pre-restore backup or rollback
- Area: scripts/restore
- Location: scripts/restore-local.mjs:93-107
- Found by: round-1 / worker-scripts-tests
- Status: fixed (fix cycle 2026-12-08)
- Details: for each mapping it does `fs.rmSync(liveDir)` then `fs.cpSync(srcDir, liveDir)`. A failure mid-way (disk full, permissions, locks) leaves the DB replaced but documents/exports partial. The in-app path creates a pre_restore backup first; the CLI does not, and does not enforce that the app is stopped.
- Impact: an interrupted CLI restore can lose documents/exports irrecoverably; a live-app restore silently discards newer writes.
- Suggested check: make the destination read-only mid-copy and observe the partial state.

## BUG-008 - [P2] MCP HTTP supervisor can reopen the DB during maintenance, leaving the worker on the pre-restore inode
- Area: worker/mcp
- Location: worker/mcp-http-supervisor.ts:181-199; worker/index.ts:396-434; server/db/client.ts:1250-1259
- Found by: round-1 / worker-scripts-tests
- Status: fixed (fix cycle 2026-12-08)
- Details: while paused for restore/reset the worker has closed its SQLite handle, but the supervisor only stops its listener on the next 5s tick; a request in that window calls getDb() and re-creates the singleton against the old file. After maintenance the worker reconnect takes getSqlite() (the stale handle) and then records the new file's inode, so the mismatch check can never fire again.
- Impact: after a restore the worker keeps reading/writing the unlinked pre-restore DB; its work silently disappears on restart. Precondition: MCP HTTP enabled (default off).
- Suggested check: hold an MCP request open across a restore; compare the worker connection inode with database/app.sqlite.

## BUG-009 - [P3] No tests for the worker loop, MCP supervisor or source.fetch handler
- Area: tests
- Location: worker/index.ts, worker/mcp-http-supervisor.ts, worker/handlers/index.ts (no importing tests)
- Found by: round-1 / worker-scripts-tests
- Status: fixed (fix cycle 2026-12-08)
- Details: no test imports startWorker or createMcpHttpSupervisor; the handler registry is only checked for has("discovery.scan"). Scheduler dedupe, lease expiry reclaim, max-attempt exhaustion and shutdown requeue are untested.

## BUG-010 - [P3] Tautological assertion in ATS refinement test
- Area: tests
- Location: tests/unit/v2-ats-refinement-packet.test.ts:282
- Found by: round-1 / worker-scripts-tests
- Status: fixed (fix cycle 2026-12-08)
- Details: `expect(...missingRequired.length).toBeGreaterThanOrEqual(0)` can never fail, so it asserts nothing.

## BUG-011 - [P3] PDF export test is silently skipped and leaks env into later tests
- Area: tests
- Location: tests/unit/slice5-resume-applications.test.ts:449-469; tests/unit/v2-ats-refinement-packet.test.ts:637-648
- Found by: round-1 / worker-scripts-tests
- Status: fixed (fix cycle 2026-12-08)
- Details: verification is wrapped in `if (fs.existsSync(<hardcoded macOS path>))`, so it silently skips everywhere else, and it sets PLAYWRIGHT_BROWSERS_PATH without restoring it.

## BUG-012 - [P3] MCP server script shutdown can hang on keep-alive clients
- Area: scripts/mcp
- Location: scripts/mcp-server.mjs:39-44
- Found by: round-1 / worker-scripts-tests
- Status: fixed (fix cycle 2026-12-08)
- Details: HTTP shutdown only calls server.close(); a keep-alive MCP client can hold Ctrl+C indefinitely. No closeAllConnections or force timer (the worker supervisor does have one).

## BUG-013 - [P3] run-local kills children before the worker can drain
- Area: scripts/run-local
- Location: scripts/run-local.mjs:12,127-136 vs worker/index.ts:42
- Found by: round-1 / worker-scripts-tests
- Status: fixed (fix cycle 2026-12-08)
- Details: children get SIGKILL after 1.5s while the worker's graceful drain budget is 5s, so Ctrl+C never lets the worker release leases cleanly.

## BUG-014 - [P3] Windows .cmd spawn without shell:true
- Area: scripts
- Location: scripts/setup-pdf-browser.mjs:44; scripts/run-playwright-tests.mjs:41
- Found by: round-1 / worker-scripts-tests
- Status: fixed (fix cycle 2026-12-08)
- Details: spawning `node_modules/.bin/playwright.cmd` without `shell: true` fails on Windows (EINVAL), so setup and e2e scripts break there.

## BUG-015 - [P1] Bulk duplicate auto-resolve merges pairs the spec allows only after human review
- Area: services/jobs
- Location: server/services/jobs.ts:3414-3532; app/api/duplicates/auto-resolve/route.ts:12-18; features/job-discovery/duplicate-review-dialog.tsx:226-256
- Found by: round-1 / services-jobs-core
- Status: fixed (fix cycle 2026-12-08)
- Details: job_duplicate_candidates only ever receives non-exact pairs: exact company+normalized title+compatible location (jobs.ts:975-1004) and fuzzy title/description (jobs.ts:1006-1037). Exact source ID and exact canonical URL are auto-merged earlier, so every candidate row is exactly the class the spec says must stay human-reviewed. autoResolveDuplicateCandidates merges every proposed row unconditionally.
- Impact: one click re-parents applications, drafts/versions, cover letters, answers and requirements between distinct requisitions that merely share company/title/location. No unmerge exists. Spec: "Company + title + location matching is not sufficient to auto-merge", "Fuzzy matches must not be auto-merged in MVP".

## BUG-016 - [P1] Closure closes a job after a single missing complete snapshot (spec requires two)
- Area: services/jobs
- Location: server/services/jobs.ts:1680-1727 (loop 1699-1726), 1145; test changed at tests/unit/slice3-discovery.test.ts:246-259
- Found by: round-1 / services-jobs-core
- Status: fixed (fix cycle 2026-12-08)
- Details: the two-stage closure (first miss -> possibly_closed; second miss after refresh interval -> closed) was replaced by unconditional closed on the first miss. The schema, recomputeCanonicalJobStatusSync and IngestBatchResult.possiblyClosedCount still model possibly_closed, but nothing can set it; possiblyClosedCount is hardcoded 0. The unit test was edited to assert the new behavior.
- Impact: one transient empty/truncated-but-marked-complete snapshot closes every unseen job of a source; searchJobs now hides closed by default, so the whole board vanishes from Discover after one bad scan. Combined with BUG-002 this is easily triggered.

## BUG-017 - [P2] searchJobs total and page size are wrong when exclusion rules hide rows
- Area: services/jobs
- Location: server/services/jobs.ts:2289-2305 (JS filter after LIMIT/OFFSET), 2375-2381
- Found by: round-1 / services-jobs-core
- Status: fixed (fix cycle 2026-12-08)
- Details: SQL applies LIMIT/OFFSET first, then the exclusion matcher drops rows from that page only. countRow.total counts all matching rows, but excludedHiddenCount only reflects the current page, and offset is in pre-filter space.
- Impact: reported total changes from page to page and never matches the visible count; pages are short; Discover pagination jumps.

## BUG-018 - [P2] ensureManualSourceSync adopts any "manual" source, including discovery feed sources
- Area: services/jobs
- Location: server/services/jobs.ts:1745-1797 (SELECT ... WHERE source_type='manual' ORDER BY created_at ASC LIMIT 1); server/services/discovery.ts:442-497 (feed source inserted with sourceType "manual")
- Found by: round-1 / services-jobs-core
- Status: fixed (fix cycle 2026-12-08)
- Details: discovery feed provenance sources are created as sourceType "manual" with sourceIdentifier discovery-feed-<provider>. ensureManualSourceSync takes the oldest manual source; if a discovery scan ran first, all manual imports attach to the disabled feed source and the Manual Imports row is never created.
- Impact: wrong provenance for manual imports, shared source row, deleting the feed source affects manual imports.

## BUG-019 - [P2] Reactivating an archived source keeps its old approval/rejection state
- Area: services/sources
- Location: server/services/sources.ts:490-522
- Found by: round-1 / services-jobs-core
- Status: fixed (fix cycle 2026-12-08)
- Details: the archived-existing branch of createSource preserves approvalStatus, origin, failure counters and error text while setting enabled=true and healthState untested. enqueueAllSourceRuns requires approval_status='approved', so a reactivated rejected/pending source is silently never scheduled.
- Impact: source looks enabled but never scans on schedule; old errors reappear.

## BUG-020 - [P2] Watchlist autoScan=false still creates an enabled, approved, daily source
- Area: services/watchlist
- Location: server/services/watchlist.ts:315-329, 388-427; server/services/sources.ts:2093-2129
- Found by: round-1 / services-jobs-core
- Status: fixed (fix cycle 2026-12-08)
- Details: upsertDiscoveredCompanySource is called with promotionMode auto_enable and interval >= 1440 regardless; the autoScan block only re-applies values that are already set. autoScan=false has no effect for a newly resolved company (and toggling it off later does not disable the existing source).
- Impact: companies are scanned daily even when the user disabled auto-scan.

## BUG-021 - [P2] Manual imports never get a match run, so the default "eligible" filter hides them
- Area: services/jobs
- Location: server/services/jobs.ts:2159-2162, 1804-1958; features/job-discovery/discover-workbench.tsx:153-154
- Found by: round-1 / services-jobs-core
- Status: fixed (fix cycle 2026-12-08)
- Details: matchStatus=eligible compiles to mr.hard_filter_status='eligible'; NULL for jobs without a match run. ingestManualJob never computes matches. The rest of the contract treats a missing run as eligible (hardFilterPassed defaults true).
- Impact: an imported job is hidden by the default Discover filter right after import; users may re-import and create duplicates.

## BUG-022 - [P2] Duplicate detection is O(n^2) per ingest, inside the write transaction
- Area: services/jobs
- Location: server/services/jobs.ts:952-1041, 1140-1177, 1396-1409, 1663-1668, 1046-1090
- Found by: round-1 / services-jobs-core
- Status: fixed (fix cycle 2026-12-08)
- Details: every active job description is preloaded and re-tokenized per pair for each new/updated job; no memoization or cap. With thousands of jobs this is hundreds of thousands of full-description tokenizations while holding BEGIN IMMEDIATE.
- Impact: ingestion takes minutes and blocks all web/worker writes; memory spikes.

## BUG-023 - [P2] canonicalizeJobSpecificUrl accepts listing/search pages as job-specific
- Area: services/jobs
- Location: server/services/jobs.ts:428-530, 1455-1462, 1880-1886
- Found by: round-1 / services-jobs-core
- Status: fixed (fix cycle 2026-12-08)
- Details: paths like /jobs/search (LinkedIn) or category pages /careers/engineering are returned as job-specific. In ingestManualJob the URL hash becomes the source externalId; a second import from the same listing URL overwrites the first job's title/company/description.
- Impact: silent job data loss when importing from search/category pages (pasting JD text from LinkedIn is a supported workflow).

## BUG-024 - [P3] enqueueDiscoveryScan performs three writes without a transaction
- Area: services/discovery
- Location: server/services/discovery.ts:1265-1310, dedupe branch 1243-1263
- Found by: round-1 / services-jobs-core
- Status: fixed (fix cycle 2026-12-08)
- Details: insert scan -> enqueueTask -> update scan.taskId with no outer transaction; if enqueueTask throws, a queued scan without a task stays forever. In the dedupe branch a missing scan row can create an orphan queued scan while the existing task runs the old parameters.

## BUG-025 - [P3] Watchlist edits do not invalidate the previous resolution
- Area: services/watchlist
- Location: server/services/watchlist.ts:235-273, 388-437
- Found by: round-1 / services-jobs-core
- Status: fixed (fix cycle 2026-12-08)
- Details: renaming the company or changing the website keeps sourceId, status resolved and the old source enabled; the entry claims another company's board until manually re-run.

## BUG-026 - [P3] date_conflict_json grows without bound
- Area: services/jobs
- Location: server/services/jobs.ts:700-739, 1352-1353, 3297-3298
- Found by: round-1 / services-jobs-core
- Status: fixed (fix cycle 2026-12-08)
- Details: every distinct sourceId+postedAt appends; no cap, cleanup or per-source replacement. Parsed for every job in list/detail.
- Impact: slowly bloated job rows, list payloads and backups.

## BUG-027 - [P3] An archived source blocks watchlist resolution permanently
- Area: services/sources
- Location: server/services/sources.ts:2043-2051; server/services/watchlist.ts:396-410
- Found by: round-1 / services-jobs-core
- Status: fixed (fix cycle 2026-12-08)
- Details: upsertDiscoveredCompanySource returns already_exists with source null for an archived match; the watchlist entry becomes failed and archived sources are hidden from the default list. No unarchive path from the UI.

## BUG-028 - [P3] updateSource can clear required baseUrl/sourceIdentifier of a fetchable source
- Area: services/sources
- Location: server/services/sources.ts:585-671 (vs create checks 440-466)
- Found by: round-1 / services-jobs-core
- Status: fixed (fix cycle 2026-12-08)
- Details: UpdateSourceSchema allows null; a generic/scrape/rss/json source can lose baseUrl, or an ATS source both fields, while staying enabled/approved; enqueueSourceRun only checks the type.
- Impact: source keeps getting scheduled and fails every scan until auto-disabled.

## BUG-029 - [P3] postedSince/firstSeenSince compare ISO strings lexicographically without normalizing
- Area: services/jobs
- Location: server/services/jobs.ts:2119-2129; app/api/jobs/route.ts:88-115
- Found by: round-1 / services-jobs-core
- Status: fixed (fix cycle 2026-12-08)
- Details: stored values are UTC toISOString, but a filter like "2026-01-01T00:00:00+05:30" or a date-only value is compared as text, not time.
- Impact: date filters silently include/exclude the wrong jobs for non-Z inputs (API/MCP callers).

## BUG-030 - [P2] Overview's debounced SSE refresh fires with a stale search-profile closure
- Area: features/overview
- Location: features/overview/overview-workbench.tsx:539-572, 727
- Found by: round-1 / features-discovery-apps
- Status: fixed (fix cycle 2026-12-08)
- Details: scheduleOverviewRefresh closes over fetchOverview, which closes over activeProfileId. A pending 2.5s timer is not cleared when the profile changes (cleanup effect has [] deps and only runs on unmount), and setOverview has no request-identity guard. The stale response overwrites the new profile's data.
- Impact: switching profile within ~2.5s of an SSE event silently reverts Overview to the previous profile's recommendations/counts while the selector shows the new one. Discover avoids this with refs.

## BUG-031 - [P2] Manual-import link preview has no abort or request-identity guard
- Area: features/job-discovery
- Location: features/job-discovery/manual-import-dialog.tsx:120-170, 95-100, 204
- Found by: round-1 / features-discovery-apps
- Status: fixed (fix cycle 2026-12-08)
- Details: handleFetchDetails awaits previewJobLink and then unconditionally writes all fields. No AbortController, no latest-request ref, no active flag. (a) fetch A in flight, user changes URL to B and fetches again; if A resolves last, fields show A under URL B. (b) closing the dialog resets the form, but the pending promise still repopulates it.
- Impact: importing a job whose metadata comes from a different posting than the URL shown, or ghost data after cancel/reopen.

## BUG-032 - [P2] Application-scoped child panels keep local state across application switches
- Area: features/applications
- Location: features/applications/applications-workbench.tsx:1138-1150; interview-panel.tsx:82-108, 374-381; offer-panel.tsx:150-175, 550-557; cover-letter-answers-panel.tsx:192-202, 312-379
- Found by: round-1 / features-discovery-apps
- Status: fixed (fix cycle 2026-12-08)
- Details: InterviewPanel/OfferPanel are rendered without a key, so open create/edit forms and typed values persist when selectedApplication changes; saving then creates the round on the NEW application (createInterviewRound uses the prop id) or updates an offer id from another application. loadedAppId is set in finally even on error, so a failed load for B renders A's rounds/offers. Cover-letter PDF preview bytes/error also persist across switches.
- Impact: writes to the wrong application, cross-application display after errors, stale PDF preview.

## BUG-033 - [P2] Preview-then-import loses employer posted date, salary and real apply URL
- Area: features/job-discovery
- Location: features/job-discovery/manual-import-dialog.tsx:137-152, 172-212; features/job-discovery/api.ts:157-176; features/job-discovery/types.ts:340-347; server/connectors/manual-import/index.ts:365-372
- Found by: round-1 / features-discovery-apps
- Status: fixed (fix cycle 2026-12-08)
- Details: previewJobLink returns employerPostedAt, salary fields, canonicalUrl and applyUrl, but the dialog applies only title/company/location/workplace/employment/description, and the import payload has no fields for the rest. Because the dialog sends the previewed descriptionText, the server takes the hasDescription branch and never re-fetches the URL. Importing the same URL without preview preserves those fields.
- Impact: the new paste-link flow produces a strictly poorer record than the URL-only path: salary and posted date silently lost (freshness/date filters), applyUrl replaced by canonicalUrl.

## BUG-034 - [P3] "Posting date unknown" filter is a no-op
- Area: features/job-discovery
- Location: features/job-discovery/discover-workbench.tsx:916; features/job-discovery/api.ts:47-63; app/api/jobs/route.ts:31
- Found by: round-1 / features-discovery-apps
- Status: fixed (fix cycle 2026-12-08)
- Details: the Select offers unknown_only, but listJobs only maps 24h/3d/7d/30d and known_only; unknown_only sends no parameter, and the route only accepts a lower-bound postedSince.
- Impact: the user cannot isolate postings without a posted date; the choice is silently ignored.

## BUG-035 - [P3] Application inspector ignores the pipeline status filter
- Area: features/applications
- Location: features/applications/applications-workbench.tsx:226-238, 764-837
- Found by: round-1 / features-discovery-apps
- Status: fixed (fix cycle 2026-12-08)
- Details: selectedApplication resolves against the full array, so after switching status tabs the inspector keeps showing an application that is no longer in the list (no highlighted row).
- Impact: status changes, "Mark as applied" and exports target a hidden application.

## BUG-036 - [P3] Optimistic rollbacks restore a whole-list snapshot and clobber concurrent updates
- Area: features
- Location: features/job-discovery/discover-workbench.tsx:456-489, 562-566; features/overview/overview-workbench.tsx:829-866; features/job-discovery/watchlist-panel.tsx:196-214
- Found by: round-1 / features-discovery-apps
- Status: fixed (fix cycle 2026-12-08)
- Details: each action snapshots the whole list and restores it on failure; pending flags only serialize per row, so a failure of action 2 reverts action 1's successful change (and any SSE refresh that landed meanwhile). The watchlist toggle has no busy guard, so out-of-order responses can win.
- Impact: UI shows reverted state although the server persisted it.

## BUG-037 - [P3] Applications SSE handler refetches the whole list on every resource.updated event
- Area: features/applications
- Location: features/applications/applications-workbench.tsx:190-204, 133-156, 357-371
- Found by: round-1 / features-discovery-apps
- Status: fixed (reopened item closed 2026-12-08: resumes list now filters by resume resource/task via `isResumeListRefreshEvent`)
- Details: condition `resourceType === "application" || eventType === "resource.updated"` matches every resource type, and each call reloads the list and the selected detail without an in-flight guard.
- Impact: request storm and UI churn during source scans; stale responses can overwrite newer state.

## BUG-038 - [P3] Sources pagination index is only clamped at render time
- Area: features/job-sources
- Location: features/job-sources/sources-manager.tsx:794-802, 1474-1523
- Found by: round-1 / features-discovery-apps
- Status: fixed (fix cycle 2026-12-08)
- Details: sourcePage is never corrected when the filtered list shrinks; the view shows boundedSourcePage, so when the list grows again the view jumps back to the stale page.
- Impact: unexpected page jump after delete + add/refresh.

## BUG-039 - [P3] Discover list can be overwritten by an in-flight quiet fetch started under older filters
- Area: features/job-discovery
- Location: features/job-discovery/discover-workbench.tsx:235-277, 279-324, 384-393
- Found by: round-1 / features-discovery-apps
- Status: fixed (fix cycle 2026-12-08)
- Details: the filter effect cancels its own stale responses with an active flag, but fetchJobs (SSE timer/Refresh) writes state unconditionally and clears loading in finally.
- Impact: the ledger shows the previous filter's results while controls show the new filter until the next event.

## BUG-040 - [P1] Permissive tailoring schema turns any object (including a CLI envelope) into a "successful" empty AI result
- Area: server/ai
- Location: server/ai/providers/json-extract.ts:305-313; server/ai/workflows/generate-materials.ts:1181-1205, 1520-1555
- Found by: round-1 / server-ai
- Status: fixed (fix cycle 2026-12-08)
- Details: parseAndValidateStructuredOutput tries schema.safeParse on the exact JSON and returns immediately on success. AiResumeTailoringOutputSchema has every field optional/defaulted (experiences/projects default []) and zod strips unknown keys, so a Claude/Gemini envelope like {"type":"result","result":"<real JSON>"} validates as {experiences:[],projects:[]}; the payload is never unwrapped and usage is dropped. Any object answer ({"error":"rate limited"}, {}) also validates. The merge then does nothing, the unchanged document passes factuality validation, and modelProvider/usedAi are set true.
- Impact: AI resume tailoring silently no-ops for envelope-producing CLIs and error objects while UI/metadata claim it was AI-tailored. No error, no fallback reason.

## BUG-041 - [P2] CLI timeout never escalates to SIGKILL, so an unresponsive CLI hangs the AI call forever
- Area: server/ai
- Location: server/ai/providers/cli-provider.ts:551-560, 562-576, 615-626
- Found by: round-1 / server-ai
- Status: fixed (reopened item closed 2026-12-08: `runBoundedProcess` (SIGTERM -> SIGKILL -> force settle) now backs both the hiring-agent run and test routes)
- Details: child.killed is true immediately after a successful SIGTERM (it means "kill signal was sent", not "process exited"), so the grace timer's `if (!child.killed)` never sends SIGKILL. runSubprocess resolves only on close, so a CLI ignoring SIGTERM never settles; timeoutMs provides no bound; cleanup and temp-dir removal never run. Same flaw for abort-signal cancellation.
- Impact: stuck provider process hangs the worker task/HTTP request indefinitely, orphaned process, leaked temp dir.

## BUG-042 - [P2] Cover-letter factuality check rejects numeric tokens from the job title/company
- Area: server/ai
- Location: server/ai/workflows/generate-materials.ts:1668, 1734, 1746-1774, 1941-1948; server/ai/schemas/resume-generation.ts:599-667, 715-725
- Found by: round-1 / server-ai
- Status: fixed (fix cycle 2026-12-08)
- Details: validateClaimAgainstCatalog with userEditedState "generated" requires every numeric token to appear in the cited facts' corpus, but cover-letter paragraphs include the job title and company name, which are not candidate facts. extractNumericClaims matches 2+ digit runs, so "37signals" or "Engineer 10" or "2026 Graduate Engineer" produce tokens absent from the profile corpus; a violation is recorded and generation throws FACTUALITY_VALIDATION_FAILED (422) even in deterministic mode.
- Impact: cover-letter generation completely fails for jobs whose title/company contains a multi-digit number.

## BUG-043 - [P2] JSON extraction only tries the first bracket-delimited candidate
- Area: server/ai
- Location: server/ai/providers/json-extract.ts:23-86, 305-331
- Found by: round-1 / server-ai
- Status: fixed (fix cycle 2026-12-08)
- Details: findBalancedJsonSubstring returns only the first { or [ substring; if it is invalid JSON or fails schema validation, no later candidate is tried. Preamble/log lines before the final payload are typical CLI output.
- Impact: spurious INVALID_OUTPUT for parseable output; auto_or_ai silently degrades to deterministic, ai_required fails the request.

## BUG-044 - [P2] Untrusted job/resume content is sent to agentic CLIs that are not tool- or sandbox-restricted
- Area: server/ai
- Location: server/ai/providers/cli-provider.ts:200-239, 243-262, 56-92
- Found by: round-1 / server-ai
- Status: fixed (fix cycle 2026-12-08)
- Details: the prompt embeds untrusted scraped/document text. The claude preset runs with --tools "" and codex with --sandbox read-only, but opencode, gemini, agy and custom presets pass no restriction; the child keeps HOME/XDG so global CLI config applies, and there is no human to deny approvals in headless runs.
- Impact: prompt injection in a job description or imported resume can drive file writes or shell commands with user privileges if the CLI auto-approves tools. Could be P1 depending on CLI defaults.

## BUG-045 - [P3] Resume-import skill keys use a different normalization than the profile service
- Area: server/ai
- Location: server/ai/workflows/parse-resume.ts:127-129, 328-338; server/services/profile.ts:496-503; server/db/schema/career.ts:190
- Found by: round-1 / server-ai
- Status: fixed (fix cycle 2026-12-08)
- Details: the local copy only trims/lowercases/collapses spaces, while the canonical version also NFKC-normalizes and converts underscores to spaces; the unique index does not catch the differing keys.
- Impact: duplicate skill facts (split evidence, review/verification, ATS matching) after importing text with underscores or non-NFKC characters.

## BUG-046 - [P3] Unbounded AI output collections are persisted row-by-row inside one transaction
- Area: server/ai
- Location: server/ai/schemas/job-analysis.ts:53; server/ai/schemas/resume-import.ts:109-115; server/ai/workflows/analyze-job.ts:966-1038, 1232-1273; parse-resume.ts:203-487
- Found by: round-1 / server-ai
- Status: fixed (fix cycle 2026-12-08)
- Details: the deterministic analysis path caps requirements at 60, the AI path has no max; every model-produced item inserts rows inside one synchronous SQLite transaction. Input is untrusted.
- Impact: a crafted posting/resume can hold the write lock and block the event loop, bloating the DB with thousands of rows.

## BUG-047 - [P3] Abort/timeout during HTTP response body read is reported as non-retryable INVALID_OUTPUT
- Area: server/ai
- Location: server/ai/providers/openai-compatible.ts:187-194, 64-94, 137-172
- Found by: round-1 / server-ai
- Status: fixed (fix cycle 2026-12-08)
- Details: response.json() rejects on abort mid-body, but the catch wraps every body-read error as INVALID_OUTPUT; didTimeout()/signal.aborted are only consulted around fetch itself.
- Impact: timeouts/cancels are misclassified as invalid output (non-retryable), so callers don't retry and the user sees the wrong error.

## BUG-048 - [P3] ai_required application answers silently fall back when the model returns no answers
- Area: server/ai
- Location: server/ai/workflows/generate-materials.ts:2440-2489, 2511-2537
- Found by: round-1 / server-ai
- Status: fixed (fix cycle 2026-12-08)
- Details: AiApplicationAnswersOutputSchema allows answers: [], unknown promptKeys are skipped, and in ai_required mode zero usable answers produces no violations and no error - deterministic answers with usedAi false are returned. Resume/cover-letter ai_required paths throw in the equivalent case.
- Impact: a user who requested AI answers silently gets deterministic text.

## BUG-049 - [P3] SSRF validation is bypassed by redirects in the OpenAI-compatible provider
- Area: server/ai
- Location: server/ai/providers/openai-compatible.ts:108-155; existing safe pattern server/security/ssrf.ts:411-486
- Found by: round-1 / server-ai
- Status: fixed (fix cycle 2026-12-08)
- Details: validateEndpointBaseUrl only checks the configured URL, and fetchImpl is called with default redirect follow, so a 307/308 to an internal address is followed and the POST body (prompt with resume/job data) is replayed. safeFetchPublicUrl already validates every hop but is not used here.
- Impact: SSRF to loopback/private services from a malicious/compromised configured endpoint (requires user config, hence low severity).

## BUG-050 - [P3] Windows: bare spawn cannot run npm .cmd CLI shims that detection reports as available
- Area: server/ai
- Location: server/ai/providers/cli-provider.ts:264-321, 525-531
- Found by: round-1 / server-ai
- Status: fixed (fix cycle 2026-12-08)
- Details: npm-installed CLIs on Windows are .cmd shims; resolveExecutablePath reports them available via PATHEXT, but spawn is called with shell:false, which CreateProcess cannot execute; the child env also drops PATHEXT.
- Impact: CLI providers unusable on Windows despite the UI saying available; only .exe installs work.

## BUG-051 - [P1] rendered_dom scraping bypasses SSRF DNS validation
- Area: connectors
- Location: server/connectors/scrape-recipe/index.ts:1625-1635, 1559-1603; server/connectors/utils.ts:207-213; server/documents/rendered-html.ts:109-128, 210-223; worker/handlers/index.ts:467
- Found by: round-1 / server-connectors
- Status: fixed (fix cycle 2026-12-08)
- Details: rendered_dom recipes call renderHtmlWithPlaywright directly instead of safeFetchPublicUrl. validateStaticOrConfiguredUrl resolves DNS only when config.lookup is supplied, and the worker builds the config with no options. assertNavigableHttpUrl rejects only localhost/.local/literal private IPs, and its route guard re-checks main-frame navigation with the same literal-only check; subresources are never checked. A hostname like 127-0-0-1.nip.io passes every check and Chromium loads it. Unit tests inject lookup, masking the gap.
- Impact: a poisoned scrape_config_json (CSV import is the normal path) or a redirecting careers page can make the headless browser open internal/loopback services, and page JS can read and exfiltrate responses. Violates the documented rule that all fetching goes through safeFetchPublicUrl with DNS revalidation.

## BUG-052 - [P2] Next.js RSC extraction can scan an unbounded number of multi-megabyte windows
- Area: connectors
- Location: server/connectors/scrape-recipe/index.ts:693-714, 594-626
- Found by: round-1 / server-connectors
- Status: fixed (fix cycle 2026-12-08)
- Details: the `"jobs":[` loop only terminates when blobs reaches the max, but blobs grows only on a successful parse. Each unbalanced fragment costs a balancedJsonArray scan of up to 2M chars, and flightText can come from an 8MiB page with thousands of occurrences. No cap on occurrences, no progress requirement; the worker has no per-task timeout.
- Impact: one crafted/truncated careers page can pin the worker process and block all discovery/source processing. Reachable from ordinary embedded_json recipes.

## BUG-053 - [P2] Feed connectors claim complete snapshots for windowed feeds, so rolled-off jobs are closed
- Area: connectors
- Location: server/connectors/rss-feed/index.ts:428-434; server/connectors/json-feed/index.ts:340-346; server/connectors/generic-careers/index.ts:697-709
- Found by: round-1 / server-connectors
- Status: fixed (fix cycle 2026-12-08)
- Details: all three do a single fetch and return isCompleteSnapshot true unconditionally. RSS/Atom and many JSON endpoints are windows (latest N), not inventories. With the closure rule, items that simply roll out of the window are closed as if removed. Distinct root cause from BUG-002 (no truncation cap involved).
- Impact: recurring silent closure of still-open jobs from every windowed feed source; they vanish from the default list until they reappear.

## BUG-054 - [P3] SmartRecruiters falls back to page length when totalFound is invalid, marking one page complete
- Area: connectors
- Location: server/connectors/smartrecruiters/index.ts:227-233, 627-648
- Found by: round-1 / server-connectors
- Status: fixed (fix cycle 2026-12-08)
- Details: readPostingsPayload substitutes parsed.content.length when totalFound is missing/non-finite; fetch then sees offset >= totalFound and sets coveredTotal true.
- Impact: if the API omits/renames totalFound, a multi-page board is ingested as complete and unlisted postings are closed; the API change is hidden instead of surfacing MALFORMED_RESPONSE.

## BUG-055 - [P3] Deferred detail enrichment never happens; the same leading slice is re-fetched every run
- Area: connectors
- Location: server/connectors/workable/index.ts:307-310, 665; smartrecruiters/index.ts:382-385, 792; bamboohr/index.ts:267-270, 656; breezy/index.ts:255-258, 674; phenom/index.ts:467-469, 958-961
- Found by: round-1 / server-connectors
- Status: fixed (fix cycle 2026-12-08)
- Details: items beyond the detail cap are tagged detailDeferred "for a later pass", but no later pass exists; next refresh rebuilds targets in list order and enriches the same first N.
- Impact: for large boards most jobs permanently lack descriptions (and detail-derived dates/location) despite metadata claiming enrichment is pending. Phenom's default cap is 150.

## BUG-056 - [P3] parseRecipeDate's epoch-seconds branch can never succeed
- Area: connectors
- Location: server/connectors/scrape-recipe/index.ts:905-919; server/connectors/utils.ts:271-281
- Found by: round-1 / server-connectors
- Status: fixed (fix cycle 2026-12-08)
- Details: the parser accepts 10-13 digit numbers and passes them to parseEpochMsToIso, which rejects anything below 788,918,400,000 (1995) as "seconds instead of ms"; every 10-digit epoch is rejected and the fallback parsers fail on bare numbers.
- Impact: recipe items with epoch-second dates silently lose employerPostedAt (freshness sorting/filters), with no error.

## BUG-057 - [P3] JSON-LD JobPosting nested in an ItemList (or non-@graph container) is not collected
- Area: connectors
- Location: server/connectors/generic-careers/index.ts:95-123
- Found by: round-1 / server-connectors
- Status: fixed (fix cycle 2026-12-08)
- Details: collectSchemaJobPostings recurses only into arrays and @graph; the common {"@type":"ItemList","itemListElement":[{"item":{"@type":"JobPosting"}}]} shape yields zero postings.
- Impact: valid JSON-LD career pages are rejected as UNSUPPORTED_STRUCTURE; sources stay failing/disabled and jobs are lost to discovery.

## BUG-058 - [P2] Application notifications link to a route that does not exist
- Area: components/shell
- Location: components/shell/notification-bell.tsx:136-138; route set app/(workspace)/applications/page.tsx (no [id] segment)
- Found by: round-1 / app-pages-shell
- Status: fixed (fix cycle 2026-12-08)
- Details: notificationHref's default branch (due_followup, stale_application, interview_scheduled, offer_deadline) returns /applications/<id>, but the app only has /applications with an applicationId query param.
- Impact: clicking these notifications lands on a 404 instead of the application.

## BUG-059 - [P2] SSE leader survives a bfcache restore with a closed EventSource and keeps claiming leadership
- Area: components/shell
- Location: components/shell/sse-provider.tsx:457-465, 319-328, 379-381, 189-202, 469-481
- Found by: round-1 / app-pages-shell
- Status: fixed (fix cycle 2026-12-08)
- Details: pagehide closes the EventSource but leaves leaderActive and the heartbeat running; there is no pageshow reopen, and lower-id heartbeats make other tabs relinquish leadership.
- Impact: after restoring from bfcache, live updates can silently die app-wide until a reload.

## BUG-060 - [P3] /settings?tab=sources deep links never open the Job Sources tab
- Area: components/shell
- Location: components/shell/notification-bell.tsx:128; app/(workspace)/settings/page.tsx:5; features/settings/settings-workbench.tsx:1903; also features/overview/overview-workbench.tsx:1079, 1600
- Found by: round-1 / app-pages-shell
- Status: fixed (fix cycle 2026-12-08)
- Details: producers link to the Job Sources tab, but the settings page passes no searchParams and the Tabs component is uncontrolled with defaultValue "ai".
- Impact: the link silently opens the wrong tab.

## BUG-061 - [P3] Job detail pages highlight "Overview" in the nav and title
- Area: components/shell
- Location: components/shell/nav-items.ts:68-76; components/shell/workspace-shell.tsx:152, 247-249
- Found by: round-1 / app-pages-shell
- Status: fixed (fix cycle 2026-12-08)
- Details: resolveNavItem falls back to the Overview item for /jobs/[id], so both the active nav state and the top-bar h1 say Overview on a job page.
- Impact: misleading navigation state and page title.

## BUG-062 - [P3] Dynamic route params are decoded twice
- Area: app pages
- Location: app/(workspace)/jobs/[id]/page.tsx:9; app/(workspace)/resumes/[id]/page.tsx:11
- Found by: round-1 / app-pages-shell
- Status: fixed (fix cycle 2026-12-08)
- Details: Next.js already decodes route params, and the pages call decodeURIComponent again.
- Impact: ids containing a literal % sequence throw URIError or resolve to the wrong resource.

## BUG-063 - [P3] SSE leader failover drops events emitted during the takeover gap
- Area: components/shell
- Location: components/shell/sse-provider.tsx:217-330; app/api/events/route.ts:149-152
- Found by: round-1 / app-pages-shell
- Status: fixed (fix cycle 2026-12-08)
- Details: the new leader opens the stream without Last-Event-ID; the ready handler only calls markConnected; the server starts the cursor at the latest event, so events emitted between the old leader's close and the new subscription are never replayed.
- Impact: missed task/resource events immediately after a leader change; UI can stay stale until the next event.

## BUG-064 - [P3] Notification polling can overwrite fresher state after read/dismiss
- Area: components/shell
- Location: components/shell/notification-bell.tsx:182-214, 232-254, 277-283, 303-344
- Found by: round-1 / app-pages-shell
- Status: fixed (fix cycle 2026-12-08)
- Details: load/applyPayload have no sequencing or abort; a poll response that started before a mark-read/dismiss can land after it and restore the old unread state (45s interval, focus and visibility triggers).
- Impact: dismissed/read notifications flicker back until the next poll.

## BUG-065 - [P3] Racy "download in progress" guard allows concurrent embedding downloads
- Area: app/api
- Location: app/api/settings/embeddings/download/route.ts:65, 108, 149
- Found by: round-1 / api-routes
- Status: fixed (fix cycle 2026-12-08)
- Details: the in-progress flag is checked before `await import(...)` and set only after, so two concurrent POSTs both proceed to download/load the model into the same cache dir; the first finisher clears the flag for the second.
- Impact: corrupt/partial model cache or duplicated multi-GB downloads under a double click or retry.

## BUG-066 - [P3] Unbounded request bodies are buffered before size checks
- Area: app/api
- Location: app/api/restore/route.ts, app/api/restore/validate/route.ts, app/api/sources/import-csv/route.ts, app/api/profile/import/route.ts, app/api/jobs/_helpers.ts (parseJsonBody)
- Found by: round-1 / api-routes
- Status: fixed (fix cycle 2026-12-08)
- Details: handlers call formData()/text()/json() and only then enforce limits; a local multi-GB request is fully buffered in memory.
- Impact: OOM/DoS of the local server instead of a 413. Local-only threat model limits severity.

## BUG-067 - [P3] State-changing GET /api/notifications?refresh=1 has no origin check
- Area: app/api
- Location: app/api/notifications/route.ts:23-25 (refreshNotifications)
- Found by: round-1 / api-routes
- Status: fixed (fix cycle 2026-12-08)
- Details: a GET with refresh=1 performs a write via refreshNotifications; GETs are not checked by guardMutation, so a cross-site request could trigger it. Host check still applies (checkLocalGet).
- Impact: cross-origin GET can mutate notification state (low blast radius).

## BUG-068 - [P3] Error mapping inconsistencies: raw internals echoed; CSV import labels every failure 400
- Area: app/api
- Location: app/api/jobs/_helpers.ts (handleJobError catch-all); app/api/sources/import-csv/route.ts:73-85
- Found by: round-1 / api-routes
- Status: fixed (fix cycle 2026-12-08)
- Details: the catch-all mapping can surface raw internal error messages to the client, and the CSV import catch turns any failure (including DB errors) into a 400 with the raw message.
- Impact: misleading status codes and internal detail leakage to the local client.

> Extension of BUG-062: the same double decodeURIComponent also exists at app/api/backups/[filename]/route.ts:17 and app/api/backups/[filename]/download/route.ts:22 (a filename containing %xx becomes unreachable or throws URIError -> 500).

## BUG-069 - [P1] Confirm dialog's explicit material exclusions are ignored in the frozen submission snapshot
- Area: services/applications
- Location: server/services/applications.ts:1320-1376; caller features/applications/confirm-applied-dialog.tsx:109-113
- Found by: round-1 / services-applications
- Status: fixed (fix cycle 2026-12-08)
- Details: coverLetterId null falls into the else branch that auto-selects the latest cover letter, and answerIds [] falls into the else branch that selects all answers. The service cannot distinguish "unspecified" (undefined) from "explicitly none" (null/[]), so unchecking items in the confirmation dialog still freezes them into the snapshot.
- Impact: the immutable submission record claims materials were submitted that the user explicitly excluded.

## BUG-070 - [P1] Re-transitioning to applied overwrites the immutable submission snapshot
- Area: services/applications
- Location: server/services/applications.ts:1282-1438, 1442-1449; reachable from features/applications/applications-workbench.tsx:262-269, 954-959
- Found by: round-1 / services-applications
- Status: fixed (fix cycle 2026-12-08)
- Details: the status dropdown allows applied from any status (e.g. interviewing). On re-apply the whole snapshot object is regenerated with confirmedAt = now and nextSnapshotJson/Hash are overwritten unconditionally. nextAppliedAt = input.appliedAt?.trim() || existing.appliedAt || nowIso, so the original date survives only if the caller omits appliedAt.
- Impact: the audit record the spec requires to be immutable (hash, contents, confirmation time) is destroyed by a routine status change; the snapshot may also reference materials different from the real submission.

## BUG-071 - [P2] dedupeApplicationAnswerRows keeps stale map entries and silently drops answers
- Area: services/applications
- Location: server/services/applications.ts:225-243
- Found by: round-1 / services-applications
- Status: fixed (fix cycle 2026-12-08)
- Details: when a row is replaced, the old row's other map entry is not updated/removed, so a later duplicate of that key is treated as already seen and dropped.
- Impact: answers silently disappear during dedupe.

## BUG-072 - [P2] Non-Latin question text normalizes to an empty key
- Area: services/applications
- Location: server/services/applications.ts:187-193, 227-229; server/services/answer-bank.ts:91-98, 156-159, 207-214, 355-363
- Found by: round-1 / services-applications
- Status: fixed (fix cycle 2026-12-08)
- Details: normalizeAnswerPromptText strips everything outside [a-z0-9], so a valid question in a non-Latin script becomes "". The empty key is then used unguarded in dedupe maps (answers collapse), bank save/update throws for valid non-Latin questions, and an empty search query silently disables search.
- Impact: non-English users lose answers and cannot save/search the answer bank.

## BUG-073 - [P2] "Latest resume version" is ordered by per-draft versionNumber across drafts
- Area: services/applications
- Location: server/services/applications.ts:790-800, 1286-1296, 2803-2815
- Found by: round-1 / services-applications
- Status: fixed (fix cycle 2026-12-08)
- Details: versionNumber is only unique per draft, but all three queries order by it across every version of the job. A newer version from another draft with a lower number is skipped; the wrong version can be auto-attached to a submission or exported in the packet.
- Impact: wrong resume attached/exported.

## BUG-074 - [P2] Offer-deadline notification disappears exactly on the deadline day
- Area: services/notifications
- Location: server/services/notifications.ts:340-359 (WHERE o.decision_deadline >= ? vs now.toISOString()); stored date-only by server/services/offers.ts:147-157
- Found by: round-1 / services-applications
- Status: fixed (fix cycle 2026-12-08)
- Details: decision_deadline is YYYY-MM-DD, compared against a full ISO timestamp: "2026-06-15" >= "2026-06-15T12:00:00.000Z" is false. The unit test inserts full timestamps, masking it.
- Impact: the deadline alert vanishes on the day it matters.

## BUG-075 - [P2] Notification dedupe keys include mutable state and obsolete notifications are never retracted
- Area: services/notifications
- Location: server/services/notifications.ts:278, 329, 379, 430, 492-532
- Found by: round-1 / services-applications
- Status: fixed (fix cycle 2026-12-08)
- Details: keys embed status/date/failure count, and refresh only upserts - nothing deletes or supersedes old rows.
- Impact: obsolete and duplicate notifications accumulate (e.g. one per status change or failure count).

## BUG-076 - [P2] Packet filenames can contain non-ASCII letters, which crash response header construction
- Area: services/applications
- Location: server/services/applications.ts:2672-2697, 3023; app/api/applications/[id]/packet/route.ts:34-44; app/api/jobs/[id]/packet/route.ts:96-107
- Found by: round-1 / services-applications
- Status: fixed (fix cycle 2026-12-08)
- Details: sanitizePacketComponent keeps \p{L} (Unicode letters), and the raw filename is put into Content-Disposition/X-Packet-Files; non-Latin company/title names produce invalid header characters.
- Impact: packet export throws for jobs with e.g. CJK or accented-ligature names.

## BUG-077 - [P3] Offer timeline note labels an annualized total with the original pay period
- Area: services/offers
- Location: server/services/offers.ts:303-314
- Found by: round-1 / services-applications
- Status: fixed (fix cycle 2026-12-08)
- Details: the note uses SALARY_PERIOD_LABELS[input.period] while the amount shown is annualized.
- Impact: misleading "per month" label on a yearly number.

## BUG-078 - [P3] appliedAt is stored without date validation
- Area: services/applications
- Location: server/services/applications.ts:122, 1283
- Found by: round-1 / services-applications
- Status: fixed (fix cycle 2026-12-08)
- Details: the schema only checks length <= 64 and the raw trimmed string is stored; no Date.parse.
- Impact: an invalid appliedAt poisons sorting, analytics and the frozen snapshot.

## BUG-079 - [P3] Weekly trend skips response/interview/offer events when the application has no applied timestamp
- Area: services/analytics
- Location: server/services/analytics.ts:612-637
- Found by: round-1 / services-applications
- Status: fixed (fix cycle 2026-12-08)
- Details: response/interview/offer bucketing is nested under if (stage.appliedAtMs !== null).
- Impact: funnel/trend undercounts applications that were never marked applied.

## BUG-080 - [P3] Cover-letter generation overwrites concurrent user edits and resets them to generated
- Area: services/applications
- Location: server/services/applications.ts:1735-1750, 1819-1834
- Found by: round-1 / services-applications
- Status: fixed (fix cycle 2026-12-08)
- Details: the existing row is read before the awaited AI generation, then content and userEditedState are written unconditionally.
- Impact: edits typed while generation runs are lost and the edited state is reset.

## BUG-081 - [P1] Unsaved edits are marked clean before awaited saves, so a failed save silently loses them
- Area: features/resume-builder
- Location: features/resume-builder/resume-studio.tsx:1298-1303 (syncClaimEvidence), 1398-1402 (handleCreateVersion), 1472-1476 (handleExport), 1702-1706 (handleApplyProposedContent), 1824-1828 (handleRetailorWithPersona)
- Found by: round-1 / features-career-resume
- Status: fixed (fix cycle 2026-12-08)
- Details: each handler clears the autosave timer and sets isDirtyRef.current = false BEFORE awaiting updateResumeDraft. On failure nothing restores the dirty flag or the timer, so the edit is never retried and is dropped on navigation/SSE reload/tab close.
- Impact: silent loss of user edits when a save request fails.

## BUG-082 - [P2] Autosave is blocked for all edits while any bullet is empty
- Area: features/resume-builder
- Location: features/resume-builder/resume-studio.tsx:1114-1119, 369-375, 183-196
- Found by: round-1 / features-career-resume
- Status: fixed (fix cycle 2026-12-08)
- Details: the autosave gate checks hasEmptyBulletText, but sanitizeStructuredContentForApi strips empty bullets before sending anyway.
- Impact: while a bullet is being edited to empty, no edits autosave - increasing the chance of loss.

## BUG-083 - [P2] Claim PATCH contract mismatch: client verificationStatus is ignored
- Area: features/resume-builder
- Location: features/resume-builder/resume-studio.tsx:1310-1383; app/api/resumes/[id]/claims/[claimId]/route.ts:39-50; server/services/resumes.ts:2334-2369
- Found by: round-1 / features-career-resume
- Status: fixed (fix cycle 2026-12-08)
- Details: the client sends verificationStatus but the server derives it only from userEditedState. Detaching the last evidence from a verified claim always 400s (EVIDENCE_REQUIRED_FOR_VERIFICATION), and attaching a fact cannot mark a generated claim verified although the drawer shows it verified.
- Impact: evidence editing is broken for verified claims; UI and server disagree.

## BUG-084 - [P2] Overlapping autosaves can apply stale responses
- Area: features/resume-builder
- Location: features/resume-builder/resume-studio.tsx:1052-1067, 1120-1123
- Found by: round-1 / features-career-resume
- Status: fixed (reopened item closed 2026-12-08: reload now compares edit/save epochs via `isReloadPayloadStale` and only refreshes preview data when stale)
- Details: persistSnapshot applies every response, and the timer starts a new save without tracking the in-flight one.
- Impact: an older response can overwrite newer local state.

## BUG-085 - [P2] Unmount/beforeunload flush uses a keepalive body with no size limit and swallows failures after clearing dirty
- Area: features/resume-builder
- Location: features/resume-builder/resume-studio.tsx:1018-1050
- Found by: round-1 / features-career-resume
- Status: fixed (fix cycle 2026-12-08)
- Details: keepalive requests are capped by the browser (64KiB); larger resume payloads fail, and the failure is swallowed after isDirtyRef was cleared.
- Impact: edits lost on tab close for larger resumes.

## BUG-086 - [P2] Persona selection has no request ordering; a late detail response can be used for another persona
- Area: features/career-profile
- Location: features/career-profile/career-profile-workbench.tsx:119-144, 200-212, 289-295
- Found by: round-1 / features-career-resume
- Status: fixed (fix cycle 2026-12-08)
- Details: handleSelectPersona and refreshPersonas both set detail without checking which persona the response belongs to.
- Impact: the variants panel can display and edit another persona's items.

## BUG-087 - [P2] Persona curation is a read-modify-write on a full-list PUT, so rapid toggles lose updates
- Area: features/career-profile
- Location: features/career-profile/career-profile-workbench.tsx:214-265; server/services/personas.ts:791-809
- Found by: round-1 / features-career-resume
- Status: fixed (fix cycle 2026-12-08)
- Details: currentItems is built from activePersonaDetail and PUTs the whole list; the server does delete-all + insert in a transaction. Two overlapping toggles each send a stale full list.
- Impact: lost curation toggles; after a persona-selection race, one persona's items can be written into another.

## BUG-088 - [P2] Switching search profiles has no request ordering; Save can write A's form into B
- Area: features/search-profiles
- Location: features/search-profiles/search-profiles-workbench.tsx:412-439, 530-533
- Found by: round-1 / features-career-resume
- Status: fixed (fix cycle 2026-12-08)
- Details: a slow detail response for profile A can land after selecting B and leave A's form under B's selection.
- Impact: saving writes the wrong strategy into the wrong profile.

## BUG-089 - [P2] Creating a new search profile is non-atomic
- Area: features/search-profiles
- Location: features/search-profiles/search-profiles-workbench.tsx:566-587
- Found by: round-1 / features-career-resume
- Status: fixed (fix cycle 2026-12-08)
- Details: if adding staged skills fails after the profile was created, the UI stays in "new" mode while the profile exists; retrying duplicates it.
- Impact: duplicate profiles and confusing state.

## BUG-090 - [P2] Settings forms are editable and saveable before settings load (or after a failed load)
- Area: features/settings
- Location: features/settings/settings-workbench.tsx:1088-1100, 1172-1214, 1234-1445
- Found by: round-1 / features-career-resume
- Status: fixed (fix cycle 2026-12-08)
- Details: defaults are applied even when the load failed, and save buttons stay enabled; saving PUTs those defaults over persisted settings.
- Impact: one save after a failed load wipes the user's real settings.

## BUG-091 - [P3] Optimistic rollback restores a whole stale list snapshot
- Area: features/search-profiles
- Location: features/search-profiles/search-profiles-workbench.tsx:710-764; exclusions-panel.tsx:154-201
- Found by: round-1 / features-career-resume
- Status: fixed (fix cycle 2026-12-08)
- Details: on failure the entire previous list is restored, clobbering other successful operations that completed meanwhile.
- Impact: UI reverts persisted changes.

## BUG-092 - [P3] Profile-scoped panels keep the previous profile's data when profileId changes
- Area: features/search-profiles
- Location: features/search-profiles/exclusions-panel.tsx:74-115; skill-gap-panel.tsx:34-76
- Found by: round-1 / features-career-resume
- Status: fixed (fix cycle 2026-12-08)
- Details: no reset/key on profile change; old rows render until the new load resolves (and stay on error).
- Impact: wrong profile's exclusions/skill gap displayed.

## BUG-093 - [P3] Master-resume picker load failures are swallowed and presented as "no matching bullets"
- Area: features/resume-builder
- Location: features/resume-builder/resume-studio.tsx:1519-1536, 1724-1746
- Found by: round-1 / features-career-resume
- Status: fixed (fix cycle 2026-12-08)
- Details: listBulletVariants().catch(() => []) and getPersonaExcludedItemKeys(...).catch(() => []) hide errors; a personas list failure is ignored.
- Impact: misleading empty state; persona exclusions silently skipped (could offer excluded items).

## BUG-094 - [P3] After restore/reset only part of the client state is refreshed
- Area: features/settings
- Location: features/settings/backup-restore-panel.tsx:459-522; settings-workbench.tsx:533-550, 1166-1170, 1790-1794
- Found by: round-1 / features-career-resume
- Status: fixed (fix cycle 2026-12-08)
- Details: restore/reset success refreshes only some panels (Adzuna loads once, MCP data not refreshed).
- Impact: stale settings shown after restore/reset until reload.

## BUG-095 - [P3] A second resume import can run while the first is still processing
- Area: features/career-profile
- Location: features/career-profile/import-review-panel.tsx:462-542, 1204-1215, 1238-1256
- Found by: round-1 / features-career-resume
- Status: fixed (fix cycle 2026-12-08)
- Details: handleFileUpload has no importing guard and the drop zone stays active; only the button is disabled.
- Impact: concurrent imports race on shared state.

## BUG-096 - [P1] Restore rollback destroys the failing target's original data
- Area: services/backup
- Location: server/services/backup.ts:888-901 (replaceDirectoryWithRollback), 1003-1020 (swap loop), 1070-1073 (finally deletes rollbackDir)
- Found by: round-1 / server-platform
- Status: fixed (fix cycle 2026-12-08)
- Details: replaceDirectoryWithRollback renames live -> rollback, then copies staged content. The caller pushes the target onto `swapped` only after it returns. If the copy throws, that target's original data is still in rollbackDir but is not restored, and the finally deletes rollbackDir. The recovery path can also open an empty/partial database and finish maintenance on it.
- Impact: a failed restore (disk full, permissions) can destroy the live database/documents/exports; only the pre-restore backup allows manual recovery.

## BUG-097 - [P2] DNS-rebinding SSRF in safeFetchPublicUrl
- Area: server/security
- Location: server/security/ssrf.ts:428, 439-445 (same for redirect hops)
- Found by: round-1 / server-platform
- Status: fixed (reopened item closed 2026-12-08: the provider only forwards an explicitly injected fetch; the production path uses the pinned-DNS transport)
- Details: the validated resolved addresses are discarded and fetch resolves the hostname again, so an attacker-controlled host can resolve to a public IP during validation and to loopback/private/metadata afterward (TOCTOU).
- Impact: SSRF to internal services via DNS rebinding. Note: Chromium path is separately covered by BUG-051.

## BUG-098 - [P2] Maintenance state has no crash recovery, so the app can stay frozen forever
- Area: services/maintenance
- Location: server/services/maintenance.ts:199-205, 374-415; no startup reconciliation in server/db/client.ts:1192-1201
- Found by: round-1 / server-platform
- Status: fixed (fix cycle 2026-12-08)
- Details: if the process dies during restore/reset, system_maintenance stays in restoring/resetting; nothing reconciles it at startup.
- Impact: worker frozen and all future restores blocked until the DB is edited manually.

## BUG-099 - [P3] pdf.js loading-task leak on failed preview parse
- Area: server/documents
- Location: server/documents/preview-cache.ts (pdf.js loading task)
- Found by: round-1 / server-platform
- Status: fixed (fix cycle 2026-12-08)
- Details: the loading task is not destroyed when parsing fails.
- Impact: leaked pdf.js workers/memory across failed previews.

## BUG-100 - [P3] Cross-origin redirect forwards headers/body
- Area: server/security
- Location: server/security/ssrf.ts (redirect handling)
- Found by: round-1 / server-platform
- Status: fixed (fix cycle 2026-12-08)
- Details: on a cross-origin redirect hop the request headers (and for some methods the body) are forwarded to the new origin.
- Impact: sensitive headers can leak to an unrelated origin.

## BUG-101 - [P3] MCP prepare_application mutates before status validation
- Area: server/mcp
- Location: server/mcp/server.ts (prepare_application)
- Found by: round-1 / server-platform
- Status: fixed (fix cycle 2026-12-08)
- Details: side effects happen before the application status check, so a rejected call can still have mutated state.
- Impact: unexpected writes from invalid MCP calls.

## BUG-102 - [P3] Maintenance promotion vs worker claim TOCTOU
- Area: services/maintenance
- Location: server/services/maintenance.ts (promotion vs claim)
- Found by: round-1 / server-platform
- Status: fixed (fix cycle 2026-12-08)
- Details: a worker can claim a task in the window between maintenance being requested and being promoted to blocking.
- Impact: a task runs during restore/reset.

## BUG-103 - [P3] Worker health is misleading during >60s tasks
- Area: worker health
- Location: worker health reporting
- Found by: round-1 / server-platform
- Status: fixed (fix cycle 2026-12-08)
- Details: health is derived from heartbeat/progress age; long-running tasks without progress updates look unhealthy even though they are running.
- Impact: false "worker unhealthy" warnings.

## BUG-104 - [P3] Query-secret redaction gaps
- Area: server/security
- Location: server/security/redaction.ts
- Found by: round-1 / server-platform
- Status: fixed (fix cycle 2026-12-08)
- Details: secrets passed as query parameters in some shapes are not redacted from logs/errors.
- Impact: credential leakage into logs.

## BUG-105 - [P1] Right-aligned entry dates/locations are misread as multi-column prose, failing parse integrity
- Area: services/ats
- Location: server/services/ats/parse-integrity.ts:21-22, 83-89, 139-149
- Found by: round-1 / services-matching-ats
- Status: fixed (fix cycle 2026-12-08)
- Details: right-aligned meta text that the short regex does not recognize is treated as prose; with 3+ entry bands the gap/spans-midline heuristic sets columnBleedDetected, the parse gate fails, and the ATS evaluation becomes "mismatch".
- Impact: clean single-column resumes are flagged as multi-column and rejected by the ATS engine.

## BUG-106 - [P1] Page-budget fitting during refinement silently deletes user-locked bullets and entries
- Area: services/ats
- Location: server/services/ats/refine.ts:1680-1688 (new call), 1763 (persist), 1415-1419 (claim deletion); root cause server/ai/resume-content-budget.ts:135-186
- Found by: round-1 / services-matching-ats
- Status: fixed (fix cycle 2026-12-08)
- Details: fitResumeToPageBudget trims bullets/entries purely by relevance score and ignores user_edited/user_verified state. On an accepted refinement pass the trimmed document is persisted and the corresponding resume_claims rows are deleted.
- Impact: user-edited or user-verified resume content is silently destroyed by an ATS refinement.

## BUG-107 - [P2] US state abbreviations are parsed as country codes
- Area: services/matching
- Location: server/services/matching.ts:390-397, 459-462 (COUNTRY_ALIASES at 224-233)
- Found by: round-1 / services-matching-ats
- Status: fixed (fix cycle 2026-12-08)
- Details: the last comma segment is treated as a country, and normalizeCountryCode falls back for two-letter codes: "San Francisco, CA" -> Canada, "Indianapolis, IN" -> India, "Austin, TX" -> TX.
- Impact: country/region location preferences never match and locationHard excludes the jobs.

## BUG-108 - [P2] Years-of-experience requirement is "supported" by unrelated tenure
- Area: services/matching
- Location: server/services/matching.ts:1244-1247, 1253-1261
- Found by: round-1 / services-matching-ats
- Status: fixed (fix cycle 2026-12-08)
- Details: when a skill matched outside an experience entry, the total years check uses unrelated tenure.
- Impact: candidates appear qualified for requirements they do not meet (and vice versa).

## BUG-109 - [P2] Empty must-have/preferred groups score 100 and feed the fixed-weight composite
- Area: services/ats
- Location: server/services/ats/lexical-bm25.ts:222-223, 356-359; evaluator.ts:665-681
- Found by: round-1 / services-matching-ats
- Status: fixed (fix cycle 2026-12-08)
- Details: requiredScore/preferredScore default to 100 when a group has no items, and those feed the 35%/15% composite weights.
- Impact: jobs with no extracted requirements score as if perfectly matched.

## BUG-110 - [P3] Parse-gate failure is overwritten by skill-gap diagnosis
- Area: services/ats
- Location: server/services/ats/evaluator.ts:472-517, 540-542
- Found by: round-1 / services-matching-ats
- Status: fixed (fix cycle 2026-12-08)
- Details: the later skill-gap recommendation replaces the parse-integrity recommendation.
- Impact: the user sees a misleading "improve skills" message instead of a parse/format problem.

## BUG-111 - [P3] Company-age guard in years extraction can never fire
- Area: services/seniority
- Location: server/services/seniority.ts:118-119
- Found by: round-1 / services-matching-ats
- Status: fixed (fix cycle 2026-12-08)
- Details: the guard condition is unreachable given how the value is computed.
- Impact: implausible years (from founded-year mentions) are not filtered.

## BUG-112 - [P3] Hyphenated city names are split as location separators
- Area: services/matching
- Location: server/services/matching.ts:437
- Found by: round-1 / services-matching-ats
- Status: fixed (fix cycle 2026-12-08)
- Details: the separator split includes "-", so "Winston-Salem" or "Baden-Württemberg" become two segments.
- Impact: wrong city/region parsing and location mismatches.

## BUG-113 - [P3] New Hampshire is stored as "newhampshire"
- Area: services/matching
- Location: server/services/matching.ts:277
- Found by: round-1 / services-matching-ats
- Status: fixed (fix cycle 2026-12-08)
- Details: the state name is normalized without the space while lookups use the spaced form.
- Impact: New Hampshire locations never match.

## BUG-114 - [P3] "Remote - Worldwide" is not unrestricted when the job has a country code
- Area: services/matching
- Location: server/services/matching.ts:446-452
- Found by: round-1 / services-matching-ats
- Status: fixed (fix cycle 2026-12-08)
- Details: isUnrestrictedRemote returns early false when a country code is present, even for worldwide phrasing.
- Impact: globally remote jobs are excluded by country-restricted profiles.

## BUG-115 - [P3] AI refinement can re-introduce facts excluded by the draft's persona
- Area: services/ats
- Location: server/services/ats/refine.ts:1642-1647, 2018-2024, merge at 1194-1316 (deterministic pass checks at 524-528, 742, 780, 912, 996, 1044, 1112)
- Found by: round-1 / services-matching-ats
- Status: fixed (fix cycle 2026-12-08)
- Details: the deterministic pass applies persona exclusions but the AI merge path does not re-check them.
- Impact: a persona's excluded facts can reappear in the refined resume.

## BUG-116 - [P3] AI bullet merge leaves user-locked bullets with stale sortOrder
- Area: services/ats
- Location: server/services/ats/refine.ts:1248-1263
- Found by: round-1 / services-matching-ats
- Status: fixed (fix cycle 2026-12-08)
- Details: locked bullets are kept by reference while the merged list is renumbered, leaving duplicate/stale sortOrder values.
- Impact: unstable bullet ordering in the rendered resume.

## BUG-117 - [P2] Skill-gap counts requirement mentions as jobs, so share exceeds 100%
- Area: services/skill-gap
- Location: server/services/skill-gap.ts:281-298, 328-336; data shape from server/ai/workflows/analyze-job.ts:723-796; server/db/schema/jobs.ts:453-456
- Found by: round-1 / services-resumes-profile
- Status: fixed (fix cycle 2026-12-08)
- Details: aggregate.count increments per requirement row, while frequency divides by distinct jobs. A job can store several rows with the same normalizedSkill (dedupe is by signature, and there is no unique (job_id, normalized_skill)).
- Impact: frequency > 100% and "Requested by 2 of 1 matching job"; misleading learn-next ranking in the skill-gap panel.

## BUG-118 - [P2] Persona bullet-variant metric guard accepts a fabricated currency magnitude
- Area: services/personas
- Location: server/services/personas.ts:912-914; same copied logic at server/ai/schemas/resume-generation.ts:640-642
- Found by: round-1 / services-resumes-profile
- Status: fixed (fix cycle 2026-12-08)
- Details: for a `$2M` token, candidates include the bare "2m" whenever a currency exists, and "2" whenever the corpus merely contains "$" and "2" anywhere (e.g. "2 reports", "$5"). So "$2M" passes if the parent corpus contains "2M users" without any dollar figure.
- Impact: fabricated currency metrics pass validation, and variants default to verified, so they flow into tailored resumes.

> Extension of BUG-017: services-resumes-profile independently found the exclusion-after-LIMIT/OFFSET pagination bug at server/services/jobs.ts:2200-2247, 2292-2305, 2377 (same root cause, no new entry).

## BUG-119 - [P3] Skill-gap treats rejected/archived skills as covered
- Area: services/skill-gap
- Location: server/services/skill-gap.ts:167-173, 261-262
- Found by: round-1 / services-resumes-profile
- Status: fixed (fix cycle 2026-12-08)
- Details: all careerSkills rows are loaded with no verificationStatus filter.
- Impact: a rejected or unverified skill hides a real gap.

## BUG-120 - [P3] Skill-gap ignores orphaned requirements and user priority overrides
- Area: services/skill-gap
- Location: server/services/skill-gap.ts:224-232, 282-283
- Found by: round-1 / services-resumes-profile
- Status: fixed (fix cycle 2026-12-08)
- Details: the raw jobRequirements query ignores overrideState/candidateResponse and uses the stored priority.
- Impact: the gap analysis contradicts what the job detail shows the user.

## BUG-121 - [P3] Source exclusions never match in job search
- Area: services/exclusions
- Location: server/services/exclusions.ts:266-270; server/services/jobs.ts:2292-2302 (sourceId not passed), 1930-1939
- Found by: round-1 / services-resumes-profile
- Status: fixed (fix cycle 2026-12-08)
- Details: the source branch requires job.sourceId and compares the raw rule value, but the matcher is called without sourceId even though j.primary_source_id is selected (contrast correct usage in overview.ts:1323-1330).
- Impact: "Never Show this source" rules silently do nothing in Discover.

## BUG-122 - [P3] Duplicate exclusion handling is inconsistent
- Area: services/exclusions
- Location: server/services/exclusions.ts:121-196; server/db/schema/ops.ts:166-171; app/api/search-profiles/[id]/exclusions/[exclusionId]/route.ts:22-58
- Found by: round-1 / services-resumes-profile
- Status: fixed (fix cycle 2026-12-08)
- Details: update does not re-check uniqueness (unique index -> 500 EXCLUSION_INTERNAL_ERROR), while create silently returns the existing row (which may be disabled).
- Impact: confusing failures and rules that appear created but are inactive.

## BUG-123 - [P3] Non-Latin exclusion values normalize to empty
- Area: services/exclusions
- Location: server/services/exclusions.ts:64-84, 113-120
- Found by: round-1 / services-resumes-profile
- Status: fixed (fix cycle 2026-12-08)
- Details: the normalizer strips all non-Latin letters; create rejects the empty value and containsNormalized returns false for pure non-Latin text.
- Impact: non-Latin exclusion rules cannot be created and never match.

## BUG-124 - [P3] Duplicate summary claim IDs are not rejected
- Area: services/resumes
- Location: server/services/resumes.ts:905-989; server/ai/schemas/resume-generation.ts:816-824
- Found by: round-1 / services-resumes-profile
- Status: fixed (fix cycle 2026-12-08)
- Details: claims are indexed by stableClaimId and the schema validates section/entry/bullet id uniqueness only, not summaryClaimId.
- Impact: summary claims collapse silently or the insert hits the resume_claims unique index.

## BUG-125 - [P3] Concurrent createOrTailorResumeDraft calls can create duplicate drafts
- Area: services/resumes
- Location: server/services/resumes.ts:1828-1847, 1920-1968; server/db/schema/applications.ts:104-107
- Found by: round-1 / services-resumes-profile
- Status: fixed (reopened item closed 2026-12-08: both now re-check inside a `BEGIN IMMEDIATE` transaction and update the concurrently created row)
- Details: check-then-insert with no unique index on job+profile and no transaction spanning both.
- Impact: two drafts for the same job/profile under concurrent requests.

## BUG-126 - [P3] Search-profile writes commit before match recomputation
- Area: services/search-profiles
- Location: server/services/search-profiles.ts:1153-1671; server/services/matching.ts:2543-2589
- Found by: round-1 / services-resumes-profile
- Status: fixed (fix cycle 2026-12-08)
- Details: the recompute runs after the write; a recompute failure returns an error even though the profile change was persisted.
- Impact: the user sees an error, retries, and may duplicate the change; matches stay stale.

## BUG-127 - [P3] updateResumeClaim can attach evidence from a different entry
- Area: services/resumes
- Location: server/services/resumes.ts:2313-2429; rule at server/ai/schemas/resume-generation.ts:747-788
- Found by: round-1 / services-resumes-profile
- Status: fixed (fix cycle 2026-12-08)
- Details: only catalog existence is checked, not validateEntryFactAttribution, so a claim can cite a fact from another entry.
- Impact: the service writes a document that its own validator would reject.

## BUG-128 - [P1] Content budget deletes heading-only sections (education, certifications, languages)
- Area: server/ai
- Location: server/ai/resume-content-budget.ts:248-254 (sectionHasContent), 294-295 (filter)
- Found by: round-1 / services-sources-new
- Status: fixed (fix cycle 2026-12-08)
- Details: sectionHasContent only counts summaryText, entry bullets, or skill groups. A section whose entries carry their content in heading/subheading (education without detail bullets, certifications, languages) is considered empty and filtered out of every document passed through applyResumeContentBudget - which now runs on every tailored resume.
- Impact: education, certifications and languages silently disappear from tailored resumes and saved drafts.

## BUG-129 - [P2] Compound role variants never match (Full Stack vs Fullstack, Front End vs Frontend)
- Area: services/role-matching
- Location: server/services/role-matching.ts:84-93, 153-173
- Found by: round-1 / services-sources-new
- Status: fixed (fix cycle 2026-12-08)
- Details: alias expansion handles only the hyphenated token form ("full-stack" -> "fullstack"/"full stack"), so "Fullstack Engineer" is rejected for target "Full Stack Engineer"; same for front end/frontend and back end/backend.
- Impact: valid matching roles are filtered out of discovery/overview/match.

## BUG-130 - [P2] URL/config changes keep stale ETag/Last-Modified validators
- Area: services/sources
- Location: server/services/source-repair.ts:1565-1579; server/services/source-csv-import.ts:799-812
- Found by: round-1 / services-sources-new
- Status: fixed (fix cycle 2026-12-08)
- Details: updating a source URL/config does not clear lastEtag/lastModified; the next fetch sends conditional headers for a different resource and can receive a 304, skipping ingestion.
- Impact: a repaired/retargeted source can keep returning "not modified" and never pick up its new content.

## BUG-131 - [P2] ATS re-detection is persisted without checking the board is live
- Area: services/sources
- Location: server/services/source-repair.ts:1437-1461, 1509-1592, detection at 776-816
- Found by: round-1 / services-sources-new
- Status: fixed (fix cycle 2026-12-08)
- Details: the repair plan is derived from detectAts scanning every URL in the HTML, then persisted; no live fetch validates the chosen board.
- Impact: a source can be reclassified to a dead/mistaken ATS board.

## BUG-132 - [P2] Re-import overwrites existing config metadata with explicit nulls
- Area: services/sources
- Location: server/services/source-csv-import.ts:544-597, 785-812
- Found by: round-1 / services-sources-new
- Status: fixed (fix cycle 2026-12-08)
- Details: buildCsvConfig emits every key (null when absent) and update merges {...existingConfig, ...config}, so a CSV row without those columns wipes previously detected metadata (e.g. detectedPlatform, verificationStatus, scrape recipe fields).
- Impact: re-importing a CSV degrades sources that were repaired/verified.

## BUG-133 - [P2] CSV update resets health but keeps failure counters and stale errors
- Area: services/sources
- Location: server/services/source-csv-import.ts:799-812
- Found by: round-1 / services-sources-new
- Status: fixed (fix cycle 2026-12-08)
- Details: the update sets healthState but leaves consecutiveFailures/lastError* intact.
- Impact: the UI shows a healthy source with stale error text, or inconsistent counters that affect auto-disable.

## BUG-134 - [P2] ReDoS from robots.txt patterns
- Area: services/sources
- Location: server/services/source-repair.ts:221-228, 277-323
- Found by: round-1 / services-sources-new
- Status: fixed (fix cycle 2026-12-08)
- Details: robots.txt (remote, up to 512KB) patterns are converted to regexes and tested against URLs; a crafted pattern can cause catastrophic backtracking.
- Impact: the worker/web process can hang while repairing a source that serves a malicious robots.txt.

## BUG-135 - [P2] Repair can throw UNIQUE constraint error when reclassifying
- Area: services/sources
- Location: server/services/source-repair.ts:1512-1515, 1565-1579
- Found by: round-1 / services-sources-new
- Status: fixed (fix cycle 2026-12-08)
- Details: reclassifying a greenhouse/acme row to rss_feed/acme collides with an existing rss_feed/acme row (unique index on type+identifier); the update throws.
- Impact: repair fails with a raw UNIQUE constraint error instead of a handled conflict.

## BUG-136 - [P3] Restricted-domain and robots checks cover only the first URL, not redirects
- Area: services/sources
- Location: server/services/source-repair.ts:340-391
- Found by: round-1 / services-sources-new
- Status: fixed (fix cycle 2026-12-08)
- Details: the checks run on the configured URL, then the fetch may follow redirects to a restricted host.
- Impact: repair can fetch a restricted/aggregator page via redirect.

## BUG-137 - [P3] Unterminated quote silently swallows the rest of the CSV
- Area: services/sources
- Location: server/services/source-csv-import.ts:44-100
- Found by: round-1 / services-sources-new
- Status: fixed (fix cycle 2026-12-08)
- Details: the parser accepts an unterminated quoted field and consumes the remainder of the file as one field.
- Impact: truncated imports with no error; most rows silently lost.

## BUG-138 - [P3] CSV line-ending handling: CRLF kept inside quotes, lone CR never splits rows
- Area: services/sources
- Location: server/services/source-csv-import.ts:51-82
- Found by: round-1 / services-sources-new
- Status: fixed (fix cycle 2026-12-08)
- Details: quoted CRLF is preserved in the value, and a lone CR (classic Mac) is not treated as a row separator.
- Impact: values with trailing \r (URL parsing failures) and single-row imports for CR files.

## BUG-139 - [P3] tokenizeKeywords keeps sentence punctuation, losing matches
- Area: server/ai
- Location: server/ai/relevance.ts:20-26
- Found by: round-1 / services-sources-new
- Status: fixed (fix cycle 2026-12-08)
- Details: the allowed character class keeps trailing "." and "," (e.g. "typescript." stays), so tokens at sentence ends never match the clean skill key.
- Impact: relevance scoring underweights skills mentioned at sentence ends.

## BUG-140 - [P3] Repair counts JSON-LD postings with a more permissive walker than the consuming connector
- Area: services/sources
- Location: server/services/source-repair.ts:539-549, 1316-1348
- Found by: round-1 / services-sources-new
- Status: fixed (fix cycle 2026-12-08)
- Details: countJobPostings walks JSON-LD differently from generic-careers' collector (which misses ItemList nesting, BUG-057), so repair can verify a source whose items the connector then fails to extract.
- Impact: "verified" sources that still return UNSUPPORTED_STRUCTURE.

## BUG-141 - [P2] Scheduled local backups toggle is persisted but nothing ever schedules a backup
- Area: services/settings
- Location: server/services/settings.ts:69, 153, 308-311; features/settings/settings-workbench.tsx:1298, 2421-2440. No consumer: worker/scheduler.ts only enqueues source.fetch; backup.create is enqueued only by app/api/backup/route.ts:36-44.
- Found by: round-2 / full-app-a
- Status: fixed (fix cycle 2026-12-08)
- Details: scheduledBackupsEnabled is stored and displayed but never acted on; backupRetentionCount only applies when a backup happens to be created.
- Impact: users enabling "Scheduled local backups" get none; the only backups are manual or pre_restore/pre_reset snapshots.

## BUG-142 - [P2] Deleting a search profile silently cascades away resume drafts, cover letters and application answers
- Area: services/search-profiles
- Location: server/services/search-profiles.ts:1374-1415; schema server/db/client.ts:514 (resume_drafts), 618 (cover_letters), 634 (application_answers); confirmation copy features/search-profiles/search-profiles-workbench.tsx:2670-2675
- Found by: round-2 / full-app-a
- Status: fixed (fix cycle 2026-12-08)
- Details: the delete service checks only the two RESTRICT relations; drafts (with claims/evidence), cover letters and answers cascade away in one statement. The dialog only mentions match runs and saved job states.
- Impact: irreversible loss of tailored materials the user did not intend to delete.

## BUG-143 - [P2] Deleting or merging career facts leaves dangling evidence references
- Area: services/profile
- Location: server/services/profile.ts:1483-1496, 1690-1703, 1880-1893, 2174-2202, 2317-2330, 2453-2466, 2572-2585; storage server/db/schema/applications.ts:146-162 (fact_id plain text, no FK); consumers server/services/resumes.ts:880-887, 2061-2066, 2775-2786; applications.ts:2017-2035, 2499-2513, 2859-2866
- Found by: round-2 / full-app-a
- Status: fixed (fix cycle 2026-12-08)
- Details: delete/merge paths never remap resume_claim_evidence, structured content refs, cover-letter evidence or frozen snapshots. buildVerifiedFactCatalog only includes existing verified facts, so any document citing a deleted fact fails validation. mergeSkills re-points evidence_links to the target but leaves claims pointing at the deleted source id.
- Impact: after deleting a fact or merging a skill, the job's draft can no longer autosave/edit until the stale ref is detached manually, old immutable versions can no longer be exported, and cover-letter/answer edits fail with a confusing factuality error.

## BUG-144 - [P3] AI-update apply path bypasses the resume page-budget guard
- Area: services/ats
- Location: server/services/ats/refine.ts:1926-2162 (proposeAiResumeUpdate); server/services/resumes.ts:2123-2239 (applyGroundedAiResumeContent)
- Found by: round-2 / full-app-a
- Status: fixed (fix cycle 2026-12-08)
- Details: mergeAiUpdateIntoDoc can replace every bullet (up to 8/entry) and append all addedSkills, and the result is persisted without fitResumeToPageBudget, unlike generation and the refine loop.
- Impact: applying a reviewed AI update can silently overflow the 1-2 page target.

## BUG-145 - [P3] embedded_json recipes with cursor pagination never advance past the first page
- Area: connectors
- Location: server/connectors/scrape-recipe/index.ts:1353, 1378-1394, 1417-1420
- Found by: round-2 / full-app-a
- Status: fixed (fix cycle 2026-12-08)
- Details: for embedded_json the page payload lives only in local variables, `parsed` is never assigned, so nextCursorValue(undefined, ...) returns null and the loop breaks after page 0. fetch() still reports complete (BUG-002).
- Impact: everything after page 1 is lost and then closed as removed.

## BUG-146 - [P3] JSON-LD postings without identifier/url on one page collide on externalId
- Area: connectors
- Location: server/connectors/generic-careers/index.ts:504-520; consumption server/services/jobs.ts:1272-1451
- Found by: round-2 / full-app-a
- Status: fixed (fix cycle 2026-12-08)
- Details: canonicalUrl falls back to entry.pageUrl and the hash fallback is unreachable, so multiple postings on one page share the same externalId; ingestion overwrites the same source record/canonical job for each.
- Impact: all but the last posting on such a page are silently lost and one job has mixed content.

## BUG-147 - [P3] Phenom returns cursor "0" for an empty page when totalHits > 0
- Area: connectors
- Location: server/connectors/phenom/index.ts:730-736, 759-763; worker/handlers/index.ts:544-556
- Found by: round-2 / full-app-a
- Status: fixed (fix cycle 2026-12-08)
- Details: with offset 0, zero jobs and non-zero totalHits, covered is false and nextCursor becomes "0", which the worker treats as a real cursor; it re-fetches until MAX_FETCH_PAGES (50) and marks the run partial.
- Impact: ~49 redundant requests per run and a permanently partial run.

## BUG-148 - [P3] One invalid persisted settings field silently reverts every setting to defaults in memory
- Area: services/settings
- Location: server/services/settings.ts:240-287
- Found by: round-2 / full-app-a
- Status: fixed (fix cycle 2026-12-08)
- Details: sections are merged individually, but the whole object is validated with a single safeParse; one invalid value makes getSettings return pure defaults for every caller (AI provider, caps, ATS threshold, discovery, MCP).
- Impact: a global silent settings reset; the next save from the UI (see BUG-090) persists the defaults over the real values.

## BUG-149 - [P3] Schedulable source-type lists drifted between Overview and the worker scheduler
- Area: services/overview
- Location: server/services/overview.ts:270-275, 1057-1070 vs worker/scheduler.ts:21-33
- Found by: round-2 / full-app-a
- Status: fixed (fix cycle 2026-12-08)
- Details: Overview's SCHEDULABLE_SOURCE_TYPES hardcodes only 4 types while the worker schedules 11; the lists diverge in both directions (rss/json missing from the worker list, 7 new types missing from Overview).
- Impact: wrong "next scheduled scan" ETA and schedulable count on Overview.

## BUG-150 - [P3] Manual import returns job detail hydrated without the requested search profile
- Area: services/jobs
- Location: server/services/jobs.ts:1913-1914 vs 2618-2634
- Found by: round-2 / full-app-a
- Status: fixed (reopened item closed 2026-12-08: the resource resolves the effective search profile before hydrating the detail)
- Details: ingestManualJob resolves the profile for exclusions but calls getJobDetail without options; with no searchProfileId, userJobState/application default to the first row of any profile.
- Impact: the drawer right after import shows another profile's Saved/Dismissed badge or application.

## BUG-151 - [P2] Command palette job search never returns any job result
- Area: components/shell
- Location: components/shell/command-palette.tsx:140-168; server response app/api/jobs/route.ts:117-146 -> server/services/jobs.ts:2200-2372
- Found by: round-2 / full-app-a
- Status: fixed (fix cycle 2026-12-08)
- Details: the filter drops every item lacking a literal `company` string, so jobResults is always empty and the Jobs group never renders while the UI advertises job search.
- Impact: Cmd+K job lookup is dead.

## BUG-152 - [P3] Resume delete dialog promises versions are preserved, but deletion is refused when a version exists
- Area: features/resume-builder
- Location: features/resume-builder/resumes-list-view.tsx:322-354; features/resume-builder/api.ts:214-227; server/services/resumes.ts:2515-2554; server/db/schema/applications.ts:164-201
- Found by: round-2 / full-app-a
- Status: fixed (fix cycle 2026-12-08)
- Details: the copy implies the draft is deleted while immutable versions survive, but the service returns 409 DRAFT_HAS_VERSIONS whenever any version exists (FK RESTRICT).
- Impact: misleading destructive-action copy; users get an error toast after confirming.

## BUG-153 - [P3] Discover list response lacks fields the client relies on, so duplicate/source badges never appear
- Area: services/jobs
- Location: server/services/jobs.ts:2200-2373; app/api/jobs/route.ts:117-146; features/job-discovery/api.ts:94-124; types.ts:1213-1251; discover-workbench.tsx:684-692, 1111-1144
- Found by: round-2 / full-app-a
- Status: fixed (fix cycle 2026-12-08)
- Details: the client reads primarySourceName, sourceCount, duplicateCandidateCount, hasDuplicateCandidates, pendingDuplicateCount and sources, but searchJobs never returns them; defaults are 0/false/1.
- Impact: duplicate review looks permanently empty and "Needs duplicate review" never shows even when proposed candidates exist; the source name is never shown in the ledger.

## BUG-154 - [P3] CLI argument tokenizer eats backslashes, mangling Windows paths
- Area: server/ai
- Location: server/ai/providers/cli-provider.ts:114-164; used by app/api/settings/hiring-agent/run/route.ts:220-243
- Found by: round-2 / full-app-a
- Status: fixed (fix cycle 2026-12-08)
- Details: outside single quotes a backslash always starts an escape, so C:\tools\agent.exe becomes C:toolsagent.exe. POSIX-style escaping is intended but Windows uses backslash as a separator.
- Impact: configured CLI/args templates with Windows paths silently resolve to non-existent executables/arguments.

## Extensions recorded in round 2 (full-app-a)
- BUG-130 also at server/services/sources.ts:658-672 (updateSource keeps lastEtag/lastModified after baseUrl/config edits).
- BUG-072 also at server/services/maintenance-cleanup.ts:69-75, 221-264: legacy cleanup collapses non-Latin answers into one duplicate group and then DELETES every row but the kept one.
- BUG-126 also at server/services/matching.ts:2644-2829 and search-profiles.ts:1153, 1517, 1623, 1671 (write commits before recompute; recompute failure returns 500 after the write).
- BUG-010 also at tests/ai-evals/matching-and-resume.eval.test.ts:1173, 1177 and tests/unit/slice4-matching.test.ts:159.
- BUG-041 also at app/api/settings/hiring-agent/run/route.ts:57-86 (execFile timeout sends SIGTERM once, no SIGKILL escalation).
- BUG-037 also at features/resume-builder/resumes-list-view.tsx:96-110 (every resource.updated event refetches /api/resumes).

## BUG-155 - [P2] Requirement evidence link selected by the user is validated, echoed back, and then silently discarded
- Area: app/api
- Location: app/api/jobs/[id]/requirements/[requirementId]/route.ts:28-32, 63-96, 106-123; server/services/matching.ts:141-150, 2644-2718; features/job-discovery/job-detail-view.tsx:673-739; features/job-discovery/api.ts:585-629
- Found by: round-2 / full-app-b
- Status: fixed (fix cycle 2026-12-08)
- Details: the route schema accepts evidenceLinkIds, validates them, and includes them in the JSON response, but the service call omits them and UpdateRequirementOverrideSchema has no evidence field; updateJobRequirementOverride persists only candidateResponse/userPriorityOverride/overrideState.
- Impact: the UI shows the evidence link as saved while nothing is stored; it is lost on reload.

## BUG-156 - [P3] AI-refined resume content is persisted as `verified`, unlike the sibling generation path's `needs_review`
- Area: services/ats
- Location: server/services/ats/refine.ts:1194-1266 (AI summary 1212/1223, AI bullets 1259) vs server/ai/workflows/generate-materials.ts:1252-1307
- Found by: round-2 / full-app-b
- Status: fixed (fix cycle 2026-12-08)
- Details: the same kind of model-written summary/bullets are marked needs_review in generation but verified in refinement.
- Impact: unreviewed AI content is treated as human-verified in the claims ledger and can flow onward as verified.

## Extensions recorded in round 2 (full-app-b)
- BUG-143 also at server/services/personas.ts:754-788: orphan career_persona_items rows (left by skill delete/merge) make every later persona-curation PUT fail with 404.
- BUG-053 also at server/connectors/adzuna/index.ts:353 (complete snapshot on a single search page).
- BUG-130 also at server/services/sources.ts (updateSource keeps ETag/Last-Modified).
- BUG-097 also at server/ai/providers/openai-compatible.ts (same DNS TOCTOU).
- BUG-041 also at app/api/settings/hiring-agent/run/route.ts (execFile timeout without SIGKILL).
- BUG-005 also at server/services/overview.ts source-type list drift (see BUG-149).
- BUG-121 also at server/services/jobs.ts quick-capture exclusion matcher.
- BUG-011 also at the unguarded packet PDF test.
- BUG-084 also at the resume-studio SSE reload race.

## BUG-157 - [P3] Frozen submission snapshot and packet accept materials from another search profile
- Area: services/applications
- Location: server/services/applications.ts:1320-1331, 1353-1376, 2782-2801, 2913-2942, 1152-1170
- Found by: round-3 / full-app-c
- Status: fixed (fix cycle 2026-12-08)
- Details: cover-letter and answer lookups filter only by jobId, and the packet/metadata paths validate versions the same way; the application's searchProfileId is never checked.
- Impact: another profile's cover letter/answers/version can be frozen into the immutable submission snapshot or exported packet.

## BUG-158 - [P3] source.fetch commits ingestion before run/source bookkeeping
- Area: worker
- Location: worker/handlers/index.ts:695-714 (ingest transaction), 754-832 (post-ingest bookkeeping + SSE), 880-1027 (catch)
- Found by: round-3 / full-app-c
- Status: fixed (fix cycle 2026-12-08)
- Details: ingestion commits in its own transaction; the following source_runs/job_sources update and SSE emit are separate. If that fails, the catch marks the run failed and increments consecutiveFailures (possibly auto-disabling the source) even though the ingest succeeded; a crash leaves the run running forever.
- Impact: healthy sources get marked failed/disabled after successful ingestion, and stuck "running" runs.

## BUG-159 - [P3] Overview "career facts need review" attention item can never render
- Area: features/overview
- Location: features/overview/types.ts:723-739; server/services/overview.ts:905-925, 1557-1609
- Found by: round-3 / full-app-c
- Status: fixed (fix cycle 2026-12-08)
- Details: the client reads profileNeedsReviewCount, but the overview service never produces that field.
- Impact: a real attention signal is permanently hidden.

## BUG-160 - [P3] Skill item labels bypass factuality validation
- Area: server/ai
- Location: server/ai/schemas/resume-generation.ts:906-924, 172-178; server/documents/resume-renderer.ts:280-284, 843-845
- Found by: round-3 / full-app-c
- Status: fixed (fix cycle 2026-12-08)
- Details: only the factId is checked against the catalog; the displayed `name` is free text, so an arbitrary/fabricated skill name with a real factId is persisted and rendered as verified.
- Impact: a fabricated skill label can appear on the resume despite the grounding guard.

## BUG-161 - [P3] Legacy cleanup dedupe ignores verification state and can delete a user-verified answer
- Area: services/maintenance
- Location: server/services/maintenance-cleanup.ts:82-127, 244-253
- Found by: round-3 / full-app-c
- Status: fixed (fix cycle 2026-12-08)
- Details: duplicate grouping/sort does not consider userEditedState, so a newer generated duplicate can win over a user_verified row, which is then deleted.
- Impact: irreversible loss of a user-verified answer on "Legacy data cleanup".

## Extensions recorded in round 3 (full-app-c)
- BUG-150 also at the MCP job resource (same profile-less hydration).
- BUG-125 also at cover-letter/answer/answer-bank check-then-insert paths.
- BUG-143 also at bullet_variants.parent_id and match_evidence.linked_fact_id (dangling after fact delete/merge).
- BUG-083 also at the claim PATCH dropping non-verified statuses.

## BUG-162 - [P2] SSE streams keep a closed/stale SQLite handle after restore or reset
- Area: app/api/events
- Location: app/api/events/route.ts:73, 155-172; server/services/backup.ts:970, 1120-1124; server/db/client.ts:1237-1279
- Found by: round-3 / full-app-d
- Status: fixed (fix cycle 2026-12-08)
- Details: the stream captures getSqlite() once. Restore/reset call closeDatabase() in the same process, so every open stream keeps polling a permanently closed handle. Heartbeats still flow, so EventSource never reconnects and the UI keeps showing "connected" while no live updates arrive (and an error is logged every 750ms).
- Impact: live updates silently die app-wide after restore/reset until a reload, with log spam. P2.

## BUG-163 - [P3] Cancellation does not stick when the running attempt fails
- Area: server/queue
- Location: server/queue/task-queue.ts:686-783 (retry branch leaves cancel_requested_at), 416-434 (queued claim branch has no cancel filter, unlike running-reclaim at 427)
- Found by: round-3 / full-app-d
- Status: fixed (fix cycle 2026-12-08)
- Details: completeTaskFailure requeues without clearing cancel_requested_at, and the queued claim branch doesn't filter it, so a cancelled task can run again.
- Impact: cancellation is not honored across a failed attempt.

## BUG-164 - [P3] Crash-orphaned "running" rows are never reconciled
- Area: worker
- Location: worker/handlers/index.ts:468-493; server/services/discovery.ts:1385-1416, 1944-1961; server/queue/task-queue.ts:366-404
- Found by: round-3 / full-app-d
- Status: fixed (fix cycle 2026-12-08)
- Details: source_runs outcomes and discovery_scans statuses are finalized only by the same process; lease expiry finalizes the task, not those rows, and nothing reconciles them at startup.
- Impact: rows stay "running" forever; the Settings Discovery-scan button can remain disabled.

## BUG-165 - [P3] A live SSE client that falls behind the event-retention horizon silently loses events
- Area: app/api/events
- Location: app/api/events/route.ts:120-152 (horizon check only at connect), 155-172; server/events/task-events.ts:208-254
- Found by: round-3 / full-app-d
- Status: fixed (fix cycle 2026-12-08)
- Details: pruning (age / max 10k) can delete events a connected client has not yet consumed; the reset check only runs when the stream opens.
- Impact: silent gaps in live updates for slow clients instead of a reset signal.

## BUG-166 - [P3] match_runs/match_evidence grow without bound on every scan and profile edit
- Area: services/matching
- Location: server/services/matching.ts:2399-2518, 2543-2638; callers worker/handlers/index.ts:727-749, discovery.ts:1885-1892, search-profiles.ts:1358
- Found by: round-3 / full-app-d
- Status: fixed (fix cycle 2026-12-08)
- Details: every computeJobMatch appends a new run plus evidence rows, for every enabled profile per touched job, and nothing ever prunes match_runs.
- Impact: unbounded DB growth and a linearly degrading latest-match subquery in Discover.

## BUG-167 - [P3] Manual-import response contract mismatch for duplicate candidates
- Area: features/job-discovery
- Location: features/job-discovery/api.ts:199-204; server/services/jobs.ts:1942-1957; discover-workbench.tsx:632-646; manual-import-dialog.tsx
- Found by: round-3 / full-app-d
- Status: fixed (fix cycle 2026-12-08)
- Details: the client expects a `duplicateCandidates` array, but the server returns only `duplicateCandidatesCreated` (a number).
- Impact: duplicate suggestions after import are never surfaced in the UI.

## Extensions recorded in round 3 (full-app-d)
- BUG-130 also at source reactivation (stale ETag/Last-Modified kept).
- BUG-008 also at the standalone MCP server process (keeps the pre-restore inode).
- BUG-125 also at duplicate cover-letter creation via the same check-then-insert pattern.

## BUG-168 - [P3] IPv6 SSRF blocklist misses 6to4 and IPv4-translated ranges
- Area: server/security
- Location: server/security/ssrf.ts:159-242 (isBlockedIpv6), 248-258, 300-308
- Found by: round-4 / full-app-f
- Status: fixed (fix cycle 2026-12-08)
- Details: the IPv6 checks do not cover 2002::/16 (6to4, embeds an IPv4 address) or ::ffff:0:0/96 (IPv4-translated), so a private/metadata IPv4 can be smuggled through those prefixes.
- Impact: SSRF host check bypass for those representations (requires attacker-controlled DNS/URL, low severity).

## BUG-169 - [P3] Operational history grows without bound: only task_events is pruned
- Area: ops/retention
- Location: worker/index.ts:513-523; server/events/task-events.ts:208-254; no deletion path for background_tasks, source_runs, discovery_scans, ai_runs, mcp_tool_runs, notifications, application_events, ats_evaluations, document_exports, or exported files under APP_DATA_DIR/exports/**
- Found by: round-4 / full-app-f
- Status: fixed (fix cycle 2026-12-08)
- Details: every scan/analysis/tool call/export appends rows or files and nothing removes them; only task_events has a retention policy.
- Impact: the local DB and exports directory grow forever (backups get slower/larger, queries degrade). Related to BUG-166 (match_runs).

## BUG-170 - [P3] upsertDiscoveredCompanySource is check-then-insert with no transaction
- Area: services/sources
- Location: server/services/sources.ts:2028-2130, 1953-1994; callers discovery.ts:1758-1764, watchlist.ts:388-394
- Found by: round-4 / full-app-f
- Status: fixed (fix cycle 2026-12-08)
- Details: it reads all sources, dedupes in JS, then inserts; two concurrent discovery/watchlist runs can both pass the check and hit the source unique index.
- Impact: one run throws on the unique constraint instead of reusing the source.

## BUG-171 - [P3] tailor-resume API accepts emphasizeFactIds and silently ignores it
- Area: app/api
- Location: app/api/jobs/[id]/tailor-resume/route.ts:24, 75-77; client features/resume-builder/api.ts:80-99
- Found by: round-4 / full-app-f
- Status: fixed (fix cycle 2026-12-08)
- Details: the field is in the request schema but never used by the handler.
- Impact: a caller-requested emphasis is silently dropped; the generated resume ignores it.

## BUG-172 - [P3] MCP tool audit write is not isolated from tool execution
- Area: server/mcp
- Location: server/mcp/server.ts:241-273 (recordMcpToolRun insert, no try/catch), 745-777 (runAudited)
- Found by: round-4 / full-app-f
- Status: fixed (fix cycle 2026-12-08)
- Details: a failed audit insert throws after the tool has already succeeded, so the caller sees an error for a successful operation (contrast recordAiRun, which catches telemetry failures).
- Impact: successful tool calls reported as failures; clients may retry and duplicate side effects.

## Extensions recorded in round 4 (full-app-f)
- BUG-051 also at server/documents/rendered-html.ts:200-223: the route handler only checks main-frame navigation requests, so subresources and iframes can reach loopback/LAN hosts even if the main document is validated (blind SSRF).
- BUG-069 also at the confirm-applied exclusion UI.
- BUG-036/BUG-091 also at whole-list rollback in Overview and the watchlist panel.
- BUG-019 also at CSV re-import re-enabling a source without resetting approval.
- BUG-143 also at persona items dangling after skill merge/delete.
- BUG-081 also at the dirty flag cleared before non-save operations in the resume studio.

## BUG-173 - [P3] Job detail never returns match evidence, so the per-requirement evidence panel can never render
- Area: services/jobs
- Location: server/services/jobs.ts:2534-2755 (no matchEvidence/evidence in getJobDetail) vs features/job-discovery/types.ts:1414-1519 and job-detail-view.tsx:1947-1993
- Found by: round-4 / full-app-e
- Status: fixed (fix cycle 2026-12-08)
- Details: the client normalizer looks for root.matchEvidence ?? root.evidence ?? latestMatch.evidence, but the detail endpoint returns none. /api/jobs/:id/match does return evidence, yet the UI discards that response and re-fetches the detail.
- Impact: the "Linked Career Profile evidence" panel is permanently empty ("No detailed evidence excerpt stored"), even when evidence exists.

## BUG-174 - [P3] Source test result drops the connector's real error and the sample-count/detected-format fields
- Area: app/api
- Location: app/api/sources/[id]/test/route.ts:15-21; server/services/sources.ts:776-788; features/job-sources/api.ts:320-378; sources-manager.tsx:1179-1210
- Found by: round-4 / full-app-e
- Status: fixed (fix cycle 2026-12-08)
- Details: the route returns {valid, validation, source}, while the client reads message, sampleCount|jobCount|fetchedCount, detectedFormat|format and errorCode from root.result ?? root.
- Impact: the actual failure reason and the "N listings · format" line can never be displayed in the source test UI.

## Extensions recorded in round 4 (full-app-e)
- BUG-153 also: the list projection lacks descriptionSnippet, primarySourceType, seniorityMinYears/MaxYears, analysisVersion, analyzedAt, userStateNotes.
- BUG-159 also: the Overview recommendation evidence bar can never render because requirementCounts is never emitted.

---

## Fix cycle (2026-12-08)

All 174 findings were addressed in a multi-agent fix cycle. Verification at the end of the cycle:

- `npm run typecheck` — PASS (app + worker).
- `npm test` — PASS (70 files / 473 tests).
- `npm run lint` — PASS (0 errors).
- Regression tests were added for every area (`tests/unit/fix-*.test.ts`), including worker loop/shutdown, connectors truncation, SSRF, jobs closure/pagination, sources repair, applications snapshots/materials, ATS/matching, resumes/profile references, platform backup/maintenance/queue/MCP/SSE, UI races, and requirement evidence links.

Intentional behavior changes worth noting:
- BUG-015: bulk duplicate auto-resolve now only merges provably identical pairs; fuzzy/company+title+location candidates require explicit human review.
- BUG-016: closure is back to the two-stage rule (first miss -> possibly_closed, second miss after the refresh interval -> closed).
- BUG-020: `autoScan=false` now creates disabled/pending sources and pauses the linked source when toggled off.
- BUG-053/BUG-002: windowed feeds and truncated scrapes report `isCompleteSnapshot: false` so they cannot mass-close jobs. Generic single-page/JSON-LD pages are treated as windows too.
- BUG-044: agentic CLIs without a reliable sandbox (`agy`, `custom`) require `AI_ALLOW_UNRESTRICTED_CLI=1`; opencode/codex/claude/gemini presets are restricted.
- BUG-142: deleting a search profile with drafts/cover letters/answers requires explicit `confirmMaterials=1` (the UI dialog discloses and sends it).
- BUG-152: the resume delete dialog now states that drafts with immutable versions cannot be deleted (the server still refuses).
- BUG-171: `emphasizeFactIds` is rejected with a clear 400 instead of being silently ignored, since generation does not support it.
- BUG-143: deleting/merging a fact now detaches or re-points evidence references in claims, drafts, cover letters, answers, persona items, bullet variants and match evidence; historical immutable versions remain exportable.

Known narrow residual risks are documented in each fix agent's final report (e.g. PID-reuse in maintenance recovery, keepalive flush for very large resumes, and deferred detail-enrichment rotation being day-based).

## BUG-175 - [P1] `path` is used without being imported in scripts/mcp-server.mjs, so `npm run mcp` crashes
- Area: scripts/mcp
- Location: scripts/mcp-server.mjs:55 (`path.resolve(process.argv[1])`); imports at 1-8 have no `node:path`
- Found by: round-5 / fix-verify-b (reproduced)
- Status: fixed (regression fixed 2026-12-08: added `import path from "node:path"`; `npm run mcp` now completes an MCP initialize/tools-list handshake)
- Details: the module-level `const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : ""` evaluates on load. Under `tsx`/node with an argv[1], `path` is undefined and throws `ReferenceError: path is not defined` before the MCP server starts.
- Impact: the local stdio MCP server (`npm run mcp`) is completely broken. Not covered by the new fix tests.
- Suggested check: `npm run mcp` (or import the module with argv[1] set) and observe the ReferenceError; add the missing import.

## BUG-176 - [P3] collectBalancedJsonCandidates is O(n^2) on truncated model output
- Area: server/ai
- Location: server/ai/providers/json-extract.ts:69 (used by parseAndValidateStructuredOutput)
- Found by: round-5 / fix-verify-b (measured on the real function)
- Status: fixed (regression fixed 2026-12-08: single-pass stack scan keeps extraction linear; 120 KB truncated input now parses in a few ms)
- Details: for each starting bracket the balanced scanner walks the remaining text, so a large truncated output with many opening brackets costs quadratic work. ~1 MB would take minutes.
- Impact: a verbose/truncated CLI response can stall the worker or AI request for minutes. (Correctness improved vs before; this is the performance cost.)

## BUG-177 - [P3] Notification retention deletes read notifications, which the next refresh re-inserts as unread
- Area: worker/retention
- Location: worker/retention.ts:21 (READ_NOTIFICATION_RETENTION_DAYS = 30), 165-169 (DELETE where read_at/dismissed_at older than 30d); server/services/notifications.ts refresh (dedupe-key upsert/insert)
- Found by: round-5 / fix-verify-b
- Status: fixed (regression fixed 2026-12-08: read/dismiss state is mirrored into `notification_receipts` and re-applied when a still-applicable alert is recreated)
- Details: retention removes read/dismissed rows after 30 days, but refreshNotifications re-creates any still-applicable notification under its dedupe key with no read state.
- Impact: long-lived conditions (e.g. an old offer deadline, stale application) reappear as unread forever; users see "new" alerts they already read.
