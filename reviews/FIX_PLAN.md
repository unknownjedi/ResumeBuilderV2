# Fix Cycle Plan (BUG_LIST.md -> fixes)

Baseline before fixes: `npm run typecheck` PASS, `npm test` PASS (26 files / 170 tests).

Rules for fix agents:
- Read `reviews/BUG_LIST.md` entries for your assigned IDs before editing.
- Only edit files in YOUR ownership list. Never edit a file owned by another group.
- Fix the root cause; do not suppress symptoms or weaken assertions.
- Add focused unit tests in a NEW test file `tests/unit/fix-<area>.test.ts` unless the bug's own entry points at an existing test you own.
- Run `npx tsc --noEmit` and your targeted `npx vitest run <files>` before reporting.
- Do NOT edit `reviews/BUG_LIST.md` (the orchestrator does that).
- Report per bug: fixed / not fixed (why), files changed, tests added, residual risk.

## Wave 1 (parallel)

### W1 worker-core
Files: `worker/**`, `scripts/**`, `server/services/overview.ts`, `server/db/client.ts`,
`tests/unit/v2-ats-refinement-packet.test.ts`, `tests/unit/slice5-resume-applications.test.ts`, new `tests/unit/fix-worker*.test.ts`.
Bugs: 001, 003, 004, 005, 006, 007, 008, 009, 010, 011, 012, 013, 014, 103, 141, 149, 158, 164, 169.

### W2 connectors + fetch security
Files: `server/connectors/**`, `server/documents/rendered-html.ts`, `server/security/ssrf.ts`, new `tests/unit/fix-connectors*.test.ts`.
Bugs: 002, 051, 052, 053, 054, 055, 056, 057, 097, 100, 145, 146, 147, 168.

### W3 server/ai
Files: `server/ai/**`, `server/services/personas.ts`, `server/documents/resume-renderer.ts`,
`tests/ai-evals/**` (only if strictly needed), new `tests/unit/fix-ai*.test.ts`.
Bugs: 040, 041, 042, 043, 044, 045, 046, 047, 048, 049, 050, 118, 128, 139, 154, 160.

### W4 jobs core
Files: `server/services/jobs.ts`, `server/services/discovery.ts`, `server/services/watchlist.ts`,
`server/services/exclusions.ts`, `tests/unit/slice3-discovery.test.ts`, new `tests/unit/fix-jobs*.test.ts`.
Bugs: 015, 016, 017, 018, 021, 022, 023, 024, 025, 026, 029, 121, 122, 123, 150, 153, 173.

### W5 sources
Files: `server/services/sources.ts`, `server/services/source-repair.ts`,
`server/services/source-csv-import.ts`, `server/services/settings.ts`,
new `tests/unit/fix-sources*.test.ts`.
Bugs: 019, 020, 027, 028, 130, 131, 132, 133, 134, 135, 136, 137, 138, 140, 148, 170, 174.

## Wave 2 (parallel, after wave 1 lands)

### W6 applications domain
Files: `server/services/applications.ts`, `notifications.ts`, `offers.ts`, `analytics.ts`,
`interviews.ts`, `answer-bank.ts`, `tasks.ts`, `calendar.ts` (all under `server/services/`), new tests.
Bugs: 069, 070, 071, 072, 073, 074, 075, 076, 077, 078, 079, 080, 157.

### W7 ats + matching
Files: `server/services/ats/**`, `server/services/matching.ts`, `seniority.ts`, `role-matching.ts`,
`server/ai/resume-content-budget.ts`, new tests.
Bugs: 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115, 116, 129, 166.

### W8 resumes/profile/search-profiles
Files: `server/services/resumes.ts`, `profile.ts`, `personas.ts`, `search-profiles.ts`,
`skill-gap.ts`, `exclusions.ts`, `maintenance-cleanup.ts`, new tests.
Bugs: 117, 119, 120, 124, 125, 126, 127, 142, 161. (122/123 already fixed in W4.)

### W9 server platform
Files: `server/services/backup.ts`, `server/services/maintenance.ts`, `server/queue/**`,
`server/mcp/**`, `server/events/**`, `server/documents/preview-cache.ts`,
`server/security/redaction.ts`, `server/db/client.ts`, `app/api/events/route.ts`, new tests.
Bugs: 096, 098, 099, 101, 102, 104, 162, 163, 165, 172.

### W10 discovery/apps UI + shell + API routes
Files: `features/job-discovery/**`, `features/job-sources/**`, `features/applications/**`,
`features/overview/**`, `components/**`, `app/(workspace)/**`, `app/api/**` (except `app/api/events/route.ts`), new tests.
Bugs: 030, 031, 032, 033, 034, 035, 036, 037, 038, 039, 058, 059, 060, 061, 062, 063, 064, 065, 066, 067, 068, 151, 159, 167, 171, 174 (client/route side).

### W11 resume/career/search-profile/settings UI
Files: `features/resume-builder/**`, `features/career-profile/**`,
`features/search-profiles/**`, `features/settings/**`, new tests.
Bugs: 081, 082, 083, 084, 085, 086, 087, 088, 089, 090, 091, 092, 093, 094, 095, 152.

## Wave 3 (orchestrator / cross-cutting)

- 143 dangling evidence refs (profile.ts + resumes.ts + personas.ts + applications.ts + matching.ts).
- 144 AI-update apply bypasses page budget (ats/refine.ts + resumes.ts).
- 155 evidenceLinkIds discarded (app/api route + matching.ts).
- 159 overview career-facts item (server/services/overview.ts + features/overview/types.ts).
- 159/173 client+server contract leftovers.
- Re-verify every bug, run full typecheck + full test suite + lint.

## Completion (2026-12-08)

All 174 bugs fixed. Final verification:

- `npm run typecheck` — PASS
- `npm test` — 70 files / 473 tests PASS
- `npm run lint` — PASS (0 warnings)
- `npm run build` — PASS (Next.js + worker)

Cross-cutting fixes completed in the integration pass: 143 (fact-reference cleanup), 144 (page budget on AI apply), 155 (requirement evidence persistence), 020 (watchlist autoScan toggling), 063 (server SSE `lastEventId` query), 083 (explicit claim verificationStatus), 142 (search-profile material confirmation), 072 (Unicode prompt normalization), 126 (override+recompute transaction).
