# Round 1 - worker, scripts, tests
Agent: worker-scripts-tests
Files reviewed: worker/{index,bootstrap,scheduler,mcp-http-supervisor}.ts, worker/handlers/index.ts, scripts/*.mjs, tests/unit/*.test.ts (queue/security/backup/MCP/scheduler/connector/source-repair/pdf tests read in full; remaining unit/e2e/ai-eval tests sampled), plus supporting code read to verify claims: server/queue/task-queue.ts, server/events/task-events.ts, server/db/client.ts, server/services/maintenance.ts, server/services/source-repair.ts, server/connectors/scrape-recipe|generic-careers|workable/index.ts, server/mcp/server.ts, server/services/sources.ts, app/api/data/reset/route.ts, playwright.config.ts, vitest.config.ts, package.json.
Coverage: read every assigned worker file and script end-to-end, plus all test files that touch the queue, scheduler, worker registry, backup/restore, MCP auth, SSRF/host checks and PDF export. The full test tree is ~14.4k lines; the remaining tests were sampled for assertion quality rather than read line by line. Nothing in the assigned area was skipped entirely.

## New bugs

### [P1] E2E suite runs against the real user data dir and ends by resetting it
- Location: scripts/run-playwright-tests.mjs:27-47 (APP_DATA_DIR defaults to the real OS data dir and is handed to Playwright); destructive step at tests/e2e/slice6-release-gates.spec.ts:70-90 ("Delete all local data" flow).
- Confidence: high
- Details: `resolveAppDataDir()` returns the real `~/Library/Application Support/PersonalJobCopilot` (or platform equivalent) unless the caller happens to export APP_DATA_DIR. That value is passed into the Playwright process, whose `webServer` (playwright.config.ts:20-29) starts the real app via `npm run start:local`. The release-gate spec then creates a backup, restores it, and finally clicks through the Danger Zone reset, which POSTs `/api/data/reset` and calls `resetAllLocalData` (app/api/data/reset/route.ts:26-31; no test-mode guard exists). The whole e2e run also mutates the real workspace before that (profile edits, sources, applications).
- Impact: running `npm run test:e2e` on a developer machine silently overwrites and then wipes the user's real database, documents and exports. A `pre_reset` safety archive is created (default `createSafetyBackup: true`), so recovery is possible manually, but the workspace is destroyed and the user is not warned. The test workspace must be an isolated temp dir (e.g. `mkdtemp` per run) before any e2e test can safely execute.
- Suggested check: run `npm run test:e2e` with a seeded APP_DATA_DIR and observe the profile/DB being replaced and then emptied; assert the runner's APP_DATA_DIR is a fresh temp dir.

### [P1] Scrape-recipe fetch always claims a complete snapshot, so truncated scans mass-close jobs
- Location: server/connectors/scrape-recipe/index.ts:1757-1764 (`isCompleteSnapshot: true` unconditionally); consumed by worker/handlers/index.ts:537-539, 708, 752-832 and server/services/jobs.ts:1680-1727 (complete snapshot closes missing records immediately).
- Confidence: high
- Details: `collectRecipeItems()` can stop early: `RECIPE_MAX_ITEMS` (2000) cap, `RECIPE_MAX_PAGES` (20)/recipe `max_pages`, `break` on a malformed page > 0 (lines 1361, 1370, 1413, 1665) or when a page yields no new items. `fetch()` nevertheless returns `isCompleteSnapshot: true`. The worker ANDs this into `allPagesCompleteSnapshot` and passes it to `ingestSourceBatch`, whose closure rule closes every source record not seen in the batch. The only guard (`suspiciousZero`, worker/handlers/index.ts:643-670) applies only when zero jobs were normalized, not when a scan is truncated.
- Impact: a large board or one transient bad page marks all jobs beyond the truncation point as closed (and `closedCount`/status updates cascade). They only reopen on a later scan. This is silent data corruption of the job inventory. (Cross-area: root cause is the connector contract, but the worker is the consumer that acts on it.)
- Suggested check: recipe with pagination that breaks on page 2; assert `batch.isCompleteSnapshot === false` and that existing records are not closed after ingest.

### [P2] Worker loop crash: completion bookkeeping exceptions escape as an unhandled rejection
- Location: worker/index.ts:283-287, 345-356, 362-370 (completion calls inside `executeTask`), worker/index.ts:544-550 (`await activeTaskPromise` with no try), 557/671 (`loopDone` returned as `done`), worker/bootstrap.ts:43 (return value discarded).
- Confidence: medium
- Details: `completeTaskSuccess`, `completeTaskFailure`, `markTaskCancelled` and `isCancellationRequested` are all SQLite writes/reads that can throw (SQLITE_BUSY after the 5 s `busy_timeout` under web-server contention, SQLITE_FULL, I/O error). They are called from inside `executeTask`; if one throws (e.g. the success write fails, the catch calls `completeTaskFailure`, which fails too), `executeTask` rejects. `runLoop` does not catch that rejection, so `loopDone` rejects. Nothing awaits `.done` in production, and Node's default `unhandled-rejections=throw` terminates the process. The same path repeats on restart, producing a crash loop while the disk/lock condition persists.
- Impact: one transient DB write error at task completion kills the whole worker instead of failing that task; on a full disk it crash-loops.
- Suggested check: stub the sqlite handle so `completeTaskSuccess` throws (or hold a write lock past busy_timeout from a second connection) and run `startWorker`; observe an unhandled rejection terminating the process.

### [P2] Graceful shutdown requeues a still-running task and closes SQLite under its handler
- Location: worker/index.ts:612-619 (bounded wait on `activeTaskPromise`), 632-655 (`releaseWorkerLeases` then `closeDatabase`).
- Confidence: high
- Details: after `shutdownDrainMs` (5 s) the race resolves even if the handler promise is still pending. `releaseWorkerLeases` then sets the task back to `queued` with `run_after = now` and decrements attempts (server/queue/task-queue.ts:987-1011), and the DB is closed while the handler is still executing. On the next app start the task is claimed and executed again, even though the first execution may already have committed side effects (source_runs row, resume draft/export records, backup archive). `executeTask` deliberately skips completion when `stopping` is true, but it cannot undo what the handler already wrote.
- Impact: duplicate non-idempotent side effects after a Ctrl+C/restart during a long task (duplicate exports, backups, source runs, potentially duplicate drafts), plus handler errors from the closed connection that are then swallowed as cancellations.
- Suggested check: start a task whose handler sleeps past the drain window, call `shutdown`, then start a new worker on the same DB and count the duplicate side effects.

### [P2] Scheduler never refreshes RSS/JSON feed sources
- Location: worker/scheduler.ts:21-33 (`SCHEDULED_SOURCE_TYPES` omits `rss_feed`, `json_feed`; `adzuna` also omitted).
- Confidence: high
- Details: `rss_feed` and `json_feed` are fetchable (`FETCHABLE_SOURCE_TYPES`, server/services/sources.ts:85-100), have refresh rules and defaults (sources.ts:78-79), are exposed in the UI (features/job-sources/sources-manager.tsx:1576-1577) and are included by the web-side due scan (`enqueueDueSourceRuns`, sources.ts:1063-1067). The worker scheduler is the always-on background refresher and silently skips them forever, so feed sources only update when a user opens the Overview page (overview-workbench.tsx:650 calls scanDueSources on mount) or presses Run.
- Impact: users adding an RSS/JSON feed source with a refresh interval never get background refreshes; new feed jobs are missed while the app sits idle.
- Suggested check: create an enabled/approved rss_feed source with `last_attempt_at` older than its interval, run `runSchedulerTick`, assert it is enqueued.

### [P2] CLI restore accepts archives that the in-app restore rejects (no manifest schema, unmanifested-file or DB checksum validation)
- Location: scripts/restore-local.mjs:68-91.
- Confidence: high
- Details: the server-side validator (server/services/backup.ts:740-834) parses the manifest with a zod schema, rejects any extracted file not listed in the manifest, requires every manifested file to exist and match its sha256, and verifies the staged DB snapshot against `manifest.dbChecksumSha256`. The CLI only does `JSON.parse(manifest)` and iterates `manifest.files ?? []`: a missing/empty/malformed manifest passes, extra unmanifested files (including `database/app.sqlite`) are copied, and `dbChecksumSha256` is never compared (the DB is only accepted if it happens to be listed in `files` and passes `integrity_check`).
- Impact: `node scripts/restore-local.mjs --file` can restore a tampered/corrupt archive that the app's own Restore dialog would refuse, overwriting the live workspace with unverified data.
- Suggested check: craft an archive with a valid SQLite DB at `database/app.sqlite` and `manifest.json` = `{}`; the CLI restores it while `validateBackupArchive` rejects it.

### [P2] CLI restore deletes live data before copying, with no pre-restore backup or rollback
- Location: scripts/restore-local.mjs:93-107 (loop removes each live dir, then copies).
- Confidence: medium
- Details: for each mapping the script does `fs.rmSync(liveDir, {recursive:true, force:true})` and only then `fs.cpSync(srcDir, liveDir)`. A failure mid-way (disk full, permissions, Windows file locks) leaves the database replaced but documents/exports partially copied, with no snapshot of the previous state. The in-app restore path creates a `pre_restore` backup first (server/services/backup.ts:964); the CLI does not, and it also does not enforce that the app is stopped (docs/setup-and-troubleshooting.md:49 only says to stop it).
- Impact: an interrupted CLI restore can lose documents/exports irrecoverably; a restore run while the app is live silently discards writes made by the running app after the restore.
- Suggested check: make the destination read-only or fill the disk during copy; observe the live database already replaced and no rollback artifact.

### [P2] MCP HTTP supervisor can reopen the DB during maintenance, leaving the worker on the pre-restore inode
- Location: worker/mcp-http-supervisor.ts:181-199 (`isAvailable()` check then `getSettings(resolveDb())`); worker/index.ts:396-434 (reconnect sets `openedIno` from disk without checking the handle's inode); server/db/client.ts:1250-1259 (`getDb()` re-creates the process singleton).
- Confidence: medium
- Details: while the worker is paused for a restore/reset it has closed its SQLite handle. The supervisor only stops the HTTP listener on its next 5 s tick; a request arriving in that window (handler at server/mcp/server.ts:1962 → `resolveDb()` → `getDb()`) re-creates `productionSqlite` pointing at the old file. After maintenance, the worker's reconnect branch calls `getSqlite()` (returns that stale handle) and then sets `openedIno = getFileIno(dbFilePath)` of the *new* file, so the inode-mismatch check can never fire again. Precondition: MCP HTTP enabled (default off).
- Impact: after a restore the worker keeps reading and writing the unlinked pre-restore database; its work silently disappears on restart and the UI (new DB) never sees it.
- Suggested check: enable MCP HTTP, hold a request open across a restore, then verify the worker's connection inode matches `database/app.sqlite`.

## Extensions of existing bugs (not new)
- BUG_LIST.md is empty; no extensions.

## Not bugs / ruled out
- `enqueueTask` dedupe only against queued/running -> correct; completed tasks must not block future runs (server/queue/task-queue.ts:240-255).
- `claimNextTask` finalizes expired cancelled tasks before expired exhausted ones -> correct ordering; the immediate transaction prevents double claims (task-queue.ts:327-474).
- Retry backoff index: attempts is incremented at claim, so the first failure uses the 5 s delay -> matches the documented 5/30/120/600 sequence.
- `releaseWorkerLeases` decrements attempts to compensate the claim increment -> correct.
- `pruneOldEvents` offset math keeps exactly maxCount newest events -> correct.
- restore-local's `tar.list` pre-scan rejects symlinks/hardlinks/`..` before extraction, and extraction uses `preservePaths: false` -> path traversal is covered (only integrity checks are missing, reported above).
- `backup-local.mjs` timestamp slicing yields `YYYYMMDDTHHMMSS`; archive names stay unique via the random id.
- mcp-http-supervisor's `tickInFlight` guard: the async IIFE always yields before the assignment is observed, so overlapping ticks return the same promise -> no double start.
- workable connector stores an ETag it never sends (no conditional requests) -> harmless.

## Summary
- Counts by severity: P0: 0, P1: 2, P2: 6, P3: 6 (see below), total 14.
- P3 findings (kept short):
  1. No unit/integration tests for the worker loop, MCP supervisor or `source.fetch` handler. Evidence: no test imports `startWorker`/`createMcpHttpSupervisor`; `createTaskHandlerRegistry` is only checked for `has("discovery.scan")` (tests/unit/v2-discovery-scan.test.ts:666). Scheduler dedupe, lease expiry reclaim, max-attempt exhaustion and shutdown requeue are untested.
  2. Tautological assertion: `expect(pass0.evaluation.stage2LexicalBm25.missingRequired.length).toBeGreaterThanOrEqual(0)` can never fail (tests/unit/v2-ats-refinement-packet.test.ts:282).
  3. PDF export verification is wrapped in `if (fs.existsSync(hardcoded macOS browsers path))` and skips silently everywhere else, and leaks `PLAYWRIGHT_BROWSERS_PATH` into later tests (tests/unit/slice5-resume-applications.test.ts:449-469; same hardcoded path pattern at tests/unit/v2-ats-refinement-packet.test.ts:637-648).
  4. `scripts/mcp-server.mjs:39-44` HTTP shutdown only calls `server.close()`, so a keep-alive MCP client can hang Ctrl+C indefinitely (no `closeAllConnections`/force timer, unlike the worker supervisor).
  5. `scripts/run-local.mjs:12,127-136` SIGKILLs children after 1.5 s while the worker's graceful drain budget is 5 s (worker/index.ts:42), so Ctrl+C never lets the worker release leases cleanly.
  6. `scripts/setup-pdf-browser.mjs:44` and `scripts/run-playwright-tests.mjs:41` spawn `node_modules/.bin/playwright.cmd` on Windows without `shell: true`, which Windows cannot execute.
- Confidence that this area has no further undiscovered bugs: medium. The worker/scripts files were read fully and the main concurrency, shutdown and data-destruction paths are covered above; the test tree is large and was sampled, so residual risk is mostly in untested worker/queue edge cases and in the sampled test assertions.
