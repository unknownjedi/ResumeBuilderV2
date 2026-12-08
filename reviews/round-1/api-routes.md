# Round 1 - API routes

Agent: api-routes
Files reviewed: `app/api/**/route.ts` (all 125 route files), `app/api/jobs/_helpers.ts`, `app/api/profile/_helpers.ts`, `app/api/search-profiles/_helpers.ts`, `app/api/sources/_helpers.ts`, `app/api/settings/embeddings/status-info.ts`, `proxy.ts`, `next.config.ts`
Coverage: Every file listed above was read in full, including the untracked routes `duplicates/auto-resolve`, `jobs/preview`, `sources/[id]/repair`, `sources/import-csv`, `sources/scan-all`, `sources/scan-due`. Nothing was skipped. Each route was checked for host/origin guards, body/param validation, status codes, download headers, destructive-operation guards, SSE cleanup, and client-contract shape (client callers in `features/**/api.ts` were cross-checked for the new/changed endpoints). Machine-checked that every mutation handler has a guard: all 125 route files reference `checkLocalMutation`/`guardMutation` except `health` (GET only) and the non-route `status-info.ts`.

## New bugs

### [P3] Backup filename route params are URI-decoded twice
- Location: app/api/backups/[filename]/route.ts:17; app/api/backups/[filename]/download/route.ts:22
- Confidence: high (double decode is unambiguous); impact low
- Details: App Router dynamic params are already percent-decoded once by Next's route matcher (`node_modules/next/dist/shared/lib/router/utils/route-matcher.js:19` calls `decodeURIComponent`), but both handlers call `decodeURIComponent(filename)` again before passing it to `deleteBackupArchive`/`resolveBackupArchivePath`. `GET /api/backups/100%25.tar.gz/download` arrives as `100%.tar.gz`, the second decode throws `URIError`, and the generic catch returns HTTP 500 `BACKUP_DOWNLOAD_ERROR`. A real archive whose on-disk name contains `%xx` can never be downloaded or deleted (the second decode rewrites the name, then `sanitizeSafeBackupFilename` rejects it). The sanitizer still blocks traversal, so this is correctness only, not a security bypass.
- Impact: 500 instead of 400/404 for a well-formed URL; archives renamed to contain `%` become unreachable through the API.
- Suggested check: request `/api/backups/100%25.tar.gz/download` and assert 400/404 (currently 500); create a file `a%20b.tar.gz` in the backups dir and try to delete/download it.

### [P3] Embedding-model download "in progress" guard is racy
- Location: app/api/settings/embeddings/download/route.ts:65 (check), :108 (set), :149 (reset)
- Confidence: high
- Details: `downloadInFlight` is checked at line 65 but only set at line 108, after `await import(...)` at line 88. Two concurrent POSTs both pass the check and both run `mod.pipeline("feature-extraction", ...)` against the same `paths.modelsRuntime` cache directory. The `finally` at line 149 also clears the flag when the first request finishes, letting a third download start while the second is still running.
- Impact: the 409 guard does not actually serialize downloads; concurrent downloads double memory/CPU and can leave a corrupted/partial ONNX cache in `APP_DATA_DIR/runtime/models`, which `hasLocalEmbeddingModel` may then treat as present.
- Suggested check: fire two POSTs concurrently (or add a delay around the dynamic import) and observe both proceed past the guard.

### [P3] Unbounded request bodies are buffered before size validation
- Location: app/api/restore/route.ts:38 (`req.formData()`, 100 MiB check only at :54); app/api/restore/validate/route.ts:34 (check at :43); app/api/sources/import-csv/route.ts:16 (`req.formData()`, 10 MiB check at :55); app/api/profile/import/route.ts:66 (content-length pre-check at :47-62 is optional/forgeable, `file.size` check at :112); app/api/jobs/_helpers.ts:27; app/api/sources/_helpers.ts:27; app/api/search-profiles/_helpers.ts:29; app/api/profile/_helpers.ts:30
- Confidence: high on behavior; medium on whether the team treats local self-DoS as worth fixing
- Details: `req.formData()`, `req.text()` and `req.json()` fully buffer the body in memory before any limit runs. The `content-length` pre-checks are advisory (chunked requests omit the header, and the header can lie), and route handlers have no framework-level body limit. The helpers used by most JSON routes have no cap at all, even though several schemas accept hundreds of KB (e.g. `descriptionHtml` max 400 000).
- Impact: a single local request with a multi-GB body exhausts the Node heap before a 400/413 can be produced, taking down the web server (and anything in-process). Cross-origin callers are blocked by `guardMutation`, so the blast radius is local, but it is still an unhandled crash instead of a clean 413.
- Suggested check: stream a multi-GB body to `POST /api/restore` (multipart) with a local Origin and watch process memory before `INVALID_ARCHIVE_SIZE` is returned.

### [P3] `/api/notifications?refresh=1` performs DB writes on a GET with no origin check
- Location: app/api/notifications/route.ts:17-31 (write at :24-26)
- Confidence: medium
- Details: the GET handler calls `refreshNotifications(...)`, which scans candidates and upserts notification rows. `checkLocalGet` only validates the Host header (server/security/host-origin.ts:15-54), so any web page can trigger this cross-origin with a plain GET (e.g. `<img src="http://localhost:3000/api/notifications?refresh=1">`). Every other state-changing operation in the app is a POST/PATCH/DELETE behind `guardMutation`.
- Impact: cross-site-triggerable write work and notification churn. Not data loss (upserts are dedupe-keyed), but it breaks the invariant that mutations require a matching Origin and is the only write-capable GET in `app/api/**`.
- Suggested check: from a page on another origin, load that URL as an image and observe notification rows being inserted/updated with no Origin check.

### [P3] Catch-all error mapping echoes raw internals; CSV import labels every failure as 400
- Location: app/api/sources/import-csv/route.ts:74-84 (all thrown errors -> 400 `CSV_IMPORT_FAILED`); raw `err.message` on generic failures also at app/api/backups/route.ts:32, app/api/backups/[filename]/route.ts:31, app/api/backups/[filename]/download/route.ts:49, app/api/backup/route.ts:94, app/api/restore/route.ts:113, app/api/restore/validate/route.ts:102, app/api/data/reset/route.ts:62, app/api/maintenance/cleanup-legacy/route.ts:33
- Confidence: medium
- Details: these generic catch blocks put `err.message` (fs paths, SQLite/tar internals) into the JSON response. `import-csv` additionally returns 400 for every error, including DB/internal failures, so a server fault looks like bad client input. Other routes in the app deliberately return fixed fallbacks for unknown errors (e.g. `handleJobError` in app/api/jobs/_helpers.ts:96-105).
- Impact: internal details leak to any client that can reach the local Host; clients cannot distinguish invalid input (4xx) from a server failure (5xx) on CSV import and may not retry.
- Suggested check: make `importSourcesFromCsv` throw a SQLite/fs error and observe HTTP 400 plus the raw message.

## Extensions of existing bugs (not new)

- BUG-029 also reachable via app/api/jobs/route.ts:88-115: the route's ISO check is only `Date.parse`, which accepts non-ISO strings (`"March 5 2026"`), so such values reach the lexicographic comparison in server/services/jobs.ts:2119-2129.
- BUG-015 also has its HTTP entry point at app/api/duplicates/auto-resolve/route.ts:12-18: a bare POST (no body, no confirmation) runs the bulk merge; the origin guard is present but there is no additional confirmation contract.

## Not bugs / ruled out

- Auth coverage -> all 125 route files machine-checked: every exported POST/PUT/PATCH/DELETE handler is guarded by `checkLocalMutation`/`guardMutation`; GET handlers use `checkLocalGet`/`validateHostAndOrigin`. `app/api/health/route.ts` is intentionally unguarded (returns a static ready payload).
- Download header injection / path traversal -> `exports/[id]/download` uses a filename sanitized to `[a-zA-Z0-9._-]` (server/services/resumes.ts:2934) and an `assertPathWithin`-validated path; packet routes use `buildPacketBaseName` (letters/digits/underscore only); `backups/[filename]/download` uses `sanitizeSafeBackupFilename` + `assertPathWithin` (server/services/backup.ts:129-146, 479-494). No traversal or CRLF/quote injection found.
- ICS endpoints -> `applications/[id]/calendar.ics` only reaches `calendarFileName(id)` after `loadApplications` has found the application in the DB, so the id is an app-generated id; ICS text fields go through `escapeIcsText`.
- MCP token rotation -> `validateMcpBearerToken` re-reads `secrets/mcp.token` on every request (server/mcp/server.ts:190-207), so `POST /api/mcp/token/rotate` takes effect immediately; no stale-token cache.
- SSE `/api/events` -> abort listener + `cancel()` both funnel into an idempotent `cleanup`; intervals are cleared and `unref()`ed; the last-event-id cursor reset/prune logic is consistent (server-side ids only, no injection into the SSE frame). No leak found.
- `proxy.ts` CSP -> matches Next 16's documented nonce pattern (nonce on request+response, dynamic rendering, `strict-dynamic`, `unsafe-eval` only in dev); the matcher excludes `/api` and prefetches exactly as documented.
- `next.config.ts` -> only `serverExternalPackages` and `poweredByHeader: false`; no misconfiguration found.
- `postedSince`/`firstSeenSince` validation -> already tracked as BUG-029; only the extension above was added.
- `sources/import-csv` `enabled` flag, preview/repair/scan route payload shapes -> cross-checked against `features/job-sources/api.ts` and `features/job-discovery/api.ts`; request and response fields match.

## Summary

- Counts by severity: P0 0, P1 0, P2 0, P3 5 (5 new)
- Confidence: high that all assigned files were covered and that no P0/P1 issue exists in the route/helper/proxy layer as written; medium-high that no further P2 exists (the route layer is thin and consistently guarded, the remaining risk is in services the routes call, which are other agents' areas).
