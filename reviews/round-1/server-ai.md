# Round 1 - server AI (providers / workflows / schemas)

Agent: server-ai
Files reviewed:
- `server/ai/providers/cli-provider.ts`, `openai-compatible.ts`, `json-extract.ts`, `index.ts`
- `server/ai/workflows/analyze-job.ts`, `generate-materials.ts`, `parse-resume.ts`
- `server/ai/schemas/job-analysis.ts`, `resume-generation.ts`, `resume-import.ts`
- `server/ai/types.ts`
- Read for context only: `server/ai/relevance.ts`, `server/ai/resume-content-budget.ts`, `shared/resume-templates.ts`, `server/security/ssrf.ts`, `server/db/schema/career.ts`, `server/services/profile.ts` (normalizeSkillKey), `server/services/applications.ts` (cover-letter caller), `app/api/jobs/[id]/analyze/route.ts`

Coverage: every assigned file read in full. `generate-materials.ts` and `resume-generation.ts` are modified in the working tree and were reviewed in their current state (diff inspected). Behavior of the JSON extractor, the envelope shortcut and the CLI kill logic was verified with throwaway probes outside the repo (no source modified). No tests or builds were run.

## New bugs

### [P1] Permissive tailoring schema turns any object (including a CLI envelope) into a "successful" empty AI result
- Location: `server/ai/providers/json-extract.ts:305-313` (direct schema check before envelope unwrap); `server/ai/workflows/generate-materials.ts:1181-1205` (`AiResumeTailoringOutputSchema`), `1520-1555` (merge + `usedAi = true`)
- Confidence: high
- Details: `parseAndValidateStructuredOutput` first tries `schema.safeParse(exactParsed)` and returns immediately on success. `AiResumeTailoringOutputSchema` has every field optional or defaulted (`summary` optional, `experiences`/`projects` `.default([])`), and `z.object` strips unknown keys. So a Claude/Gemini style envelope - e.g. `{"type":"result","result":"<the real JSON>","usage":{...}}` - validates as `{experiences:[],projects:[]}`; the real payload is never unwrapped and usage is silently dropped. Verified against the real `parseAndValidateStructuredOutput` with an equivalent schema: output was `{"experiences":[],"projects":[]}`, usage `undefined`. Independently, any object-shaped model answer such as `{"error":"rate limited"}` or `{}` also validates as an empty result. In `generateTailoredResume` the merge then does nothing, the unchanged deterministic document passes validation, and lines 1551-1555 set `modelProvider`/`modelName` and `usedAi = true`.
- Impact: AI resume tailoring silently does nothing for the `claude` and `gemini` CLI providers (whose JSON output is an envelope) and for any provider that returns an error/refusal object; the UI and stored metadata claim the resume was AI-tailored. No error, no fallback reason.
- Suggested check: unit test `parseAndValidateStructuredOutput(claudeEnvelope, AiResumeTailoringOutputSchema)` and assert the inner payload is returned; and a `generateTailoredResume` test with a stub `generateStructured` returning `{}` asserting `usedAi === false` (or a fallback reason).

### [P2] CLI timeout never escalates to SIGKILL, so an unresponsive CLI hangs the AI call forever
- Location: `server/ai/providers/cli-provider.ts:551-560` (`terminateChild`), `562-565` (timeout), `567-576` (abort/cleanup), `615-626` (close)
- Confidence: high
- Details: `child.killed` is true as soon as `child.kill("SIGTERM")` succeeds - it does not mean the process exited. The grace timer therefore always sees `!child.killed === false` and never sends SIGKILL. Reproduced with a Node child that traps SIGTERM: after SIGTERM `killed === true`, the grace timer skipped SIGKILL, and the child stayed alive until manually killed. Because `runSubprocess` resolves only on `close`, a CLI that ignores SIGTERM (or takes longer than 2s to shut down) never settles the promise; `timeoutMs` provides no bound at all and `cleanup()` (and the `finally` temp-dir removal in `generateStructured`) never runs.
- Impact: a stuck provider process hangs the worker task / HTTP request indefinitely despite the configured timeout; orphaned process and leaked temp dir. The same flaw applies to abort-signal cancellation.
- Suggested check: inject a `spawnImpl` (or a custom CLI) that ignores SIGTERM, use `timeoutMs: 100`, and assert `generateStructured` rejects with `TIMEOUT` within ~timeout + grace; it currently never rejects.

### [P2] Cover-letter factuality check rejects numeric tokens that come from the job title/company, so generation can always fail with 422
- Location: `server/ai/workflows/generate-materials.ts:1668` (paragraph 1 includes `${job.title}`/`${job.companyName}`), `1734` (closing paragraph repeats them), `1746-1774` (`validateCoverLetterFactuality`), `1941-1948` (throws on deterministic content); numeric logic in `server/ai/schemas/resume-generation.ts:599-611`, `613-667`, `715-725`
- Confidence: high
- Details: `validateClaimAgainstCatalog` is called with `userEditedState: "generated"` and requires every numeric token in the text to appear in the cited facts' corpus. Cover-letter paragraphs include the job title and company name, which are not candidate facts. `extractNumericClaims` matches any 2+ digit run, so e.g. company `37signals` yields token `37signals`, title `Engineer 10` yields `10`, `2026 Graduate Engineer` yields `2026` (verified the regex extracts `10` and `37signals` from a sample sentence). If that token is absent from the profile corpus, a violation is recorded and `generateCoverLetterDraft` throws `FACTUALITY_VALIDATION_FAILED` (422) even in deterministic mode; AI drafts that mention the company/title fail identically. `applications.generateAndSaveCoverLetter` surfaces this as an application service error.
- Impact: cover-letter generation is completely broken for jobs whose title or company contains a multi-digit number (e.g. "37signals", "2026 Graduate Engineer", "Engineer 10"), in every mode, instead of returning a letter.
- Suggested check: unit test with a verified profile and a job titled `Engineer 10` at `37signals`, mode `deterministic`, expect a letter but observe `FACTUALITY_VALIDATION_FAILED`.

### [P2] JSON extraction only tries the first bracket-delimited candidate in noisy model output
- Location: `server/ai/providers/json-extract.ts:23-72` (`findBalancedJsonSubstring`), `74-86` (`tryParseJson`), `305-331` (call sites)
- Confidence: high
- Details: `findBalancedJsonSubstring` picks the first `{` or `[` in the text and returns only that substring. If it is invalid JSON or fails schema validation, no later candidate is attempted. Verified with the real function:
  - `debug: {"level":"info"} final: {"ok":true,"echo":"ready"}` -> "AI output failed schema validation" (the log object was validated, the real payload ignored)
  - `note { not json } then {"ok":true,"echo":"ready"}` -> "AI provider output did not contain valid JSON"
  - two JSON objects on separate lines (log line then payload) -> schema error on the first line

  Raw CLI output is exactly this kind of text (preamble/log lines before the final JSON), so a valid payload after any earlier brace is discarded.
- Impact: spurious `INVALID_OUTPUT` for otherwise parseable CLI output; in `auto_or_ai` this silently degrades to deterministic output, in `ai_required` it fails the user's request.
- Suggested check: the three inputs above against `parseAndValidateStructuredOutput` with a small schema; all should parse the final payload.

### [P2] Untrusted job/resume content is sent to agentic CLIs that are not tool- or sandbox-restricted (unlike claude/codex)
- Location: `server/ai/providers/cli-provider.ts:200-239` (presets: claude `--tools ""` at 202, codex `--sandbox read-only` at 209, but opencode 216-222, gemini 223-229, agy 230-236 and custom 237-239 pass no restriction), `243-262` (prompt embeds untrusted payload), `56-92` (child keeps HOME/XDG, so the CLI loads the user's global config)
- Confidence: medium
- Details: The prompt deliberately contains untrusted text from job postings and documents, and the only defense is the model-level "SECURITY BOUNDARY" paragraph. Claude is run with tools disabled and Codex in a read-only sandbox, which shows the authors treat tool execution as a risk, but the other presets (notably `opencode run --format json`) run the agent with whatever permissions the user's global config grants; in a non-interactive run there is no human to deny an approval prompt. The child environment keeps `HOME`, so the agent can read the home directory even though API keys are stripped.
- Impact: prompt injection in a scraped job description or imported resume can drive file writes or shell commands with the user's privileges when the selected CLI auto-approves tools. Severity would be P1 if the CLI's headless defaults allow tool use; that depends on the CLI configuration.
- Suggested check: configure the `opencode` provider, submit a job description containing an injected instruction to create a file outside the temp cwd, and observe whether a tool runs; compare with the `claude` preset.

### [P3] Resume-import skill keys use a different normalization than the profile service, creating duplicate skills
- Location: `server/ai/workflows/parse-resume.ts:127-129` (local `normalizeSkillKey`), used at `328-338`; canonical version at `server/services/profile.ts:496-503`; unique index at `server/db/schema/career.ts:190`
- Confidence: high
- Details: The local copy is only `trim().toLowerCase().replace(/\s+/g," ")`, while the profile service also applies NFKC normalization and converts underscores to spaces. Import therefore looks up `machine_learning` or full-width `Ｒｅａｃｔ` under a different key than the rest of the app, misses the existing row, and inserts a second skill. The unique index does not catch it because the stored keys differ.
- Impact: duplicate skill facts (separate evidence links, separate review/verification, split ATS matching) after importing a resume whose text or model output uses underscores or non-NFKC characters.
- Suggested check: create a skill `machine learning` through the profile path, then import a resume whose AI output contains `machine_learning`; observe two rows.

### [P3] Unbounded AI output collections are persisted row-by-row inside one transaction
- Location: `server/ai/schemas/job-analysis.ts:53` (`requirements` array, no max); `server/ai/schemas/resume-import.ts:109-115` (all collections, no max); persistence at `server/ai/workflows/analyze-job.ts:966-1038` and `1232-1273`, `server/ai/workflows/parse-resume.ts:203-487`
- Confidence: medium
- Details: The deterministic job-analysis path caps extraction at 60 requirements (`analyze-job.ts:722`), but the AI path has no cap: every model-produced requirement is normalized and inserted/updated, and every imported experience/project/achievement/skill/education/certification/language inserts 1-2 rows, all inside a single synchronous SQLite transaction. The model input is untrusted (job description or resume text), so a prompt injection can request a very large array; the only bound is the provider output limit (4 MB stdout cap for CLIs, none for HTTP responses).
- Impact: a crafted posting/resume can hold the SQLite write lock and block the event loop for a long time (worker and web requests time out), and bloat the database with thousands of rows that all need review.
- Suggested check: feed a schema-valid AI response with thousands of requirements/experiences through the workflow with an injected `generateStructured` and measure transaction time; add a max to the arrays.

### [P3] Abort/timeout during HTTP response body read is reported as non-retryable INVALID_OUTPUT
- Location: `server/ai/providers/openai-compatible.ts:187-194` (body parse catch), with signals from `64-94`, `137-155`
- Confidence: high
- Details: `response.json()` rejects when the combined signal aborts mid-body (timeout or external cancel), but the catch wraps every body-read error as `INVALID_OUTPUT`. `didTimeout()` and `input.signal?.aborted` are only consulted around `fetch` itself (156-172), not around the body read.
- Impact: timeouts and user cancellations during streaming/large responses are misclassified as invalid model output (non-retryable), so callers do not retry on timeout and the user sees "AI endpoint did not return valid JSON" instead of a timeout/cancel.
- Suggested check: mock `fetchImpl` to return a `Response` whose body errors with an `AbortError` after the signal fires; assert `TIMEOUT`/`CANCELLED` rather than `INVALID_OUTPUT`.

### [P3] `ai_required` application answers silently fall back when the model returns no answers
- Location: `server/ai/workflows/generate-materials.ts:2440-2489` (answer loop and `usedAi`), `2511-2537` (deterministic fallback)
- Confidence: medium
- Details: `AiApplicationAnswersOutputSchema` allows `answers: []`, and unknown `promptKey`s are skipped with `continue`. In `ai_required` mode, an AI response with zero usable answers produces no violations and no error: `aiAnswersMap` stays empty, the function returns deterministic answers with `usedAi: false`. The resume and cover-letter `ai_required` paths throw in the equivalent situation.
- Impact: a user who explicitly requested AI answers receives deterministic text with no indication, violating the mode contract.
- Suggested check: `ai_required` with a stub `generateStructured` returning `{answers: []}`; expect an error, currently returns deterministic items.

### [P3] SSRF validation is bypassed by redirects in the OpenAI-compatible provider
- Location: `server/ai/providers/openai-compatible.ts:108` (validate base URL), `118` (endpoint), `142-155` (plain `fetch`, default redirect "follow"); existing safe pattern at `server/security/ssrf.ts:411-486`
- Confidence: medium
- Details: `validateEndpointBaseUrl` checks only the configured URL (DNS resolved at validation time). `fetchImpl` is called with no `redirect: "manual"`, so a 307/308 from the configured endpoint to an internal address is followed and the POST body (prompt containing resume/job data) is replayed. The repository already has `safeFetchPublicUrl`, which validates every redirect hop - the AI provider just doesn't use it.
- Impact: a public endpoint that redirects can reach loopback/private/link-local services (SSRF) and deliver the AI payload there. Requires the user to configure a malicious or compromised endpoint, hence low severity.
- Suggested check: `fetchImpl` that returns a 307 to `http://127.0.0.1:<port>` and assert the request is not followed.

### [P3] Windows: bare `spawn` with `shell:false` cannot run npm `.cmd` CLI shims that detection reports as available
- Location: `server/ai/providers/cli-provider.ts:525-531` (spawn), detection at `264-321` (PATHEXT-aware `resolveExecutablePath`)
- Confidence: medium
- Details: On Windows, `.bat`/`.cmd` files cannot be executed directly by `CreateProcess`; Node requires `shell: true`, `cmd.exe`, or the resolved executable. npm-installed CLIs (`claude`, `codex`, `opencode`, ...) are typically `.cmd` shims. `resolveExecutablePath` explicitly checks PATHEXT and reports them as available, but `spawn` is given the bare command with `shell:false`, so the call fails (ENOENT/EINVAL) while the UI says the provider is available. The child env also drops `PATHEXT`.
- Impact: CLI providers cannot be used on Windows despite being detected; only `.exe`-installed CLIs work.
- Suggested check: on Windows, install a `.cmd` shim and run `testCliProvider`; expect a spawn failure while `detectAvailableClis` reports `available: true`.

## Extensions of existing bugs (not new)

- None: `reviews/BUG_LIST.md` has no entries yet.

## Not bugs / ruled out

- Shell/argument injection in `cli-provider`: `spawn` is called with `shell: false` (`cli-provider.ts:525-531`) and args are passed as argv elements; `validateExecutableCommand` plus quote-aware tokenization means metacharacters in the prompt/model cannot reach a shell. Even though `SHELL_METACHAR_RE` is not exhaustive, no shell is involved.
- Secret leakage into the CLI env: `buildSafeChildEnv` (`cli-provider.ts:56-92`) only forwards PATH/HOME/locale/X/Windows essentials and drops API keys and other secrets; this is intentional (the "CLI-first without API keys" test asserts it).
- Structural prompt injection: `buildStructuredPrompt`/`openai-compatible` JSON-stringify the payload (`cli-provider.ts:243-262`, `openai-compatible.ts:127-135`), so injected text cannot break out of the data section; model-level obedience is the only remaining risk (see the CLI sandbox finding).
- `findBalancedJsonSubstring` string/escape tracking: handles escaped quotes and backslashes correctly; recursion in `unwrapEnvelope` is bounded (depth 4).
- Strict schemas: `JobAnalysisSchema`, `ResumeImportExtractionSchema` and `CoverLetterContentSchema` are strict or require fields, so the envelope-as-data problem above is specific to `AiResumeTailoringOutputSchema`.
- `resolveCanonicalJobRow` merge-chain loop (`analyze-job.ts:458-480`): bounded by a visited set and a hop limit.
- CLI executable detection of desktop app bundles (`cli-provider.ts:306-336`): correctly rejects `.app/Contents/` targets when no args template is used.
- Resume originals and extracted text paths (`parse-resume.ts:514-619`): filename is sanitized and every path goes through `assertPathWithin`, so no traversal.

## Summary

- Counts by severity: P0: 0, P1: 1, P2: 4, P3: 6 (total 11)
- Confidence that this area has no further undiscovered bugs: medium (~60%). All assigned files were read, but `analyze-job.ts` and `generate-materials.ts` are large with many deterministic branches that were reviewed by inspection rather than executed end-to-end.
