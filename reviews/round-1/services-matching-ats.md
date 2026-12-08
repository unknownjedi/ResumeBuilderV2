# Round 1 - services: matching & ATS

Agent: services-matching-ats
Files reviewed: server/services/matching.ts, server/services/ats/{evaluator,refine,parse-integrity,lexical-bm25,semantic-seniority,engineering-rubric,types,index}.ts, server/services/seniority.ts, server/services/language.ts, server/services/job-language.ts
Coverage: Read all assigned files in full (matching.ts 2829 lines, refine.ts 2163 lines, evaluator.ts 898, parse-integrity.ts 477, lexical-bm25.ts 381, engineering-rubric.ts 549, semantic-seniority.ts 359, seniority.ts 612, language.ts 137, job-language.ts 44, types/index). Also read collaborating code needed to verify call sites: server/ai/resume-content-budget.ts, server/ai/relevance.ts, server/ai/schemas/resume-generation.ts, server/ai/workflows/analyze-job.ts (helpers), server/services/role-matching.ts, server/services/search-profiles.ts (hard-filter/weights serialization), server/documents/resume-renderer.ts, server/db/schema/jobs.ts, server/db/schema/applications.ts, plus relevant unit tests (v2-ats-stages, v2-ats-refinement-packet, v2-personas-seniority, slice4-matching, career-ops-foundation, matching-and-resume eval). Working-tree diffs for matching.ts, refine.ts and lexical-bm25.ts were read. Nothing skipped.

## New bugs

### [P1] Right-aligned entry dates/locations are misread as multi-column prose, failing parse integrity on clean single-column resumes
- Location: server/services/ats/parse-integrity.ts:21-22 (DATE_OR_LOCATION_SHORT_RE), :83-89 (isLikelyRightAlignedMeta), :139-145 (rightIsProse gate), :149
- Confidence: high
- Details: `isLikelyRightAlignedMeta` only accepts a short fixed set of meta strings. The app's own renderer emits `entry.dateRange · entry.location` right-aligned on the same baseline as the entry heading (server/documents/resume-renderer.ts:297-324; `.entry-header { justify-content: space-between }` around :442-444). Formats like `"Jan 2020 – Present"`, `"2020-01 – 2022-03"` or `"2022 - Present · Seattle, WA"` do not match the regex: alternative 4 (`[\d/.\-\s–—]+(?:present|current|\d{4})`) cannot consume month names, the `·` separator, a trailing location, or a trailing `MM`; alternative 1 (`(?:jan|...)[a-z]*\.?\s+\d{4}`) only matches when the month-year is the entire string. For those, `rightIsProse` becomes true because the text is >= 16 chars, so each entry band whose right meta is more than 45pt from the left heading increments `multiColumnProseBands`; at 3 bands `detectPageColumnBleed` returns true.
- Impact: A normal single-column resume with 3+ experience entries is flagged as column bleed: stage 1 loses 28 points, `parseGatePassed` becomes false (evaluator.ts:685-688), evaluation status becomes `mismatch`, and the recommendation is to fix layout/skip. The existing test (v2-ats-stages.test.ts) only renders one entry with the date-only `"2022 - Present"` meta, so it does not exercise this.
- Suggested check: Render a 3-experience single-column resume with `dateRange: "Jan 2020 – Present"` and a location on each entry, run `auditPdfParseIntegrity`, expect `columnBleedDetected === false`; currently it flips to true.

### [P1] Page-budget fitting during refinement silently deletes user-locked bullets and entries
- Location: server/services/ats/refine.ts:1680-1688 (new call), persisted at refine.ts:1763 and refine.ts:1415-1419 (claim deletion); root cause server/ai/resume-content-budget.ts:135-186 (trimBullets / selectExperienceEntries / selectProjectEntries)
- Confidence: high (mechanics), medium (how often the budget is exceeded)
- Details: `mergeAiUpdateIntoDoc` deliberately preserves bullets whose `userEditedState` is `user_edited`/`user_verified` (refine.ts:1248-1263), but immediately afterwards the loop passes `candidateDoc` through `fitResumeToPageBudget`. That function slices entries to `maxExperiences`/`maxProjects` and truncates bullets ranked only by text relevance; grepping resume-content-budget.ts for `userEditedState|user_edited|user_verified|locked` returns nothing. The base budget is applied unconditionally before the page-limit check, so even a draft that fits on 2 pages is trimmed to e.g. 4 experiences / 4+3 bullets / 20 skill items. When the pass is accepted, `persistDraftDocumentAndClaims` writes the trimmed doc and `syncClaimsIntoDbTx` deletes every `resume_claims` row no longer present.
- Impact: user-authored or user-verified resume content is silently removed from both the draft document and `resume_claims` whenever a refinement pass improves the score; the edits are unrecoverable from the draft.
- Suggested check: Draft with 5 experience entries (one bullet `user_verified`) where a deterministic pass improves the ATS score; after `refineResumeToAtsThreshold`, assert the `user_verified` claim still exists in `resume_claims` and in the persisted document.

### [P2] US state abbreviations are parsed as country codes, so country/region location preferences never match
- Location: server/services/matching.ts:459-462 (last segment treated as country), root cause matching.ts:390-397 (`normalizeCountryCode` two-letter fallback; COUNTRY_ALIASES at :224, :227, :233)
- Confidence: high
- Details: `parseLocationParts` runs `normalizeCountryCode` on the last comma segment before any US-state handling. `"ca"` maps to Canada (`COUNTRY_ALIASES.ca = "CA"`), `"in"` to India, `"de"` to Germany, and every other two-letter state (`tx`, `ny`, `wa`, ...) is uppercased by the `/^[a-z]{2}$/` fallback into a pseudo country code. The segment is then popped, so `region` is never set and the later `US_STATE_ABBR_TO_NAME` check cannot run. Examples: `"San Francisco, CA"` -> country CA; `"Austin, TX"` -> country "TX"; `"Indianapolis, IN"` -> country IN (India). Only `"City, ST, United States"` parses correctly.
- Impact: a preference like `"United States"` or `"California"` never matches jobs listed as `"City, ST"` (very common). With `locationHard` those jobs are excluded; otherwise the location ranking factor is 0. Excluded-location rules for those states also never hit. Conversely `"Indianapolis, IN"` matches an India preference.
- Suggested check: search profile with `locations: ["United States"]` and `locationsHard: true`, job `locationText: "Austin, TX"`; `computeJobMatch` currently reports `location_mismatch`.

### [P2] Years-of-experience requirement is "supported" by unrelated tenure when the skill matched outside an experience
- Location: server/services/matching.ts:1244-1247 (also 1253-1261)
- Confidence: medium
- Details: `relevantExps` falls back to **all** verified experiences whenever `factWithSkill.matchingExpIds` is empty. `findFactMentioningSkill` returns an empty `matchingExpIds` for every non-experience fact (project, achievement, certification), and when only `matchedSkill` (a verified skill) is found there is no `factWithSkill` at all. For a requirement such as "5+ years of experience with Rust", a candidate who lists Rust as a verified skill but never used it in a role is scored `supported` if their total career tenure is >= 5 years. The computed-but-unused `skillLinkedToWork` set (matching.ts:881, :1010-1016) suggests the intended restriction was never wired up.
- Impact: documented fit (and therefore the priority score / hard-filter inputs) overstates support for skill-specific experience requirements.
- Suggested check: profile with 10 years of experience and Rust only as a standalone verified skill (or only in a project), JD requirement "5+ years of experience with Rust"; `matchRequirementAgainstProfile` returns `supported` today, should be at most `partially_supported`.

### [P2] Empty must-have/preferred groups score 100 and are fed into the fixed-weight composite
- Location: server/services/ats/lexical-bm25.ts:222-223 and :356-359; consumed at server/services/ats/evaluator.ts:665-681
- Confidence: medium
- Details: `computeGroupScore([])` returns 100, and `scoreLexicalBm25` substitutes 100 whenever a group has no requirements. A posting whose requirements are all preferred (or whose must-haves were all removed by `loadRequirementsForEvaluation` because the candidate answered "candidate confirms does not have", evaluator.ts:206-211) therefore contributes the full 35% required-skills weight (AtsWeightsSchema defaults) to the composite even with zero keyword matches. The zero-requirements early return (lexical-bm25.ts:301-313) returns 0 for the same fields, and `scoreLexicalBm25`'s own `score` uses `preferredScore` in the all-preferred case, so the three behaviors disagree.
- Impact: inflated composite ATS scores; a draft with no matching required evidence can cross the 78 threshold and be reported as ready.
- Suggested check: requirements = one preferred requirement absent from the resume; assert `requiredScore` is not 100 (or that the composite does not gain the full required weight).

### [P3] Parse-gate failure is overwritten by skill-gap diagnosis
- Location: server/services/ats/evaluator.ts:472-517 (esp. :486), recommendation at :540-542
- Confidence: medium
- Details: `if (!parseGatePassed || !hasHardSeniorityMismatch)` enters the gap branch when only the parse gate failed; with `hasRequiredGap` it overwrites `primaryReason` from `structural_constraint` to `hard_skill_gap`/`domain_experience_gap` and `recommendationAction` from `mismatch_skip` to `add_real_project_to_master`, while the final recommendation string still tells the user to fix layout/contact.
- Impact: the UI shows the wrong primary reason/action when the real blocker is parse integrity.
- Suggested check: a doc with column bleed plus one missing required skill; inspect `diagnosis.primaryReason`.

### [P3] Company-age guard in years extraction can never fire
- Location: server/services/seniority.ts:118-119
- Confidence: high on the dead code, medium on impact
- Details: `fullSnippet` is `match[0]` of the range regex, which ends at "years"/"yrs" (plus optional "of experience"); it can never contain "in business", "founded" or "history", so the intended skip is dead. "We've been in business for 5 to 10 years" yields min 5 / max 10 and, for a generic title, infers `senior_sde` in step 12.
- Impact: false seniority classification can hard-exclude a job under the default `seniorityHardFilter`.
- Suggested check: `classifyJobSeniority("Software Engineer", "Our company has grown over the last 5 to 10 years in business.")`.

### [P3] Hyphenated city names are split as location separators
- Location: server/services/matching.ts:437
- Confidence: high
- Details: `.replace(/\s*[-–|]+\s*/g, ", ")` does not require surrounding whitespace, so "Winston-Salem, NC" becomes "Winston, Salem, NC" (city Winston, region Salem); same for Wilkes-Barre and other hyphenated cities.
- Impact: wrong city/region for those jobs and preferences -> location mismatch or wrong ranking.
- Suggested check: a job at "Winston-Salem, NC" against a "North Carolina" preference.

### [P3] New Hampshire is stored as "newhampshire"
- Location: server/services/matching.ts:277
- Confidence: high
- Details: `nh: "newhampshire"` lacks the space, so the reverse map key is "newhampshire" and "New Hampshire" is never normalized to "nh". In `parseLocationParts` a single-segment "New Hampshire" is treated as a city and never gets country US.
- Impact: New Hampshire locations never match region/country preferences.
- Suggested check: a job at "Concord, New Hampshire" against a "United States" preference.

### [P3] "Remote - Worldwide" is not unrestricted when the job has a country code
- Location: server/services/matching.ts:446-452 (return) and :451
- Confidence: medium
- Details: in the empty-segments branch `countryCode` is deliberately null when "worldwide" is mentioned, but `isUnrestrictedRemote` checks `!explicitCountry`, so a worldwide remote job stored with e.g. `countryCode: "US"` is marked restricted. Under `failClosedOnUnknown` it then gets `remote_country_unknown`/`location_unknown`, and the location hierarchy treats it as restricted.
- Impact: worldwide-remote jobs are excluded for fail-closed profiles.
- Suggested check: `failClosedOnUnknown: true`, job `locationText: "Remote - Worldwide"`, `countryCode: "US"`, profile in India.

### [P3] AI refinement can re-introduce facts excluded by the draft's persona
- Location: server/services/ats/refine.ts:1642-1647 and :2018-2024 (merge calls), merge at :1194-1316; contrast the deterministic pass checks at :524-528, :742, :780, :912, :996, :1044, :1112
- Confidence: medium
- Details: persona exclusions are loaded and honored by `applyGroundedEvidencePass`, but `mergeAiUpdateIntoDoc` has no exclusions parameter: the prompt lists the full verified catalog and `addedSkills` are inserted (marked verified) whenever the fact exists in the catalog.
- Impact: an AI pass can add skills the user deliberately excluded for this persona.
- Suggested check: persona with skill X excluded, mock AI output `addedSkills: [{factId: X}]`, inspect the proposal.

### [P3] AI bullet merge leaves user-locked bullets with stale sortOrder
- Location: server/services/ats/refine.ts:1248-1263 (esp. :1257)
- Confidence: high
- Details: generated replacements get `sortOrder: lockedBullets.length + idx` while locked bullets keep their old sortOrder. The renderer sorts bullets by `sortOrder` (server/documents/resume-renderer.ts:295-303), so a locked bullet whose old sortOrder is greater than `lockedBullets.length` renders after the generated bullets even though the array puts it first.
- Impact: user-locked content is silently reordered in the rendered resume.
- Suggested check: entry with a locked bullet at sortOrder 4 plus an AI-rewritten bullet; compare rendered order.

## Extensions of existing bugs (not new)
- None (BUG_LIST has no entries yet).

## Not bugs / ruled out
- BM25 division by zero / NaN propagation: `bm25TermSaturation` returns 0 for tf <= 0 and clamps docLen to >= 40 against a constant 320; `computeGroupScore` guards `bm25MaxSum > 0`; `cosineFromVectors`/`denseCosineSimilarity` return 0 for empty vectors and denom <= 0. No reachable NaN found.
- Refinement loop termination: `maxPasses` is clamped to [1,5], the loop is a bounded for, and `triedKeys` prevents re-consuming the same evidence; a rejected pass continues but always consumes keys or an AI attempt, so it terminates.
- `detectLanguage` German orthography bonus (language.ts:116) is unreachable for strings under 25 tokens because of the early return at :103 - but the documented contract at :89-93 says short strings intentionally return "unknown"; comment/behavior mismatch, no runtime harm.
- `parseRankingWeights` zero-fills keys absent from JSON (matching.ts:853-868): search-profiles always serializes the full weight object (its own parse fills defaults before writing), so partial JSON is not produced by the service.
- `scoreLexicalBm25` returning 0 when `requirements` is empty: deliberate early return ("nothing to match"), no crash.
- `documentedFitScore` null when the denominator is 0 and `priorityScore` null when the active weight sum is 0: both guarded.
- Parse-integrity page-2 density ratio divides by `pageNonWsCounts[0]` only after checking it is > 0.
- Merge-chain walks in matching.ts:357-369 and evaluator.ts:126-137 are cycle-safe via a visited set and a 10-hop cap.
- `language.ts` stopword heuristic on short/mixed text: script detection runs first and the 25-token gate is intentional; no incorrect hiding of Latin-script jobs found beyond the inherent heuristic.
- `job-language.ts` backfill: only touches NULL/empty languages, leaves "unknown" as NULL, and the update re-checks the predicate inside the transaction - consistent with its doc comment.

## Summary
- Counts by severity: P0: 0, P1: 2, P2: 3, P3: 7 - total 12
- Confidence: high in the two P1 entries and the P2 location-parsing entry (all traced end-to-end through the code); medium on the vacuous-score P2 and on the persona/seniority-impact P3s. Every assigned file was read in full. Remaining risk is concentrated in the heuristic thresholds (seniority, language, location), where behavior is defensible but imprecise rather than provably wrong.
