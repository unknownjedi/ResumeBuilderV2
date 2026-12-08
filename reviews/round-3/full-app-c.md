# Round 3 - full-app-c
Agent: full-app-c
Files reviewed: app/** (all route handlers incl. every app/api route file, workspace pages, root layout), server/** (db schema + client, security/*, mcp/server.ts, queue, events, logging, documents/*, connectors/types.ts + manual-import, services/*, ai/schemas/resume-generation.ts, ai/resume-content-budget.ts, ai/workflows/generate-materials.ts), worker/**, scripts/**, proxy.ts, next.config.ts, shared/**, reviews/REVIEW_RULES.md + BUG_LIST.md
Coverage: Read end-to-end: all DB schema files and the DDL/FK/index definitions in server/db/client.ts; server/security/*; host/origin guard coverage across every app/api route (scripted per-method scan - every mutation handler and every GET except read-only /api/health is guarded); server/mcp/server.ts; worker/index.ts, scheduler.ts, bootstrap.ts, mcp-http-supervisor.ts, handlers/index.ts; server/queue/task-queue.ts; server/services/{jobs, discovery, backup, settings, watchlist, exclusions, notifications, sources, source-csv-import, applications, resumes, matching, overview, profile, personas, interviews, offers, answer-bank, skill-gap, integration-credentials, maintenance, maintenance-cleanup, calendar, diagnostics, tasks, language, job-language, seniority, source-repair(partial)}.ts; server/documents/*; shared/*; scripts/*; server/ai/workflows/{generate-materials,analyze-job,parse-resume}.ts, resume-content-budget.ts, schemas/resume-generation.ts, providers/*.
Skipped/partial (context budget): most of features/** UI components beyond the spots named below (types/api contract spot checks only), components/** beyond workspace-context/nav-items, the connector implementations other than manual-import/types (round 1 covered them and their known bugs are in BUG_LIST), server/services/ats/refine.ts (read ~60%; the rest is covered by BUG-106/115/116/144/156), server/services/overview.ts (read ~60%), server/services/profile.ts (read ~55%: schemas, delete/merge, verification), tests/** (not re-read; round 1 covered them), worker/dist and data/ excluded per brief.

## New bugs

### [P3] Frozen submission snapshot and packet accept materials that belong to another search profile
- Location: server/services/applications.ts:1320-1331 (cover-letter lookup filters only `coverLetters.jobId`), server/services/applications.ts:1353-1376 (answers lookup filters only `applicationAnswers.jobId`), same job-only validation at server/services/applications.ts:2782-2801 and 2913-2942 (packet bundling), 1152-1170 (updateApplicationMetadata version attach)
- Confidence: high (mechanism) / medium (impact)
- Details: `transitionApplicationStatus` builds the immutable submission snapshot for `(jobId, searchProfileId)` but resolves an explicitly supplied `coverLetterId` and `answerIds` against the job only. A cover letter or answer belonging to a *different* search profile on the same job passes the checks (`coverLetters.jobId === existing.jobId`, `applicationAnswers.jobId === existing.jobId`) and is frozen into this application's `submittedMaterialsSnapshotJson`/hash. The same pattern exists in `bundleApplicationPacketZip` (version/cover letter validated by jobId only) and `updateApplicationMetadata` (resume version validated by jobId only).
- Impact: the immutable audit record (and the exported packet) can claim materials from another profile were submitted; no error is raised. Only reachable through the API/MCP with ids from another profile (the UI lists profile-scoped rows), so blast radius is limited, but the snapshot is exactly the record that must be trustworthy.
- Suggested check: two profiles on one job, cover letter/answers only under profile B; POST /api/applications/<A's app>/status {newStatus:"applied", confirmSubmission:true, coverLetterId:<B's>, answerIds:[<B's>]} and inspect the snapshot.

### [P3] source.fetch commits ingestion before run/source bookkeeping; a bookkeeping failure marks the source failed
- Location: worker/handlers/index.ts:695-714 (ingest commits in its own transaction), 754-832 (post-ingest source_runs/job_sources update + SSE), 880-1027 (catch marks the run failed and increments consecutiveFailures)
- Confidence: medium
- Details: `ingestSourceBatch` commits new/updated jobs and closures first. The subsequent transaction updates `source_runs` and `job_sources` (lastSuccessAt, health, ETag) and emits SSE. If that transaction throws (SQLITE_BUSY after the 5s busy timeout while the web process holds the write lock, SQLITE_FULL, an event insert error), the catch block records `source_runs.outcome = 'failed'/'partial'` and bumps `consecutive_failures`, possibly auto-disabling the source, even though the batch was ingested. A process crash between the two transactions leaves the run row `running` forever (nothing reconciles it) while jobs are already ingested.
- Impact: source health/failure counters and run history contradict a successful ingest; repeated post-ingest failures can auto-disable a working source; the task is retried and re-fetches the board. No job data is lost (ingest already committed).
- Suggested check: stub a handler run where `emitTaskEvent` throws inside the post-ingest transaction; assert the job was ingested but the source is marked failing.

### [P3] Overview "career facts need review" attention item can never render
- Location: features/overview/types.ts:723-739 reads `profileNeedsReviewCount`; server/services/overview.ts:905-925 (computeNeedsAttention counts) and 1557-1609 (getOverviewData response) never produce that field
- Confidence: high
- Details: the client normalizes the needsAttention object and builds a `profile_review` item from `counts.profileNeedsReviewCount` / `attRec.profileNeedsReviewCount`, but the server's attention payload only contains draftsAwaitingReview, applicationsReadyToSubmit, sourceFailures, pendingDuplicates, dueFollowups and staleApplications. The value is always 0, so the item is dead code even when career facts are `needs_review`.
- Impact: users never see the "verify extracted facts" prompt on Overview even though unverified facts block Documented Fit and resume generation.
- Suggested check: a profile with needs_review facts; GET /api/overview and confirm no profile attention item and no field to feed it.

### [P3] Skill item labels bypass factuality validation (fabricated skill name with a real factId)
- Location: server/ai/schemas/resume-generation.ts:906-924 (only `catalog.byKey["skill:"+factId]` is checked; `name` is free text per ResumeSkillItemSchema 172-178); rendered at server/documents/resume-renderer.ts:280-284 and 843-845
- Confidence: high (mechanism)
- Details: `validateStructuredResumeFactuality` verifies that a skill group item's `factId` exists in the verified catalog and that its evidence refs exist, but never that `item.name` matches the catalog fact. A document with `{factId: <verified "Java">, name: "Kubernetes"}` validates and is persisted by updateResumeDraft (the direct schema parse path returns the object items unchanged), then rendered/exported as "Kubernetes".
- Impact: the zero-hallucination guarantee for skill mentions is bypassed; a resume can display skills the profile never verified while every check reports valid.
- Suggested check: PATCH /api/resumes/{id} with a skills item whose factId is a verified skill and name is an unrelated technology; observe 200 and the rendered output.

### [P3] Legacy cleanup dedupe ignores verification state and can delete a user-verified answer
- Location: server/services/maintenance-cleanup.ts:82-127 (grouping/sort), 244-253 (delete)
- Confidence: medium
- Details: duplicate answer groups are keyed by (job, profile, canonical prompt key, normalized prompt text) and the row kept is chosen by "filled first, then newest updatedAt" - `userEditedState` is never considered. If a generated duplicate was updated after a `user_verified` row (e.g. from a race or an older regeneration path), the verified answer is deleted and only the generated one remains. The preview only reports a count.
- Impact: permanent loss of a user-verified answer after running the maintenance cleanup.
- Suggested check: insert two rows for the same prompt, one user_verified older and one generated newer; run applyLegacyCleanup and observe the verified row deleted.

## Extensions of existing bugs (not new)

- BUG-150 also at server/mcp/server.ts:1739: the `pjc://jobs/{id}` MCP resource calls `getJobDetail(id, resolveDb())` with no search profile, so it can show another profile's saved/dismissed state and application.
- BUG-125 (check-then-insert with no unique index) also applies to concurrent cover-letter generation (server/services/applications.ts:1725-1868 inserts a new cover_letter when none exists), application-answer generation (server/services/applications.ts:2247-2460) and answer-bank save (server/services/answer-bank.ts:197-261; `answer_bank_normalized_idx` is not unique).
- BUG-143 also leaves `bullet_variants.parent_id` dangling when an experience/project/achievement is deleted (no FK on parent_id, server/db/schema/career.ts:326-349), and `match_evidence.linked_fact_id` dangling when a skill is merged/deleted (plain text, server/db/schema/jobs.ts:556-560; merge at server/services/profile.ts:2161-2185).
- BUG-083 also at app/api/resumes/[id]/claims/[claimId]/route.ts:39-48: only `verificationStatus === "verified"` is translated; needs_review/rejected/archived are silently dropped while the request schema accepts them.

## Disputes

(none - BUG-141..156 spot-checked: BUG-141 confirmed by repo-wide grep, BUG-151 confirmed (palette requires `company`, API sends `companyName`), BUG-142 confirmed from schema CASCADE vs the two RESTRICT checks, BUG-148 confirmed, BUG-155 confirmed (evidenceLinkIds never passed to the service), BUG-156 confirmed (verified in refine vs needs_review in generation))

## Not bugs / ruled out

- Host/origin coverage: a scripted per-method scan of all app/api routes found every mutation handler and every GET except read-only /api/health guarded by guardMutation/validateHostAndOrigin. Multi-method files put the guard in shared helpers (handleSave, handleUpsert), not only the GET branch.
- XSS: the only `dangerouslySetInnerHTML` (features/job-discovery/job-detail-view.tsx:2274) consumes sanitize-html output with a strict allowlist (server/connectors/types.ts:149-183) plus a client hardener; resume/cover-letter previews are in iframes with `sandbox` (resume-studio.tsx:3098 has allow-same-origin but not allow-scripts; cover-letter preview uses sandbox=""). All HTML template interpolations in resume-renderer are escaped (the `<title>` value is escaped at line 227).
- MCP HTTP auth (server/mcp/server.ts:1861-1999): Host allowlist + Origin allowlist + constant-time bearer token check, 2 MiB body cap. Looks sound.
- Backup archive handling (server/services/backup.ts): tar pre-scan rejects symlinks/hardlinks/device nodes, path traversal, disallowed prefixes; extraction re-filters; manifest checksums and staged DB integrity_check are verified. The rollback/data-loss issues are BUG-096/007.
- DOCX upload validation (server/security/upload-guard.ts): central-directory bounds, per-entry and total expansion caps, zip64/multi-disk rejection, macro/encrypted detection, duplicate path rejection - no bypass found.
- FTS query building (server/services/jobs.ts:1960-1974): tokens are stripped of FTS metacharacters and quoted with `""` doubling, so no FTS injection.
- `safeFetchPublicUrl` re-validates every redirect hop and blocks private/reserved IPv4/IPv6 (the DNS-rebinding gap is BUG-097, cross-origin header forwarding is BUG-100).
- Interview round-number race ruled out: `createInterviewRound` (server/services/interviews.ts:213-277) reads max(round_number) and inserts without any `await` in between, and better-sqlite3 is synchronous, so within the single Next.js process two requests can never interleave; the unique index would only be reachable from a second process, and the route is web-only.
- `document_exports.cover_letter_id` has no FK while cover_letters cascade on profile delete (server/db/schema/applications.ts:211). The dangling rows are unreachable from the UI (exports are looked up by cover-letter id, which is gone), so this is cosmetic storage debris, not a user-visible defect.

## Summary

- New root causes: 5 x P3, 0 P2/P1/P0. Extensions: 4 existing bugs.
- Confidence that no further bugs remain in the areas I fully read: medium (~60%). The uncovered risk is concentrated in the parts I could not read end-to-end: features/** UI behavior (full-app-d's lens), the ATS refinement engine remainder, parse-resume.ts, and the connector implementations already heavily represented in BUG_LIST.
