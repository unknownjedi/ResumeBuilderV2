# Round 4 - full-app-f

Agent: full-app-f

Files reviewed (full): `server/db/schema/**`, `server/db/client.ts`, `shared/**`, `worker/**` (index, scheduler, mcp-http-supervisor, bootstrap, handlers), `server/queue/task-queue.ts`, `server/events/task-events.ts`, `server/files/paths.ts`, `server/logging/logger.ts`, `server/security/**`, all 40 files under `server/services/**`, all connectors under `server/connectors/**`, all files under `server/ai/**`, `server/documents/**`, `server/mcp/server.ts`, every route under `app/api/**`, `app/layout.tsx`, `app/(workspace)/layout.tsx`, `components/shell/**`, `components/documents/pdf-preview-viewer.tsx`, `components/ui/**`, `components/motion/**`, `scripts/**`, `tests/e2e/**`, and the major feature files (`resume-studio.tsx`, `settings-workbench.tsx`, `backup-restore-panel.tsx`, `sources-manager.tsx`, `overview-workbench.tsx`, `discover-workbench.tsx`, `job-detail-view.tsx`, `applications-workbench.tsx`, `cover-letter-answers-panel.tsx`, `career-profile-workbench.tsx`, `search-profiles-workbench.tsx` (lines 1-1389), `entity-editors.tsx` (lines 1-1580), `import-review-panel.tsx` (lines 1-1300), all feature `api.ts` clients).

Coverage: I read production code end to end for the server, worker, queue, connectors, AI pipeline, security helpers, MCP server and document rendering. For client features I read every API client and the stateful logic of the large workbenches, but skimmed or skipped pure JSX/form-field tails and type-only modules to reserve budget for the audit priorities: `entity-editors.tsx` 2881-4150, `import-review-panel.tsx` 1301-2503, `search-profiles-workbench.tsx` 1390-2697, `persona-variants-panel.tsx`, `exclusions-panel.tsx`, `skill-gap-panel.tsx`, `features/*/types.ts` (except the normalizers quoted below), `features/applications/offer-panel.tsx` middle, `features/job-sources/csv-import-dialog.tsx`, `features/resume-builder/types.ts`, `features/career-profile/types.ts`, `features/search-profiles/types.ts`, the `app/(workspace)/**/page.tsx` wrappers (thin server components), and unit/ai-eval tests (searched for tautological/skipped assertions instead of reading every line; e2e specs were read in full). No source file was modified.

## New bugs

### [P2] Headless rendered scraping only blocks main-frame navigation, so page subresources and iframes can reach loopback/LAN hosts (blind SSRF)
- Location: `server/documents/rendered-html.ts:200-223` (route handler); reached from `server/connectors/scrape-recipe/index.ts:1559-1603` (`rendered_dom` recipe -> `renderHtmlWithPlaywright`)
- Confidence: high
- Details: the browser context is created with JavaScript enabled (line 200-203) and the only network guard is:
  `if (request.isNavigationRequest() && request.frame() === mainFrame) { assertNavigableHttpUrl(request.url()) ... }` otherwise `route.continue()`.
  An iframe navigation is a navigation request but its `frame()` is not the main frame, and `fetch`/XHR/`<img>`/`<script>`/`<link>` requests are not navigation requests at all, so none of them are checked or aborted. `assertNavigableHttpUrl` itself only rejects literal private IPs/hosts, but the top-level URL is validated by the caller; the subresource URLs are not validated anywhere.
- Impact: a hostile (or merely compromised) public career page processed by a `rendered_dom` scrape can drive the headless Chromium to request `http://127.0.0.1:<port>/...`, `http://192.168.x.x/...`, `http://[::1]/...`, `http://169.254.169.254/...` etc. Responses are not readable cross-origin, but requests are sent: state-changing GET/POST endpoints on local services can be triggered (`fetch(..., {mode:"no-cors"})`), internal ports can be probed, and the main-frame redirect protection can be bypassed through an iframe. This is the same class of hole the main-frame check was added to prevent.
- Suggested check: serve a page containing `<iframe src="http://127.0.0.1:PORT/probe">` and `fetch("http://127.0.0.1:PORT/probe2", {mode:"no-cors"})`; run it through `renderHtmlWithPlaywright` and assert the local test server receives neither request (today it receives both).

### [P3] IPv6 SSRF blocklist misses 6to4 (`2002::/16`) and IPv4-translated (`::ffff:0:0/96`) ranges
- Location: `server/security/ssrf.ts:159-242` (`isBlockedIpv6`), used by `isPrivateOrReservedIp` (248-258) and `validatePublicHttpUrl` (300-308)
- Confidence: medium
- Details: the function deliberately unwraps IPv4-mapped (`::ffff:a.b.c.d`), deprecated IPv4-compatible (`::a.b.c.d`), NAT64 (`64:ff9b::/96`, `64:ff9b:1::/48`) and blocks Teredo (`2001::/32`), because those ranges embed an IPv4 address. It does not handle `2002::/16` (6to4, IPv4 is bytes 2-5) or `::ffff:0:0/96` (IPv4-translated/SIIT). Evaluating the exported function gives `isPrivateOrReservedIp("2002:7f00:1::") === false` and `isPrivateOrReservedIp("::ffff:0:127.0.0.1") === false`, while `::ffff:127.0.0.1` and `64:ff9b::127.0.0.1` are correctly `true`; so `http://[2002:7f00:1::]/` passes `validatePublicHttpUrl`.
- Impact: a URL literal that embeds 127.0.0.1/private IPv4 can bypass the private-address guard. Exploitability depends on the host having a 6to4/SIIT route, which is why this is P3 rather than higher, but the blocklist is security-critical and already treats the analogous Teredo/NAT64 encodings as blocked.
- Suggested check: unit test `isPrivateOrReservedIp("2002:7f00:1::")` (currently false) and `isPrivateOrReservedIp("::ffff:0:127.0.0.1")`.

### [P3] Operational history grows without bound: only `task_events` has a retention policy
- Location: `worker/index.ts:513-523` (the only pruning call), `server/events/task-events.ts:208-254` (`pruneOldEvents`); no deletion path exists anywhere for `background_tasks`, `source_runs`, `discovery_scans`, `ai_runs`, `mcp_tool_runs`, `notifications`, `application_events`, `ats_evaluations`, `document_exports` (verified by grepping for `DELETE FROM <table>` / `.delete(<table>)` across `server/`, `worker/`, `app/`), and exported files under `APP_DATA_DIR/exports/**` are never removed (`server/services/resumes.ts:2824-2856`, `server/services/applications.ts:2156-2184`)
- Confidence: medium
- Details: `task_events` is pruned to 7 days / 10,000 rows, but the owning `background_tasks` rows are kept forever; the scheduler enqueues a `source.fetch` task per overdue source every 30 s tick (`worker/scheduler.ts:94-104`), so completed tasks accumulate continuously. Each scan adds `source_runs` rows, each refine pass adds `ats_evaluations`, each match adds `match_runs` (already BUG-166), each AI call adds `ai_runs`, each MCP call adds `mcp_tool_runs`, each discovery scan adds `discovery_scans`, `refreshNotifications` adds `notifications` rows (never retracted - BUG-075), and every export adds a `document_exports` row plus a file on disk. `pruneOldBackups` (`server/services/backup.ts:245-279`) also explicitly exempts `pre_restore`/`pre_reset` archives, so every restore/reset leaves a permanent archive (arguably intentional safety, but it is another unbounded bucket). Retention is therefore inconsistent: one growing table is bounded and every other one is not.
- Impact: local DB, backup archives and exports directory grow forever on a long-running install; list/count queries over tasks, runs, evaluations and notifications degrade linearly; backups get slower and larger.
- Suggested check: run repeated scans/exports/refines against a test DB and confirm row counts for each table only increase; inspect `APP_DATA_DIR/exports` after N exports.

### [P3] `upsertDiscoveredCompanySource` is check-then-insert with no transaction, so concurrent discovery/watchlist runs can hit the source unique index
- Location: `server/services/sources.ts:2028-2130` (read `allSources`, dedupe in JS, then `INSERT` at 2108), `server/services/sources.ts:1953-1994` (`resolveOrCreateCompanyRecord`); callers `server/services/discovery.ts:1758-1764` and `server/services/watchlist.ts:388-394`
- Confidence: medium
- Details: uniqueness for sources is enforced by `job_sources_type_identifier_uidx` (and by the JS `sameHostPath` loop), but the existence check and the insert are not in one transaction and there is no `ON CONFLICT` handling. The worker (discovery scan) and the web process (watchlist resolve, or two browser tabs) use separate SQLite connections, so both can pass the loop and one insert throws `SQLITE_CONSTRAINT_UNIQUE`. For companies, `companies_normalized_name_idx` is not unique, so the same race silently creates duplicate company rows instead.
- Impact: a watchlist resolve returns 500, or an entire discovery scan is marked failed after doing most of its work (the exception propagates out of `runActiveJobDiscoveryScan`); duplicated companies split provenance/history.
- Suggested check: open two connections, have both call `upsertDiscoveredCompanySource` with the same resolved portal after both have read the source list (e.g., pause one inside a test hook), and observe the unique-constraint error / duplicate company.

### [P3] `tailor-resume` API accepts `emphasizeFactIds` and silently ignores it
- Location: `app/api/jobs/[id]/tailor-resume/route.ts:24` (schema), `app/api/jobs/[id]/tailor-resume/route.ts:75-77` (handler never uses it); client surface `features/resume-builder/api.ts:80-99`
- Confidence: high (that it is ignored); medium that this is unintended
- Details: the body schema validates an array of up to 100 fact IDs, but the handler only forwards `searchProfileId`, `personaId`, `mode`, `regenerate` and `templateSettings` to `createOrTailorResumeDraft`, and no service accepts an emphasis parameter. The client API type advertises the field as well.
- Impact: callers (including MCP/automation built against the documented route shape) believe selected facts are emphasized; output is identical, with no error to signal the no-op.
- Suggested check: POST twice, with and without `emphasizeFactIds`, and diff the resulting draft; they are identical.

### [P3] MCP tool audit write is not isolated from tool execution: a failed audit insert turns a successful tool call into an error
- Location: `server/mcp/server.ts:745-777` (`runAudited`, success and error paths), `server/mcp/server.ts:241-273` (`recordMcpToolRun` insert, no try/catch); contrast `server/ai/providers/index.ts:107-136` where `recordAiRun` catches telemetry failures
- Confidence: medium-high
- Details: in the success path `recordMcpToolRun` runs after `fn()` and before returning; if the insert throws (`SQLITE_BUSY` after busy_timeout, `SQLITE_FULL`, I/O), the exception propagates and the tool result is replaced by an error. In the error path, a throwing audit insert also replaces the original tool error.
- Impact: a transient DB writer error is reported as a tool failure even though the mutation (import/application/export/…) committed; an MCP client may retry a non-idempotent tool.
- Suggested check: make the audit insert throw (e.g., close or make the DB read-only right after `fn`) and call `import_job`; the tool reports failure although the job was imported.

## Extensions of existing bugs

- BUG-069 also at `features/applications/confirm-applied-dialog.tsx` (`ConfirmAppliedForm`): unchecking "Cover letter"/"Application answers" sends `coverLetterId: null` and `answerIds: []`, but `transitionApplicationStatus` treats those as "use latest cover letter / all answers" (`server/services/applications.ts:1320-1376`), so the frozen snapshot still contains the materials the user explicitly excluded.
- BUG-036 / BUG-091 (optimistic rollback restores a whole-list snapshot): same pattern at `features/overview/overview-workbench.tsx:825-879` (`handleRowState` restores the entire previous overview) and `features/job-discovery/watchlist-panel.tsx` (`handleToggleAutoScan`, `handleDelete` restore the full item list), so a concurrent resolve/refresh can be clobbered by a failed action.
- BUG-019 also at `server/services/source-csv-import.ts:799-812`: re-import sets `enabled` (and health) without resetting `approval_status`, so a previously rejected/pending source can be "enabled" but never scheduled (`enqueueAllSourceRuns`/scheduler require `approval_status='approved'`).
- BUG-143 also at `career_persona_items.item_id`: `deleteSkill`/`mergeSkills` (`server/services/profile.ts:2074-2203`) do not re-point or delete persona curation rows for the merged/deleted skill (the polymorphic `item_id` has no FK), so persona inclusions/preferred variants dangle; round 3 already recorded `bullet_variants.parent_id` and `match_evidence.linked_fact_id`.
- BUG-081 also at `features/resume-builder/resume-studio.tsx:1695-1715` (`handleApplyProposedContent`) and `:1822-1850` (`handleRetailorWithPersona`): both clear the autosave timer and set `isDirtyRef.current = false` before a network operation that is not a save of the current snapshot, so a failed apply/re-tailor discards unsaved edits.

## Disputes

None. I re-checked BUG-157 through BUG-167 against the code and each is valid:
- BUG-157: `coverLetters`/`applicationAnswers` lookups in the snapshot and packet paths filter by `jobId` only (`server/services/applications.ts:1320-1376`, `2782-2942`) and versions by `jobId` only (`1152-1170`).
- BUG-158: `ingestSourceBatch` commits at `worker/handlers/index.ts:695-714` before the run/source bookkeeping at `754-832`; the catch at `880-1027` then marks the source failed.
- BUG-159: `features/overview/types.ts:723-739` reads `profileNeedsReviewCount`, and `server/services/overview.ts` `computeNeedsAttention` never emits it (its `counts` object has only drafts/ready/sourceFailures/duplicates/dueFollowups/stale).
- BUG-160: `validateStructuredResumeFactuality` (`server/ai/schemas/resume-generation.ts:906-924`) validates `skillItem.factId` and evidence refs but never the displayed `name`.
- BUG-161: `findDuplicateAnswerGroups` (`server/services/maintenance-cleanup.ts:82-127`) sorts by filled/newest without considering `userEditedState`; `applyLegacyCleanup` then deletes the losers (`244-253`).
- BUG-162: `app/api/events/route.ts:73` captures `getSqlite()` once; restore/reset call `closeDatabase()` (`server/services/backup.ts:970`, `1120-1124`), while heartbeat keeps the stream open.
- BUG-163: `completeTaskFailure` requeues without clearing `cancel_requested_at` (`server/queue/task-queue.ts:686-783`) and the queued claim branch has no cancel filter (`416-434`).
- BUG-164: nothing reconciles `source_runs.outcome='running'` or `discovery_scans.status='running'` after a crash (`worker/handlers/index.ts:468-493`, `server/services/discovery.ts:1385-1416`, `1944-1961`).
- BUG-165: the retention horizon is only checked when the stream opens (`app/api/events/route.ts:120-152`); pruning can delete unconsumed events afterwards.
- BUG-166: `computeJobMatch` appends a run plus evidence on every call and no pruning exists (`server/services/matching.ts:2399-2518`, `2543-2638`).
- BUG-167: the client expects `duplicateCandidates` (`features/job-discovery/api.ts:199-204`) while `ingestManualJob` returns only `duplicateCandidatesCreated` (`server/services/jobs.ts:1942-1957`).

## Not bugs / ruled out

- `getCssRule` (`server/documents/resume-renderer.ts:184-195`): the `accent` and `full` branches produce the same border; purely cosmetic, no runtime defect.
- `pruneOldBackups` exempting `pre_restore`/`pre_reset` archives: deliberate safety behavior (mentioned in the retention entry, not claimed as a logic error).
- `OverviewNeedsAttention.totalCount` omits duplicate candidates while `counts.pendingDuplicates` includes them (`server/services/overview.ts:905-925`): the field is not consumed anywhere in `app/` or `features/`, so there is no observable bug today.
- ATS ordering drift: `getLatestAtsEvaluationRow` orders by `createdAt DESC, passNumber DESC` (`server/services/ats/evaluator.ts:856-865`) while `loadLatestAtsForJob` orders by `passNumber DESC, createdAt DESC` (`server/services/jobs.ts:2512-2518`); pass numbers are monotonic in every writer, so both pick the same row.
- Client vs server sensitive-prompt regex drift (`features/applications/types.ts:397-412` vs `server/ai/schemas/resume-generation.ts:938-975`): display-only; `normalizeApplicationAnswer` also honors the server's `requiresHumanInput`, and the client list is stricter in one place (relocation).
- Workable self-referential `nextPage` cursor (`server/connectors/workable/index.ts:530-538`): the worker caps the loop at `MAX_FETCH_PAGES` and marks the batch incomplete, so no infinite loop.
- `searchJobs` FTS query (`server/services/jobs.ts:1960-1974`): metacharacters are stripped and each token is quoted/escaped, so no FTS5 injection.
- `assertPathWithin` (`server/files/paths.ts:130-163`): resolves the nearest existing ancestor and checks the real path, so symlink escapes are handled.
- `validateDocxContainer` (`server/security/upload-guard.ts:131-412`): bounds entry count, declared and actual expanded sizes, ratio, duplicate names, macros/encryption and local-header offsets - solid.

## Summary

- New: P0 0 · P1 0 · P2 1 (rendered-scrape subresource SSRF) · P3 5 (IPv6 SSRF range gap, unbounded operational-history retention, discovered-source upsert race, ignored `emphasizeFactIds`, MCP audit-write coupling)
- Extensions: BUG-069, BUG-036/091, BUG-019, BUG-143, BUG-081
- Disputes: none (BUG-157..167 all re-verified as valid)
- Status-column/lifecycle audit: the crash-orphaned finalizers are already covered by BUG-164 (source runs, discovery scans), BUG-098 (maintenance state) and BUG-162 (SSE handle); the remaining gap is retention (new entry above) since `task_events` is the only growing table with pruning.
- Confidence that no further bugs remain in the reviewed area: medium-high for the server/worker/queue/connectors/AI/documents/MCP core (read fully); medium for the client feature workbenches, where the tails of the largest JSX files and several type-only modules were skimmed rather than read line by line.
