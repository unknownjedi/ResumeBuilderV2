# Round 1 - services-applications

Agent: services-applications
Files reviewed:
- server/services/applications.ts
- server/services/interviews.ts
- server/services/offers.ts
- server/services/answer-bank.ts
- server/services/notifications.ts
- server/services/calendar.ts
- server/services/tasks.ts
- server/services/analytics.ts

Coverage: Read all eight files end-to-end in the current working tree. Also read supporting code to verify claims: server/db/schema/applications.ts, server/db/schema/ops.ts, server/db/client.ts (DDL + additive indexes), server/files/paths.ts, server/services/resumes.ts (resolveCanonicalJobRow / resolveEffectiveSearchProfile / createImmutableResumeVersion / getExportDownloadInfo), the applications/interviews/offers/followups/notifications/packet/calendar/answer-bank route handlers, features/applications/confirm-applied-dialog.tsx, features/applications/applications-workbench.tsx, features/applications/offer-panel.tsx, and tests/unit/career-ops-applications.test.ts + career-ops-insight.test.ts + v2-ats-refinement-packet.test.ts. Nothing was skipped. tasks.ts is a pure serializer and produced no findings.

## New bugs

### [P1] Confirm dialog's explicit material exclusions are ignored in the frozen submission snapshot
- Location: server/services/applications.ts:1320-1341 (cover letter), server/services/applications.ts:1353-1376 (answers); caller features/applications/confirm-applied-dialog.tsx:109-113
- Confidence: high
- Details: The dialog sends `coverLetterId: null` when the user unchecks "Cover letter" and `answerIds: []` when the user unchecks "Application answers". The service treats both as "not specified" and auto-includes materials instead:
  - `const coverLetter = input.coverLetterId ? <by id> : <latest for job+profile>` - `null` is falsy, so the latest cover letter is snapshotted anyway.
  - `input.answerIds && input.answerIds.length > 0 ? <by ids> : <all answers for job+profile>` - an empty array falls into the "all answers" branch.
  Note the same function does handle the resume case correctly (`input.resumeVersionId !== null` at line 1285), which shows the null-vs-undefined distinction was intended but missed for the other two materials.
- Impact: The "immutable audit snapshot" records materials the user explicitly said were NOT submitted. The user's confirmation is silently overridden, and the snapshot/hash becomes an inaccurate record of the submission.
- Suggested check: Create an application with a cover letter and ≥1 answer. In the confirm dialog uncheck both, mark applied, then inspect `submittedMaterialsSnapshotJson`: it still contains `coverLetterId`, `coverLetter`, `answerIds` and the answers. Expected: null/empty.

### [P1] Re-transitioning to `applied` overwrites the immutable submission snapshot and the original applied date
- Location: server/services/applications.ts:1282-1438 (snapshot rebuild; `nextAppliedAt = input.appliedAt?.trim() || existing.appliedAt || nowIso` at 1283; `nextSnapshotJson = JSON.stringify(snapshot)` at 1436), server/services/applications.ts:1442-1449 (unconditional update); reachable from features/applications/applications-workbench.tsx:262-269 and 954-959 (status dropdown offers `applied` from any status)
- Confidence: high
- Details: The doc comment and spec v1.4 §11.2 require the submitted-materials snapshot to be immutable. Nothing guards the `applied` branch against an existing snapshot: any later transition back to `applied` (e.g. an application currently `interviewing` -> select `applied` in the dropdown) rebuilds the snapshot from current materials, writes a new hash, and replaces both. Because the dialog always sends `appliedAt` (default "now"), the original applied timestamp is also replaced. The old snapshot is not preserved anywhere (events store only status/note).
- Impact: Irreversible loss of the audit record of what was actually submitted and when - the core compliance artifact of the application pipeline. The UI's "Frozen submitted materials snapshot" banner then displays the new, wrong snapshot.
- Suggested check: Mark an application applied with resume v1 + cover letter A. Move it to `interviewing`, then back to `applied` after generating cover letter B. Compare `submittedMaterialsHash`/`appliedAt` before and after: both change. Expected: rejected with a conflict, or an explicit correction flow that preserves the original.

### [P2] `dedupeApplicationAnswerRows` keeps stale map entries and silently drops answers
- Location: server/services/applications.ts:225-243 (replacement at 236-241 does not update/remove the old row's other map entry)
- Confidence: high (logic verified by simulation)
- Details: A row can be matched through `byPromptText` while its `byCanonicalKey` entry still points at the row that was just replaced. When a later row matches that stale entry, `result.indexOf(existing)` returns -1, so the replacement is never inserted and the row disappears entirely. Example (simulated): A{K1,"Same text",old}, B{K2,"Same text",newer}, C{K1,"Other text",newest} -> result is only [B]; C is lost even though it is the newest K1 answer.
- Impact: Application detail, the answers export and the packet .md can silently omit answers when legacy/duplicate rows exist - exactly the data this function exists to handle. `listApplications` also counts raw rows, so list count and detail count disagree.
- Suggested check: Unit test the function with the 3-row sequence above; expect all distinct canonical questions represented (C for K1), actual result is [B].

### [P2] Non-Latin question text normalizes to an empty key (answers collapsed, bank save blocked, search ignored)
- Location: server/services/applications.ts:187-193 (`normalizeAnswerPromptText` strips everything outside `[a-z0-9]`), server/services/applications.ts:227-229 (empty text key used unguarded in dedupe maps); server/services/answer-bank.ts:91-98 (`normalizeBankQuestion` same), server/services/answer-bank.ts:207-214 and 355-363 (save/update throw for valid non-Latin questions), server/services/answer-bank.ts:156-159 (empty query silently disables search)
- Confidence: high (verified normalization: "为什么选择我们公司？", "कंपनी क्यों?" and "会社を選んだ理由は？" all normalize to "")
- Details: After NFKD + combining-mark removal the code only keeps ASCII letters/digits. CJK, Indic, Japanese, Arabic, Hebrew, Cyrillic and Greek text collapses to `""` (only embedded digits survive). Consequences: (a) in `dedupeApplicationAnswerRows` every non-Latin prompt shares the `""` text key, so distinct questions collide and all but one answer is hidden/exported; (b) the answer bank rejects saving a legitimate question with "Question must contain at least one letter or digit" (it does contain letters), and updating it fails the same way; (c) searching the bank with a non-Latin query normalizes to empty and returns every entry unfiltered instead of filtered.
- Impact: Users working with non-English job applications lose visible answers and cannot use the answer bank for those questions. The French/Spanish/accented-Latin cases work fine, so this is specific to non-Latin scripts.
- Suggested check: Save an answer-bank entry with question "为什么选择我们公司？" (expect 400 today); create two application answers with different Chinese prompts and load the detail (only one appears). Expected: both preserved.

### [P2] "Latest resume version" is ordered by per-draft `versionNumber` across drafts
- Location: server/services/applications.ts:790-800 (detail list, `orderBy(desc(resumeVersions.versionNumber))` at 799), server/services/applications.ts:1286-1296 (auto-attach on `applied`, orderBy at 1295), server/services/applications.ts:2803-2815 (packet fallback, orderBy at 2814)
- Confidence: high
- Details: `versionNumber` is unique only per draft - `resume_versions_draft_version_uidx` is `(resume_draft_id, version_number)` (server/db/schema/applications.ts:195-198) and `createImmutableResumeVersion` computes it from the max for that draft (server/services/resumes.ts:2641-2652). Drafts are explicitly archived and re-created for the same job+profile ("archive it instead" in deleteResumeDraft), so an old archived draft can hold v10 while the new active draft holds v1. Ordering all versions for the job+profile by `versionNumber` therefore picks the old v10 as "latest".
- Impact: On marking applied, the snapshot can attach a resume version from an archived draft instead of the current one (wrong resume recorded), the confirm dialog defaults to and lists versions in a misleading order, and packet export falls back to the wrong version when the application has none attached.
- Suggested check: Create draft A, export 3 versions, archive A, create draft B and export v1. Transition to applied without an attached version: the attached resume is A's v3 instead of B's v1. Expected ordering is by `createdAt` (or restrict to the latest draft).

### [P2] Offer-deadline notification disappears exactly on the deadline day
- Location: server/services/notifications.ts:340-359, specifically `WHERE o.decision_deadline >= ?` at 352-353 compared against `now.toISOString()`; values are stored date-only by server/services/offers.ts:147-157 (`toISOString().slice(0, 10)`)
- Confidence: high (string comparison verified: `"2026-06-15" >= "2026-06-15T12:00:00.000Z"` is false)
- Details: `decision_deadline` is always `YYYY-MM-DD`, while the lower bound parameter is a full timestamp. A date-only string sorts before any timestamp on the same day, so an offer whose deadline is today fails the lower bound for the entire day and is no longer materialized/updated. The upper bound works because a date-only value sorts before the horizon timestamp. The unit test masks this because it inserts full ISO timestamps directly (tests/unit/career-ops-insight.test.ts:509-518 insert `daysFromNow(5)`), never the date-only values the service actually stores.
- Impact: The most urgent moment - the deadline day - has no notification; the item only appears up to the day before. The calendar event is unaffected, but the bell alert is gone.
- Suggested check: Create an offer with `decisionDeadline` = today's date and call `refreshNotifications`: no `offer_deadline` notification is produced. Expected: produced all day (compare on date, or use `date('now')`).

### [P2] Notification dedupe keys include mutable state and obsolete notifications are never retracted
- Location: server/services/notifications.ts:278 (`stale_application:${id}:${status}`), 329 (`interview_scheduled:${id}:${date}`), 379 (`offer_deadline:${id}:${date}`), 430 (`source_failure:${id}:failures-${count}`); refresh only upserts at 492-532, and no code deletes/supersedes rows
- Confidence: medium-high
- Details: Every time the embedded value changes, a new row is created while the previous row keeps `read_at`/`dismissed_at` untouched. A source that fails 5 times produces five unread notifications ("5 consecutive failures", "4", ...); rescheduling an interview produces a second one while the old date remains; changing an offer deadline does the same; a status change leaves the old stale-application alert. The refresh job never removes or resolves entries whose condition no longer holds (completed follow-up, passed interview, recovered source).
- Impact: The bell accumulates contradictory, stale "actionable" items and unread counts inflate; users see alerts for things that are already resolved. Dismissing an old key does not prevent the next key from reappearing.
- Suggested check: Insert a failing source, refresh, increment `consecutive_failures`, refresh again: two unread `source_failure` notifications exist for one source. Reschedule an interview: old and new `interview_scheduled` entries both list.

### [P2] Packet filenames can contain non-ASCII letters, which crash response header construction
- Location: server/services/applications.ts:2672-2697 (`sanitizePacketComponent` keeps `\p{L}`), used for `packet.filename` at 3023; app/api/applications/[id]/packet/route.ts:34-44 (`Content-Disposition` and `X-Packet-Files` with raw filename), app/api/jobs/[id]/packet/route.ts:96-107 (`filename="${safeFilename}"` still raw non-ASCII)
- Confidence: high for the header failure (verified `new Headers()` throws for CJK), medium for how often a non-Latin name/title reaches it
- Details: NFKD only strips combining marks; CJK, Devanagari, Arabic, Hebrew etc. remain because they are `\p{L}`. Those filenames are inserted verbatim into HTTP header values. The Fetch `Headers` implementation validates values as ByteStrings: `Cannot convert argument to a ByteString because the character at index 0 has a value of 20013 which is greater than 255`. The `filename*=UTF-8''...` fallback in the jobs route does not help because the plain `filename` parameter is still raw.
- Impact: For a user with a non-Latin name, or a company/role with non-Latin characters, packet export fails with a 500 (the TypeError is caught and mapped to an internal error) instead of downloading the zip.
- Suggested check: Build a packet where `resumeDoc.header.fullName` (or company/title) is "张伟" and request either packet route: 500. Expected: ASCII-safe `filename` plus RFC 5987 `filename*`.

### [P3] Offer timeline note labels an annualized total with the original pay period
- Location: server/services/offers.ts:303-314 (`SALARY_PERIOD_LABELS[input.period ?? "year"]`)
- Confidence: high
- Details: `formatOfferSummary` receives the already annualized total from `annualizedOfferTotal` but appends the offer's original period label. An hourly offer of 50/hr produces "Offer recorded: annualized 104,000 USD per hour."; a monthly offer produces "... per month." Only `year` reads correctly.
- Impact: Misleading audit note in the application timeline (e.g. "annualized 120,000 USD per month" reads as 1.44M/yr). No data is wrong, only the message.
- Suggested check: Create an offer with `period: "hour"` and inspect the generated `application_events.note`.

### [P3] `appliedAt` is stored without date validation
- Location: server/services/applications.ts:122 (schema only checks length ≤64), server/services/applications.ts:1283 (raw trim stored)
- Confidence: high
- Details: `TransitionApplicationStatusSchema.appliedAt` is any string up to 64 chars and the service writes it verbatim to `applications.applied_at` and the snapshot. Downstream code assumes a parseable timestamp: analytics `COALESCE(a.applied_at, ...) >= cutoff` string comparison and `parseMs` (analytics.ts:168-172, 347), notifications stale cutoff (notifications.ts:243-250), and the calendar/aging logic. A value like "last week" or "2026-13-01" silently breaks those comparisons instead of being rejected.
- Impact: Analytics windows and stale-application detection become silently wrong for that application; the snapshot records an unusable applied date.
- Suggested check: POST status applied with `appliedAt: "not-a-date"`: accepted today. Expected: 400 like interviews/offers do with `normalizeInterviewDate` / `normalizeOfferDate`.

### [P3] Weekly trend skips response/interview/offer events when the application has no applied timestamp
- Location: server/services/analytics.ts:612-637 (response/interview/offer bucketing nested under `if (stage.appliedAtMs !== null)`)
- Confidence: high
- Details: `responseAtMs`, `interviewAtMs` and `offerAtMs` are computed independently (including fallbacks from `updated_at` at 319-321), but they are only added to `weeklyTrend` inside the applied-timestamp guard. An application that reached `offer` without an `applied` event or `applied_at` (the status API permits any transition, and the fallback at 321 sets `offerAtMs`) contributes to `totals.offers` but never to the offer trend, and its timing median is skipped too.
- Impact: Weekly trend undercounts late-stage activity for rows without an applied timestamp (migrated/sparse-event data, direct status jumps). Funnel totals and the trend disagree.
- Suggested check: Insert an application in status `offer` with `applied_at` NULL and one offer event; `totals.offers` increments while the sum of `weeklyTrend[].offers` does not.

### [P3] Cover-letter generation overwrites concurrent user edits and resets them to `generated`
- Location: server/services/applications.ts:1735-1750 (existing row read before the awaited AI generation), server/services/applications.ts:1819-1834 (unconditional content + `userEditedState: "generated"` update)
- Confidence: medium (requires an edit during generation; the answers path shows the safer pattern)
- Details: Generation is `await`-heavy, so other requests can run in between. If the user edits the cover letter (updateCoverLetter sets `user_edited`) while a regenerate/story-spotlight generation is in flight, the post-await transaction overwrites the edited content and downgrades the state to `generated` using a stale pre-generation read. `generateAndSaveApplicationAnswers` avoids this by re-reading existing rows inside its save transaction and skipping `user_edited` rows unless `regenerate` (applications.ts:2296-2366).
- Impact: Lost user edits with no conflict signal, only for concurrent edit + generation (e.g. async worker task while the user edits).
- Suggested check: Start a cover-letter generation with a slow/mock AI provider, call `updateCoverLetter` before it resolves, then observe the row: content is the generated one and `userEditedState` is `generated`.

## Extensions of existing bugs (not new)

- None - reviews/BUG_LIST.md has no entries yet.

## Not bugs / ruled out

- `createInterviewRound` computing `max(roundNumber)` outside its transaction: the whole service call is synchronous (better-sqlite3), so it cannot interleave inside one process, and `interview_rounds_app_round_uidx` (server/db/client.ts:1116) prevents duplicate round numbers across processes; worst case is a constraint error, not corrupt data.
- `createOrPrepareApplication` being called by the packet route with explicit nulls: the route short-circuits with `existing?.id ?? createOrPrepareApplication(...)` (app/api/jobs/[id]/packet/route.ts:77-87), so an existing application's metadata is never cleared by packet export.
- Salary `period` null/`unknown` treated as yearly in `annualizedOfferTotal` (offers.ts:216-229): it never converts currency, and the UI documents the annualization assumptions; the ambiguity of "unknown" is a product decision rather than a demonstrated defect.
- Equity always divided by `EQUITY_VESTING_YEARS = 4` regardless of the free-text `equityVesting`: the offer panel explicitly states "Annualized = base + bonus + equity ÷ 4 (4-year vest)".
- `normalizeOfferDate` shifting a datetime to the UTC date (offers.ts:147-157): documented as "UTC date portion is the source of truth" for calendar-date fields.
- Calendar `.ics` generation: escaping order (backslash first), 75-octet folding including the continuation space, UTF-8 boundary back-off, CRLF output, UTC timestamps (no DST ambiguity), date-only all-day DTEND = next day, and stable id-based UIDs were all checked and are correct.
- `deleteOffer` / `deleteInterviewRound` not reverting the application's pipeline status: status is a manual pipeline field (spec v1.4 says the user can manually change status), not a derived aggregate.
- `updateOffer` to `accepted` not moving the application to `accepted`: same manual-status reasoning; the UI exposes the status dropdown separately.
- Any-to-any status transitions in `transitionApplicationStatus`: spec v1.4 §11 says the user can manually change application status; the audit event records it.
- `bundleApplicationPacketZip`'s sensitive-answer filter being redundant: unfilled answers (sensitive or not) are already excluded by `answerText.trim().length > 0`; filled sensitive answers are the user's own text and are intentionally included in a user-downloaded packet.

## Summary

- Counts by severity: P0: 0, P1: 2, P2: 6, P3: 4 (12 findings total)
- Confidence that this area has no further undiscovered bugs: medium-high. All assigned files were read end-to-end and every reported claim was verified against code (two by simulation/string-comparison checks). Residual risk is highest in the AI-generation flows of applications.ts (concurrency, model output) and in data-shape assumptions (date-only vs timestamp) that unit tests currently mask.
