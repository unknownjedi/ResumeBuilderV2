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
