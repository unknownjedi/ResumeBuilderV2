# Review Round Log

Review-only cycle: no code fixes. Every finding goes to `BUG_LIST.md` (canonical) after verification.

Stop condition: a full round where the main agent AND all subagent reviewers report zero new bugs, followed by one independent confirmation round that also reports zero. Max 4 rounds unless the user asks to continue.

## Round 1 - broad coverage sweep (COMPLETE)
Launch date: 2026-12-08
Result: all 13 reviewers reported. 140 findings merged into BUG_LIST.md (P1 13, P2 54, P3 73). Each P1 and a sample of P2/P3 were independently verified by the main agent; agent-evidenced entries are marked as such in their entries.
Reviewers (13 subagents, all on opencode-go/subq-savant-1.4-free):
1. services-jobs-core - server/services/{jobs,discovery,sources,watchlist}.ts
2. services-sources-new - server/services/{source-repair,source-csv-import,role-matching}.ts, server/ai/{relevance,resume-content-budget}.ts
3. services-applications - server/services/{applications,interviews,offers,answer-bank,notifications,calendar,tasks,analytics}.ts
4. services-resumes-profile - server/services/{resumes,profile,personas,search-profiles,exclusions,skill-gap}.ts
5. services-matching-ats - server/services/{matching,seniority,language,job-language}.ts, server/services/ats/*
6. server-platform - server/{security,documents,queue,events,logging,db,files,mcp}/*, settings/backup/maintenance/diagnostics services
7. server-connectors - server/connectors/** (all tracked + new connectors)
8. server-ai - server/ai/{providers,workflows,schemas,types}
9. api-routes - app/api/**, proxy.ts, next.config.ts
10. app-pages-shell - app/(workspace)/**, app/layout.tsx, components/**, shared/**
11. features-career-resume - features/{career-profile,resume-builder,search-profiles,settings}
12. features-discovery-apps - features/{job-discovery,job-sources,applications,overview}
13. worker-scripts-tests - worker/**, scripts/**, tests/**

Main agent (this session) in parallel:
- host/origin guard coverage across all routes (mutating routes all reference the guard; health GET unguarded)
- review of the full uncommitted diff (~5.1k diff lines)
- typecheck: PASS (exit 0)
- full vitest run: PASS (26 files, 170 tests)
- eslint: PASS (no output, exit 0)

Findings are in `reviews/round-1/*.md`; merged into `BUG_LIST.md` after verification.

## Round 2 - two full-context reviewers (COMPLETE)
Result: full-app-a found 14 new root causes (4 P2, 10 P3) + 6 extensions; full-app-b found 4 new (3 P2, 1 P3) + 8 extensions, 0 disputes. After dedupe (command palette reported by both; persona-items dangling ref folded into BUG-143) the list grew 140 -> 156. Both agents' new P2s were verified by the main agent where cheap to check (scheduled backups, profile-delete cascade, command palette contract, evidenceLinkIds discard).

## Round 3 - confirmation round (COMPLETE)
Result: full-app-c found 5 new P3s; full-app-d found 6 new (1 P2, 5 P3); 0 disputes. List grew 156 -> 167. Neither agent came back clean, so round 4 runs.

## Round 4 - confirmation round 2 (COMPLETE)
Result: full-app-e found 2 new P3s + 2 extensions; full-app-f found 5 new P3s + 5 extensions (its subresource-SSRF P2 was folded into BUG-051 as an extension) and 0 disputes. List grew 167 -> 174.
Trend of new root causes per round: 140 -> 18 -> 11 -> 7, now only P3-level. Convergence is asymptotic; awaiting the user's decision on whether to keep iterating.

## Fix cycle - 2026-12-08 (COMPLETE)
Result: all 174 findings fixed in 3 waves by 11 implementation agents on disjoint file sets plus an integration pass for cross-cutting items (143, 144, 155, watchlist autoScan, SSE query cursor, claim verificationStatus, search-profile material confirmation).

Verification:
- `npm run typecheck` (app + worker): PASS
- `npm test`: 70 files / 473 tests PASS
- `npm run lint`: PASS (0 errors)
- Added regression tests under `tests/unit/fix-*.test.ts` for every area; updated legacy tests whose expectations intentionally changed (closure two-stage rule, live ATS board validation, skill verification filter, eval timeouts).

See `reviews/FIX_PLAN.md` for ownership/wave plan and `reviews/BUG_LIST.md` for per-bug status.

## Round 5 - fix verification (in progress)
Trigger: fix cycle completed in commit b2a6714 (all 174 entries marked fixed in BUG_LIST.md; FIX_PLAN.md completion record says typecheck/test/lint/build PASS).
Main agent gates on the fixed tree: typecheck PASS; full vitest 70 files / 473 tests PASS.
Main agent P1 audit: all 13 P1 fixes (BUG-001, 002, 015, 016, 040, 051, 069, 070, 081, 096, 105, 106, 128) read against the current code - each addresses the root cause (e2e temp data dir; connector-reported completeness; exact-only auto-merge; two-snapshot closure; envelope unwrap + no-change fallback; DNS pre-resolution; explicit-vs-unspecified materials; immutable snapshot; flushPendingSave aborting on failure; per-target restore rollback; date-range parse meta; locked-bullet preservation; heading-only section retention).
Subagents: fix-verify-a (ascending verdicts + regression hunt) and fix-verify-b (descending verdicts + outside-in regression hunt) independently re-check all 174 entries and the b2a6714 diff. Their VERIFIED/REOPENED verdicts will be merged here and into BUG_LIST.md.

Round 5 result (fix verification):
- fix-verify-a: 168 VERIFIED-FIXED, 6 REOPENED, 0 UNCERTAIN.
- fix-verify-b: 169 VERIFIED-FIXED, 5 REOPENED, 0 UNCERTAIN.
- Reconciled union: 6 reopened - BUG-037, BUG-041, BUG-084 (A only; main agent confirmed the SSE reload clobbers unsaved edits), BUG-097, BUG-125, BUG-150. Every reopen is a case where the primary location was fixed but a previously recorded extension/sibling site was not.
- No entry was found to be a false positive (0 disputes of the original findings).
- New regressions from the fix commit: BUG-175 [P1] (scripts/mcp-server.mjs uses path without importing it - reproduced by both verifiers and confirmed by the main agent), BUG-176 [P3] (collectBalancedJsonCandidates O(n^2)), BUG-177 [P3] (notification retention re-inserts read notifications as unread).
- Fix-suite evidence: 44 files / 303 tests pass, but they were written by the fixers; they do not cover BUG-175.
- Verdict: the fix cycle is NOT fully clean. 168/174 genuinely fixed; 6 need a follow-up fix; 3 regressions introduced. Review-only rule respected: no source was modified.

## Round 6 - reopened + regression fixes (COMPLETE)
Trigger: round-5 verification reopened 6 entries and found 3 regressions (BUG-037, 041, 084, 097, 125, 150, 175, 176, 177).

Fixes:
- BUG-037 `isResumeListRefreshEvent` (resume resource / `resume.*` task / `document.export`) replaces the blanket `resource.updated` match in the resumes list.
- BUG-041 new `server/security/bounded-process.ts` (SIGTERM -> SIGKILL -> forced settle, bounded output); hiring-agent run + probe routes use it.
- BUG-084 `loadDraft` captures edit/save epochs and drops stale responses (`isReloadPayloadStale`), refreshing only server-rendered preview HTML.
- BUG-097 `OpenAiCompatibleProvider` only forwards an explicitly injected fetch, so the production path keeps the pinned-DNS transport.
- BUG-125 cover-letter create + answer-bank save re-check inside `BEGIN IMMEDIATE`; concurrent rows are updated, user edits preserved.
- BUG-150 `pjc://jobs/{id}` resolves the effective search profile before hydrating.
- BUG-175 `scripts/mcp-server.mjs` imports `node:path` (verified with a real initialize + tools/list handshake: 22 tools).
- BUG-176 single-pass balanced-JSON stack scan (linear instead of O(n^2)).
- BUG-177 new `notification_receipts` table keeps read/dismiss state across retention pruning; receipts are cleared when the condition is retracted.

Verification:
- `npm run typecheck` (app + worker): PASS
- `npm test`: 72 files / 494 tests PASS
- `npm run lint`: PASS (0 errors, 0 warnings)
- `npm run mcp`: MCP stdio handshake succeeds
- New tests: `tests/unit/fix-reopened.test.ts` (16), `tests/unit/fix-reopened-races.test.ts` (5).
