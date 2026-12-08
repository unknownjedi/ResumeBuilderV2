# Round 5 - fix-verify-b

Agent: fix-verify-b
Coverage: Independently re-verified all 174 entries of reviews/BUG_LIST.md against the current tree (b2a6714) and `git diff 598e029..b2a6714`, in DESCENDING order (174 -> 001). Read the full source diff: app/**, features/**, components/**, shared helpers, server/** (services, ai, connectors, security, documents, db, queue, mcp), worker/**, scripts/** and the changed tests. Ran `npx vitest run tests/unit/fix-*.test.ts` (44 files / 303 tests PASS) plus targeted files; never ran e2e. Nothing skipped.

## Verdict table

| BUG | Verdict | Evidence |
|---|---|---|
| BUG-174 | VERIFIED-FIXED | Client `normalizeSourceTestResponse` reads the root fields the route spreads; `testSource` now returns message/errorCode/sampleCount/jobCount/fetchedCount/detectedFormat/format and a real sample (features/job-sources/api.ts:326-390; app/api/sources/[id]/test/route.ts:15-21; server/services/sources.ts:827-1004) |
| BUG-173 | VERIFIED-FIXED | `getJobDetail` now returns `matchEvidence` and `latestMatch.evidence` (server/services/jobs.ts:3195-3204, 3281-3286), which the existing client normalizer reads |
| BUG-172 | VERIFIED-FIXED | Audit insert isolated in `recordMcpToolRunSafely` try/catch + warn log; both success and failure paths use it (server/mcp/server.ts:746-769, 790, 803) |
| BUG-171 | VERIFIED-FIXED | Non-empty `emphasizeFactIds` now returns 400 `EMPHASIZE_FACTS_UNSUPPORTED` and the client type no longer advertises it - matches the documented residual (app/api/jobs/[id]/tailor-resume/route.ts:42-58; features/resume-builder/api.ts:80-86) |
| BUG-170 | VERIFIED-FIXED | `upsertDiscoveredCompanySource` now runs in one immediate transaction with UNIQUE-constraint recovery (server/services/sources.ts:2277-2445) |
| BUG-169 | VERIFIED-FIXED | New worker/retention.ts prunes terminal tasks, source runs, scans, ai/mcp runs, read notifications, app events, old ATS evaluations/exports and unreferenced export files; invoked every 15 min (worker/index.ts:652-670; worker/retention.ts:117-232) |
| BUG-168 | VERIFIED-FIXED | 6to4 2002::/16 blocked and IPv4-translated ::ffff:0:a.b.c.d embeds are range-checked (server/security/ssrf.ts:174-212) |
| BUG-167 | VERIFIED-FIXED | Client now derives `duplicateCandidatesCreated` from the server number instead of requiring an array (features/job-discovery/api.ts:154-160) and the toast uses the count (discover-workbench.tsx:619-638) |
| BUG-166 | VERIFIED-FIXED | `pruneMatchRunsForPair` keeps 5 runs/pair and deletes older evidence after each recompute (server/services/matching.ts:1714-1734, 2619-2622) |
| BUG-165 | VERIFIED-FIXED | SSE poll detects sequence gaps vs retained events and emits a `reset`; persistent poll failures end the stream (app/api/events/route.ts:204-254) |
| BUG-164 | VERIFIED-FIXED | New worker/reconcile.ts finalizes crash-orphaned running source_runs/discovery_scans at startup; source.fetch no longer fails a source after a committed ingest (worker/index.ts:610-630; worker/handlers/index.ts:993-1100) |
| BUG-163 | VERIFIED-FIXED | Queued claim skips `cancel_requested_at` rows, legacy cancelled rows are finalized, and a failed attempt of a cancelled task becomes cancelled instead of retried (server/queue/task-queue.ts:328-480, 760-800) |
| BUG-162 | VERIFIED-FIXED | SSE stream reopens on a closed/replaced handle and emits reset; worker verifies the open inode after maintenance (app/api/events/route.ts:183-254; worker/index.ts:486-550; server/db/client.ts:19-90, 1404-1440) |
| BUG-161 | VERIFIED-FIXED | Cleanup ranks user_verified > user_edited > generated and only deletes safe duplicates; non-Latin keys kept (server/services/maintenance-cleanup.ts:67-153, 244-253) |
| BUG-160 | VERIFIED-FIXED | Skill item labels are cross-checked against the verified skill's canonical name/aliases, not just factId (server/ai/schemas/resume-generation.ts:906-933) |
| BUG-159 | VERIFIED-FIXED | Overview now emits `profileNeedsReviewCount` and recommendation `requirementCounts` (server/services/overview.ts:115-147, 680-725, 844-990, 1573) |
| BUG-158 | VERIFIED-FIXED | Post-ingest bookkeeping/SSE failures no longer mark the source failed; committed ingest finalizes the run and returns success (worker/handlers/index.ts:726-760, 993-1110) |
| BUG-157 | VERIFIED-FIXED | Snapshot and packet materials are scoped by job AND search profile (server/services/applications.ts:462-537, 1399-1510, 3063-3125) |
| BUG-156 | VERIFIED-FIXED | AI-refined summary/bullets persisted as `needs_review` (server/services/ats/refine.ts:1231-1318) |
| BUG-155 | VERIFIED-FIXED | `evidence_link_ids_json` migration + PATCH persistence + detail parsing (server/db/client.ts:458-462, 1149-1156; server/services/matching.ts:152-155, 2793-2835; server/services/jobs.ts:3133-3142; requirement route:110-115) |
| BUG-154 | VERIFIED-FIXED | Tokenizer only treats backslash as escape before quotes/backslash/whitespace, so Windows paths survive (server/ai/providers/cli-provider.ts:122-145) |
| BUG-153 | VERIFIED-FIXED | searchJobs returns primarySourceName/Type, sourceCount, duplicate counts, descriptionSnippet, seniority years, analysis version/date, notes, sources; pendingDuplicateCount and source facets (server/services/jobs.ts:2631-2895) |
| BUG-152 | VERIFIED-FIXED | Delete dialog copy and disabled state now match the server's 409 for versioned drafts (features/resume-builder/resumes-list-view.tsx:111-121, 314-370) - documented residual verified |
| BUG-151 | VERIFIED-FIXED | Palette job normalizer accepts `companyName` (server shape) and is unit-testable (components/shell/command-palette-jobs.ts:22-50; command-palette.tsx:145-155) |
| BUG-150 | REOPENED | Reported location fixed (ingestManualJob hydrates with the requested profile, server/services/jobs.ts:2264-2280) but the recorded MCP extension still calls `getJobDetail(id, db)` with no profile (server/mcp/server.ts:1769) |
| BUG-149 | VERIFIED-FIXED | Overview and worker scheduler share `worker/source-schedule.ts` (server/services/overview.ts:48, 1121; worker/scheduler.ts:6, 145) |
| BUG-148 | VERIFIED-FIXED | Settings validates each section/field independently; one bad persisted field no longer resets everything (server/services/settings.ts:175-225, 283-380) |
| BUG-147 | VERIFIED-FIXED | Empty page below totalHits sets `stalled`, emits no cursor and is not a complete snapshot (server/connectors/phenom/index.ts:707-776) |
| BUG-146 | VERIFIED-FIXED | canonicalUrl no longer falls back to the shared page URL; externalId hashes pageUrl+index+title+company (server/connectors/generic-careers/index.ts:516-545) |
| BUG-145 | VERIFIED-FIXED | embedded_json keeps the parsed page root so cursor pagination advances (server/connectors/scrape-recipe/index.ts:1422-1450) |
| BUG-144 | VERIFIED-FIXED | `proposeAiResumeUpdate` runs `fitResumeToPageBudget` before validating/persisting the merged document (server/services/ats/refine.ts:2134-2152) |
| BUG-143 | VERIFIED-FIXED | `cleanupFactReferences` remaps/detaches claims, drafts, cover letters, answers, persona items, bullet variants and match evidence on every fact delete/merge; immutable versions are no longer re-validated on export (server/services/profile.ts:2055-2345; server/services/resumes.ts:2906-2926) |
| BUG-142 | VERIFIED-FIXED | Delete refuses with 409 when drafts/letters/answers exist unless `confirmMaterials=1`; the UI dialog discloses and sends it (server/services/search-profiles.ts:1384-1455; app/api/search-profiles/[id]/route.ts:73-83; search-profiles-workbench.tsx:699-702, 2776-2782) |
| BUG-141 | VERIFIED-FIXED | Scheduler enqueues one `backup.create` per day when scheduledBackupsEnabled (worker/scheduler.ts:54-120, 171-175) |
| BUG-140 | VERIFIED-FIXED | Repair counts JSON-LD with the connector's own extractor (server/services/source-repair.ts:1432-1470) |
| BUG-139 | VERIFIED-FIXED | Keyword tokenizer strips leading/trailing punctuation while keeping c++/c#/.net/node.js (server/ai/relevance.ts:20-34) |
| BUG-138 | VERIFIED-FIXED | Quoted CRLF/CR normalized to LF; lone CR splits rows (server/services/source-csv-import.ts:47-115) |
| BUG-137 | VERIFIED-FIXED | Unterminated quote now throws a CSV parse error naming the opening line (server/services/source-csv-import.ts:47-115) |
| BUG-136 | VERIFIED-FIXED | Repair re-checks restricted-domain and robots rules on the final redirect URL (server/services/source-repair.ts:440-467) |
| BUG-135 | VERIFIED-FIXED | UNIQUE collision on reclassification is handled (identifier fallback / unchanged result) instead of throwing (server/services/source-repair.ts:1638-1775) |
| BUG-134 | VERIFIED-FIXED | robots.txt matching is a linear two-pointer glob with pattern/path/rule caps (server/services/source-repair.ts:230-340) |
| BUG-133 | VERIFIED-FIXED | CSV update resets consecutiveFailures/lastError and conditional validators (server/services/source-csv-import.ts:843-880) |
| BUG-132 | VERIFIED-FIXED | `compactCsvConfig` drops null/empty entries so re-import no longer wipes detected metadata (server/services/source-csv-import.ts:542-605) |
| BUG-131 | VERIFIED-FIXED | Detected ATS board is validated with a live connector fetch before persisting; dead boards are stored as `needs_review` without reclassification (server/services/source-repair.ts:884-935, 1560-1600, 1988-2000) |
| BUG-130 | VERIFIED-FIXED | ETag/Last-Modified cleared on URL/config change in updateSource, CSV re-import and repair (server/services/sources.ts:675-700; source-csv-import.ts:843-880; source-repair.ts:1748-1775) |
| BUG-129 | VERIFIED-FIXED | Compound role text normalized (full stack/frontend/backend) on profile, tags and targets (server/services/role-matching.ts:72-95, 124-175) |
| BUG-128 | VERIFIED-FIXED | `sectionHasContent` counts heading/subheading/location/dateRange (server/ai/resume-content-budget.ts:286-296) |
| BUG-127 | VERIFIED-FIXED | updateResumeClaim rejects evidence from another entry via `validateClaimEntryAttribution` (server/services/resumes.ts:844-899, 2435-2450) |
| BUG-126 | VERIFIED-FIXED | Profile writes and match recompute now share one transaction (server/services/search-profiles.ts:1154-1160, 1313-1360, 1550-1660; matching.ts:2793-2835) |
| BUG-125 | REOPENED | Resume-draft race fixed (server/services/resumes.ts:2007-2060) but the recorded cover-letter/answer-bank siblings still check-then-insert: cover letter pre-check is outside the write transaction (server/services/applications.ts:1990-2065) and answer-bank save is untransacted with a non-unique index (server/services/answer-bank.ts:218-261; server/db/schema/ops.ts:134) |
| BUG-124 | VERIFIED-FIXED | Duplicate claim ids (summary vs bullets) rejected before sync (server/services/resumes.ts:762-840, 1001-1010) |
| BUG-123 | VERIFIED-FIXED | Unicode-aware exclusion normalization + CJK substring matching (server/services/exclusions.ts:64-100) |
| BUG-122 | VERIFIED-FIXED | Update re-checks uniqueness (409) and create re-enables a disabled duplicate (server/services/exclusions.ts:141-235) |
| BUG-121 | VERIFIED-FIXED | sourceId now passed to the exclusion matcher in searchJobs and manual import (server/services/jobs.ts:2278-2288, 2700-2734) |
| BUG-120 | VERIFIED-FIXED | Orphaned requirements skipped, user priority override honored, declined requirements not counted as covered (server/services/skill-gap.ts:228-310) |
| BUG-119 | VERIFIED-FIXED | Only user-verified skills count as coverage (server/services/skill-gap.ts:165-180) |
| BUG-118 | VERIFIED-FIXED | Currency magnitude must match the same symbol+magnitude; same fix in personas copied logic (server/ai/schemas/resume-generation.ts:634-655; server/services/personas.ts:906-925) |
| BUG-117 | VERIFIED-FIXED | Requirement mentions deduped per job; share can no longer exceed 100% (server/services/skill-gap.ts:251-315) |
| BUG-116 | VERIFIED-FIXED | Merged bullets renumbered by index, no stale sortOrder (server/services/ats/refine.ts:1294-1318) |
| BUG-115 | VERIFIED-FIXED | Persona exclusions re-checked for AI summary, bullets and added skills (server/services/ats/refine.ts:374-407, 1231-1337, 1701-1704, 2079-2082) |
| BUG-114 | VERIFIED-FIXED | Worldwide-phrased remote is unrestricted even with an explicit country (server/services/matching.ts:486-560, 2116-2122) |
| BUG-113 | VERIFIED-FIXED | New Hampshire mapping corrected to "new hampshire" (server/services/matching.ts:285) |
| BUG-112 | VERIFIED-FIXED | Only spaced hyphens separate location parts; Winston-Salem/Baden-Württemberg survive (server/services/matching.ts:475-482) |
| BUG-111 | VERIFIED-FIXED | Years guard inspects ±40 chars of surrounding text for company/founded/history phrases (server/services/seniority.ts:115-140) |
| BUG-110 | VERIFIED-FIXED | Parse-gate recommendation takes precedence; skill-gap no longer overwrites it (server/services/ats/evaluator.ts:477-500) |
| BUG-109 | VERIFIED-FIXED | Empty requirement groups are excluded from composite weights (server/services/ats/evaluator.ts:658-685; lexical-bm25.ts:356-386; types.ts:28-32) |
| BUG-108 | VERIFIED-FIXED | Duration comes only from skill-linked dated experiences; no unrelated tenure fallback (server/services/matching.ts:1306-1330) |
| BUG-107 | VERIFIED-FIXED | US/CA region segments are no longer read as country codes and unknown 2-letter codes are rejected (server/services/matching.ts:282-320, 426-470, 486-540) |
| BUG-106 | VERIFIED-FIXED | Page-budget fitting keeps user-locked bullets and any entry carrying one (server/ai/resume-content-budget.ts:135-215) |
| BUG-105 | VERIFIED-FIXED | Right-aligned date/location regexes expanded (ranges, ISO, remote meta, short locations) so clean resumes pass the parse gate (server/services/ats/parse-integrity.ts:21-108) |
| BUG-104 | VERIFIED-FIXED | Query-secret redaction covers compound/encoded keys and array suffixes (server/security/redaction.ts:109-130) |
| BUG-103 | VERIFIED-FIXED | Independent heartbeat timer keeps health fresh while a handler runs (worker/index.ts:733-750) |
| BUG-102 | VERIFIED-FIXED | Maintenance state checked inside the claim transaction (server/queue/task-queue.ts:328-340) |
| BUG-101 | VERIFIED-FIXED | Requested status validated before any application create/mutate (server/mcp/server.ts:1245-1300) |
| BUG-100 | VERIFIED-FIXED | Cross-origin redirects strip sensitive headers and refuse non-idempotent body replay (server/security/ssrf.ts:330-360, 620-655) |
| BUG-099 | VERIFIED-FIXED | loadingTask.destroy in finally; doc.cleanup only when loaded (server/documents/preview-cache.ts:145-200) |
| BUG-098 | VERIFIED-FIXED | Stale maintenance reconciled at startup and before beginMaintenance; owner pid/host recorded (server/db/client.ts:1243-1355, 1364-1375; server/services/maintenance.ts:194-230, 346-356) |
| BUG-097 | REOPENED | Core `safeFetchPublicUrl` now pins validated addresses, but the openai-compatible provider always passes `fetchImpl`, which selects the unpinned branch and re-resolves DNS (server/ai/providers/openai-compatible.ts:206-216; server/security/ssrf.ts:574-590) |
| BUG-096 | VERIFIED-FIXED | Per-target rollback, rollback dir retained when recovery fails, restored DB integrity check before finishing maintenance (server/services/backup.ts:885-960, 1055-1130, 1136-1175) |
| BUG-095 | VERIFIED-FIXED | importing ref guards a second upload; drop zone is disabled while importing (features/career-profile/import-review-panel.tsx:464-540, 1210-1270) |
| BUG-094 | VERIFIED-FIXED | Workspace-mutation handler refreshes settings, diagnostics, tasks, embeddings, MCP, cleanup, backups and remounts Adzuna (features/settings/settings-workbench.tsx:1825-1843) |
| BUG-093 | VERIFIED-FIXED | Picker load failures are surfaced and fail closed; error state rendered (features/resume-builder/resume-studio.tsx:1560-1580, 1752-1800; master-bullet-picker-drawer.tsx:344-360) |
| BUG-092 | VERIFIED-FIXED | Profile-scoped panels clear data on profile change/error and are keyed by profile (exclusions-panel.tsx:85-105; skill-gap-panel.tsx:41-70; search-profiles-workbench.tsx:2760-2762) |
| BUG-091 | VERIFIED-FIXED | Row-level rollback in exclusions and skill lists (exclusions-panel.tsx:155-172; search-profiles-workbench.tsx:799-845) |
| BUG-090 | VERIFIED-FIXED | `settingsLoaded` gates saves; failed load leaves saves disabled (features/settings/settings-workbench.tsx:781-800, 1111-1120, 1257-1270, 2322-3730) |
| BUG-089 | VERIFIED-FIXED | Created profile selected before staged skills; rollback on failure; retry updates instead of duplicating (features/search-profiles/search-profiles-workbench.tsx:602-660) |
| BUG-088 | VERIFIED-FIXED | Request sequencing plus form clearing on switch; save blocked until the selected profile is loaded (search-profiles-workbench.tsx:415-460, 590-600) |
| BUG-087 | VERIFIED-FIXED | Per-persona write queue with sequence numbers and server resync; optimistic toggles build on each other (career-profile-workbench.tsx:104-130, 266-380) |
| BUG-086 | VERIFIED-FIXED | Persona detail requests sequenced and matched to the active persona (career-profile-workbench.tsx:147-260) |
| BUG-085 | VERIFIED-FIXED | keepalive only under 60 KiB; dirty flag kept on failure; beforeunload prompt (features/resume-builder/resume-studio.tsx:1019-1075; save-utils.ts:1-20) |
| BUG-084 | VERIFIED-FIXED | Saves serialized through a promise chain with a sequence guard; stale responses ignored (resume-studio.tsx:1050-1130) |
| BUG-083 | VERIFIED-FIXED | Claim PATCH accepts explicit `verificationStatus`; client derives userEditedState consistently (resumes.ts:119-122, 2355-2500; claims route:46-52; save-utils.ts:25-37) |
| BUG-082 | VERIFIED-FIXED | Empty-bullet autosave gate removed (empty bullets are stripped server-side) (resume-studio.tsx:1164-1175) |
| BUG-081 | VERIFIED-FIXED | Dirty flag only cleared after a successful awaited save; every handler flushes first and propagates failure (resume-studio.tsx:1050-1130, 1346-1355, 1442-1512, 1735, 1869-1880) |
| BUG-080 | VERIFIED-FIXED | Cover-letter generation re-reads the row in the write transaction and skips if edited/deleted meanwhile (server/services/applications.ts:1929-2035) |
| BUG-079 | VERIFIED-FIXED | Response/interview/offer events bucketed independently of appliedAt (server/services/analytics.ts:620-645) |
| BUG-078 | VERIFIED-FIXED | appliedAt validated as ISO date at schema and service level (server/services/applications.ts:118-130, 1399-1405) |
| BUG-077 | VERIFIED-FIXED | Annualized offer total labeled "per year" (server/services/offers.ts:303-314) |
| BUG-076 | VERIFIED-FIXED | ASCII filename + RFC 5987 filename*; header-safe X-Packet-Files (server/services/applications.ts:2887-3010, 3302-3306; app/api/applications/[id]/packet/route.ts:37-52) |
| BUG-075 | VERIFIED-FIXED | Stable per-entity dedupe keys and retraction of obsolete pipeline notifications (server/services/notifications.ts:174-180, 272-280, 323-330, 346-380, 486-560) |
| BUG-074 | VERIFIED-FIXED | `date(decision_deadline)` compared with `date(now)` so the deadline day is included (server/services/notifications.ts:346-352) |
| BUG-073 | VERIFIED-FIXED | Latest resume version ordered by global createdAt (server/services/applications.ts:918-930, 537-570, 3115-3125) |
| BUG-072 | VERIFIED-FIXED | Unicode-aware prompt normalization in applications, answer-bank, generate-materials and maintenance-cleanup (applications.ts:197-205; answer-bank.ts:92-104; generate-materials.ts:199-210; maintenance-cleanup.ts:69-85) |
| BUG-071 | VERIFIED-FIXED | Dedupe index map drops/moves stale entries when a row is replaced (server/services/applications.ts:225-290) |
| BUG-070 | VERIFIED-FIXED | Re-transition keeps the frozen snapshot/hash and appliedAt; only explicit `resetSnapshot` re-freezes with an audit note (server/services/applications.ts:1325-1345, 1375-1510, 1620-1640) |
| BUG-069 | VERIFIED-FIXED | Explicit null/[] material selections are honored instead of auto-selecting (server/services/applications.ts:1399-1510) |
| BUG-068 | VERIFIED-FIXED | Restore/backup errors logged server-side with generic messages; CSV validation vs internal errors split into 400/500 (app/api/restore/route.ts:103-135; app/api/sources/import-csv/route.ts:92-115) |
| BUG-067 | VERIFIED-FIXED | Notification refresh moved to POST behind the mutation origin guard; GET is read-only (app/api/notifications/route.ts:17-80) |
| BUG-066 | VERIFIED-FIXED | Bounded body readers (Content-Length + streaming cap) for restore/validate/CSV/profile/jobs (app/api/_request-body.ts:1-104; call sites) |
| BUG-065 | VERIFIED-FIXED | Download slot claimed synchronously before the first await (app/api/settings/embeddings/download/route.ts:65-80, 149-155) |
| BUG-064 | VERIFIED-FIXED | Load sequencing/abort plus a mutation version discard stale poll responses (components/shell/notification-bell.tsx:150-230, 287-345) |
| BUG-063 | VERIFIED-FIXED | Leader resumes from a persisted cursor and requests a resync when the ready cursor is ahead (components/shell/live-cursor.ts:1-22; sse-provider.tsx:227-300, 508-545; events route:75-85) |
| BUG-062 | VERIFIED-FIXED | Route params no longer decoded twice in pages, backup routes or download route (app/(workspace)/jobs/[id]/page.tsx:9; resumes/[id]/page.tsx:11; app/api/backups/[filename] routes) |
| BUG-061 | VERIFIED-FIXED | /jobs/* resolves to the Discover nav item and a "Job details" title (components/shell/nav-items.ts:68-110; workspace-shell.tsx:112-115) |
| BUG-060 | VERIFIED-FIXED | Settings page passes the tab param and Tabs is controlled (app/(workspace)/settings/page.tsx:1-22; settings-workbench.tsx:756-770, 1946-1952) |
| BUG-059 | VERIFIED-FIXED | pagehide resigns leadership; pageshow (persisted) re-elects and reconnects (components/shell/sse-provider.tsx:508-545) |
| BUG-058 | VERIFIED-FIXED | Application notifications link to /applications?applicationId=... (components/shell/notification-links.ts:25-37) |
| BUG-057 | VERIFIED-FIXED | JSON-LD walker visits arbitrary containers (ItemList, nested objects) with a node budget (server/connectors/generic-careers/index.ts:99-137) |
| BUG-056 | VERIFIED-FIXED | Epoch seconds normalized to ms before parsing (server/connectors/utils.ts:283-292; scrape-recipe/index.ts:939-950) |
| BUG-055 | VERIFIED-FIXED | Day-rotated detail window across workable/smartrecruiters/bamboohr/breezy/phenom (server/connectors/utils.ts:540-600 and call sites) |
| BUG-054 | VERIFIED-FIXED | Missing/invalid totalFound now raises MALFORMED_RESPONSE instead of page length (server/connectors/smartrecruiters/index.ts:226-243) |
| BUG-053 | VERIFIED-FIXED | RSS/JSON feeds, Adzuna and generic career pages report `isCompleteSnapshot: false` (rss-feed/index.ts:427-434; json-feed/index.ts:339-346; adzuna/index.ts:350-356; generic-careers/index.ts:725-731) |
| BUG-052 | VERIFIED-FIXED | RSC scan bounded by scans/characters/keyword-hit caps (server/connectors/scrape-recipe/index.ts:702-750) |
| BUG-051 | VERIFIED-FIXED | rendered_dom validates DNS before Chromium and the route guard checks every request/subresource with DNS (server/connectors/scrape-recipe/index.ts:1641-1680; server/documents/rendered-html.ts:131-190, 262-300) |
| BUG-050 | VERIFIED-FIXED | .cmd/.bat shims spawn through a shell on Windows and PATHEXT is preserved (server/ai/providers/cli-provider.ts:75-80, 358-365, 490-500, 577-585) |
| BUG-049 | VERIFIED-FIXED | Redirect hops are validated through safeFetchPublicUrl (server/ai/providers/openai-compatible.ts:206-216) |
| BUG-048 | VERIFIED-FIXED | ai_required throws when the model returns no usable answers (server/ai/workflows/generate-materials.ts:2514-2522) |
| BUG-047 | VERIFIED-FIXED | Abort/timeout during body read classified as TIMEOUT/CANCELLED, not INVALID_OUTPUT (server/ai/providers/openai-compatible.ts:145-200) |
| BUG-046 | VERIFIED-FIXED | Max caps on AI collections (job-analysis.ts:44-65; resume-import.ts:106-118; tailoring/answers schemas) |
| BUG-045 | VERIFIED-FIXED | resume-import uses the profile service's normalizeSkillKey (server/ai/workflows/parse-resume.ts:31, 125-130) |
| BUG-044 | VERIFIED-FIXED | claude/codex/opencode/gemini presets are restricted; agy/custom require AI_ALLOW_UNRESTRICTED_CLI=1 (server/ai/providers/cli-provider.ts:211-260) |
| BUG-043 | VERIFIED-FIXED | All balanced candidates, fenced blocks and NDJSON are tried in order (server/ai/providers/json-extract.ts:23-100, 326-380) |
| BUG-042 | VERIFIED-FIXED | Job title/company allowed as numeric context in cover-letter factuality (server/ai/workflows/generate-materials.ts:1787-1815, 1863-1875, 1942, 1988) |
| BUG-041 | REOPENED | cli-provider now escalates SIGTERM -> SIGKILL and settles (cli-provider.ts:602-640), but the recorded hiring-agent extension still relies on `execFile` timeout with a single SIGTERM and no escalation (app/api/settings/hiring-agent/run/route.ts:61-86) |
| BUG-040 | VERIFIED-FIXED | Envelope unwrapped before validation; no-op/empty AI output rejected and ai_required errors (json-extract.ts:326-380; generate-materials.ts:1520-1585) |
| BUG-039 | VERIFIED-FIXED | Request-identity guard plus latest-callback refs for SSE refresh (discover-workbench.tsx:196-280, 350-360) |
| BUG-038 | VERIFIED-FIXED | Page index clamped by effect when the filtered list shrinks (sources-manager.tsx:794-806) |
| BUG-037 | REOPENED | Applications workbench narrowed, but the recorded resumes-list-view extension still refetches on every `resource.updated` event (features/resume-builder/resumes-list-view.tsx:95-110) |
| BUG-036 | VERIFIED-FIXED | Row-level rollback in Discover, Overview and Watchlist (discover-workbench.tsx:426-560; overview-workbench.tsx:853-925; watchlist-panel.tsx:194-260) |
| BUG-035 | VERIFIED-FIXED | Inspector resolves within the status-filtered list (applications-workbench.tsx:217-230) |
| BUG-034 | VERIFIED-FIXED | unknown_only sends postedUnknown=1 and the server filters `employer_posted_at IS NULL` (features/job-discovery/query.ts:40-46; server/services/jobs.ts:2541-2552; app/api/jobs/route.ts:31-135) |
| BUG-033 | VERIFIED-FIXED | Preview metadata (canonical/apply URL, posted date, salary) is forwarded on import (manual-import-dialog.tsx:36-70, 261-275; query.ts:65-108; ManualJobImportSchema supports the fields) |
| BUG-032 | VERIFIED-FIXED | Child panels keyed by application and reset state on switch (applications-workbench.tsx:1104-1140; interview-panel.tsx:87-115; offer-panel.tsx:155-185) |
| BUG-031 | VERIFIED-FIXED | Preview aborts, request id and open ref; URL edits clear preview (manual-import-dialog.tsx:108-220, 317-325) |
| BUG-030 | VERIFIED-FIXED | Request id + profile ref guard; pending debounce cleared on profile change (overview-workbench.tsx:536-600) |
| BUG-029 | VERIFIED-FIXED | Date bounds normalized to UTC ISO before comparison (server/services/jobs.ts:2325-2340, 2541-2560) |
| BUG-028 | VERIFIED-FIXED | Merged row validated on update; required baseUrl/sourceIdentifier can no longer be cleared (server/services/sources.ts:282-308, 631-640) |
| BUG-027 | VERIFIED-FIXED | Archived discovered source is reactivated with reset state instead of blocking watchlist resolution (server/services/sources.ts:2150-2225, 2280-2300) |
| BUG-026 | VERIFIED-FIXED | One value per source plus a hard cap of 8 in date_conflict_json (server/services/jobs.ts:761-895, 393-397) |
| BUG-025 | VERIFIED-FIXED | Rename/website change clears the source link and marks the entry pending (server/services/watchlist.ts:254-310) |
| BUG-024 | VERIFIED-FIXED | enqueueDiscoveryScan is one immediate transaction including scan.taskId (server/services/discovery.ts:1232-1370) |
| BUG-023 | VERIFIED-FIXED | Listing/search pages rejected as job identity; manual externalId falls back to a content identity (server/services/jobs.ts:338-400, 565-620, 2206-2230) |
| BUG-022 | VERIFIED-FIXED | Bucketed index with memoized features and a 250-comparison cap, no per-pair re-tokenization (server/services/jobs.ts:1115-1300, 1498-1501, 1956-1964) |
| BUG-021 | VERIFIED-FIXED | matchStatus=eligible includes jobs with no match run (server/services/jobs.ts:2586-2600) |
| BUG-020 | VERIFIED-FIXED | autoScan=false creates a disabled/pending source, and toggling it pauses/resumes the linked source (server/services/sources.ts:2249-2320, 2440-2455; watchlist.ts:254-345, 449-455) |
| BUG-019 | VERIFIED-FIXED | Reactivating an archived source resets approval/failure/validators; CSV re-import does the same (server/services/sources.ts:505-530; source-csv-import.ts:843-880) |
| BUG-018 | VERIFIED-FIXED | ensureManualSourceSync selects only the true manual-imports source, not discovery-feed sources (server/services/jobs.ts:2074-2110) |
| BUG-017 | VERIFIED-FIXED | Exclusions applied before pagination; total is in visible space (server/services/jobs.ts:2692-2830) |
| BUG-016 | VERIFIED-FIXED | Two-stage closure: first miss possibly_closed, second after the refresh interval closed (server/services/jobs.ts:1973-2055; test updated at slice3-discovery.test.ts:246-285) |
| BUG-015 | VERIFIED-FIXED | Bulk auto-resolve merges only exact source-id/canonical-URL methods; others count as requiresReview (server/services/jobs.ts:3947-4040) |
| BUG-014 | VERIFIED-FIXED | Windows .cmd spawn via shell in setup/e2e scripts (scripts/setup-pdf-browser.mjs:44-48; scripts/run-playwright-tests.mjs:60-68) |
| BUG-013 | VERIFIED-FIXED | Force-kill delay raised to 7.5s, above the worker's 5s drain (scripts/run-local.mjs:10-20) |
| BUG-012 | VERIFIED-FIXED | Graceful HTTP close with closeIdleConnections + forced closeAllConnections after 2s (scripts/lib/http-shutdown.mjs:1-28; scripts/mcp-server.mjs:38-50) - note: the same script now has a new crash, see below |
| BUG-011 | VERIFIED-FIXED | Portable browser detection, env always restored, explicit skip warning (tests/unit/slice5-resume-applications.test.ts:451-490; v2-ats-refinement-packet.test.ts:643-670) |
| BUG-010 | VERIFIED-FIXED | Tautology replaced by real missingRequired/matchedRequirementIds assertions (tests/unit/v2-ats-refinement-packet.test.ts:280-290) |
| BUG-009 | VERIFIED-FIXED | New tests import startWorker, createMcpHttpSupervisor and handleSourceFetch (tests/unit/fix-worker-core.test.ts:16-23; fix-worker-loop-safety.test.ts:28; fix-worker-source-fetch.test.ts:35) |
| BUG-008 | VERIFIED-FIXED | MCP supervisor is suspended before the DB closes and getSqlite verifies the open inode (worker/mcp-http-supervisor.ts:276-300; worker/index.ts:486-550, 571-605; server/db/client.ts:19-90) |
| BUG-007 | VERIFIED-FIXED | CLI restore delegates to the server pipeline (pre_restore backup, atomic swap, rollback) and refuses while the app runs unless --force (scripts/restore-local.mjs:100-175) |
| BUG-006 | VERIFIED-FIXED | CLI restore now runs the server's manifest/checksum/DB-integrity validation (scripts/restore-local.mjs:130-160) - documented residual: requires tsx |
| BUG-005 | VERIFIED-FIXED | Scheduler includes rss/json/adzuna via the shared schedulable list (worker/source-schedule.ts:11-25; worker/scheduler.ts:145-175) |
| BUG-004 | VERIFIED-FIXED | Shutdown waits past the drain window and never requeues a running task; success bookkeeping happens after handler return (worker/index.ts:775-870) |
| BUG-003 | VERIFIED-FIXED | Bookkeeping wrapped in runBookkeepingSafely; loop rejection handled in startWorker and bootstrap (worker/index.ts:182-215, 400-450, 703-712; worker/bootstrap.ts:45-60) |
| BUG-002 | VERIFIED-FIXED | scrape-recipe reports `isCompleteSnapshot` only when untruncated; the worker ANDs across pages before closure (server/connectors/scrape-recipe/index.ts:1352-1510, 1874-1880) |
| BUG-001 | VERIFIED-FIXED | E2E runner creates a fresh mkdtemp APP_DATA_DIR per run and deletes it (scripts/run-playwright-tests.mjs:30-90) |

## Reopened entries

- **BUG-150 [P3]** - The reported site is fixed but the recorded MCP extension is not.
  - Evidence: server/mcp/server.ts:1769 - `const detail = getJobDetail(id, resolveDb());` for the `pjc://jobs/{id}` resource still passes no `searchProfileId`, so userJobState/application default to the first row of any profile.
  - What still breaks: MCP clients reading a job resource can see another profile's Saved/Dismissed state or application.
- **BUG-125 [P3]** - Only the resume-draft call site was made race-safe.
  - Evidence: server/services/applications.ts:1990-2065 reads the existing cover letter before the transaction and inserts without re-checking; server/services/answer-bank.ts:218-261 reads then inserts with no transaction, and `answer_bank_normalized_idx` is non-unique (server/db/schema/ops.ts:134).
  - What still breaks: two concurrent generations/saves can still create duplicate cover letters or answer-bank rows (the extension recorded in round 3).
- **BUG-097 [P3]** - The pinned-lookup path is bypassed by the openai-compatible provider.
  - Evidence: server/ai/providers/openai-compatible.ts:206-216 always passes `fetchImpl: this.fetchImpl`; server/security/ssrf.ts:574-590 only uses the pinned undici lookup when `fetchImpl` is absent (this.fetchImpl defaults to global fetch, so it is always present).
  - What still breaks: DNS-rebinding TOCTOU remains for that provider endpoint (the round-2 extension of BUG-097).
- **BUG-041 [P3]** - The CLI provider escalates, but the hiring-agent runner still does not.
  - Evidence: app/api/settings/hiring-agent/run/route.ts:61-86 uses `execFile` with `timeout` only; Node sends one SIGTERM and never SIGKILL, so a child ignoring SIGTERM hangs the request.
  - What still breaks: an unresponsive hiring-agent CLI can hang the API request (round-2 extension of BUG-041).
- **BUG-037 [P3]** - The applications workbench was fixed, but the recorded resumes-list-view sibling still refetches on every event.
  - Evidence: features/resume-builder/resumes-list-view.tsx:95-110 - condition is `resourceType === "resume" || eventType === "resource.updated"`, so every resource update reloads /api/resumes.
  - What still breaks: request churn during source scans (round-2 extension of BUG-037).

## Uncertain entries

None - every entry was decidable from the current code and the fix diff.

## New bugs (regressions)

### [P1] `npm run mcp` crashes: `path` is used without being imported in scripts/mcp-server.mjs
- Location: scripts/mcp-server.mjs:55
- Confidence: high
- Details: The BUG-012 fix added an "invoked as main" guard `const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";` but the file only imports `fileURLToPath` from node:url (line 2); `path` is never imported. Reproduced: `npx tsx scripts/mcp-server.mjs </dev/null` -> `ReferenceError: path is not defined` at module evaluation, before `main()` runs.
- Impact: the MCP server cannot start at all in either stdio or HTTP mode; `npm run mcp` and any MCP client configured to launch this script fail immediately.
- Suggested check: `npx tsx scripts/mcp-server.mjs --stdio </dev/null` (expect the ReferenceError) or add a unit test that imports the script.

### [P3] JSON candidate collection is quadratic on large/truncated model output
- Location: server/ai/providers/json-extract.ts:64-100 (`collectBalancedJsonCandidates`), called from `tryParseJson` and `parseAndValidateStructuredOutput`
- Confidence: high (measured on the real function)
- Details: for each `{`/`[` the code rescans to its matching close. On a truncated JSON blob every opening bracket scans to the end of the string, giving O(n^2) work. Measured with the real `parseAndValidateStructuredOutput`: 50 KB of truncated nested JSON -> 565 ms, 100 KB -> 2.23 s (quadratic, so ~1 MB would take minutes). The BUG-043 fix introduced this; the old code scanned only the first candidate.
- Impact: a large truncated CLI/model response blocks the worker/event loop for minutes instead of failing fast.
- Suggested check: call `parseAndValidateStructuredOutput('{"a":'.repeat(200_000), z.object({...}))` and assert it returns/throws within a time bound; cap total scanned characters.

### [P3] Notification retention re-creates read notifications as unread
- Location: worker/retention.ts:164-171 with server/services/notifications.ts:496-517
- Confidence: medium (static reasoning)
- Details: `pruneOperationalHistory` deletes read/dismissed notifications older than 30 days. `refreshNotifications` upserts candidates by stable dedupe key and preserves read state only when the row still exists; a candidate that still applies after its row was pruned is inserted as a new row with `read_at` NULL.
- Impact: a read notification (e.g. a long-running stale application, source failure or new job match) reappears as unread on the next bell refresh, incrementing the unread badge.
- Suggested check: seed a read notification older than 30 days whose dedupe key still matches a live candidate, run `pruneOperationalHistory`, then `refreshNotifications`, and assert `read_at` is not reset.

## Not bugs / ruled out

- BUG-010 extension assertions (`slice4-matching.test.ts:159`, `matching-and-resume.eval.test.ts:1177-1181`) are lower/upper bound checks on scores, not the unfailable `length >= 0` tautology; they can fail and are paired with an upper bound. Not reopened.
- `mergeSkills` calls `cleanupFactReferences` twice with identical arguments (server/services/profile.ts:2464-2482). The second call is a no-op (all references were already remapped), so it is wasteful but not incorrect.
- `searchJobs` now scans every matching row in JS when an exclusion matcher is active (server/services/jobs.ts:2699-2734). It is correct (pagination in visible space) but unbounded in memory/CPU; acceptable for a local workspace, worth noting for very large job tables.
- `parseAndValidateStructuredOutput` now unwraps envelopes before schema validation (json-extract.ts:326-380). A legitimate payload with a top-level `result`/`content` string that is itself JSON could be unwrapped unexpectedly; checked the current AI schemas - none has such a top-level key, so no current impact.
- The packet PDF test in v2-ats-refinement-packet.test.ts still needs Chromium and will fail (not skip) in a browserless CI; test-robustness note, not a product defect.
- `scripts/restore-local.mjs` depends on `tsx` at runtime (documented residual). Verified it reuses the server validation/rollback pipeline; accepted per the documented plan.

## Summary

- Verdict counts: 174 total - 169 VERIFIED-FIXED, 5 REOPENED (BUG-150, BUG-125, BUG-097, BUG-041, BUG-037), 0 UNCERTAIN.
- New bugs: 3 - P1 x1 (scripts/mcp-server.mjs `path` ReferenceError), P3 x2 (quadratic JSON candidate scan; notification retention resurrects read notifications).
- All 44 fix test files (303 tests) pass; the reopened entries are extension call sites recorded in BUG_LIST, not the originally reported locations, except where noted.
- Confidence that all 174 fixes are genuine: high for the reported failure modes (each was checked against current code, not just changed lines). Confidence that no regression remains: medium-high - the fix diff is large and I found one definite new crash plus two smaller regressions; the MCP script bug shows the fix cycle did not execute every changed entry point.
