# Round 2 - full-app-a

Agent: full-app-a
Coverage:
- Config/foundation: package.json, tsconfig.json, next.config.ts, drizzle.config.ts, vitest.config.ts, playwright.config.ts, proxy.ts, AGENTS.md (via system prompt), both spec files consulted selectively.
- server/** read end to end: db/client.ts and all schema files; security (host-origin, ssrf, upload-guard, redaction); queue/task-queue; events; files/paths; logging; all 27 services (jobs, matching, search-profiles, applications, resumes, profile, sources, source-repair, source-csv-import, discovery, watchlist, exclusions, skill-gap, personas, overview, analytics, notifications, offers, interviews, calendar, answer-bank, backup, maintenance, maintenance-cleanup, diagnostics, integration-credentials, language/job-language, settings, tasks); all AI modules (types, providers/index/openai-compatible/cli/json-extract, schemas, relevance, resume-content-budget, workflows analyze-job/generate-materials/parse-resume); all 15 connectors; all ATS modules (evaluator, refine, parse-integrity, lexical-bm25, engineering-rubric, semantic-seniority, types, index); MCP server; documents (extract, rendered-html, preview-cache, resume-renderer).
- app/** read end to end: layout and all workspace pages, and every /api route handler (host/origin guard coverage was checked mechanically for every route file).
- worker/** read end to end (bootstrap, index, handlers, scheduler, mcp-http-supervisor).
- shared/**, components/shell/* (workspace shell/context, nav items, command palette, notification bell, SSE provider), components/documents/pdf-preview-viewer.tsx.
- features/**: all logic-bearing workbenches/panels read in full or in large part (discover, job detail page + view, manual import, watchlist, duplicate review, quick capture, mismatch, applications workbench, cover-letter/answers panel, interview/offer/answer-bank panels, confirm-applied, resume studio, AI update form, ATS meter, master bullet picker, resumes list, settings workbench, backup/restore panel, search-profiles workbench, exclusions, skill gap, career-profile workbench, persona variants, import review, entity editors, CSV import dialog). Client api.ts for job-discovery, resume-builder, overview, applications, search-profiles, career-profile and job-sources were read; job-discovery/types.ts and search-profiles/types.ts and resume-builder/types.ts were read in full; the remaining pure type-mapping files (applications/types.ts, career-profile/types.ts, job-sources/types.ts, overview/types.ts) were read partially/targeted.
- scripts/** read end to end (run-local, backup-local, restore-local, run-playwright-tests, setup-pdf-browser, mcp-server).
- tests/** reviewed by pattern scan plus full reading of the discovery-scan suite and spot inspection of the assertions/areas touched by existing test entries. Not every one of the 14.4k test lines was audited individually; no new test-only defect was established beyond the tautologies listed under extensions.
- Skipped: node_modules, .next, worker/dist, data/, public/pdf, package-lock.json, reviews/ (as instructed).

## New bugs

### [P2] Scheduled local backups toggle is persisted but nothing ever schedules a backup
- Location: server/services/settings.ts:69 (schema default), 153 (patch key), 308-311 (persisted); features/settings/settings-workbench.tsx:1298 (saved), 2421-2440 (switch + "Periodically archive..." copy). No consumer: worker/scheduler.ts only enqueues `source.fetch`; the only `backup.create` enqueues are app/api/backup/route.ts:36-44 (explicit manual/async request) and the handler registration worker/handlers/index.ts:1880.
- Confidence: high
- Details: `scheduledBackupsEnabled` is read only by the settings service and the settings UI. A repo-wide grep (excluding tests/settings) finds no scheduler, worker tick, timer or route that reads it to enqueue `backup.create`. `backupRetentionCount` is only applied when a backup happens to be created.
- Impact: a user enables "Scheduled local backups", sees it saved, and no backup is ever taken automatically. Data-protection expectation is silently unmet (the only backups are manual or pre_restore/pre_reset safety snapshots).
- Suggested check: enable the switch, advance the clock / wait, assert a `.tar.gz` appears in APP_DATA_DIR/backups and a `backup.create` task exists; grep for any reader of the setting outside settings.ts.

### [P2] Deleting a search profile silently cascades away resume drafts, cover letters, and application answers
- Location: server/services/search-profiles.ts:1374-1415 (deleteSearchProfile checks only `applications` and `resume_versions`); schema cascades server/db/client.ts:514 (resume_drafts), 618 (cover_letters), 634 (application_answers), plus 273, 455, 484, 847 (skills, match runs, user job states, exclusions); the confirmation copy features/search-profiles/search-profiles-workbench.tsx:2670-2675 only mentions match runs and saved job states.
- Confidence: high
- Details: `search_profile_id` is `REFERENCES search_profiles(id) ON DELETE CASCADE` on resume_drafts, cover_letters and application_answers, while applications and resume_versions are RESTRICT and are the only relations the service checks. A profile that has tailored resume drafts (with their resume_claims/evidence) and generated cover letters but no application or exported version deletes all of them in one statement. The DELETE route returns `{deleted:true}` and the dialog never discloses this.
- Impact: irreversible loss of generated/tailored materials (drafts, claims, cover letters, answers) that the user did not intend to delete. The UI stays consistent because everything is gone.
- Suggested check: create a profile, tailor a resume draft and a cover letter (no application/version), delete the profile, count resume_drafts/cover_letters before and after.

### [P2] Deleting or merging career facts leaves dangling evidence references, making affected drafts and versions unsaveable/unexportable
- Location: writers server/services/profile.ts:1483-1496 (deleteExperience), 1690-1703 (deleteProject), 1880-1893 (deleteAchievement), 2174-2185 (mergeSkills deletes the source skill after re-pointing evidence_links), 2190-2202 (deleteSkill), 2317-2330 (deleteEducation), 2453-2466 (deleteCertification), 2572-2585 (deleteLanguage); storage server/db/client.ts:548-556 and server/db/schema/applications.ts:146-162 (`resume_claim_evidence.fact_id` is plain text with no FK, and structured_content_json embeds evidenceRefs); consumers server/services/resumes.ts:880-887 (PATCH validation), 2061-2066 (autosave path), 2775-2786 (exportResumeDocument validates a version against the *current* catalog), server/services/applications.ts:2017-2035 (updateCoverLetter), 2499-2513 (updateApplicationAnswer), 2859-2866 (bundleApplicationPacketZip).
- Confidence: high on the mechanism, medium on how often users hit it
- Details: none of the profile delete/merge paths clean up or remap `resume_claim_evidence`, resume structured content, cover-letter evidence refs, or frozen application snapshots. `buildVerifiedFactCatalog` only includes existing verified facts, so after the fact is gone every document that cites it fails `validateClaimAgainstCatalog` with "cites unverified, rejected, or non-existent fact". `mergeSkills` even re-points `evidence_links.target_id` to the target skill, leaving claims pointing at the deleted source id.
- Impact: after deleting a fact (or merging a duplicate skill, a first-class UI action), the job's resume draft can no longer autosave or be edited until the user manually detaches the stale ref, old immutable versions can no longer be exported, and cover-letter/answer edits fail with a confusing factuality error.
- Suggested check: create a verified skill, tailor a resume citing it, export a version, then merge the skill into another one; attempt to PATCH the draft and export the old version.

### [P3] AI-update apply path bypasses the resume page-budget guard
- Location: server/services/ats/refine.ts:1926-2162 (proposeAiResumeUpdate never calls fitResumeToPageBudget, unlike the refinement loop at 1680-1688); server/services/resumes.ts:2123-2239 (applyGroundedAiResumeContent persists the document as-is).
- Confidence: medium
- Details: `mergeAiUpdateIntoDoc` can replace every bullet of an entry (schema allows up to 8 per entry) and append every `addedSkills` item, and the result is persisted without the page-budget trimming that generate-materials and the refine loop deliberately apply ("so ATS keyword coverage cannot grow the resume into a third page").
- Impact: applying a reviewed AI update can silently push the resume past the 1-2 page target; the ATS/preview will show the overflow only after the fact.
- Suggested check: seed a 1-page draft, apply an AI proposal that adds 8 bullets to several entries, then estimate pages on the result.

### [P3] `embedded_json` recipes with cursor pagination never advance past the first page
- Location: server/connectors/scrape-recipe/index.ts:1353 (`let parsed: unknown;`), 1378-1394 (embedded_json branch never assigns `parsed`), 1417-1420 (`cursor = nextCursorValue(parsed, pagination)`).
- Confidence: high (logic), medium on how often the recipe generator emits this combination
- Details: for `embedded_json` the page payload lives only in the local `blobs`/`pageItems` variables, so `nextCursorValue` always resolves against `undefined` and returns null; the loop breaks after page 0. `fetch()` then still reports `isCompleteSnapshot: true` (BUG-002), so the rest of the board is closed.
- Impact: silent, permanent loss of everything after page 1 for recipes configured with cursor pagination (and mass closure through the known completion bug).
- Suggested check: embedded_json recipe with pagination `{type:"cursor", json_field:"next"}` and two pages; assert page 2 is fetched and ingested.

### [P3] JSON-LD postings without identifier/url on one page collide on externalId
- Location: server/connectors/generic-careers/index.ts:504-520 (canonicalUrl falls back to `entry.pageUrl`; externalId = identifier ?? canonicalUrl ?? hash - the hash is unreachable because canonicalUrl is never null); consumption server/services/jobs.ts:1272-1451 (existing (source_id, external_id) row is updated in place).
- Confidence: medium
- Details: a career page that embeds several JobPosting objects without `identifier` and without `url` yields the same externalId (the page URL) for each. In ingestion the first creates the job/source record and each subsequent one takes the "existing source record" branch and overwrites title/description of the same canonical job.
- Impact: all but the last posting on such a page are silently lost/overwritten (one job remains with mixed content).
- Suggested check: generic_career_page source returning two JobPostings without identifier/url; ingest and assert two jobs exist with distinct externalIds.

### [P3] Phenom returns cursor "0" for an empty page when totalHits > 0, causing repeated re-fetches
- Location: server/connectors/phenom/index.ts:730-736 (`page.jobs.length === 0` → `covered = offset >= totalHits`, break), 759-763 (`nextCursor: ... String(offset)`); worker/handlers/index.ts:544-556 (`cursor` "0" is truthy, loop continues up to MAX_FETCH_PAGES=50).
- Confidence: high (logic)
- Details: with offset 0, zero jobs and a non-zero totalHits (transient upstream inconsistency or a filter mismatch), `covered` is false so `nextCursor` becomes the string "0"; the worker treats it as a real cursor and re-fetches the same page until the 50-page cap, marking the run partial.
- Impact: ~49 redundant network requests per run and a permanently partial run; no closure (isCompleteSnapshot false) but wasted time and rate-limit budget.
- Suggested check: mock a Phenom response with totalHits 100 and an empty jobs array; assert the connector does not return cursor "0".

### [P3] One invalid persisted settings field silently reverts every setting to defaults in memory
- Location: server/services/settings.ts:240-287 (single AppSettingsSchema.safeParse over all merged sections), 283-285 (`...(merged.success ? merged.data : defaults)`).
- Confidence: high
- Details: sections are merged one by one (so an old or corrupt value survives the merge), but the whole object is validated at once. A single invalid value - e.g. a legacy `ai.provider` string, `discovery.defaultWorkplaceTypes: []` (min 1), an out-of-range `mcp.httpPort` - makes the entire parse fail and `getSettings` returns pure defaults, discarding AI provider, caps, ATS threshold, discovery and MCP settings for every caller (worker included).
- Impact: silent global settings reset in memory; the next save from the settings UI (which is populated from this default-laden payload - see BUG-090) persists the defaults over the user's real settings.
- Suggested check: write `app_settings_v1` with one invalid nested value (e.g. `discovery.defaultWorkplaceTypes: []`) and a valid `ai.provider`; assert getSettings still returns the valid persisted provider.

### [P3] Schedulable source-type lists drifted between Overview and the worker scheduler
- Location: server/services/overview.ts:270-275 (`SCHEDULABLE_SOURCE_TYPES` = greenhouse, lever, ashby, generic_career_page), used at 1057-1070 for `schedulableSourcesCount` and `nextScheduledScanAt`; worker/scheduler.ts:21-33 schedules 11 types.
- Confidence: high
- Details: this is a second hardcoded allowlist independent of the worker's. It omits smartrecruiters, workday, workable, bamboohr, breezy, phenom and scrape_recipe, which the worker does schedule, so the Overview "next scheduled scan" can be null or too late and the schedulable count is wrong. (It also omits rss/json like BUG-005, but the worker list is the authoritative one and this list diverges in the other direction too.) Related to BUG-005 but a distinct duplicated-logic drift.
- Impact: misleading scan status on Overview (wrong next-scan ETA and count).
- Suggested check: DB with only a scrape_recipe or workable source; compare Overview.nextScheduledScanAt with the worker's due computation.

### [P3] Manual import returns job detail hydrated without the requested search profile
- Location: server/services/jobs.ts:1913-1914 (`getJobDetail(jobId, resolvedDb)` with no options) vs 2618-2634 (`userJobState = allUserJobStates[0]`, `application = allApplications[0]` when searchProfileId is absent); the import request accepts `searchProfileId` at 146.
- Confidence: high
- Details: `ingestManualJob` resolves the profile for exclusion matching but drops it when hydrating the response. The drawer opened right after import (discover-workbench.tsx:632-657) therefore shows the discovery state/application of an arbitrary profile (first row), not the active one.
- Impact: wrong Saved/Dismissed badge and possibly a wrong application panel immediately after import.
- Suggested check: two profiles, job saved by profile A, import same job as profile B, inspect the response `userJobState.searchProfileId`.

### [P2] Command palette job search never returns any job result
- Location: components/shell/command-palette.tsx:157-168 (the filter requires `typeof item.company === "string"`), query at 140-143; server response shape app/api/jobs/route.ts:117-146 -> server/services/jobs.ts:2200-2372 (`companyName`, never `company`).
- Confidence: high
- Details: `/api/jobs?q=...&limit=6` returns items with `companyName` (the client's own `normalizeJobListItem` in features/job-discovery/types.ts also maps `companyName`). The palette parses the raw JSON and drops every item that lacks a literal `company` string, so `jobResults` is always empty and the "Jobs" group never renders - while the placeholder and the palette description advertise job search.
- Impact: the advertised job lookup in Cmd+K is dead; users can only navigate and switch profiles.
- Suggested check: type 3+ characters of an existing job title in Cmd+K and assert a Jobs group appears.

### [P3] Resume delete dialog promises versions are preserved, but deletion is refused when a version exists
- Location: features/resume-builder/resumes-list-view.tsx:322-354 (copy at 331-335), features/resume-builder/api.ts:214-227; server/services/resumes.ts:2515-2554 (409 DRAFT_HAS_VERSIONS when any resume_versions row exists), server/db/schema/applications.ts:164-201 (resume_versions -> resume_drafts ON DELETE RESTRICT).
- Confidence: high
- Details: the dialog says "This removes the editable working draft ... Exported immutable versions already linked to applications are preserved", implying the delete succeeds and versions survive. The service instead refuses the delete entirely if the draft has any version, so the user gets an error toast after confirming.
- Impact: misleading destructive-action copy; the only way to remove an exported draft is to archive it, which the dialog does not say.
- Suggested check: export a version, then click Delete draft and confirm; observe the 409.

### [P3] Discover list response lacks fields the client relies on, so duplicate and source badges never appear
- Location: server/services/jobs.ts:2200-2373 (searchJobs SELECT/mapping never returns `primarySourceName`, `sourceCount`, `duplicateCandidateCount`, `hasDuplicateCandidates`, `pendingDuplicateCount` or `sources`); app/api/jobs/route.ts:117-146; client features/job-discovery/api.ts:94-124 (reads `root.sources`, `root.pendingDuplicateCount`), features/job-discovery/types.ts:1213-1218, 1320-1323, 1240-1251 (defaults 0/false/1); UI features/job-discovery/discover-workbench.tsx:684-692, 1111-1113, 1140-1144.
- Confidence: high
- Details: the client parses these fields for the row badges and the "Review duplicates" count, but the list endpoint never emits any of them (`hasDuplicateCandidates` is only reachable via `dupCount > 0`, and dupCount defaults to 0). For source options the client falls back to `listSources()`, so the filter still works, but `primarySourceName` and the duplicate badges are permanently empty, and `pendingDuplicateCount` falls back to `items.filter(hasDuplicateCandidates).length` = 0.
- Impact: duplicate review looks permanently empty and "Needs duplicate review" never shows on a row, even when proposed candidates exist; source name is never shown in the ledger.
- Suggested check: create two jobs with a proposed duplicate candidate, load /api/jobs, assert no item contains hasDuplicateCandidates/duplicateCandidateCount and the Discover badge stays hidden.

### [P3] CLI argument tokenizer eats backslashes, mangling Windows paths in argument templates
- Location: server/ai/providers/cli-provider.ts:114-164 (`tokenizeArgsTemplate`), used for the AI CLI template and for the hiring-agent command (app/api/settings/hiring-agent/run/route.ts:220-243, test/route.ts:160-180).
- Confidence: medium (code is certain; likelihood of users entering Windows paths is moderate)
- Details: outside single quotes a backslash always starts an escape (`escaping = true`), so `C:\tools\agent.exe` tokenizes to `C:toolsagent.exe`. POSIX shell-like escaping is intended, but on Windows the separator is the escape character, and BUG-050 already documents that the Windows CLI path is half-supported.
- Impact: a configured CLI/args template containing a Windows path silently resolves to a non-existent executable/argument.
- Suggested check: on win32 (or by calling the function directly) tokenize `"C:\\tools\\cli.exe" --flag` and assert the first token round-trips.

## Extensions of existing bugs

- BUG-130 also at server/services/sources.ts:658-672 (`updateSource`): editing `baseUrl`/`config` of a source leaves `lastEtag`/`lastModified` untouched, so the next fetch sends conditional headers for a different resource and can get a 304 that skips ingestion.
- BUG-072 also at server/services/maintenance-cleanup.ts:69-75 (`normalizeAnswerTextKey` strips everything outside [a-z0-9]): all non-Latin application answers sharing a prompt key collapse into one duplicate group, and `applyLegacyCleanup` (221-264) then *deletes* every row but the kept one - the "Legacy data cleanup" button can destroy valid non-Latin answers.
- BUG-126 also at server/services/matching.ts:2644-2717 (`updateJobRequirementOverride`), 2724-2788 (`upsertCompensationOverride`), 2794-2829 (`deleteCompensationOverride`), and server/services/search-profiles.ts:1153 (`createSearchProfile`), 1517 (`addSearchProfileSkill`), 1623 (`updateSearchProfileSkill`), 1671 (`deleteSearchProfileSkill`): each commits its write and only then runs the full match recompute; a recompute failure returns 500 with the write already persisted.
- BUG-010 also at tests/ai-evals/matching-and-resume.eval.test.ts:1173 and 1177 (`documentedFitScore`/`priorityScore` `toBeGreaterThanOrEqual(0)` - both are clamped to >= 0 by construction) and tests/unit/slice4-matching.test.ts:159 (`searchSkillAlignmentScore` is `Math.max(0, ...)`).
- BUG-041 also at app/api/settings/hiring-agent/run/route.ts:57-86: `execFile(..., { timeout: 120_000 })` sends one SIGTERM on timeout and has no SIGKILL escalation, so a child that ignores SIGTERM leaves the request (and the temp PDF cleanup in the finally block) pending indefinitely - same failure mode as the CLI provider entry.
- BUG-037 also at features/resume-builder/resumes-list-view.tsx:96-110: the SSE handler matches `msg.event.eventType === "resource.updated"` for every resource type (the `resourceType === "resume"` check is only one side of an OR), so every source-scan event refetches `/api/resumes` with no in-flight guard.

## Disputes

None. I re-read the entries that overlap with the areas I reviewed and could not substantiate a clear error in any of them; the ones I touched (BUG-002, 005, 006, 016, 021, 062, 072, 096, 105, 106, 126, 130, 135) all match the current code.

## Not bugs / ruled out

- FTS search (`buildSafeFtsQuery`, server/services/jobs.ts:1960-1974): user input is stripped of FTS metacharacters, wrapped in double quotes with `""` escaping and parameterized - no FTS5 injection.
- `dangerouslySetInnerHTML` at features/job-discovery/job-detail-view.tsx:2274: fed only server-sanitized HTML (sanitize-html allowlist, server/connectors/types.ts:149-183) and re-hardened client-side (117-175); the iframe previews use `sandbox` and `srcDoc` built by the app.
- Export/download paths: filenames are DB-generated or sanitized, and every read goes through `assertPathWithin` (server/files/paths.ts:141-163); backup filenames are additionally regex-restricted (backup.ts:129-146).
- Backup archive validation (server/services/backup.ts:509-886): rejects symlinks/hardlinks/devices, traversal and non-allowlisted prefixes, enforces entry/size/expansion limits, verifies manifest schema, per-file sha256, unmanifested files, DB checksum and SQLite integrity before restoring.
- Upload guard (server/security/upload-guard.ts): magic-byte sniffing, ZIP central-directory walk with per-entry inflation limits, macro/encryption rejection, duplicate-path and traversal checks.
- Host/Origin guard: every /api route except read-only /api/health calls `validateHostAndOrigin`/`guardMutation` (checked mechanically); mutation Origin must exactly equal `http://<local host>`.
- MCP HTTP transport (server/mcp/server.ts:1861-1999): loopback bind, Host and Origin allowlists, Bearer token checked with `crypto.timingSafeEqual`, body bounded at 2 MiB.
- Task queue lease lifecycle (server/queue/task-queue.ts): claim/renew/complete all use CAS on `lease_owner`+`status`, retry backoff is bounded, idempotency unique index backs the enqueue dedupe transaction; the remaining crash/shutdown windows are already BUG-003/004.
- `gmail.sync` exists in TASK_TYPES but has no handler; it is never enqueued anywhere, so no runtime failure.
- `adzuna` is a registered connector but `createSource` explicitly rejects it (sources.ts:432-438) and CSV import's fetchable set excludes it, so the single-page "complete snapshot" in the Adzuna connector cannot be used as a source snapshot.
- PDF export (server/documents/resume-renderer.ts:1393-1470) blocks all network requests via `page.route` and renders app-built escaped HTML only.
- Preview cache keys are content hashes, cache entries are pruned LRU, and filenames are validated against `[a-f0-9]{16,64}` before path resolution (server/documents/preview-cache.ts:248-257).
- SSE route closes controller, timers and abort listener on disconnect; the cursor/reset handling matches the documented "start at latest" semantics.
- Resume Studio `persistSnapshot` request-identity check (`latestSnapshotRef.current === snapshot`) is correct for the non-overlapping case; the overlapping-save race is already BUG-084.

## Summary

- New bugs: 4 x P2, 10 x P3, 0 x P0/P1. (14 new root causes.)
- Extensions: 6 existing entries found at additional call sites (BUG-130, BUG-072, BUG-126, BUG-010, BUG-041, BUG-037).
- Disputes: 0.
- Confidence: the server/service/worker/connector core and the API layer were read in full and I have high confidence in the four P2s (all directly evidenced) and in most P3 logic bugs. The JSON-LD collision and the CLI tokenizer depend on realistic-but-uncommon input, so they carry medium confidence. The client feature layer was reviewed heavily but not every pure type-mapping file was read line by line; residual risk of further undiscovered bugs is moderate, concentrated in UI state-race code (the class already represented by BUG-030-039, 081-095) and in rare multi-process (web + worker + MCP) interleavings.
