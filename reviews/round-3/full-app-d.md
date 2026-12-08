# Round 3 - full-app-d
Agent: full-app-d
Files reviewed: server/queue/task-queue.ts, worker/index.ts, worker/scheduler.ts, worker/bootstrap.ts, worker/handlers/index.ts, worker/mcp-http-supervisor.ts, server/services/maintenance.ts, server/services/backup.ts, server/services/maintenance-cleanup.ts, server/services/discovery.ts, server/services/notifications.ts, server/services/watchlist.ts, server/services/sources.ts, server/services/source-repair.ts, server/services/applications.ts (status/offers/interviews/followups), server/services/interviews.ts, server/services/offers.ts, server/services/calendar.ts, server/services/analytics.ts, server/services/resumes.ts (version/export/apply paths), server/services/ats/evaluator.ts (persistence), server/db/client.ts, server/events/task-events.ts, app/api/events/route.ts, app/api/restore/route.ts, app/api/data/reset/route.ts, app/api/backup/route.ts, app/api/tasks/**, app/api/sources/** (run/approval/repair/scan), app/api/discovery/scan/route.ts, app/api/maintenance/cleanup-legacy/route.ts, components/shell/sse-provider.tsx, components/shell/notification-bell.tsx, components/documents/pdf-preview-viewer.tsx, server/documents/preview-cache.ts, server/documents/resume-renderer.ts, server/documents/rendered-html.ts, server/security/ssrf.ts, server/ai/providers/cli-provider.ts, server/ai/providers/openai-compatible.ts, server/mcp/server.ts (HTTP transport + lifecycle), proxy.ts, next.config.ts

Coverage: Whole-repo orientation via file inventory; deep reads of the task/worker/maintenance/backup/SSE lifecycle paths and the source/discovery/watchlist/application state machines. Spot reads of the remaining services and all API routes relevant to state changes. Not re-reviewed in depth: connector parsing internals (round-1/2 covered), matching/ATS scoring math (round-1/2 covered), most feature UI panels beyond the ones named above.

## New bugs

### [P2] SSE streams keep a closed/stale SQLite handle after restore or reset, so live updates die silently while the UI still says "connected"
- Location: app/api/events/route.ts:73 (single `const sqlite = getSqlite()` captured for the lifetime of the stream), 155-172 (poll loop uses it forever); server/services/backup.ts:970 and 1120-1124 (`closeDatabase()` during restore/reset); server/db/client.ts:1237-1279 (closeDatabase closes the singleton; getSqlite later returns a *new* instance)
- Confidence: high (mechanism), medium (user impact depends on tab lifetime)
- Details: The SSE route resolves the process SQLite singleton once at subscription time and never re-resolves it. Restore and reset run in the same Next.js process and call `closeDatabase()`, which closes that exact handle and clears the singleton. Existing streams keep polling the closed object: every `listEventsAfter` throws ("database connection is not open"), is caught, and is logged (a warning every 750 ms per open stream). After maintenance finishes, `getSqlite()` creates a new connection, but the stream closure still references the old, closed one - forever. Heartbeats keep flowing, so the browser's EventSource never reconnects, and the provider keeps reporting `connected`. The client never sees a `reset` event either, because the server cannot read the event table anymore.
- Impact: after any restore/reset, every already-open tab silently stops receiving task/resource updates (scan progress, job updates, notifications-backed refreshes) until a full page reload; log spam and wasted polling continue indefinitely. `router.refresh()` in backup-restore-panel.tsx:471/522 refreshes RSC data but does not reconnect the SSE stream.
- Suggested check: open a tab with the SSE stream, POST /api/restore (or /api/data/reset), then trigger a resource event: the tab receives nothing while /api/events shows a heartbeat only; server logs repeat the poll error. Verify a reconnect delivers the event.

### [P3] Cancellation does not stick when the running attempt fails: the task is requeued with `cancel_requested_at` still set and can run again
- Location: server/queue/task-queue.ts:686-783 (completeTaskFailure retry branch, UPDATE at 720-732 leaves `cancel_requested_at` untouched), 416-434 (claim query's queued branch has no `cancel_requested_at IS NULL` filter, unlike the running-reclaim branch at 427)
- Confidence: high
- Details: `requestCancellation` on a running task only records `cancel_requested_at`. If the handler then throws an ordinary error before reaching a cancellation checkpoint, the worker's catch (worker/index.ts:357-376) calls `completeTaskFailure`, which transitions the task back to `queued` with backoff and preserves `cancel_requested_at`. `claimNextTask` happily claims queued rows regardless of `cancel_requested_at`, so the supposedly-cancelled task is executed again (a well-behaved handler aborts at its first `isCancelled()` check, but the claim itself increments attempts and any handler work before the first checkpoint runs; a handler that never checks runs to completion). The task also shows as "queued" in the UI after the user cancelled it, potentially for up to the 10-minute backoff.
- Impact: user cancellation is not honored across a failed attempt; duplicate/extra execution and misleading task status.
- Suggested check: enqueue a failing ping task, claim it, request cancellation, let it throw a retryable error, then run claimNextTask again and observe the same task being claimed.

### [P3] Crash/orphaned "running" rows are never reconciled: discovery scans and source runs can stay running forever
- Location: worker/handlers/index.ts:468-493 (source_runs inserted with outcome "running"; finalization only in the same process), server/services/discovery.ts:1385-1416 (scan set to running), 1944-1961 (finalized only in the handler's catch); server/queue/task-queue.ts:366-404 (task lease expiry finalizes the *task*, not the run/scan rows); no reconciliation anywhere (repo grep: no code resets `source_runs.outcome='running'` or `discovery_scans.status='running'`)
- Confidence: high (mechanism), medium (frequency)
- Details: If the worker process is hard-killed (SIGKILL, OOM, power loss) while a source fetch or discovery scan is running, the task row is recovered later by lease reclaim, but the `source_runs` row and the `discovery_scans` row created by that attempt are never finalized. If the task itself is later finalized as `failed` by lease expiry after max attempts (task-queue.ts:366-404), nothing reruns the handler and the scan row stays "running" permanently. The Sources UI disables the "Discovery scan" button while `latestDiscoveryScan?.status === "running"` (features/job-sources/sources-manager.tsx:820-832, Button loading = disabled), so a stuck row can permanently disable starting a new scan from the UI. Run history also shows a phantom in-flight run.
- Impact: misleading permanent "running" state; blocked Discovery-scan button; source delete falls back to archive because the stuck source_runs row counts as history (server/services/sources.ts:712-726).
- Suggested check: kill -9 the worker mid-scan, mark the task failed/exhausted (or never restart the worker), reload Settings: the scan badge stays running and the button stays disabled; `source_runs` keeps an outcome 'running' row.

### [P3] A live SSE client that falls behind the event-retention horizon silently loses events (no reset check inside the poll loop)
- Location: app/api/events/route.ts:120-152 (pruning-horizon check only at connect time), 155-172 (poll loop); server/events/task-events.ts:208-254 (prune by age and max 10k)
- Confidence: medium
- Details: At connection time the route detects an invalid/pruned Last-Event-ID and emits a `reset`. Once connected, the poll loop just calls `listEventsAfter(sqlite, cursor, 200)`; if the worker's 15-minute prune deletes events between the client's cursor and the oldest retained id, the next poll returns only the retained tail and the client never learns it missed events. Background tabs get their 750 ms timer throttled to ~1/min, so they can fall thousands of events behind while the worker ingests sources; the 10k count cap then deletes the events they still needed.
- Impact: subscribers such as Discover/Overview/Applications never refetch for the lost `resource.updated` events; stale UI until an unrelated event or manual reload.
- Suggested check: connect a client, stop consuming (throttle timers), emit >10k events or call pruneOldEvents, then resume: no `reset` is sent and the gap is skipped.

### [P3] `match_runs`/`match_evidence` grow without bound on every scan and every profile edit
- Location: server/services/matching.ts:2399-2518 (every computeJobMatch appends a new run + evidence rows), 2594-2638 (recompute for every enabled profile per touched job), 2543-2589 (every canonical job on profile change); callers worker/handlers/index.ts:727-749, server/services/discovery.ts:1885-1892, server/services/search-profiles.ts:1358; no pruning anywhere (repo grep finds no delete of match_runs)
- Confidence: high (mechanism), medium (severity judgement)
- Details: `computeJobMatch` always INSERTs a new `match_runs` row carrying two large JSON blobs plus one `match_evidence` row per requirement. A daily source scan recomputes matches for every touched job and every enabled profile, and saving a search profile recomputes for every canonical job. Nothing ever deletes old runs, and no unique/latest-row constraint exists, so rows accumulate forever.
- Impact: the DB and every backup grow without bound; the main Discover query joins `mr.id = (SELECT ... FROM match_runs WHERE job_id = ? AND search_profile_id = ? ORDER BY created_at DESC LIMIT 1)` per row (server/services/jobs.ts:2009-2026), which scans an ever-growing set of runs per job/profile, so Discover and job detail slow down linearly over time.
- Suggested check: run the same source fetch N times and count `match_runs` for one (job, profile); measure the planner's work for the latest-run subquery after thousands of runs.

### [P3] Manual-import response contract mismatch: client expects `duplicateCandidates`, server returns only `duplicateCandidatesCreated`
- Location: features/job-discovery/api.ts:199-204 (reads `root.duplicateCandidates` array); server/services/jobs.ts:1942-1957 (returns `duplicateCandidatesCreated: number`); consumed at features/job-discovery/discover-workbench.tsx:632-646 and manual-import-dialog.tsx
- Confidence: high
- Details: /api/jobs/import spreads the service result, which contains `duplicateCandidatesCreated` (a count) and no `duplicateCandidates` array. The client normalizes `root?.duplicateCandidates` into items, so it is always `[]`. The "added with N duplicate suggestion(s)" toast branch and any dialog prompt based on it can never render, even when duplicates were created server-side.
- Impact: after importing a job that produced duplicate candidates, the user is never told to review them (and Discover never badges them either - see BUG-153), so duplicates silently accumulate.
- Suggested check: import a job likely to duplicate an existing one; the API body has `duplicateCandidatesCreated: 1`, the client receives `duplicateCandidates: []`.

## Extensions of existing bugs

- BUG-130: source reactivation in server/services/sources.ts:500-514 (createSource archived-existing branch) also keeps `last_etag`/`last_modified` while rewriting baseUrl/config - same stale-validator root cause as updateSource. (Round-2 already recorded sources.ts:658-672 for updateSource; this is a second site in the same file.)
- BUG-008: the same "long-lived holder does not participate in maintenance DB close/reopen" pattern also applies to app/api/events/route.ts (reported above as a new entry because the failure mode is a permanently closed handle rather than a reopened pre-restore inode), and to the standalone MCP server process (scripts/mcp-server.mjs -> server/mcp/server.ts:741-742 resolves `getDb()`/`getSqlite()` per call but that process never closes its singleton, so after a restore it keeps reading the pre-restore inode forever).
- BUG-125: the same check-then-insert pattern (no unique index on job+profile, no transaction spanning the await) exists for cover letters at server/services/applications.ts:1735-1857: two concurrent generateAndSaveCoverLetter calls both see no existing row, both await generation, and both insert, leaving duplicate cover letters for one job/profile.

## Disputes

None. BUG-141..156 all reproduce from the code I read:
- BUG-141 confirmed: no reader of `scheduledBackupsEnabled` outside settings/UI.
- BUG-142 confirmed: `resume_drafts`/`cover_letters`/`application_answers` FKs are ON DELETE CASCADE (server/db/client.ts:514, 618, 634) while deleteSearchProfile only checks applications/resume_versions.
- BUG-145/146/147 confirmed at the cited connector lines.
- BUG-148 confirmed: single `safeParse` of the merged settings object returns full defaults on one bad field.
- BUG-151 confirmed: command-palette filter requires `company` while the API item has `companyName`.
- BUG-155 confirmed: the route validates `evidenceLinkIds` but UpdateRequirementOverrideSchema has no evidence field and the service call omits it.

## Not bugs / ruled out

- worker/index.ts shutdown race and requeue-under-handler -> BUG-004 (existing).
- executeTask completion helpers throwing -> BUG-003 (existing).
- maintenance promotion vs worker claim window -> BUG-102 (existing).
- restore rollback deleting the failing target's original data -> BUG-096 (existing).
- CLI provider timeout/SIGTERM (`child.killed` is not "exited") -> BUG-041 (existing).
- OpenAI-compatible abort during body read -> BUG-047; redirect SSRF -> BUG-049/097.
- pdf.js loading task leak in preview-cache -> BUG-099.
- Preview cache directory growth is bounded by PREVIEW_CACHE_MAX_ENTRIES pruning; concurrent prune can evict a just-written entry but the caller still returns its buffer (cosmetic, not reported).
- answer-bank/cover-letter debounces and command-palette fetch have AbortController + cleanup; no leak found.
- pdf-preview-viewer cancels render tasks and destroys the loading task on unmount; a cancelled render can still flip `renderingPages` to false in its finally (spinner race only) - not reported.
- hardenSanitizedHtml returns the input unchanged during SSR (`window` undefined), but the only input is server-sanitized by sanitize-html with a strict allowlist (server/connectors/types.ts:130-183), so no XSS is reachable; defense-in-depth only fails open.
- interview round max+1 outside the transaction can collide with the unique index under concurrent creates; single-user UI serializes these in practice - borderline, not reported.
- setUserJobState/createSource check-then-insert races against unique indexes produce raw 500s only under concurrent identical requests; low value, not reported.
- exportResumeDocument writes the export file before the document_exports insert; a failing insert orphans one file. Not reported (low impact, bounded by user-initiated exports).

## Summary

- New: P2x1, P3x5
- Confidence that no further bugs remain in this lens: medium - the lifecycle/state-machine core (worker, queue, maintenance, backup, SSE) is now covered, but low-frequency crash/restore interleavings are hard to exhaustively verify by reading.
