# Strict Review Protocol (read before reviewing)

Repo: /Users/jayanthsp/Desktop/Projects/Personal/ResumeBuilder
Product: local-first "Personal Job Copilot" - Next.js app + TypeScript worker + SQLite/Drizzle. Specs `personal-job-copilot-spec-v1.4.md` and `personal-job-copilot-spec-v2.0.md` describe intended behavior; treat them as reference, not gospel (the code may intentionally go beyond them).
Framework note: this Next.js is 16.4.6 and differs from older training data. Local docs are in `node_modules/next/dist/docs/` - check them before flagging a Next.js API as wrong.

Review the CURRENT working tree: uncommitted modifications and untracked files are in scope. `git status --short` and `git diff` show what changed recently; changed code deserves extra scrutiny.

## Hard rules

1. REVIEW ONLY. Never modify, fix, format, or delete source files. The only file you may write is your assigned findings file. Never run codemods or `npm install`.
2. Read `reviews/BUG_LIST.md` first. Do NOT re-report an existing entry (same root cause = duplicate even if it appears at another call site or is worded differently). If you find more sites of an existing bug, list them under "Extensions of existing bugs".
3. One entry per distinct root cause. If one cause manifests in N places, one entry with all locations.
4. Report only real defects: wrong behavior, security holes, data loss/corruption, races, leaks, contract mismatches, meaningful missing validation, broken error handling, incorrect edge cases, broken tests. No style nits.
5. Every entry needs exact `path:line`, evidence from the code, and runtime impact. Mark confidence honestly.
6. Depth over breadth, but do not stop early: keep going while you can still find distinct real bugs. Cover every file assigned to you (or state why skipped).
7. You may run read-only commands (grep, git diff, `npx tsc --noEmit` is NOT read-only - skip builds). Reading is your main tool.

## What to hunt for (non-exhaustive)

- Boundary validation: route handlers trusting body/params; missing zod parse; wrong status codes; unhandled promise rejections.
- Auth/security: host/origin checks, SSRF, path traversal, zip-slip, command injection, SQL injection, XSS (dangerouslySetInnerHTML), secret leakage/logging, token comparison, CSRF, MCP auth.
- Data integrity: Drizzle queries inconsistent with schema, missing transactions around multi-step writes, wrong WHERE clauses, N+1 that is actually unbounded, migration/schema drift, unsafe JSON parse, FTS5 query injection.
- Concurrency: worker + web server both mutating SQLite, races, stale state, duplicate task execution, missing idempotency.
- Resources: leaked file handles, unbounded caches/queues, missing cleanup, PDF/browser pages not closed.
- AI pipeline: prompt injection through scraped content, unvalidated model output, hallucination guards bypassed, retry loops.
- React/UI: stale closures, effect races, missing abort on unmount, uncontrolled input bugs, key bugs, incorrect optimistic updates, SSE reconnection.
- Dates/money/i18n: timezone, DST, currency mixing, rounding, locale parsing.
- Parsers/connectors: malformed HTML/JSON feed handling, entity decoding, pagination loops, rate limits, robots/politeness caps.
- Tests: assertions that cannot fail, wrong expectations, tests that would pass with a broken implementation, huge gaps on critical code.

## Required findings file structure

```
# Round <N> - <area name>
Agent: <agent name>
Files reviewed: <list or globs>
Coverage: <what you read; anything skipped and why>

## New bugs
### [P?] Short title
- Location: path:line (all sites)
- Confidence: high | medium | low
- Details: what is wrong, why, evidence
- Impact: what breaks at runtime
- Suggested check: how to verify (scenario/test) - do NOT implement a fix

## Extensions of existing bugs (not new)
- BUG-xxx also at ...

## Not bugs / ruled out
- suspicious thing -> why it is actually correct

## Summary
- counts by severity
- confidence that this area has no further undiscovered bugs
```

Be adversarial and precise. A false positive costs more than a missed nit - but a real bug missed is the worst outcome. Verify each claim against the code before writing it.
