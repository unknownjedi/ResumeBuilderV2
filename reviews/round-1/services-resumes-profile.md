# Round 1 - server/services resumes, profile, personas, search-profiles, exclusions, skill-gap

Agent: services-resumes-profile
Files reviewed: `server/services/resumes.ts`, `server/services/profile.ts`, `server/services/personas.ts`, `server/services/search-profiles.ts`, `server/services/exclusions.ts`, `server/services/skill-gap.ts`
Coverage: read all six assigned files in full (10,014 lines). Supporting files read for evidence: `server/db/schema/{jobs,ops,career,applications}.ts`, `server/ai/schemas/resume-generation.ts`, `server/ai/workflows/{generate-materials,analyze-job}.ts` (relevant parts), `server/ai/resume-content-budget.ts`, `server/services/{matching,jobs,overview,language}.ts` (relevant parts), `server/documents/resume-renderer.ts`, the relevant API routes, `server/db/client.ts` DDL/indexes, and `tests/unit/{v2-personas-seniority,slice5-resume-applications,slice2-profile}.test.ts`. Did not run tests or builds (review-only).

## New bugs

### [P2] Skill-gap counts requirement mentions as jobs: share can exceed 100% and learn-next says "N of M jobs" with N > M
- Location: `server/services/skill-gap.ts:281-283` (count/weightedScore per requirement row), `server/services/skill-gap.ts:295-298` (frequency = count / distinct jobs), `server/services/skill-gap.ts:328-336` (reason text). Root data shape: `server/ai/workflows/analyze-job.ts:723-729, 790-796` (dedupe is by signature, which includes category+text, so one job can store several rows with the same `normalizedSkill`), `server/db/schema/jobs.ts:453-456` (no unique constraint on `(job_id, normalized_skill)`). UI consumer: `features/search-profiles/skill-gap-panel.tsx:168-169`.
- Confidence: high
- Details: `aggregate.count` is incremented once per `jobRequirements` row, while `totalJobsConsidered` counts distinct jobs (`eligibleJobs.size`) and `aggregate.jobs` is a deduped `Map`. A single JD that mentions React on two lines (e.g. once under Requirements, once under Responsibilities) produces two requirement rows with the same canonical key, so `count = 2` for one job. `frequency = count / totalJobsConsidered` therefore exceeds 1, and `learnNext[].reason` renders "Requested by 2 of 1 matching job". `weightedScore` also double-counts priority weight for the same job.
- Impact: user-visible wrong percentages (>100%) in "Top unmet skills", wrong learn-next explanation, and inflated gap ranking for skills that are just repeated in a JD.
- Suggested check: insert one open job with two `job_requirements` rows sharing `normalized_skill = "react"` (different text/category) plus a match run, call `getSkillGapReport`, and assert `frequency <= 1` and `reason` never claims more jobs than `totalJobsConsidered`. Currently fails.

### [P2] Exclusions are applied after LIMIT/OFFSET, so result pages are short and `total` is wrong
- Location: `server/services/jobs.ts:2200-2247` (paged SQL with `LIMIT ? OFFSET ?`), `server/services/jobs.ts:2292-2305` (in-memory exclusion filter after pagination), `server/services/jobs.ts:2377` (`total: countRow.total - excludedHiddenCount`). UI works on a single page: `features/job-discovery/discover-workbench.tsx:246-253, 286-295` (always `limit: 100`, no offset).
- Confidence: high
- Details: exclusion rules are evaluated only on the rows returned for the current page, after pagination. `excludedHiddenCount = rows.length - visibleRows.length` is page-local, but it is subtracted from the DB-wide `COUNT(*)`. The count query does not know about exclusions, and the LIMIT window is consumed by rows that are then hidden.
- Impact: with 100+ jobs and enough excluded rows in the first window, the discovery list can show far fewer than 100 (or zero) jobs while `total` still reports hundreds; `total` is also undercounted by only the current page's hidden rows. Users can believe they have no jobs even though visible jobs exist beyond the window.
- Suggested check: create 110 open jobs ordered so the first 100 are all excluded by a title rule; `searchJobs({limit: 100})` should return the 10 visible jobs and a total consistent with the DB-wide exclusion count. Currently returns 0 items and total ≈ 10.

### [P2] Persona bullet-variant metric guard accepts a currency magnitude when only the bare magnitude exists in the parent corpus
- Location: `server/services/personas.ts:912-914` (inside `isMetricTokenSupportedByCorpus`, `if (currency) candidates.add(\`${numStr}${suffix}\`)`). Same copied logic: `server/ai/schemas/resume-generation.ts:640-642`.
- Confidence: medium
- Details: for a claim token like `$2m`, the magnitude branch adds the bare `2m` candidate whenever the token has a currency symbol, without checking that the corpus contains that currency at all. A verified project whose outcomes say "Served 2M users" therefore satisfies a variant bullet "Drove $2M ARR": `normalizeVariantNumericCorpus` keeps `2m` and the regex for candidate `2m` matches inside the corpus.
- Impact: fabricated monetary/revenue/scale metrics pass the "strict metric factuality" guard; variants default to `verificationStatus: "verified"` (`server/services/personas.ts:147`) and are injected into tailored resumes as verified claims (also via `server/services/ats/refine.ts:580`), earning ATS credit for an invented dollar figure.
- Suggested check: create a verified project with `outcomes: "Served 2M users"`, then `createBulletVariant({parentType:"project", parentId, text:"Drove $2M ARR"})`; currently succeeds, should throw `BULLET_VARIANT_FACTUALITY_FAILED`.

### [P3] Skill-gap treats rejected/archived skills as covered
- Location: `server/services/skill-gap.ts:167-173` (all `careerSkills` rows loaded with no `verificationStatus` filter), used at `server/services/skill-gap.ts:261-262`.
- Confidence: high
- Details: the rest of the app hides rejected facts (`server/services/profile.ts:1104-1170`), and the verified-fact catalog only accepts `verified` (`server/ai/schemas/resume-generation.ts:325-379`). Skill gap instead counts every row in `skills`, including `rejected` (explicitly declared false) and `archived`, as "covered".
- Impact: a requirement for a skill the user explicitly rejected is reported as covered and never appears in gaps/learn-next, silently hiding a real gap.
- Suggested check: create skill "Kotlin" with `verificationStatus: "rejected"` and a job requirement with `normalizedSkill: "kotlin"`; assert it appears in `gaps`. Currently appears in `coveredSkills`.

### [P3] Skill-gap ignores orphaned requirements and user priority overrides
- Location: `server/services/skill-gap.ts:224-232` (raw `jobRequirements` query, no `overrideState`/`candidateResponse` handling), `server/services/skill-gap.ts:282-283` (`PRIORITY_WEIGHT[requirement.priority]`).
- Confidence: medium
- Details: other consumers drop orphaned rows and honor the user's priority override: `server/services/matching.ts:1669, 1714` and `server/ai/workflows/generate-materials.ts:291-295, 422`. Skill gap aggregates every row stored for eligible jobs, including `overrideState = "orphaned"` rows left after a JD re-analysis, and weights them by the machine priority instead of `userPriorityOverride`.
- Impact: stale requirements from an older JD version inflate counts/weighted score; a requirement the user explicitly deprioritized still ranks as must-have. Learn-next recommendations can point at skills no longer requested.
- Suggested check: create a requirement, set `userPriorityOverride: "preferred"`, re-analyze the job so the row is orphaned, then assert the report ignores it (or at least does not weight it as must-have). Currently counted with must-have weight.

### [P3] Source exclusions never match in job search (sourceId not passed; raw value compared)
- Location: `server/services/exclusions.ts:266-270` (source branch requires `job.sourceId` and compares raw `rule.value`), `server/services/jobs.ts:2292-2302` (matcher called without `sourceId`, although `j.primary_source_id` is selected at line 2206), `server/services/jobs.ts:1930-1939` (quick capture also omits it). Correct usage for contrast: `server/services/overview.ts:1323-1330`.
- Confidence: high
- Details: the only data a source rule can match is `sourceId`, but two of three call sites never provide it. Additionally, matching uses the raw `rule.value` while uniqueness is enforced on `normalizedValue` (`server/db/schema/ops.ts:166-171`), so a rule stored as `ABC` never matches source id `abc` (and adding `abc` later returns the existing `ABC` row).
- Impact: a "Source" Never Show rule silently does nothing in the job list/quick capture even though it works on the overview dashboard; the same rule behaves differently depending on screen.
- Suggested check: create a source rule for an existing source id, ingest a job from that source, and call `searchJobs`; the job is currently returned. Also create a rule with mixed case and compare with the stored source id.

### [P3] Updating an exclusion to a duplicate value returns a 500; creating a duplicate silently returns the existing (possibly disabled) rule
- Location: `server/services/exclusions.ts:185-196` (`update` without uniqueness re-check), `server/services/exclusions.ts:121-134` (create returns existing row as-is), unique index `server/db/schema/ops.ts:166-171`, route mapping `app/api/search-profiles/[id]/exclusions/[exclusionId]/route.ts:22-58` (unknown errors → 500 `EXCLUSION_INTERNAL_ERROR`).
- Confidence: high
- Details: `updateExclusion` validates only that the target row exists, then writes kind/value/normalizedValue. Changing a rule to a value that already exists for the same profile+kind violates `search_profile_exclusions_profile_kind_value_uidx`; better-sqlite3 throws and the route reports a generic 500 instead of 409. On create, a duplicate returns the existing row without applying `enabled`/value, so adding a rule that exists but is disabled yields a disabled rule while the UI reports success.
- Impact: misleading 500 on a normal rename; "added" rule has no effect until the user manually re-enables it.
- Suggested check: create rules "Java" and "JavaScript", PATCH the first to "JavaScript" (expect 409, currently 500). Create a disabled rule then POST the same value (expect enabled/created, currently disabled).

### [P3] Non-Latin exclusion values normalize to empty: rules cannot be created and pure non-Latin text never matches
- Location: `server/services/exclusions.ts:64-74` (`[^a-z0-9+#. ]` strips all non-Latin letters), `server/services/exclusions.ts:76-84` (`containsNormalized` returns false on empty haystack), `server/services/exclusions.ts:113-120` (create rejects empty normalized value).
- Confidence: high
- Details: `normalizeExclusionValue("東京")` is `""` after NFKD + ASCII-only replacement + trim. The product explicitly detects and stores non-Latin postings (`server/services/language.ts`, ja/ko/zh/hi/ar/ru/he/th), and `findExclusionHit` only ever sees ASCII-folded text.
- Impact: a user cannot create a title/company/keyword exclusion for a non-Latin name (400 "must contain at least one letter or digit"), and an existing rule can never hide a non-Latin posting; the exclusion safety net silently fails for those jobs.
- Suggested check: `createExclusion(profileId, {kind:"company", value:"東京"})` currently throws 400; a Japanese-titled job passes the matcher regardless of rules.

### [P3] Duplicate summary claim IDs are not rejected, collapsing summary claims or hitting the resume_claims unique index
- Location: `server/services/resumes.ts:905-908` (claims indexed by `stableClaimId`), `server/services/resumes.ts:920-989` (update/insert loop), missing validation in `server/ai/schemas/resume-generation.ts:816-824` (checks section/entry/bullet id uniqueness only, not `summaryClaimId`).
- Confidence: medium
- Details: two summary sections may carry the same `summaryClaimId` (or a summary id may equal a bullet id). `validateStructuredResumeFactuality` accepts this. `syncDraftClaimsTx` then updates the same row twice (doc has two claims, table one) when the id already exists, or the second insert violates `resume_claims_draft_claim_uidx` (`server/db/schema/applications.ts:134-138`) when it is new, surfacing as a raw SQLite error → 500.
- Impact: `resumeClaims` no longer mirrors `structuredContentJson`; immutable versions snapshot one claim for two summaries; a crafted PATCH gets a 500 instead of a 400.
- Suggested check: PATCH a draft with two summary sections sharing a new `summaryClaimId`; expect 400, currently 500. Share an existing id instead and observe claim count mismatch in `getResumeDraftDetail`.

### [P3] Concurrent createOrTailorResumeDraft calls can create duplicate drafts for the same job+profile
- Location: `server/services/resumes.ts:1828-1847` (existence check), `server/services/resumes.ts:1920-1968` (insert), schema `server/db/schema/applications.ts:104-107` (no unique index on job+profile).
- Confidence: medium
- Details: the check-then-insert spans an awaited AI generation (`generateTailoredResume`), so two requests (double click, two tabs, retry) both see no existing draft and both insert. Nothing serializes them; the final transaction is `immediate` but each has its own new UUID.
- Impact: duplicate drafts for one job, with claims/versions split between them; subsequent calls only touch the most recently updated one, so edits and exports can diverge.
- Suggested check: run two `createOrTailorResumeDraft` promises concurrently for the same job+profile and count `resume_drafts` rows; currently 2.

### [P3] Search-profile writes commit before match recomputation; recompute failure returns an error after the write
- Location: `server/services/search-profiles.ts:1153, 1358, 1517, 1623, 1671` (recompute after write), `server/services/matching.ts:2543-2589` (synchronous full-DB recompute with per-job writes).
- Confidence: medium
- Details: `recomputeMatchesForSearchProfile` runs outside any transaction, iterates every canonical job and writes match runs. With the worker also writing SQLite (`busy_timeout = 5000`, `server/db/client.ts:1185`) it can throw SQLITE_BUSY or a matching error after the profile/skill change has been committed. The route then reports failure although the write succeeded.
- Impact: user sees an error for a change that was applied; retrying `createSearchProfile` creates a second profile (names are not unique), and skill changes may be re-applied. Also blocks the request for the duration of a full-DB recompute on every skill toggle.
- Suggested check: force the recompute to throw (stub or hold a write lock) during `createSearchProfile`; assert the API returns an error while the profile row exists, and that retry creates a duplicate.

### [P3] updateResumeClaim can attach evidence from a different entry, producing a document its own validator rejects
- Location: `server/services/resumes.ts:2313-2322` (only catalog existence checked), `server/services/resumes.ts:2349-2362` (`validateClaimAgainstCatalog` only), `server/services/resumes.ts:2379-2429` (doc write). Rule not applied: `server/ai/schemas/resume-generation.ts:747-788` (`validateEntryFactAttribution`).
- Confidence: medium
- Details: `updateResumeClaim` never runs `validateStructuredResumeFactuality`. A bullet living in `entry-exp-A` can be "verified" with `evidenceRefs: [{factType:"experience", factId:"B"}]` (or an achievement belonging to another experience). The catalog check passes because B exists and supports the text; the entry attribution rule that the full validator enforces is skipped.
- Impact: after this succeeds, the next `updateResumeDraft` or export fails with FACTUALITY_VALIDATION_FAILED for the whole draft; the user has to undo evidence they were told was accepted.
- Suggested check: call `updateResumeClaim` for a bullet in entry A citing experience B, then pass the returned `structuredContent` to `updateResumeDraft`; expect success, currently 400.

## Extensions of existing bugs (not new)

None - `reviews/BUG_LIST.md` has no entries yet.

## Not bugs / ruled out

- Resume version immutability: `resumeVersions` rows are only inserted (`server/services/resumes.ts:2674`), never updated/deleted anywhere in `server/`; the idempotency check is re-run inside an `immediate` transaction (`2641-2650`) and `(draft, version_number)` is unique.
- Export file path traversal: `getExportDownloadInfo` resolves the stored path with `assertPathWithin(paths.base, ...)` and export file names are generated (`server/services/resumes.ts:2826-2830, 2914-2932`); format is enum-validated.
- Header-link XSS: `ResumeHeaderLinkSchema` does not validate URLs (`server/ai/schemas/resume-generation.ts:202-205`), but the HTML renderer escapes attributes and `sanitizeSafeHref` only allows http/https/mailto (`server/documents/resume-renderer.ts:73-89, 247-258`), and Markdown/TXT exports are files, not live HTML.
- Persona default invariant: `updatePersona` refuses to unset the sole default and `deletePersona` refuses to delete the sole default/last persona (`server/services/personas.ts:622-635, 708-726`); verified by the unit test.
- Hard-filter JSON round trip: `parseHardFiltersBlob` + `buildStoredHardFiltersBlob` preserve canonical and legacy alias keys across PATCHes (`server/services/search-profiles.ts:539-655, 864-908`).
- `syncDraftClaimsTx` sanitizes `evidenceLinkId` against existing evidence rows before insert (`server/services/resumes.ts:910-916, 971-975`).
- `resolveCanonicalJobRow` has a visited-set and 10-hop cap (`server/services/resumes.ts:290-317`).
- Skill-gap title fallback is capped at 200 jobs (`server/services/skill-gap.ts:209-215`) and the `inArray` is bounded by that.
- `getFullCareerProfile` is a fixed set of table queries, not N+1 (one query per table); the only per-row I/O is one preview file read per source document (`server/services/profile.ts:675-711`) which is bounded by document count.
- Exclusion word-boundary matching correctly avoids "java" matching "javascript" via space padding (`server/services/exclusions.ts:80-84`).

## Summary
- Counts by severity: P0: 0, P1: 0, P2: 3, P3: 9 (12 new bugs)
- Confidence that this area has no further undiscovered bugs: medium-high for the six assigned files - all were read in full and the main remaining risk is the heuristic text-matching code (factuality guards, exclusion normalization, title matching), where more bypasses may exist that I judged too speculative to report.
