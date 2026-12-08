# Round 1 - server platform (security, documents, queue/events/logging, DB, files, MCP, services)

Agent: server-platform
Files reviewed:
- server/security/{host-origin,redaction,ssrf,upload-guard}.ts
- server/documents/{extract,preview-cache,resume-renderer,rendered-html}.ts
- server/queue/task-queue.ts, server/events/task-events.ts, server/logging/logger.ts
- server/db/client.ts, server/db/schema/{index,career,jobs,applications,ops,system}.ts
- server/files/paths.ts
- server/mcp/server.ts
- server/services/{settings,backup,maintenance,maintenance-cleanup,diagnostics,integration-credentials}.ts

Coverage: every assigned file was read end-to-end. Read for context/contract verification: app/api/{events,restore,backup,data/reset}/route.ts, app/api/backups/[filename]/{,download/}route.ts, app/api/mcp/{status,token/rotate}/route.ts, app/api/integrations/adzuna/route.ts, app/api/jobs/_helpers.ts, worker/{index,scheduler}.ts (maintenance/claim/heartbeat paths), worker/handlers/index.ts (progress reporting), server/connectors/{utils,scrape-recipe}/index.ts, proxy.ts, tests/unit/{slice1-foundation,slice6-security-backup,v2-foundation}.test.ts. Nothing was executed against the app; the only runtime check was an in-memory SQLite comparison of `SCHEMA_DDL` columns against every Drizzle table definition (zero mismatches). BUG_LIST.md was re-read after other agents' entries were appended; overlapping findings were deduplicated.

## New bugs

### [P1] In-app restore rollback deletes the original directory it just moved aside when the copy fails
- Location: server/services/backup.ts:888-901 (`replaceDirectoryWithRollback`), 1003-1020 (swap loop + catch), 1070-1073 (finally removes `rollbackDir`)
- Confidence: high
- Details: `replaceDirectoryWithRollback` first renames the live directory to `rollbackDir`, then creates a fresh live directory and copies the staged files into it. The caller pushes the target onto `swapped` only **after** that function returns (backup.ts:1006-1007), so if the copy throws for target N (ENOSPC, EACCES, a locked file on Windows, `ensurePrivateDir` failure), the catch at 1009-1019 restores only targets 0..N-1. Target N's original data is sitting in `rollbackDir` and the `finally` at 1070-1073 recursively deletes it. The live directory for N is left empty/partial. The maintenance-recovery path then calls `getSqlite()` on the broken live path, which recreates an empty database (`ensureDatabaseInitialized`), and `finishMaintenance` writes to it - so the app can finish with a fresh empty DB while the real one is deleted. A `pre_restore` backup mitigates only when `createPreRestoreBackup` was not disabled.
- Impact: a failed restore (disk full/permission error) destroys the live database or documents/exports directory for the target that failed, instead of rolling back. Data loss.
- Suggested check: unit test with `appDataDir`, a valid archive, and a staged copy that fails on the second target (e.g. make the live `documents/originals` un-writable after the rename, or stub `fs.copyFileSync` to throw for one path); assert the original files still exist afterwards. Today they are gone.

### [P2] `safeFetchPublicUrl` validates DNS and then lets `fetch` resolve the hostname again (SSRF via DNS rebinding)
- Location: server/security/ssrf.ts:428 (validation), 439-445 (actual fetch); same pattern for every redirect hop at 427-468
- Confidence: high (mechanism is certain; practical exploitability depends on attacker-controlled DNS)
- Details: `validatePublicHttpUrl` resolves A/AAAA via `dns.lookup` and rejects private/reserved addresses, but the returned `addresses` are discarded and `fetchImpl(url.toString(), ...)` (global undici fetch) performs its own DNS resolution when it connects. A hostname controlled by an attacker can answer with a public IP for the validation lookup and with 127.0.0.1 / 10.x / 169.254.169.254 for the connection (or simply use a very short TTL / RR rotation). Redirect targets are re-validated but re-resolved the same way. There is no pinned lookup/dispatcher, and the `lookup` option is only used for validation (tests inject it; production callers pass none).
- Impact: a source/feed URL that is attacker-influenced can reach loopback, private-network and cloud-metadata endpoints from the user's machine despite the helper's SSRF contract. Same class as BUG-051 but in the helper that the rest of the app trusts.
- Suggested check: `lookup: async () => [{address:"93.184.216.34",family:4}]` with a `fetchImpl` that connects to a local HTTP server on 127.0.0.1; today the request succeeds. Assert a pinned dispatcher/lookup is used for the connection.

### [P2] A crash during restore/reset leaves `system_maintenance` stuck forever (no startup recovery)
- Location: server/services/maintenance.ts:199-205 (`beginMaintenance` throws when state != normal), 278-359 (promotion to `restoring`/`resetting`/`paused`), 374-415 (`finishMaintenance` is the only reset); server/db/client.ts:1192-1201 (startup only does `INSERT OR IGNORE`, never resets state); worker/index.ts:437-479 (worker waits for any non-normal state)
- Confidence: high
- Details: the maintenance state is persisted in the `system_maintenance` singleton. `restoreFromBackupArchive`/`resetAllLocalData` normally reset it in `finally`, but a SIGKILL, power loss or crash skips that (the state was already committed as `restoring`/`resetting`). Nothing on startup reconciles a stale request: `ensureDatabaseInitialized` only inserts the row if missing, the worker treats any non-normal state as "wait", and there is no API route to clear it (`finishMaintenance` is only called from backup.ts). The worker heartbeat freshness logic exists but is only consulted inside `beginMaintenance`, which refuses to run at all in this state.
- Impact: after one crashed restore/reset (or a crash while `paused`), background processing never resumes and every future restore/reset fails with `MAINTENANCE_IN_PROGRESS` until the user manually edits/deletes the SQLite row. The app looks alive but is permanently half-maintenance.
- Suggested check: open a test DB, set `system_maintenance.state='restoring'`, start the worker/app: nothing returns it to `normal`; `beginMaintenance` throws.

### [P3] `preview-cache` leaks the pdf.js loading task when the PDF fails to parse
- Location: server/documents/preview-cache.ts:134-145, 146-195
- Confidence: high
- Details: `const doc = await loadingTask.promise` happens **before** the `try`, and `await loadingTask.destroy()` is in the `finally` of that inner try (192-195). If the promise rejects (corrupt/truncated cached PDF), `destroy()` is never called. server/documents/extract.ts:56-137 does the same operation correctly by wrapping the promise await in try/finally. Additionally, a corrupt cache file is never evicted: every later preview for the same content re-reads it, fails again and returns 500.
- Impact: repeated failed previews leak parser resources, and one bad cache file permanently breaks preview for that resume/cover letter until LRU pruning removes it.
- Suggested check: stub `pdfjs.getDocument` to reject and assert `destroy()` is called; or write a truncated `<key>.pdf` and call `getOrRenderPreviewPdf` twice - both calls throw and the file stays.

### [P3] `safeFetchPublicUrl` forwards caller headers (and 307/308 bodies) to cross-origin redirect targets
- Location: server/security/ssrf.ts:439-445 (headers on every hop), 454-469 (redirect handling)
- Confidence: high
- Details: `options.headers` is passed unchanged to each hop. Browser/undici fetch strips `Authorization`, `Cookie`, etc. when a redirect crosses origins; this helper does not. For 307/308 the request body is also replayed to the new origin. Today all callers pass only User-Agent/Accept (no Authorization/Cookie), so the leak is latent, but the API accepts arbitrary headers and is used as a security primitive.
- Impact: a future caller passing an API token or cookie leaks it to any host a validated URL redirects to (redirect target is SSRF-checked, but it can still be an attacker-owned public host).
- Suggested check: call with `headers: {Authorization: "Bearer x"}` and a mock fetch that 302-redirects to another origin; inspect the second hop's init.

### [P3] MCP `prepare_application` mutates the database before validating the requested status
- Location: server/mcp/server.ts:1212-1276 (mutation at 1245, status validation at 1257-1264)
- Confidence: high
- Details: `createOrPrepareApplication` inserts/updates the application row, and only afterwards is `args.status` checked against `APPLICATION_STATUSES` (and `transitionApplicationStatus` attempted). An invalid status - or a transition that throws - returns an error after the record was already created/modified.
- Impact: a rejected MCP call still leaves an application record behind (and may have updated resume version/notes/apply URL), so callers cannot treat the error as "nothing happened".
- Suggested check: call the tool with `status: "bogus"` on a fresh job; assert the error and count `applications` rows (currently 1).

### [P3] Maintenance promotion is not fenced against worker task claims or scheduler writes
- Location: server/queue/task-queue.ts:314-475 (`claimNextTask` never checks maintenance state); worker/index.ts:437-479 (state check), 531 (claim); server/services/maintenance.ts:278-359 (promotion)
- Confidence: medium
- Details: the worker reads `system_maintenance.state` at the top of a loop iteration and calls `claimNextTask` later, in a separate transaction. If the web process promotes `normal -> restoring` in between (the drain poll only observes `running` count, and the worker holds no lock), the claim still succeeds because the queue has no maintenance awareness. The claimed task then runs while restore renames the database directory; the worker's connection points at the old inode, so its writes are discarded, and the restored snapshot still contains the task as queued - it runs again. The same window applies to `runSchedulerTick` writes after promotion.
- Impact: narrow but real window during restore/reset: lost task output and duplicate execution of non-idempotent handlers.
- Suggested check: with a second connection, set state to `restoring` and call `claimNextTask` - it claims a queued task; a deterministic test shows the missing fence.

### [P3] Diagnostics reports the worker unhealthy during any task longer than 60 s
- Location: server/services/diagnostics.ts:204-211, 289-294; worker/index.ts:100-112, 482-492
- Confidence: high
- Details: `worker_heartbeat_at` is only written between tasks by the worker loop (`updateHeartbeatIfNormal` runs after `executeTask` returns; the loop is blocked while awaiting the handler). Diagnostics treats a heartbeat older than 60 s as `healthy: false`. Long AI/PDF/source tasks routinely exceed 60 s.
- Impact: the Diagnostics API/UI claims the worker is dead while it is actively working, which can send users into unnecessary restarts (and a restart requeues the running task, see BUG-004).
- Suggested check: run a handler that sleeps >60 s (or freeze the heartbeat) and call `getDiagnosticsReport()`; `worker.healthy` is false while the worker is alive.

### [P3] URL query redaction misses common secret parameter names (`app_key`, `client_secret`, `api-key`)
- Location: server/security/redaction.ts:102
- Confidence: high (no current call site leaks it, so impact is latent)
- Details: the pattern only matches the exact names in `(?:api_?key|token|access_token|refresh_token|code|secret|password|key)`. `?app_key=` (used by the Adzuna integration in this repo), `?client_secret=` and `?api-key=` do not match because the alternative must be followed immediately by `=`. No current call site logs an Adzuna URL (I checked connectors/utils.ts error mapping and every `logger.*` call for URL meta), so this is defence-in-depth.
- Impact: if any future error/log/diagnostic string contains such a URL, the secret is written to `logs/app.log` verbatim.
- Suggested check: `redactString("https://api.adzuna.com/v1/api/jobs?app_id=x&app_key=SECRET")` still contains `SECRET`.

## Extensions of existing bugs (not new)
- BUG-051 (rendered_dom SSRF): additional evidence - even the literal main-frame check is bypassable without DNS: `new URL("http://localhost.:3000").hostname` is `"localhost."`, which is neither `localhost` nor `.localhost`/`.local`, and Chromium resolves it to loopback (server/documents/rendered-html.ts:114-128). Also every non-main-frame navigation and subresource request is `route.continue()`d (rendered-html.ts:213-223), so `<iframe src="http://127.0.0.1:3000/...">` and page-JS fetches to literal private IPs are never checked at all.
- BUG-066 (unbounded request bodies): not applicable to the MCP HTTP server, whose body reader is bounded at 2 MiB with a streaming counter (server/mcp/server.ts:1818-1845).

## Not bugs / ruled out
- Host/Origin guard bypass -> `ALLOWED_LOCAL_HOST_RE` is anchored and port-validated; mutations require an exact `http://${host}` Origin (rejecting `null`/missing); `[::1]` and trailing-dot hosts are rejected (fail closed); every mutation route in `app/api` reaches `guardMutation` (checked by enumerating POST/PUT/PATCH/DELETE handlers). No state-changing GET found except BUG-067 (already listed).
- DOCX zip-slip / zip bomb / macro -> `validateDocxContainer` parses the central directory with bounds checks, rejects encrypted/ZIP64/multi-disk/duplicate/`..` entries, caps entries, declared and actual expansion (50 MiB, 100:1) and verifies per-entry sizes; extraction (mammoth) is in-memory and happens after `validateResumeUpload` (parse-resume.ts:515-536).
- Backup tar-slip / symlink / hardlink / unmanifested payload -> `normalizeArchiveEntryPath` rejects absolute/backslash/drive/`.`/`..`/NUL segments, the streaming validator rejects non-file/dir types and enforces size/entry caps, extraction re-applies an allowlist filter, and every staged file is checked against the manifest sha256 (plus read-only `integrity_check` on the DB).
- Backup / preview path traversal -> `sanitizeSafeBackupFilename` + `assertPathWithin`, and `CACHE_KEY_RE` + `assertPathWithin` for the preview cache; download header filename is basename-sanitized.
- SQL injection in assigned services -> queue/events/maintenance/backup use parameters or placeholders for all values; diagnostics/MCP/credentials use Drizzle parameterised queries.
- Schema/query mismatch -> an in-memory SQLite built from `SCHEMA_DDL` compared against every exported Drizzle table via `PRAGMA table_info` and `getTableColumns`: no missing/extra columns. Index declarations also match the DDL (including the V2 additive set).
- MCP bearer token handling -> 256-bit random hex, file 0600 under a 0700 dir, `timingSafeEqual` after a length check, regex-anchored `Bearer` parsing, loopback bind, Host+Origin checks before auth; token re-read per request so rotation is immediate.
- FTS5 external-content desync -> update/delete triggers mirror exactly the indexed columns, `INSERT OR REPLACE`/VACUUM are never used on `jobs`, and the post-merge manual delete runs after the UPDATE trigger's re-insert (net deleted).
- PDF export network access -> `exportHtmlToPdfBuffer` aborts every request except `about:blank`/`data:` with JavaScript disabled (resume-renderer.ts:1441-1454).
- Resume/cover-letter HTML XSS -> every interpolated value goes through `escapeHtml`, hrefs through `sanitizeSafeHref` (http/https/mailto only) and the accent colour is hex-validated.
- `redactValue`'s shared `WeakSet` -> a repeated (non-circular) object reference is printed as `[CIRCULAR]`; cosmetic only, no secret leak.
- Appending log rotation race between web and worker -> both processes can race the rename, at worst losing an already-rotated file; logs are not authoritative data.

## Summary
- Counts by severity: P0: 0, P1: 1, P2: 2, P3: 6 (9 new findings).
- Confidence: high for the restore rollback, maintenance stuck state, preview leak, MCP side effect, diagnostics heartbeat and redaction entries; high on mechanism / medium on exploitability for the DNS-rebinding SSRF; medium for the maintenance/claim race (timing-dependent). I read every assigned file end-to-end and consider the remaining risk concentrated in cross-process timing (web vs worker) rather than in the pure parsing/validation code, which held up well under adversarial reading.
