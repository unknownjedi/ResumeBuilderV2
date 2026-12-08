# Round 1 - Server sources services + AI relevance/budget

Agent: services-sources-new
Files reviewed:
- server/services/source-repair.ts
- server/services/source-csv-import.ts
- server/services/role-matching.ts
- server/ai/relevance.ts
- server/ai/resume-content-budget.ts

Coverage: Read all five assigned files end to end. Cross-checked supporting code: server/security/ssrf.ts, server/connectors/utils.ts, server/db/schema/jobs.ts, server/services/sources.ts (normalizePortalHostPath, probeAtsBoardLive, failure transitions), server/services/search-profiles.ts, server/services/profile.ts, shared/resume-pages.ts, server/ai/workflows/generate-materials.ts, server/connectors/generic-careers/index.ts, server/connectors/scrape-recipe/index.ts, server/connectors/greenhouse/index.ts, worker/handlers/index.ts, the corresponding unit tests, and PARSER_BUILD_INSTRUCTIONS.md. Behavior was verified with throw-away `npx tsx -e` scripts against in-memory test DBs; no source file was modified. Not covered: the untracked data CSVs beyond header/EOL inspection, and the UI shells that call these services.

## New bugs

### [P1] Content budget deletes heading-only sections (education, certifications, languages)
- Location: server/ai/resume-content-budget.ts:248-254 (`sectionHasContent`), server/ai/resume-content-budget.ts:294-295 (filter)
- Confidence: high
- Details: `sectionHasContent()` only treats a section as non-empty when it has `summaryText`, an entry with at least one bullet, or a skill group item. Education entries produced by `buildDeterministicResume` (server/ai/workflows/generate-materials.ts:1024-1055, bullets only when `ed.details` exists), certifications (1074-1085, `bullets: []` always) and languages (1103-1111, `bullets: []` always) are heading-only, so the `.filter(sectionHasContent)` at 294-295 removes them entirely. `applyResumeContentBudget` runs unconditionally in generate-materials.ts:1445 and again inside `fitResumeToPageBudget` (resumes.ts:1905, refine.ts:1680). Verified: a document with experience + education + certifications + languages comes back with only the experience section.
- Impact: every tailored resume silently loses education (when no detail lines), certifications and languages, even when template settings show them (`showCertifications` defaults to true). The page estimator then sees the smaller document and reports that it fits, masking the loss.
- Suggested check: call `applyResumeContentBudget` with a heading-only education entry, a certification entry and a language entry; assert all three sections survive. Add an end-to-end generation test with a profile that has education but no `details`.

### [P2] Compound role variants do not match (Full Stack vs Fullstack, Front End vs Frontend)
- Location: server/services/role-matching.ts:84-93 (`deriveRoleCoreTokens`), server/services/role-matching.ts:153-173 (token matching)
- Confidence: high
- Details: tokens are matched literally with word boundaries. "Full Stack Engineer" derives `["full","stack"]`; a candidate titled "Fullstack Engineer" is a single `fullstack` token, so neither `full` nor `stack` matches (`(?<![a-z0-9])full(?![a-z0-9])` fails on the following `s`). The full-stack alias expansion at 89-93 only fires when the token itself is `full-stack`/`fullstack`, never for the space-separated target. Same for "Frontend Engineer" vs "Front End Engineer" and "Backend" vs "Back End". Because the target has an engineering signal and non-empty core tokens, `hasBroadTarget` is false and the job is rejected. Verified all four pairs return false.
- Impact: the target-role hard filter (matching.ts:1818-1827, discovery.ts:1621-1631, maintenance-cleanup.ts:170-181) drops relevant engineering jobs for very common titles.
- Suggested check: unit table `[target, candidate]` covering full stack/fullstack, front end/frontend, back end/backend in both directions.

### [P2] URL/config changes keep stale ETag/Last-Modified validators
- Location: server/services/source-repair.ts:1565-1579 (update omits lastEtag/lastModified), server/services/source-csv-import.ts:799-812 (same)
- Confidence: medium
- Details: both services can change `sourceType`, `sourceIdentifier` and `baseUrl` while leaving `job_sources.last_etag` / `last_modified` from the old endpoint. The worker copies those columns into `SourceConfig` (worker/handlers/index.ts:507-508) and `fetchPublicWithConditional` sends `If-None-Match` / `If-Modified-Since` (server/connectors/utils.ts:135-142) to the new URL.
- Impact: a new endpoint can legitimately answer 304 for a stale `If-Modified-Since` (or a colliding ETag); the run is recorded as `skipped_not_modified`, health becomes healthy, and the source silently fetches zero jobs forever. This also defeats the repair that was supposed to make the source work again.
- Suggested check: set `lastModified` in the future, re-point a source via CSV import or repair, and assert the next connector request either omits the conditional headers or is not short-circuited by a mocked 304.

### [P2] ATS re-detection is persisted without checking the board is live
- Location: server/services/source-repair.ts:1437-1461 (ATS plan from `detectAts`), server/services/source-repair.ts:1509-1592 (persist); detection scans every URL in the HTML at 776-816
- Confidence: medium
- Details: any ATS-looking URL found anywhere in the page (footer badge, third-party widget, script string) immediately wins, before embedded JSON or structured analysis. The plan is persisted without probing the board. Other code in this repo does probe before trusting such a URL (`probeAtsBoardLive` in server/services/sources.ts:1540-1575).
- Impact: a source can be re-pointed to an unrelated (or dead) ATS board. Because ingestion falls back to `source.companyId` (server/services/jobs.ts:1555-1558), another company's jobs are attributed to this company, and the original board's records become missing/closed on the next complete scan.
- Suggested check: a careers page that merely links to `https://jobs.lever.co/other-company`; assert repair does not reclassify (or probes and rejects) the source.

### [P2] Re-import overwrites existing config metadata with explicit nulls
- Location: server/services/source-csv-import.ts:544-597 (`buildCsvConfig` emits every key, null when absent), server/services/source-csv-import.ts:785-812 (`{ ...existingConfig, ...config }`)
- Confidence: medium
- Details: the spread of `existingConfig` signals preservation intent, but `config` contains explicit `null`s for every optional column, so they always win. Verified: importing a rich row (scrape recipe, `rss_feed_url`, `scrape_item_count`) and then a minimal `company_name,careers_page` CSV for the same company wipes `scrapeConfig`, `rssFeedUrl` and `scrapeItemCount` in `configJson`. `lastRepairAt`/`repairCount` are preserved, so the source can simultaneously lose its working recipe and keep a six-hour repair cooldown.
- Impact: data loss of previously verified fetch configuration on a routine dataset re-import; a working scrape/RSS source is silently downgraded.
- Suggested check: the two-import sequence above; assert whether clearing is intended (if it is, the existing-config merge should be removed deliberately, not by accident).

### [P2] CSV update resets health but keeps failure counters and stale errors
- Location: server/services/source-csv-import.ts:799-812
- Confidence: high
- Details: the update sets `healthState: shouldEnable ? "untested" : "paused"` and `enabled`, but leaves `consecutiveFailures`, `lastErrorCode`, `lastErrorDetail`, `lastAttemptAt`, `lastSuccessAt`. Verified: a row with 5 failures and `NETWORK_TIMEOUT` becomes `{healthState:"untested", consecutiveFailures:5, lastErrorCode:"NETWORK_TIMEOUT", enabled:true}` after re-import. `autoDisableAfterFailures` defaults to 5 (server/services/settings.ts:51), so the very next failure hits the threshold and auto-disables the freshly re-imported source (worker/handlers/index.ts:927-957).
- Impact: re-import does not actually give the source a fresh start; it is disabled again on the next failure and the UI shows an error on an "untested" source.
- Suggested check: seed 5 failures, re-import enabled, run one failing fetch, assert `enabled` stays true (or that the importer clears the counters).

### [P2] ReDoS from robots.txt patterns
- Location: server/services/source-repair.ts:221-228 (`robotsPatternToRegex`), used at 277-290 on robots.txt fetched at 313-323 (up to 512 KB)
- Confidence: high
- Details: every `*` becomes an unbounded `.*` and the pattern length is not capped. An anchored pattern such as `Disallow: /*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*$` compiles to `^/.*a.*a...$`; matching a long path of `a`s followed by a mismatch backtracks combinatorially. Measured with the same regex construction: 8 groups 0.4 ms, 12 groups 80 ms, 16 groups 18.6 s on a 33-character string.
- Impact: a malicious or careless careers site can hang the worker/API request for minutes by serving a crafted robots.txt and a long path (robots.txt is fully attacker-controlled and fetched through `safeFetchPublicUrl`).
- Suggested check: unit test `parseRobotsTxt` + `isRobotsPathAllowed` with 16+ `*a` groups and a long path under a time bound.

### [P2] Repair can throw a UNIQUE constraint error when reclassifying
- Location: server/services/source-repair.ts:1512-1515 (rss_feed/scrape_recipe keep the old identifier), update at 1565-1579
- Confidence: high
- Details: for `scrape_recipe`/`rss_feed` plans the row keeps `sourceIdentifier` while `sourceType` changes. If another row already exists with the new type and the same identifier, the partial unique index `job_sources_type_identifier_uidx` (server/db/schema/jobs.ts:268-271) rejects the update. Reproduced with a greenhouse/acme row repaired to rss_feed/acme while an rss_feed/acme row exists: `UNIQUE constraint failed: job_sources.source_type, job_sources.source_identifier`. The ATS branch checks for this conflict and returns unchanged; this branch does not.
- Impact: repair crashes (API 500, worker logs and moves on) instead of returning an unchanged result; the source is not repaired and the error is not user-actionable.
- Suggested check: two rows as above, repair page with an RSS alternate link; expect `repaired:false` or a bounded identifier, never a throw.

### [P3] Restricted-domain and robots checks cover only the first URL, not redirects
- Location: server/services/source-repair.ts:340-391 (checks at 347-360, fetch at 363)
- Confidence: medium
- Details: `fetchDocument` checks `isRestrictedAutomatedSourceUrl` and robots for the initial URL only. `safeFetchPublicUrl` follows up to five redirects and revalidates SSRF, but has no knowledge of LinkedIn/Naukri restrictions or robots (server/security/ssrf.ts:427-469).
- Impact: a configured or followed URL that redirects to linkedin.com/naukri.com (or a robots-disallowed path) is fetched anyway, violating the "never auto-fetch" policy and the robots check.
- Suggested check: mock an allowed URL returning 302 to `https://www.linkedin.com/jobs/...`; assert no request is made to the target.

### [P3] Unterminated quote silently swallows the rest of the CSV
- Location: server/services/source-csv-import.ts:44-100
- Confidence: high
- Details: a single stray `"` in an unquoted field sets `inQuotes` until another quote or EOF. Verified: a 4-row file with one stray quote imported as `totalRows: 2`, one invalid row, and the remaining rows silently disappeared into another cell. There is no error for `inQuotes` still true at EOF.
- Impact: silent row loss on real-world malformed CSVs; the summary looks plausible so the user does not notice.
- Suggested check: file with one unmatched quote; expect an explicit parse error (or at least all rows reported as invalid, not fewer total rows).

### [P3] CSV line-ending handling: CRLF kept inside quotes, lone CR never splits rows
- Location: server/services/source-csv-import.ts:51-82
- Confidence: high
- Details: inside quotes `\r` is appended verbatim, so CRLF files store `"\r\n"` in multi-line cells. The checked-in `product_companies_sde_india.csv` is CRLF, so this affects real data. Outside quotes `\r` is dropped and never terminates a record, so a classic-Mac CR-only file is parsed as one row; the header check then fails with the misleading "CSV must include company_name..." message. Both verified.
- Impact: metadata values carry stray `\r`; CR-only CSVs are rejected/misparsed with a wrong error.
- Suggested check: CRLF file with a quoted multi-line cell (expect `\n`), and a CR-only file (expect correct rows or a clear error).

### [P3] `tokenizeKeywords` keeps sentence punctuation, losing matches
- Location: server/ai/relevance.ts:20-26
- Confidence: high
- Details: the character class keeps `.` `+` `#` `/` `-`, which preserves `c++`, `node.js`, `full-stack`, but also keeps sentence-ending punctuation: `"Strong TypeScript."` yields `typescript.`, which never equals the skill key `typescript`. Verified: `scoreSkill(TypeScript, ctx)` is 0 for a job description containing "Strong TypeScript."
- Impact: deterministic relevance scores silently miss keyword matches for any sentence-final word; the content budget can then trim the most relevant bullet or skill.
- Suggested check: tokenize a description with trailing periods and assert skill/keyword scores are non-zero; strip trailing punctuation while preserving internal `+#./-`.

### [P3] Repair counts JSON-LD postings with a more permissive walker than the consuming connector
- Location: server/services/source-repair.ts:539-549 (`countJobPostings`), used at 1316-1348
- Confidence: high
- Details: `countJobPostings` recurses into every object value, while the generic connector's `collectSchemaJobPostings` (server/connectors/generic-careers/index.ts:95-123) only recurses arrays and `@graph`. For `<script type="application/ld+json">{"@type":"WebPage","mainEntity":{"@type":"JobPosting"}}</script>` repair reports `repaired:true, method:json_ld, itemCount:1`, but `extractStructuredJobsFromDocument` on the same page throws "Page JSON-LD does not contain any Schema.org JobPosting entries." Both sides verified.
- Impact: false repair success; the source stays broken while health/errors are reset and the six-hour cooldown blocks another repair attempt.
- Suggested check: the nested `mainEntity` fixture above; assert repair and the generic connector agree on the number of postings.

## Extensions of existing bugs (not new)

None - reviews/BUG_LIST.md currently has no entries.

## Not bugs / ruled out

- Raw JSON endpoint persisted as `json_ld` -> generic-careers handles raw JSON bodies (`looksLikeJsonLd` at server/connectors/generic-careers/index.ts:144-151), so that plan is fetchable.
- `html_selector` recipe with `container: "a"` -> `selectWithin` checks `scope.is(selector)`, so the anchor's own text/href are read correctly.
- Robots longest-match/tie-goes-to-Allow -> correct per RFC 9309 for the rules that are collected.
- CSV doubled quotes, UTF-8 BOM stripping, CRLF outside quotes, blank-row filtering -> correct (covered by tests and manual traces).
- CSV baseUrl / rss_feed_url being unvalidated -> every connector revalidates through `validateStaticOrConfiguredUrl` / `safeFetchPublicUrl`, so a poisoned CSV URL does not create SSRF; only the stored metadata can be bad.
- `walkLists` recursion -> depth-capped and list entries capped, no unbounded traversal.
- Import transaction -> better-sqlite3 runs the whole import atomically; on a throw the counters are never returned, so there is no partial summary.
- `resolveJsonPath` round-trip for `$["key"]` paths -> works for keys with dots/hyphens; only keys containing quotes/backslashes are not unescaped (too niche to report).
- `selectAchievementSection` re-homing bullets into one entry -> currently safe because every producer creates a single `entry-achievements-1`; the stableEntryId invariant would break if a multi-entry achievements section ever appears (latent, not reported as a current bug).

## Summary

- P0: 0, P1: 1, P2: 7, P3: 5 (13 findings)
- Confidence that this area has no further undiscovered bugs: medium-high for the CSV importer and repair state machine (several reproduced defects but large heuristic surface), high for the budget/relevance math after the education-drop finding.
