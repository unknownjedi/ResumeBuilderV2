# Round 5 - fix-verify-a
Agent: fix-verify-a
Coverage: Independent verification of BUG-001..BUG-174 against the fix commit b2a6714 (diff 598e029..b2a6714) and the current working tree. Reconstructed each original failure mode from reviews/BUG_LIST.md, then read the current code at every recorded location (and every recorded extension site) plus the corresponding diff hunk. Ran the existing fix test suite as supporting evidence: `npx vitest run tests/unit/fix-` -> 44 files / 303 tests PASS (the committed suite was written by the fixers, so it is evidence, not proof). No e2e tests were run. All 174 ids were covered; none skipped.

## Verdict table

| BUG | Verdict | Evidence |
|-----|---------|----------|
| BUG-001 | VERIFIED-FIXED | scripts/run-playwright-tests.mjs creates an mkdtemp APP_DATA_DIR per run and removes it in `finally`; browser cache still uses the managed dir, so the release-gate reset can no longer touch the developer workspace. |
| BUG-002 | VERIFIED-FIXED | scrape-recipe now tracks `complete` (item/page caps, bad later page, empty later page, no-progress page, cursor loop, 304 after page 0 all clear it) and `fetch()` returns `isCompleteSnapshot: collected.complete`. |
| BUG-003 | VERIFIED-FIXED | worker/index.ts wraps every completion write in `runBookkeepingSafely`; `loopDone` and bootstrap's `worker.done` both catch rejections, so no unhandled rejection can kill the process. |
| BUG-004 | VERIFIED-FIXED | Shutdown waits for the active handler, keeps lease+DB open through a hard-wait phase instead of requeueing/closing, and records success for a handler that completed during shutdown. |
| BUG-005 | VERIFIED-FIXED | New worker/source-schedule.ts is one shared list including rss_feed/json_feed/adzuna, consumed by worker/scheduler.ts. |
| BUG-006 | VERIFIED-FIXED | scripts/restore-local.mjs now delegates to `restoreFromBackupArchive` (manifest zod validation, exact file list, sha256, DB checksum/integrity) instead of a partial check. Residual: needs `tsx` at runtime (devDependency only). |
| BUG-007 | VERIFIED-FIXED | Same delegation gives a pre_restore backup, atomic directory swap and rollback; the CLI also refuses to run while the app looks live (heartbeat/lock probe) unless `--force`. |
| BUG-008 | VERIFIED-FIXED | MCP supervisor is suspended (listener stopped, tick awaited) before SQLite is closed on maintenance; `isAvailable` is gated; reconnect compares `getOpenDatabaseIdentity().ino` to the on-disk inode and retries on mismatch. |
| BUG-009 | VERIFIED-FIXED | New tests import `startWorker` (fix-worker-core/loop-safety), `createMcpHttpSupervisor` (fix-worker-core) and `handleSourceFetch` (fix-worker-source-fetch). |
| BUG-010 | VERIFIED-FIXED | tests/unit/v2-ats-refinement-packet.test.ts:283-288 now asserts `missingRequired` equals `[]` and `matchedRequirementIds.length > 0` - a real assertion. |
| BUG-011 | VERIFIED-FIXED | PDF checks use `resolveAppDataDir()`/explicit override (no hardcoded macOS path), restore `PLAYWRIGHT_BROWSERS_PATH` in `finally`, and skip only on `PdfBrowserMissingError` with a warning. |
| BUG-012 | VERIFIED-FIXED | scripts/mcp-server.mjs shutdown now uses `closeHttpServerWithGrace` (idle-connection close + force close after 2s). The hang itself is fixed; see R5A-01 for a new regression in the same file's import guard. |
| BUG-013 | VERIFIED-FIXED | scripts/run-local.mjs FORCE_KILL_AFTER_MS is now 7_500ms (overridable), above the worker's 5s drain budget. |
| BUG-014 | VERIFIED-FIXED | Both setup-pdf-browser.mjs and run-playwright-tests.mjs pass `shell: process.platform === "win32"` when spawning the `.cmd` shim. |
| BUG-015 | VERIFIED-FIXED | autoResolveDuplicateCandidates only merges `exact_source_id`/`exact_canonical_url`; everything else is skipped with `requiresReview`; unit test asserts no merge for company+title pairs. |
| BUG-016 | VERIFIED-FIXED | Two-stage closure restored: first miss -> `possibly_closed`, second miss separated by the refresh interval -> `closed`; `possiblyClosedCount` is real; missing_run_count resets on sighting; slice3 test asserts both stages. |
| BUG-017 | VERIFIED-FIXED | Exclusions are applied before pagination in searchJobs: total, offset and page ids are all in visible space; excludedHiddenCount is global. |
| BUG-018 | VERIFIED-FIXED | ensureManualSourceSync only accepts `id='manual-imports' OR source_identifier='manual'` and excludes `discovery-feed-%`; the inserted manual source uses identifier `manual`. |
| BUG-019 | VERIFIED-FIXED | Archived-source reactivation resets approval to approved, failure counters, error text, attempt time and conditional validators. |
| BUG-020 | VERIFIED-FIXED | `autoScan` is threaded into `upsertDiscoveredCompanySource` (disabled/pending when false) and toggling it pauses/resumes the linked discovery source. |
| BUG-021 | VERIFIED-FIXED | `matchStatus=eligible` now matches `hard_filter_status IS NULL OR = 'eligible'`, consistent with the rest of the contract treating a missing run as eligible. |
| BUG-022 | VERIFIED-FIXED | New `DuplicateCandidateIndex` buckets by company id/name, memoizes normalization/tokenization and caps comparisons per job, removing the O(n^2) full-description retokenization inside the write transaction. |
| BUG-023 | VERIFIED-FIXED | `canonicalizeJobSpecificUrl` rejects listing/search/category paths and search query params; manual import falls back to a content identity so listing-URL pastes no longer overwrite each other. |
| BUG-024 | VERIFIED-FIXED | `enqueueDiscoveryScan` is one immediate transaction (scan insert, enqueue, taskId update) and repairs an orphaned active task/scan pair. |
| BUG-025 | VERIFIED-FIXED | Editing a watchlist entry's company/website clears sourceId, sets status pending and lastResolvedAt null so the old board is not kept. |
| BUG-026 | VERIFIED-FIXED | date_conflict_json is replaced per source, capped at 8 entries with the canonical value first, and parsed defensively. |
| BUG-027 | VERIFIED-FIXED | An archived discovered source is reactivated (approval/health/validators reset) instead of returning `source: null` and wedging the watchlist entry. |
| BUG-028 | VERIFIED-FIXED | `assertRequiredSourceFields` validates the merged row on update, so baseUrl/sourceIdentifier of a fetchable source cannot be cleared. |
| BUG-029 | VERIFIED-FIXED | `normalizeDateBound` converts postedSince/firstSeenSince to canonical UTC ISO before comparison. |
| BUG-030 | VERIFIED-FIXED | Overview fetch uses a request-id + profile ref, and the debounce timer is cleared when the profile changes. |
| BUG-031 | VERIFIED-FIXED | Link preview aborts the previous request, checks a request id and an open ref, so a late response cannot overwrite newer input or repopulate a closed dialog. |
| BUG-032 | VERIFIED-FIXED | Interview/Offer/CoverLetter panels are keyed by application id, reset state, and only set loadedAppId on success. |
| BUG-033 | VERIFIED-FIXED | Preview metadata (posted date, salary, canonical/apply URL) is carried into the import payload; client/server types extended. |
| BUG-034 | VERIFIED-FIXED | `unknown_only` sends `postedUnknown`; the route parses it and searchJobs applies `employer_posted_at IS NULL`. |
| BUG-035 | VERIFIED-FIXED | selectedApplication resolves within the status-filtered list. |
| BUG-036 | VERIFIED-FIXED | Discover, Overview, watchlist and exclusions roll back only the affected row; watchlist toggles are busy-guarded. |
| BUG-037 | REOPENED | Applications workbench fixed (application-scoped events + request id), but the recorded extension features/resume-builder/resumes-list-view.tsx:96-110 still refetches /api/resumes on every `resource.updated` event (`|| msg.event.eventType === "resource.updated"`). |
| BUG-038 | VERIFIED-FIXED | An effect clamps sourcePage when the filtered page count shrinks, so the view cannot jump back to a stale page. |
| BUG-039 | VERIFIED-FIXED | fetchJobs uses a request-identity guard and the filter effect calls it through a deferred timer; stale responses are discarded. |
| BUG-040 | VERIFIED-FIXED | Structured output now builds all candidates, unwraps CLI envelopes before schema validation, and tailoring rejects an empty result (`aiTailoringOutputHasContent` + merge-changed check) instead of claiming a successful AI no-op. |
| BUG-041 | REOPENED | cli-provider escalation fixed (SIGTERM then SIGKILL on a timer, last-resort settle), but the recorded extension app/api/settings/hiring-agent/run/route.ts:57-86 still uses `execFile` with `timeout` and no SIGKILL escalation; a child ignoring SIGTERM still hangs. |
| BUG-042 | VERIFIED-FIXED | `validateClaimAgainstCatalog` accepts `allowedNumericText` and cover-letter validation passes `job.title | companyName`, so digits in the posting title/company are no longer fabrication violations. |
| BUG-043 | VERIFIED-FIXED | Every balanced `{}`/`[]` candidate is tried in order (bounded at 32) instead of only the first bracket. |
| BUG-044 | VERIFIED-FIXED | Presets restricted (claude `--tools ""`, codex read-only, opencode `--agent plan`, gemini `--sandbox`); `agy`/`custom` refuse unless `AI_ALLOW_UNRESTRICTED_CLI=1`. |
| BUG-045 | VERIFIED-FIXED | parse-resume.ts imports the canonical `normalizeSkillKey` from server/services/profile.ts. |
| BUG-046 | VERIFIED-FIXED | Hard max caps on AI collections: analysis requirements 60 / locations 20 / constraints 30, resume-import arrays, tailoring entries 30 + 20 evidence refs, cover-letter paragraphs 20, answers 200. |
| BUG-047 | VERIFIED-FIXED | Abort/timeout during body read is classified first (CANCELLED/TIMEOUT); only genuine JSON errors become INVALID_OUTPUT. |
| BUG-048 | VERIFIED-FIXED | ai_required mode throws AI_UNAVAILABLE when the model produced zero usable application answers. |
| BUG-049 | VERIFIED-FIXED | Non-loopback OpenAI-compatible endpoints go through `safeFetchPublicUrl` (per-hop validation, bounded body); loopback endpoints reject redirects manually. |
| BUG-050 | VERIFIED-FIXED | `.cmd`/`.bat` shims spawn with a shell on win32, the resolved executable path is used, and PATHEXT is preserved in the child env. |
| BUG-051 | VERIFIED-FIXED | rendered_dom validates DNS before Chromium starts, and the Playwright route guard now checks every request (main frame, iframes, subresources, redirects) with DNS resolution + caching. |
| BUG-052 | VERIFIED-FIXED | RSC extraction is bounded by scan count, keyword hits, total scanned chars and blob count, with a per-scan max. |
| BUG-053 | VERIFIED-FIXED | rss-feed, json-feed, generic-careers and adzuna all return `isCompleteSnapshot: false` (windows/single pages). |
| BUG-054 | VERIFIED-FIXED | SmartRecruiters throws MALFORMED_RESPONSE when totalFound is missing/non-numeric instead of substituting page length. |
| BUG-055 | VERIFIED-FIXED | All five connectors (workable, smartrecruiters, bamboohr, breezy, phenom) use `selectDetailEnrichmentWindow`, which rotates the enriched slice by day or explicit cursor. |
| BUG-056 | VERIFIED-FIXED | New `parseEpochMsOrSecondsToIso` normalizes 10-digit epoch seconds; scrape-recipe uses it. |
| BUG-057 | VERIFIED-FIXED | The JSON-LD collector walks arbitrary containers (ItemList, nested objects) with a seen set and node budget. |
| BUG-058 | VERIFIED-FIXED | notificationHref now targets `/applications?applicationId=<id>`, which the applications page reads. |
| BUG-059 | VERIFIED-FIXED | pagehide resigns leadership and closes the stream; pageshow re-schedules an election after bfcache restore. |
| BUG-060 | VERIFIED-FIXED | The settings page forwards `?tab=` and the Tabs component is controlled by it. |
| BUG-061 | VERIFIED-FIXED | Job detail paths resolve to the Discover nav item with a "Job details" label, and `isNavItemActive` highlights Discover. |
| BUG-062 | VERIFIED-FIXED | The redundant decodeURIComponent was removed from both pages and both backup file routes. |
| BUG-063 | VERIFIED-FIXED | The leader persists its cursor, resumes with `?lastEventId=`, and requests a resync when the server's ready cursor is ahead; the server accepts the query parameter. |
| BUG-064 | VERIFIED-FIXED | Notification loads abort in-flight requests and discard responses superseded by a newer load or by a read/dismiss mutation. |
| BUG-065 | VERIFIED-FIXED | The download slot is claimed synchronously before the first await, so a double click or retry sees the guard. |
| BUG-066 | VERIFIED-FIXED | Shared bounded body reader used by restore/validate, profile import, CSV import, jobs/sources/search-profiles helpers and discovery scan; oversized bodies return 413 without full buffering. |
| BUG-067 | VERIFIED-FIXED | GET /api/notifications is read-only; the refresh write moved to a POST guarded by checkLocalMutation. |
| BUG-068 | VERIFIED-FIXED | CSV import maps validation failures to 400 with the message and other failures to a generic 500; handleJobError returns a generic fallback for unknown errors. |
| BUG-069 | VERIFIED-FIXED | `null`/`[]` now mean explicit exclusion while `undefined` means auto-select; the confirm dialog already sends null/[] and the snapshot honours it. |
| BUG-070 | VERIFIED-FIXED | The submission snapshot is only built when absent or `resetSnapshot: true`; a re-transition keeps the original snapshot/hash/confirmation time and the applied date unless explicitly supplied. |
| BUG-071 | VERIFIED-FIXED | When a row is replaced, all map keys pointing at it are moved or deleted, so later duplicates are no longer dropped. |
| BUG-072 | VERIFIED-FIXED | Unicode-aware prompt normalization in applications, generate-materials, answer-bank and cleanup, with a hash fallback for punctuation-only text; non-Latin questions no longer collapse to one empty key. |
| BUG-073 | VERIFIED-FIXED | Resume versions are ordered by createdAt (global) with deterministic ties, and all snapshot/packet lookups are scoped by job+profile. |
| BUG-074 | VERIFIED-FIXED | Offer deadlines compare `date(deadline)` with `date(now)`, so the deadline day is included. |
| BUG-075 | VERIFIED-FIXED | Dedupe keys are stable per entity and refresh retracts notifications that no longer apply. |
| BUG-076 | VERIFIED-FIXED | Packet filenames are ASCII-safe with an RFC 5987 `filename*` display variant; `X-Packet-Files` is header-safe. |
| BUG-077 | VERIFIED-FIXED | The annualized offer total is always labelled "per year". |
| BUG-078 | VERIFIED-FIXED | appliedAt is validated with a zod refine and `assertValidIsoDate` before storage. |
| BUG-079 | VERIFIED-FIXED | Response/interview/offer buckets are computed outside the appliedAt branch. |
| BUG-080 | VERIFIED-FIXED | A pre-generation row snapshot detects concurrent edits and skips the overwrite, preserving the user's content and state. |
| BUG-081 | VERIFIED-FIXED | Save-dependent handlers flush through flushed save; the dirty flag is cleared only after a successful persist and restored on failure. |
| BUG-082 | VERIFIED-FIXED | The empty-bullet autosave gate was removed (empty bullets are stripped before sending). |
| BUG-083 | VERIFIED-FIXED | The claim route/service accept an explicit verificationStatus and the client derives a consistent userEditedState. |
| BUG-084 | REOPENED | Autosave response races fixed (sequence guard + serialized write chain), but the recorded extension remains: the resume-studio SSE reload calls `loadDraft()` when clean at subscribe time and `applyDraftPayload` runs unconditionally after the await (resume-studio.tsx:969-1017), overwriting edits typed while the fetch was in flight and clearing isDirty. |
| BUG-085 | VERIFIED-FIXED | keepalive is only used below 60KiB; failures keep the dirty flag and warn instead of being swallowed. |
| BUG-086 | VERIFIED-FIXED | Persona detail requests are sequenced and checked against the active persona id before being applied. |
| BUG-087 | VERIFIED-FIXED | Per-persona write queue + desired-items map serialize full-list PUTs; optimistic resolved items are updated immediately. |
| BUG-088 | VERIFIED-FIXED | Detail loads are sequenced, `loadedProfileId` gates saving, and the previous form is cleared when switching, so A's form cannot be saved into B. |
| BUG-089 | VERIFIED-FIXED | The created profile becomes selected immediately; failed staged skills roll back (or keep the profile selected for retry), so a retry cannot duplicate it. |
| BUG-090 | VERIFIED-FIXED | Saves are gated on `settingsLoaded` (guard + disabled buttons) and a failed load no longer looks like loaded defaults. |
| BUG-091 | VERIFIED-FIXED | Optimistic rollbacks restore only the affected rule/skill row. |
| BUG-092 | VERIFIED-FIXED | Exclusions/skill-gap panels are keyed by profile id and clear rows on error. |
| BUG-093 | VERIFIED-FIXED | Picker load errors are surfaced, persona exclusions are resolved (default persona if needed), and the picker fails closed instead of offering excluded bullets. |
| BUG-094 | VERIFIED-FIXED | `handleWorkspaceMutated` now reloads settings, diagnostics, tasks, embeddings, MCP data, cleanup preview, backups and remounts one-shot cards after restore/reset. |
| BUG-095 | VERIFIED-FIXED | An `importingRef` guard plus a disabled drop zone prevents a second import before state re-renders. |
| BUG-096 | VERIFIED-FIXED | Swap state is tracked per target, a failed copy restores the original, rollback dirs are retained when rollback fails, the restored DB is integrity/schema checked, and maintenance is not finished over a partial DB. |
| BUG-097 | REOPENED | safeFetchPublicUrl now pins the validated addresses via an undici Agent lookup (primary site fixed), but the recorded extension server/ai/providers/openai-compatible.ts always passes `fetchImpl: this.fetchImpl` (global fetch in production) into safeFetchPublicUrl, which skips the pinned lookup - per-hop validation happens, the DNS-rebinding window does not close. |
| BUG-098 | VERIFIED-FIXED | Stale maintenance is reclaimed at DB init and in beginMaintenance using the recorded owner PID/hostname or a 10-minute age for legacy rows. |
| BUG-099 | VERIFIED-FIXED | The pdf.js loading task is destroyed in `finally` and doc cleanup is null-safe. |
| BUG-100 | VERIFIED-FIXED | Cross-origin redirects strip Authorization/Cookie/API-key style headers and refuse to replay a non-idempotent body. |
| BUG-101 | VERIFIED-FIXED | The requested application status is validated before any prepare/create side effect. |
| BUG-102 | VERIFIED-FIXED | claimNextTask reads system_maintenance inside its own transaction and returns null unless the state is normal. |
| BUG-103 | VERIFIED-FIXED | Heartbeat is an independent unref'd interval, so it stays fresh while a long handler is awaited. |
| BUG-104 | VERIFIED-FIXED | Sensitive key list expanded and query-string secrets are redacted across separators/encodings and array suffixes. |
| BUG-105 | VERIFIED-FIXED | Right-aligned meta recognition expanded (date ranges, ISO month, remote meta, country-name locations), so clean single-column resumes no longer trip column bleed. |
| BUG-106 | VERIFIED-FIXED | The page-budget fitter never removes user-locked bullets and keeps entries that contain them. |
| BUG-107 | VERIFIED-FIXED | US state (and CA province) abbreviations are recognized before country parsing and unknown 2-letter codes no longer become countries. |
| BUG-108 | VERIFIED-FIXED | Years-of-experience only uses skill-linked experiences; unrelated tenure is no longer borrowed (empty set means no duration). |
| BUG-109 | VERIFIED-FIXED | Empty must-have/preferred groups score 0 and get zero weight in the composite instead of contributing 100. |
| BUG-110 | VERIFIED-FIXED | The parse-gate reason is no longer overwritten: seniority and skill-gap blocks only run when the parse gate passed. |
| BUG-111 | VERIFIED-FIXED | The company-age context window is wider so the guard can actually fire for "founded/in business/history/company age/serving" phrases. |
| BUG-112 | VERIFIED-FIXED | Only spaced hyphens split location parts; Winston-Salem/Baden-Württemberg stay whole. |
| BUG-113 | VERIFIED-FIXED | New Hampshire is spelled "new hampshire". |
| BUG-114 | VERIFIED-FIXED | Worldwide remote is unrestricted even with a country code, and the country hard filter is skipped when unrestricted. |
| BUG-115 | VERIFIED-FIXED | Persona exclusions are re-applied in the AI merge path (summary, bullets, added skills). |
| BUG-116 | VERIFIED-FIXED | Merged bullets are renumbered sequentially after locked bullets are kept. |
| BUG-117 | VERIFIED-FIXED | Skill-gap counts one per job (max priority weight per job), so frequency cannot exceed 100%. |
| BUG-118 | VERIFIED-FIXED | The metric guard (personas and resume schema) now requires the same currency symbol with the same magnitude, removing the bare-number fallbacks. |
| BUG-119 | VERIFIED-FIXED | Only verified career skills count as coverage; rejected/archived/needs-review do not. |
| BUG-120 | VERIFIED-FIXED | Orphaned requirements are filtered out and user priority overrides are used. |
| BUG-121 | VERIFIED-FIXED | sourceId is passed to the exclusion matcher in searchJobs, overview, manual import and the detail path. |
| BUG-122 | VERIFIED-FIXED | updateExclusion pre-checks uniqueness (409) and createExclusion re-enables a disabled duplicate. |
| BUG-123 | VERIFIED-FIXED | Unicode-aware normalization keeps non-Latin letters, with a substring fallback for scripts without spaces. |
| BUG-124 | VERIFIED-FIXED | Summary claim ids are included in the document-level uniqueness check and claim sync throws DUPLICATE_CLAIM_ID. |
| BUG-125 | REOPENED | Resume-draft path fixed (re-check inside the write transaction). Remaining recorded extensions: generateAndSaveCoverLetter (applications.ts:2000-2075) still looks up `existing` before the awaited generation and the insert branch never re-checks inside the immediate transaction, so two concurrent generations create two cover letters; answer-bank save (answer-bank.ts:222/261) is still check-then-insert. |
| BUG-126 | VERIFIED-FIXED | Match recompute now runs inside the same transaction as each search-profile write (create/update/skill add/update/delete) and requirement override updates. |
| BUG-127 | VERIFIED-FIXED | updateResumeClaim validates entry/fact attribution (wrong entry fact or achievement parent) before writing. |
| BUG-128 | VERIFIED-FIXED | sectionHasContent counts heading/subheading/location/dateRange, so heading-only education/certification/language sections survive. |
| BUG-129 | VERIFIED-FIXED | Compound role text is canonicalized on both candidate and target sides (full stack/full-stack/fullstack, front end, back end). |
| BUG-130 | VERIFIED-FIXED | ETag/Last-Modified are cleared on URL/config change in updateSource, repair, CSV re-import and archived-source reactivation. |
| BUG-131 | VERIFIED-FIXED | A detected ATS board is live-validated (validate + bounded fetch) before persistence; a dead board is recorded as needs_review instead of reclassifying. |
| BUG-132 | VERIFIED-FIXED | CSV config is compacted (null/empty nested values dropped) and app_supported/verification_status only override when the column exists. |
| BUG-133 | VERIFIED-FIXED | CSV update resets failure counters, error text, validators and approval state. |
| BUG-134 | VERIFIED-FIXED | robots.txt matching uses a linear wildcard matcher with bounded pattern/path lengths and rule count - no regex backtracking. |
| BUG-135 | VERIFIED-FIXED | Reclassification conflicts are handled (identifier dropped or an unchanged result returned), and a UNIQUE error is caught. |
| BUG-136 | VERIFIED-FIXED | The post-redirect final URL is re-checked against restricted domains and robots. |
| BUG-137 | VERIFIED-FIXED | An unterminated quoted field throws a CSV parse error instead of swallowing the rest of the file. |
| BUG-138 | VERIFIED-FIXED | CRLF/lone CR inside quotes is normalized to LF, and a lone CR is a row separator. |
| BUG-139 | VERIFIED-FIXED | Keyword tokens strip sentence punctuation and separator-only affixes while keeping c++/c#/.net/node.js. |
| BUG-140 | VERIFIED-FIXED | Repair counts postings with the same `extractStructuredJobsFromDocument` extractor the connector uses. |
| BUG-141 | VERIFIED-FIXED | The scheduler enqueues a daily `backup.create` task (per-day idempotency key, anchored to the latest scheduled task) when scheduledBackupsEnabled; the handler is registered. |
| BUG-142 | VERIFIED-FIXED | Deleting a profile with drafts/letters/answers refuses with 409 unless `confirmMaterialDeletion`; the UI discloses this in the dialog and sends confirmMaterials. |
| BUG-143 | VERIFIED-FIXED | A central cleanup remaps/detaches references in claims, drafts, cover letters, answers, persona items, bullet variants and match evidence on fact delete/merge, and immutable versions are no longer re-validated on export. |
| BUG-144 | VERIFIED-FIXED | fitResumeToPageBudget runs before a reviewed AI update is persisted. |
| BUG-145 | VERIFIED-FIXED | embedded_json assigns the parsed page root so cursor pagination advances, and a repeated cursor stops with an incomplete snapshot. |
| BUG-146 | VERIFIED-FIXED | The external id fallback includes page position/title/company and the canonical URL no longer falls back to the shared listing page. |
| BUG-147 | VERIFIED-FIXED | Phenom detects a stalled/empty page, clears nextCursor and marks the snapshot incomplete instead of re-fetching cursor "0". |
| BUG-148 | VERIFIED-FIXED | Settings are validated per section and per field; one corrupt value no longer reverts everything to defaults. |
| BUG-149 | VERIFIED-FIXED | Overview and the worker scheduler share worker/source-schedule.ts. |
| BUG-150 | REOPENED | ingestManualJob now hydrates the detail with the requested/default profile, but the recorded MCP extension remains: server/mcp/server.ts:1769 (pjc://jobs/{id} resource) still calls `getJobDetail(id, resolveDb())` with no searchProfileId, so profile-scoped state can come from another profile. |
| BUG-151 | VERIFIED-FIXED | The command palette normalizer accepts companyName (and company), so job results render. |
| BUG-152 | VERIFIED-FIXED | The delete dialog copy and disabled state now match the server's refusal for versioned drafts (documented residual: copy alignment only). |
| BUG-153 | VERIFIED-FIXED | The list projection now returns source name/type, duplicate counts, seniority bounds, analysis version/time, notes and a sources array; pendingDuplicateCount is global. |
| BUG-154 | VERIFIED-FIXED | The args tokenizer only escapes a backslash before a quote/backslash/whitespace, preserving Windows path separators. |
| BUG-155 | VERIFIED-FIXED | evidenceLinkIds is persisted on job_requirements (additive migration) and returned in the detail/PATCH response. |
| BUG-156 | VERIFIED-FIXED | AI-refined summaries and bullets are persisted as `needs_review`, matching the generation path. |
| BUG-157 | VERIFIED-FIXED | Snapshot and packet materials are scoped to the application's job and search profile (versions, cover letters, answers). |
| BUG-158 | VERIFIED-FIXED | An `ingestCommitted` guard makes post-ingest failures finalize the run best-effort and succeed the task without failing or auto-disabling the source. |
| BUG-159 | VERIFIED-FIXED | Overview now emits profileNeedsReviewCount and per-recommendation requirementCounts, which the client already reads. |
| BUG-160 | VERIFIED-FIXED | Skill labels are validated against the verified fact's canonical name/aliases, not just the factId. |
| BUG-161 | VERIFIED-FIXED | Cleanup ranks by verification state and only deletes duplicates that are safe to lose; user-verified answers are kept. |
| BUG-162 | VERIFIED-FIXED | SSE detects a closed/replaced SQLite handle, emits a reset and ends the stream so EventSource reconnects against the new DB. |
| BUG-163 | VERIFIED-FIXED | A failed attempt with a pending cancellation becomes cancelled, and the queued claim skips cancel-marked rows. |
| BUG-164 | VERIFIED-FIXED | Startup reconciliation finalizes orphaned running source_runs/discovery_scans only when their owning task is gone or no longer running. |
| BUG-165 | VERIFIED-FIXED | The poller detects a sequence gap (pruned events) and emits a reset instead of silently losing events. |
| BUG-166 | VERIFIED-FIXED | match_runs/match_evidence are pruned per (job, profile) to the latest 5 after each recomputation. |
| BUG-167 | VERIFIED-FIXED | The import response/type now carry duplicateCandidatesCreated and the UI toast uses it. |
| BUG-168 | VERIFIED-FIXED | The IPv6 blocklist handles IPv4-translated `::ffff:0:0/96` and blocks the whole 6to4 2002::/16 range. |
| BUG-169 | VERIFIED-FIXED | New worker/retention.ts prunes terminal operational tables and unreferenced export files on the worker's 15-minute prune tick. |
| BUG-170 | VERIFIED-FIXED | upsertDiscoveredCompanySource runs in one transaction and reuses the existing row on a UNIQUE conflict instead of throwing. |
| BUG-171 | VERIFIED-FIXED | emphasizeFactIds is rejected with 400 EMPHASIZE_FACTS_UNSUPPORTED and the client type no longer advertises it (documented residual: emphasis is still unsupported). |
| BUG-172 | VERIFIED-FIXED | Audit-write exceptions are logged and the tool result is preserved. |
| BUG-173 | VERIFIED-FIXED | getJobDetail now returns matchEvidence (and latestMatch.evidence), which the client normalizer already reads. |
| BUG-174 | VERIFIED-FIXED | testSource returns message/errorCode/sample counts/detected format, and the client normalizer reads root or nested shapes. |

## Reopened entries
- BUG-037 [P3]: primary site fixed; the recorded extension features/resume-builder/resumes-list-view.tsx:96-110 is unchanged - every `resource.updated` event (any resource type) still triggers `loadDrafts()`, so the request storm/stale-response churn remains on the Resumes list.
- BUG-041 [P2]: primary cli-provider site fixed; app/api/settings/hiring-agent/run/route.ts:57-86 still relies on `execFile({ timeout })` (single SIGTERM, no SIGKILL escalation). A hiring-agent CLI that ignores SIGTERM still hangs the request.
- BUG-084 [P2]: autosave response ordering fixed; the recorded SSE-reload extension remains - resume-studio.tsx:969-1017 checks `isDirtyRef` only when the event arrives, and `applyDraftPayload` after the awaited fetch overwrites edits typed meanwhile and clears the dirty flag.
- BUG-097 [P2]: safeFetchPublicUrl is pinned now; the recorded extension server/ai/providers/openai-compatible.ts passes `fetchImpl: this.fetchImpl` (global fetch in production), which bypasses the pinned lookup, so the DNS-rebinding TOCTOU remains at that one call site (per-hop URL validation still applies).
- BUG-125 [P3]: resume drafts fixed; cover-letter creation (applications.ts:2000-2075, insert without in-transaction re-check) and answer-bank save (answer-bank.ts:222/261) still use check-then-insert, so concurrent requests can still duplicate rows.
- BUG-150 [P3]: ingestManualJob fixed; the MCP job-detail resource (server/mcp/server.ts:1769) still hydrates without a search profile because the resource template has no profile parameter.

## Uncertain entries
None - every entry could be decided statically from the current code plus the diff.

## New bugs (regressions)
### [P1] Standalone MCP server script crashes on startup: `path` used but never imported
- Location: scripts/mcp-server.mjs:55 (`const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";`) - imports at lines 2-7 only include `fileURLToPath`, the MCP server module and http-shutdown.
- Confidence: high
- Details: the BUG-012 fix added an `invokedPath` guard so `main()` only runs when the file is executed directly, but used `path.resolve` without `import path from "node:path"`. `process.argv[1]` is always set for a node process, so the expression throws at module load - before `main()` and before any argument parsing. Reproduced: `printf '' | npx tsx scripts/mcp-server.mjs --stdio` -> `ReferenceError: path is not defined at scripts/mcp-server.mjs:55:39`. The same crash occurs when anything imports the module. Sibling scripts (run-local.mjs, run-playwright-tests.mjs, setup-pdf-browser.mjs) all import `node:path` correctly.
- Impact: the documented MCP server entry point (`npm run mcp`, and any external MCP client configured with `scripts/mcp-server.mjs`) is completely unusable - stdio and HTTP modes both die at startup.
- Suggested check: `npm run mcp` (or the reproduction command above) must start the stdio server without a ReferenceError; a unit test importing the module with a non-empty argv[1] would catch it.

## Not bugs / ruled out
- server/services/overview.ts importing worker/source-schedule.ts: a layering inversion, but the module is plain TS with a type-only import and runs fine in the Next build; no runtime effect.
- mergeSkills calls cleanupFactReferences twice with identical arguments (server/services/profile.ts): the second call is a no-op after the first remaps every reference (keys no longer match), so it is redundant but harmless.
- trimBullets places user-locked bullets before generated ones (server/ai/resume-content-budget.ts): bullets were already relevance-ranked before this change, so it is an ordering change, not data loss or a correctness bug.
- Cross-origin 307/308 redirects of non-idempotent requests are now refused (server/security/ssrf.ts): an intentional security trade-off (previously the prompt body was replayed); users can correct an http->https endpoint URL.
- vitest.config.ts raising the global test timeout to 60s: test-infra trade-off that can hide slow tests, but it is not a product defect.
- testSource now performs a real connector fetch to obtain the sample count: intended behavior for the test button, bounded by connector limits.

## Summary
- Verdicts: 168 VERIFIED-FIXED, 6 REOPENED (BUG-037, BUG-041, BUG-084, BUG-097, BUG-125, BUG-150), 0 UNCERTAIN.
- New bugs: 1 (P1: R5A-01, missing `path` import in scripts/mcp-server.mjs); P2/P3: 0.
- Confidence: high that the 168 primary fixes address their root causes (each was re-read in the current tree, and the committed fix suite passes 44 files / 303 tests); medium on the six reopened entries - each is a recorded sibling/extension site whose primary location is fixed but whose remaining call site I could not see changed; high that R5A-01 is a real regression (reproduced by execution). No evidence of weakened assertions or test-only masking in the updated existing tests (slice3-discovery and the two PDF/ATS tests now assert real behavior).
