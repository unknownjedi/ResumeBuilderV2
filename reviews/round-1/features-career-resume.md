# Round 1 - Career Profile / Resume Builder / Search Profiles / Settings

Agent: features-career-resume
Files reviewed: `features/career-profile/**` (api.ts, career-profile-workbench.tsx, entity-editors.tsx, import-review-panel.tsx, persona-variants-panel.tsx, types.ts, verification-badge.tsx), `features/resume-builder/**` (api.ts, ai-update-form.tsx, ats-meter-bar.tsx, master-bullet-picker-drawer.tsx, resume-studio.tsx, resumes-list-view.tsx, types.ts), `features/search-profiles/**` (api.ts, exclusions-panel.tsx, search-profiles-workbench.tsx, skill-gap-panel.tsx, types.ts), `features/settings/**` (backup-restore-panel.tsx, settings-workbench.tsx)
Coverage: Read every file in the four feature folders end-to-end (21 files, ~20k lines), plus the API routes/services they call where needed to verify contracts (`app/api/profile/**`, `app/api/personas/**`, `app/api/resumes/**`, `app/api/search-profiles/**`, `app/api/settings`, `app/api/backup*`, `app/api/restore*`, `server/services/{profile,personas,resumes,search-profiles,settings}.ts`, `server/ai/schemas/resume-generation.ts`). No feature-level tests exist for these UI folders, so findings are verified by code reading and route/service cross-checks. All assigned files were covered; none skipped.

## New bugs

### [P1] Unsaved edits are marked clean before awaited saves, so a failed save silently loses them
- Location: features/resume-builder/resume-studio.tsx:1298-1303 (syncClaimEvidence), features/resume-builder/resume-studio.tsx:1398-1402 (handleCreateVersion), features/resume-builder/resume-studio.tsx:1472-1476 (handleExport), features/resume-builder/resume-studio.tsx:1702-1706 (handleApplyProposedContent), features/resume-builder/resume-studio.tsx:1824-1828 (handleRetailorWithPersona)
- Confidence: high
- Details: Each handler clears the autosave timer and sets `isDirtyRef.current = false` *before* awaiting the network request (`await updateResumeDraft(...)`, `await applyGroundedAiResumeUpdate(...)`, `await tailorResumeForJob(...)`). On failure the catch only shows a toast; it never restores `isDirtyRef` or reschedules autosave. `handleRetailorWithPersona` sets the flag false unconditionally (line 1828), even with no timer. The only remaining persistence paths (`beforeunload` handler at :1018-1050 and the unmount cleanup) are gated on `isDirtyRef.current`, so they are skipped too. The next SSE event also reloads the draft when `!isDirtyRef.current` (:1008-1016), replacing the in-memory edits with server state.
- Impact: Any transient API failure (server restart, validation error, PDF browser missing on export, AI failure on re-tailor) strands the user's latest edits in React state but marks them saved. Navigating away, an SSE invalidation, or closing the tab discards them with no warning and no recovery. The "Unsaved edits" badge can even flip to a stale "Saved" after reload.
- Suggested check: In the studio, edit a bullet, click Export DOCX within 500 ms while the API is forced to fail (or stop the dev server), then navigate away. The edit is gone and no keepalive PATCH was sent. Repeat for Snapshot version / Re-tailor / claim evidence attach.

### [P2] Autosave is blocked for all edits while any bullet is empty, even though empty bullets are stripped before sending
- Location: features/resume-builder/resume-studio.tsx:1114-1119 (gate), features/resume-builder/resume-studio.tsx:369-375 (hasEmptyBulletText), features/resume-builder/resume-studio.tsx:183-196 (sanitize filters empty bullets at :192)
- Confidence: high
- Details: `scheduleAutosave` clears any pending timer, sets dirty state, then `if (hasEmptyBulletText(nextSnapshot.structuredContent)) return;` without scheduling anything. The payload is sanitized by `sanitizeStructuredContentForApi`, which already removes bullets with empty text, so the guard is not needed for server validation. Because the check is over the whole document, adding one empty bullet (or clearing one bullet to rewrite it) blocks autosave for unrelated bullet edits, header edits, and template/paper changes until that bullet is filled or deleted.
- Impact: While an empty bullet exists, every subsequent edit stays in memory only; the dirty badge never resolves to "Saved" and a crash loses all of it. The UI implies autosave is active ("Saving..." status machinery) but no save ever fires.
- Suggested check: Add a bullet (leave it empty), edit an existing bullet, wait 2 s. No PATCH is issued (Network tab); repeat after filling the empty bullet and the save fires.

### [P2] Claim PATCH contract mismatch: client-sent `verificationStatus` is ignored, so detaching the last evidence always fails and attaching evidence cannot verify a claim
- Location: features/resume-builder/resume-studio.tsx:1310-1320 (updateResumeClaim call), features/resume-builder/resume-studio.tsx:1348-1373 (attach), features/resume-builder/resume-studio.tsx:1375-1383 (detach), app/api/resumes/[id]/claims/[claimId]/route.ts:39-50 (verificationStatus never passed to the service), server/services/resumes.ts:2334-2347 and server/services/resumes.ts:2364-2369 (verification derived only from userEditedState)
- Confidence: high
- Details: The client sends both `verificationStatus` and `userEditedState`, but the route only uses `verificationStatus` to infer `userEditedState` when the latter is absent; it always forwards `userEditedState`. The service then computes `nextVerificationStatus` from `nextUserEditedState` (`user_verified` → verified, `user_edited` → needs_review, otherwise keeps the old status) and rejects `user_verified` with zero evidence refs (`EVIDENCE_REQUIRED_FOR_VERIFICATION`). Two consequences: (a) `handleDetachEvidence` removes the last ref while passing the current `userEditedState` (typically `user_verified`), so the server throws a 400 and the detach never happens; (b) `handleAttachSelectedFact` asks for `verified` but leaves the state as `generated`, so the stored claim stays `needs_review` while the drawer locally displays `verified` until the next reload.
- Impact: Users cannot remove the last linked fact from a verified claim (error toast only), and attaching a verified fact appears to do nothing after the draft payload is re-applied. The evidence drawer shows a verification state the server never persisted.
- Suggested check: Open a verified claim's evidence drawer, detach its only evidence → expect a `EVIDENCE_REQUIRED_FOR_VERIFICATION` error toast and unchanged claim. Attach a fact to a `generated` claim → response draft still shows `needs_review`.

### [P2] Overlapping autosaves can apply stale responses (and possibly stale writes)
- Location: features/resume-builder/resume-studio.tsx:1052-1067 (persistSnapshot applies every response), features/resume-builder/resume-studio.tsx:1120-1123 (timer starts a new save without tracking the in-flight one)
- Confidence: medium
- Details: `persistSnapshot` is fire-and-forget from a 500 ms timer; nothing serializes saves. `flushPendingSave` (:1602-1621) and `syncClaimEvidence` can also PATCH while a timer-initiated save is in flight (`isDirtyRef` is only cleared when the response arrives). Every response unconditionally runs `setDraft(updated)` and `setServerPreviewHtml(updated.renderedPreviewHtml)`; only the dirty/save-status update is guarded by `latestSnapshotRef.current === snapshot`. If an older response resolves last, the draft summary/versions/ATS state regress, and because saveStatus is already "saved", `previewHtml` (:1920-1941) renders the stale server HTML over newer content. On the server side, two concurrent full-document PATCHes are last-write-wins, so inverted arrival order would persist older content.
- Impact: Live preview and draft metadata can jump backwards after a slow save; in the worst case recent edits are overwritten in the database by an older in-flight request.
- Suggested check: Throttle the PATCH endpoint (e.g., 2 s latency), type a change, wait for the first save to start, type another, then let responses resolve in reverse order. Observe the preview/draft reverting.

### [P2] Unmount/beforeunload flush uses a keepalive body with no size limit and swallows failures after clearing the dirty flag
- Location: features/resume-builder/resume-studio.tsx:1018-1050 (flush at :1031-1048)
- Confidence: medium
- Details: The cleanup sends the entire structured resume (`sanitizeStructuredContentForApi(snap.structuredContent)` + template settings) with `keepalive: true` and `isDirtyRef.current = false` set before the request. Browsers cap keepalive request bodies (64 KiB in Chromium/Firefox); a real resume document with claims, evidence refs and excerpts can exceed that, and the request rejects. The rejection is swallowed (`.catch(() => undefined)`), and because the flag was cleared, nothing retries. Any other failure (server down, 400 validation) is equally silent.
- Impact: The last line of defense for unsaved edits quietly does nothing for large resumes or a failing server; the user believes leaving the page flushes their work.
- Suggested check: Generate a draft whose structuredContent JSON exceeds 64 KiB, make an edit, navigate away without waiting for autosave. Check the network log for a failed keepalive request and that the edit is missing after reopening.

### [P2] Persona selection has no request ordering, so a late persona-detail response can be shown and used for a different persona
- Location: features/career-profile/career-profile-workbench.tsx:200-212 (handleSelectPersona), features/career-profile/career-profile-workbench.tsx:119-144 (refreshPersonas also sets detail), features/career-profile/career-profile-workbench.tsx:289-295 (onVariantsChanged refetches)
- Confidence: medium
- Details: `handleSelectPersona` sets `activePersonaId` immediately and then awaits `getPersonaDetail`; there is no request token or check that the id is still active when the response arrives. Clicking persona B then C quickly (or triggering a persona refresh while a selection is in flight) can resolve B last, leaving `activePersonaId = C` with `activePersonaDetail` from B. The detail drives `getPersonaItemState` for every row and the curation switches. `handleUpdatePersonaItem` then builds the full items array from that detail and PUTs it to the *active* persona id.
- Impact: The UI shows one persona's curation under another persona's name, and the next toggle/selection writes the wrong persona's inclusion and preferred-variant settings into the active persona (full replace on the server, `server/services/personas.ts:791-809`), corrupting its curation.
- Suggested check: Throttle `GET /api/personas/:id` unevenly (B slow, C fast), click B then C, and toggle an item. The PUT body contains B's items but targets C.

### [P2] Persona curation is a read-modify-write on a full-list PUT, so rapid toggles lose updates
- Location: features/career-profile/career-profile-workbench.tsx:214-265 (currentItems built from `activePersonaDetail`, PUT at :254), server/services/personas.ts:791-809 (delete-all + insert transaction)
- Confidence: high
- Details: Each change rebuilds the complete items array from the last loaded `activePersonaDetail` and sends it; the response replaces the detail. Two toggles issued before the first response both start from the same stale detail, so the second PUT omits the first change and the server's full replace erases it. The response of the first may also overwrite the newer detail when it lands.
- Impact: Users toggling several experiences/skills quickly find earlier toggles silently reverted. Because the endpoint replaces all rows, this is a real lost update, not just a display glitch.
- Suggested check: Toggle item A and, before the response, item B. After both settle, A's change is gone (both in UI and DB).

### [P2] Switching search profiles has no request ordering; a slow detail response can leave one profile's form under another's selection, and Save then writes it to the wrong profile
- Location: features/search-profiles/search-profiles-workbench.tsx:412-439 (loadSelectedProfile), features/search-profiles/search-profiles-workbench.tsx:530-533 (handleSelectProfile)
- Confidence: medium
- Details: `handleSelectProfile` sets `selectedId` then calls `loadSelectedProfile`, which has no cancellation or "still current" check. If profile A's GET resolves after B's, `form`/`skills` are populated from A while the header/selectedId show B. `loadSelectedProfile` also swallows nothing on error, but success is unconditional.
- Impact: The user edits/saves what they believe is profile B while the form contains A's strategy; the PATCH at :589 writes A's values over B (and the skills list shows the wrong profile's entries).
- Suggested check: Delay `GET /api/search-profiles/A`, click A then B, then click Save. The PATCH for B contains A's fields.

### [P2] Creating a new search profile is non-atomic: a failure while adding staged skills leaves a created profile behind while the UI stays in "new" mode, so retrying duplicates it
- Location: features/search-profiles/search-profiles-workbench.tsx:566-587
- Confidence: high
- Details: `createSearchProfile(form)` succeeds first, then each staged skill is added in a loop, then the list/selection is updated. If any skill add throws (duplicate skill, server error), control jumps to the catch at :601-606: the toast says the profile could not be saved, but the profile already exists. `selectedId` is still `"new"` and the form/staged skills are unchanged, so clicking "Create profile" again creates a second profile with the same name and re-adds the staged skills. There is no unique constraint on `search_profiles.name` (`server/db/schema/jobs.ts:139-184`).
- Impact: Duplicate search profiles (and duplicate skill rows across them) after a partial failure. The user believes nothing was created.
- Suggested check: Stage a skill that the server rejects (e.g., blank display label bypass via spaces, or force a 500 on the skill route), click Create, then click Create again. Two profiles with the same name exist.

### [P2] Settings forms are editable and saveable before settings load (and forever after a failed load), so saving overwrites persisted settings with defaults
- Location: features/settings/settings-workbench.tsx:1172-1214 (initial load), features/settings/settings-workbench.tsx:1088-1100 (defaults applied even when unavailable), features/settings/settings-workbench.tsx:1234-1445 (save handlers), e.g. save buttons at :2271-2278, :3241-3248, :3465-3472, :3544-3552, :3665-3671
- Confidence: high
- Details: Only the AI tab is gated on `settingsLoading`; the ATS & Discovery, MCP, and Resume Defaults tabs render the `DEFAULT_FORM` values immediately (and after a failed GET, indefinitely, with just a status banner). `handleSaveSettings` always sends the full section (e.g. `ats: { threshold, maxRefinementPasses, ..., hiringAgentCommand: "" }`, `discovery: {...defaults}`, `mcp: {...}`), and the server merges that section over the current settings (`server/services/settings.ts:294-332`). A save in that state replaces real values with defaults; a late GET response also clobbers any edits made while loading (`setForm(res.parsed.form)`).
- Impact: One click can reset a user's ATS threshold/weights, discovery caps, MCP port, paper size, Hiring-agent command, or AI provider configuration to defaults. Especially likely after a transient settings API failure, which is exactly when the form is most misleading.
- Suggested check: Simulate `GET /api/settings` failing (or 3 s latency), open the ATS tab, change nothing, click "Save ATS settings", then reload: persisted ATS settings are now defaults.

### [P3] Optimistic rollback restores a whole stale list snapshot, clobbering concurrent operations
- Location: features/search-profiles/search-profiles-workbench.tsx:710-741 (previous at :715, rollback :728), features/search-profiles/search-profiles-workbench.tsx:743-764 (rollback :751), features/search-profiles/exclusions-panel.tsx:154-179 (rollback :166), features/search-profiles/exclusions-panel.tsx:181-201 (rollback :188)
- Confidence: high
- Details: Each operation captures `previous = skills`/`rules` (the array at click time), applies an optimistic update, and on failure calls `setSkills(previous)`/`setRules(previous)`. If a second operation on a different row succeeded in the meantime, the rollback reverts it in the UI as well (the server keeps it). There is no per-row rollback and no re-fetch after failure.
- Impact: A single failed request makes other already-saved changes disappear from the UI until a reload, inviting the user to redo them (which can duplicate or re-toggle them).
- Suggested check: Make update A fail and update B succeed, trigger both quickly. B's change disappears from the list although it is persisted.

### [P3] Profile-scoped panels keep the previous profile's data when `profileId` changes
- Location: features/search-profiles/exclusions-panel.tsx:74-115, features/search-profiles/skill-gap-panel.tsx:34-76
- Confidence: medium
- Details: Both components receive `profileId` as a prop but keep their `rules`/`report` state; the effects refetch without resetting state or setting loading. `ExclusionsPanel` keeps the old rules visible and interactive (loading is already false) while the request for the new profile is in flight; toggling a stale rule sends its id to the new profile's endpoint.
- Impact: The user sees and can act on another profile's exclusion rules or skill-gap report. Toggles/deletes on stale rules fail with 404 (or, if ids collide, affect the wrong profile's data).
- Suggested check: Switch between two profiles with different exclusion rules and immediately toggle a rule before the GET resolves.

### [P3] Master-resume picker load failures are swallowed and presented as "no matching bullets"; persona exclusions are silently skipped
- Location: features/resume-builder/resume-studio.tsx:1724-1746 (`listBulletVariants().catch(() => [])` at :1732, `getPersonaExcludedItemKeys(...).catch(() => [])` at :1733), features/resume-builder/resume-studio.tsx:1519-1536 (personas list failure ignored)
- Confidence: medium
- Details: Only the career-profile fetch rejects into the toast. Variant-load and exclusion-load failures are converted to empty results, so the drawer renders "No matching verified bullets found" (or shows items the active persona excluded) with no error state. The persona list load is also silently ignored (`catch(() => undefined)`), hiding the whole persona UI.
- Impact: Users conclude they have no variants or that exclusions don't apply, and can insert a bullet that is excluded from the selected persona. No indication that a request failed or can be retried.
- Suggested check: Force `GET /api/profile/bullet-variants` to 500 and open the picker: it shows the empty-state copy, not an error.

### [P3] After restore/reset only part of the client state is refreshed
- Location: features/settings/backup-restore-panel.tsx:459-471 (restore success), features/settings/backup-restore-panel.tsx:509-522 (reset success), features/settings/settings-workbench.tsx:1790-1794 (onWorkspaceMutated), features/settings/settings-workbench.tsx:533-550 (Adzuna card loads once), features/settings/settings-workbench.tsx:1166-1170 (MCP data not refreshed)
- Confidence: medium
- Details: Restore/reset replace the SQLite database, then call `onWorkspaceMutated` (refreshes settings form, diagnostics, tasks) and `router.refresh()`. Client components keep their state: the Adzuna credential card, MCP status/token preview, hiring-agent draft list, and any other mounted panel still show pre-restore data. `router.refresh()` re-renders server components but does not reset client component state.
- Impact: The UI shows a mixture of old and restored data; acting on it writes old-workspace values into the restored database (e.g., "Remove credentials" on the stale Adzuna card deletes the restored credentials; running a diagnostic targets a draft that may no longer exist).
- Suggested check: Restore a backup with different Adzuna/MCP settings and observe the card/token preview still showing the old values until a hard reload.

### [P3] A second resume import can run while the first is still processing (drop zone stays active)
- Location: features/career-profile/import-review-panel.tsx:462-542 (handleFileUpload has no `importing` guard), features/career-profile/import-review-panel.tsx:1204-1215 (drop handler), features/career-profile/import-review-panel.tsx:1238-1256 (only the button is disabled)
- Confidence: medium
- Details: `importing` only drives the Choose-file button. Dropping another file while an AI-structuring import is in flight starts a second concurrent import: both create source documents and extracted facts, and both set `lastImportResult`/`selectedDocId`/`fetchedDocState` when they finish, so the slower response wins and the first import's suggestions/created counts are lost. There is no abort of the first request.
- Impact: Duplicate source documents and potentially duplicated extracted facts; the review panel may display the wrong import result. Likely with slow AI structuring, when users assume the drop didn't register.
- Suggested check: Drop a file, and while "Importing..." is shown drop a second one. Two source documents are created and the panel settles on whichever finishes last.

## Extensions of existing bugs (not new)

- None: `reviews/BUG_LIST.md` is currently empty, so there were no known bugs to extend.

## Not bugs / ruled out

- Partial profile header saves do not wipe other fields: `upsertProfile` merges each field against the existing row (`server/services/profile.ts:1276-1305`), so `saveInlineEdit`/`handleApplySuggestions` sending only a subset is safe.
- PDF preview object-URL lifecycle: no object URLs are created in these areas. `PdfPreviewViewer` renders pdfjs onto canvases and cleans up `PDFDocumentProxy`/`RenderTask` on change and unmount (`components/documents/pdf-preview-viewer.tsx:186-350`).
- Live-preview iframe `sandbox="allow-same-origin"` is not script-enabled; all interpolated resume text is HTML-escaped and the only raw markup is the fixed `<mark>` wrapper in `renderHighlightedHtml` (`features/resume-builder/types.ts:1187-1226`), so no XSS.
- `setEntityVerification`'s plural→singular fallback (`features/career-profile/api.ts:264-316`) is harmless: `normalizeProfileEntityType` accepts both forms (`server/services/profile.ts:508-541`).
- `extractCreatedId` key lists match every profile entity route response (`experience`, `project`, `achievement`, `skill`, `education`, `certification`, `language`).
- `fetchResumePdfPreview` header names match `buildPreviewPdfHeaders` (`server/documents/preview-cache.ts:309-319`).
- `gapAnalysis` and `flaggedIssues` on the client types are never produced by the server schema (`server/ai/schemas/resume-generation.ts:136-222`); dead fields, but no runtime misbehavior.

## Summary

- Counts by severity: P0 0 · P1 1 · P2 10 · P3 5 (16 new entries)
- Confidence: high that the P1/P2 save-path and contract findings are real (each traced through client, route and service); medium for the timing-dependent races (they need slow or reordered responses) and for the restore/refresh gap. All 21 assigned files were read; no area was skipped. I am medium-high confident this covers the substantial defects in these folders, with the caveat that the race findings depend on request timing that is hard to prove statically.
