# Round 1 - features-discovery-apps

Agent: features-discovery-apps

Files reviewed:
- features/job-discovery/** (api.ts, capture.ts, discover-workbench.tsx, duplicate-review-dialog.tsx, job-detail-page-client.tsx, job-detail-view.tsx, manual-import-dialog.tsx, quick-capture-dialog.tsx, remember-mismatch-dialog.tsx, types.ts, watchlist-panel.tsx)
- features/job-sources/** (api.ts, csv-import-dialog.tsx, sources-manager.tsx, types.ts)
- features/applications/** (api.ts, answer-bank-panel.tsx, applications-workbench.tsx, confirm-applied-dialog.tsx, cover-letter-answers-panel.tsx, interview-panel.tsx, offer-panel.tsx, types.ts)
- features/overview/** (api.ts, overview-workbench.tsx, types.ts)

Coverage: read every component/handler in full, plus the untracked CSV import dialog and all working-tree diffs in this area. Cross-checked client parsers against the routes they call (app/api/jobs/preview, app/api/duplicates/auto-resolve, app/api/sources/{import-csv,scan-all,scan-due,[id]/repair}, app/api/jobs) and against the server serializers they depend on. Type-only declaration regions of the large types.ts files were skimmed; every normalizer that runs at runtime for the reviewed components was read. No builds or typechecks were run (read-only review).

## New bugs

### [P2] Overview's debounced SSE refresh fires with a stale search-profile closure and overwrites the newly selected profile's data
- Location: features/overview/overview-workbench.tsx:557-564 (timer + scheduleOverviewRefresh), features/overview/overview-workbench.tsx:539-555 (fetchOverview captures activeProfileId), features/overview/overview-workbench.tsx:566-572 (cleanup only on unmount), features/overview/overview-workbench.tsx:727 (SSE effect deps)
- Confidence: high
- Details: `scheduleOverviewRefresh` is a `useCallback` that closes over `fetchOverview`, which in turn closes over `activeProfileId`. When the profile changes, the SSE effect resubscribes with a fresh callback, but a timeout already pending in `overviewRefreshTimerRef` is not cleared (the cleanup effect at 566-572 has `[]` deps and only runs on unmount). The pending timer therefore calls the *old* `fetchOverview`, and its `setOverview(data)` (line 545) has no request-identity guard, so it overwrites the response of the `[activeProfileId]` effect (lines 615-635). Contrast with features/job-discovery/discover-workbench.tsx:373-393, which deliberately stashes the latest callbacks in refs for exactly this timer.
- Impact: switch the Strategy selector within ~2.5s of a job/source/scan SSE event (likely while a scan is running) and the Overview silently reverts to the previous profile's recommendations, counts and scan status while the selector shows the new profile. Loading/error state can also be flipped by the stale request.
- Suggested check: throttle the network, trigger a `resource.updated` event, immediately switch the profile in the header selector, and inspect the `searchProfileId` of the last `/api/overview` request and the profile name rendered against the recommendation list.

### [P2] Manual-import link preview has no abort or request-identity guard, so late responses overwrite newer input (and survive dialog close)
- Location: features/job-discovery/manual-import-dialog.tsx:120-162 (handleFetchDetails), features/job-discovery/manual-import-dialog.tsx:164-170 (auto-fetch effect), features/job-discovery/manual-import-dialog.tsx:95-100 (close resets form), features/job-discovery/manual-import-dialog.tsx:204 (reset before onOpenChange)
- Confidence: high
- Details: `handleFetchDetails` awaits `previewJobLink(trimmedUrl)` and then unconditionally writes title/company/location/workplace/employment/description (lines 138-152). There is no `AbortController`, no "latest request" ref and no `active` flag. Two failure modes: (a) fetch A is in flight, the user edits the URL to B and fetches again; if A resolves last, the fields show A's posting while the URL field contains B; (b) the user closes the dialog while a fetch is in flight - `handleOpenChange` calls `resetForm()` (lines 95-98), but the pending promise still resolves and repopulates the form, so reopening the dialog shows metadata for a URL that was never entered in the new session. The auto-fetch effect (164-170) makes (a) more likely because it starts a request without user intent.
- Impact: the user can import a job whose description/company/title come from a different posting than the URL shown, or see ghost data after cancel/reopen.
- Suggested check: use a slow network profile, fetch URL A, immediately change the URL to B and fetch again; also close the dialog mid-fetch and reopen it.

### [P2] Application-scoped child panels keep local state across application switches (no key/reset)
- Location: features/applications/applications-workbench.tsx:1138-1150 (InterviewPanel/OfferPanel rendered without `key`), features/applications/interview-panel.tsx:82-86 (formOpen/form), features/applications/interview-panel.tsx:88-108 (load effect; `loadedAppId` set in finally), features/applications/interview-panel.tsx:374-381 (renders previous rounds on error), features/applications/offer-panel.tsx:150-152 (formOpen/editingId/form), features/applications/offer-panel.tsx:156-175 (same load/finally pattern), features/applications/offer-panel.tsx:550-557 (renders previous offers on error), features/applications/cover-letter-answers-panel.tsx:192-202 + 312-379 + 1174-1176 (PDF preview bytes/error not cleared when application changes)
- Confidence: high
- Details: When `selectedApplication` changes, React reuses the same component instances because the parent renders the same element types at the same positions with no `key`. Consequently: an open "Add round" form (interview) or an open offer edit form stays open, with the previous application's typed values; saving creates the interview round on the *new* application (`createInterviewRound(applicationId, ...)`) or sends `updateOffer(newAppId, oldOfferId, ...)`. Also, `loading` is `loadedAppId !== applicationId` and `loadedAppId` is set in `finally` even on error, so after a failed load for application B the `rounds`/`offers` arrays still hold application A's records and are rendered under B. In CoverLetterAnswersPanel, switching applications while the PDF preview tab is open keeps showing the previous application's rendered cover-letter PDF (and its error) until the new preview resolves.
- Impact: cross-application writes (an interview round created on the wrong application), editing an offer that belongs to another application (404 or wrong target), and displaying another application's interviews/offers/PDF after a load error.
- Suggested check: open the offer edit form on application A, click application B in the left list, and press "Save changes"; make B's list request fail to see A's records under B; switch applications in PDF preview mode.

### [P2] Preview-then-import loses employer posted date, salary and real apply URL that the URL-only import would have captured
- Location: features/job-discovery/manual-import-dialog.tsx:137-152 (only a subset of preview fields is applied), features/job-discovery/manual-import-dialog.tsx:172-212 (submit sends the previewed description), features/job-discovery/api.ts:157-176 (importManualJob payload whitelist), features/job-discovery/types.ts:340-347 (ImportJobInput has no salary/posted date/canonical/apply URL fields), server/connectors/manual-import/index.ts:365-372 (server short-circuits to the text path whenever a description is present)
- Confidence: medium
- Details: `previewJobLink` returns title/company/location/workplace/employment/description *and* `employerPostedAt`, `salaryMin/Max/Currency/Period`, `canonicalUrl`, `applyUrl` (features/job-discovery/api.ts:264-298). The dialog applies only the first group; the import payload has no fields for the rest. On import, because the dialog now sends the auto-filled `descriptionText`, `parseManualJobImport` takes the `hasDescription` branch and never fetches the URL, so it cannot re-derive the posted date, salary or apply URL. Importing the same URL without clicking "Fetch details" takes the URL-fetch path and preserves them. So using the new feature yields a strictly poorer record than not using it.
- Impact: jobs imported through the new paste-link/fetch flow silently lose salary and employer posted date (affecting freshness labels and date filters) and get `applyUrl = canonicalUrl` instead of the real apply URL. The user never sees these fields in the dialog, so the loss is silent.
- Suggested check: import one URL without previewing and the same URL after "Fetch details"; compare `employer_posted_at`, salary columns and `apply_url` on the resulting jobs.

### [P3] "Posting date unknown" filter is a no-op
- Location: features/job-discovery/discover-workbench.tsx:916, features/job-discovery/api.ts:47-63, app/api/jobs/route.ts:31
- Confidence: high
- Details: The Select offers `unknown_only`, but `listJobs` only maps `24h/3d/7d/30d` (to `postedSince`) and `known_only` (to the epoch). `unknown_only` falls through and no query parameter is sent, so it is identical to "Any date". The route only accepts `postedSince` (a lower bound), so the filter could not be expressed even if sent.
- Impact: misleading filter; the user cannot isolate postings with no posted date, and the list silently ignores their choice.
- Suggested check: select "Posting date unknown" and compare the request URL and result count with "Any date".

### [P3] Application inspector ignores the pipeline status filter
- Location: features/applications/applications-workbench.tsx:226-238 (selectedApplication resolution), features/applications/applications-workbench.tsx:764-837 (filtered list)
- Confidence: medium
- Details: `selectedApplication` resolves `selectedId` against the full `applications` array and only falls back to `filteredApplications` when the id is absent. After selecting an application and switching the status tab, the left list is filtered but the right inspector keeps showing (and acting on) an application that is not in the list; no row is highlighted.
- Impact: e.g. the "Offers" tab is active while the inspector shows a "Preparing" application; status changes, "Mark as applied" and exports then target a hidden application.
- Suggested check: select an application, switch to a different status tab; observe the inspector does not change.

### [P3] Optimistic rollbacks restore a whole-list snapshot and clobber concurrent updates
- Location: features/job-discovery/discover-workbench.tsx:456-489 + 562-566, features/overview/overview-workbench.tsx:829-866, features/job-discovery/watchlist-panel.tsx:196-214
- Confidence: high (mechanism)
- Details: Each action snapshots the entire list (`previousJobs`, `previous` overview, `previous` watchlist) before awaiting the request and restores that snapshot on failure. Per-row pending flags only serialize actions on the same row, so two actions on different rows can overlap; if the second fails, the first's successful optimistic change is reverted too (and any SSE refresh that landed meanwhile is also discarded by the snapshot restore). The watchlist switch additionally has no busy guard, so two quick toggles can resolve out of order and the last response wins regardless of the user's last action.
- Impact: rows reappear or toggles flip back although the server persisted them; the UI is inconsistent until the next refresh/SSE event.
- Suggested check: make one request fail (network throttle/abort), fire two row actions quickly, and observe the successful one being reverted when the other fails.

### [P3] Applications SSE handler refetches the whole list on every `resource.updated` event of any resource type
- Location: features/applications/applications-workbench.tsx:190-204
- Confidence: high
- Details: The condition is `resourceType === "application" || eventType === "resource.updated"`. The second clause matches job/source/resume updates too, and each call runs `loadApplications()`, which also bumps `detailRefreshNonce` and triggers `getApplication` for the selected id (lines 133-156, 357-371). During a source scan or discovery run this produces an unbounded stream of `/api/applications` + `/api/applications/:id` requests, with no in-flight guard, so overlapping responses can also land out of order.
- Impact: request storm and UI churn during scans; stale list briefly overwriting a newer one.
- Suggested check: count `/api/applications*` requests while a source scan runs and compare with the targeted handlers in overview-workbench.tsx.

### [P3] Sources pagination index is only clamped at render time, so the view can jump back to a stale page
- Location: features/job-sources/sources-manager.tsx:794-802 (boundedSourcePage derived), features/job-sources/sources-manager.tsx:1474-1523 (footer uses bounded value but handlers use raw sourcePage)
- Confidence: medium
- Details: `sourcePage` state is never corrected when the filtered list shrinks (deletions) - only `boundedSourcePage` is clamped for display. If the user is on page 2, deletes enough sources to drop to one page (view shows page 1), and the list later grows again (add source, SSE refresh, CSV import without the reset), `boundedSourcePage = min(sourcePage, pageCount-1)` snaps back to the old page 2.
- Impact: unexpected page jump after deleting and then adding/refreshing sources.
- Suggested check: with ~30 sources go to page 2, delete 6, then add 2 sources and observe the jump back to page 2.

### [P3] Discover job list can be overwritten by an in-flight quiet fetch started under older filters
- Location: features/job-discovery/discover-workbench.tsx:235-277 (fetchJobs has no request guard), features/job-discovery/discover-workbench.tsx:279-324 (filter effect has an `active` guard), features/job-discovery/discover-workbench.tsx:384-393 (timer invokes fetchJobs)
- Confidence: medium
- Details: The filter-change effect cancels its own stale responses via `active`, but `fetchJobs` (used by the 2.5s SSE timer and the Refresh button) writes `setJobs/setTotalJobs/setPendingDuplicateCount` unconditionally. If a filter change happens while a quiet fetch is in flight, the older response can resolve last and replace the correctly filtered list; its `finally` also clears `loading` for the newer request.
- Impact: the ledger shows results for the previous filter while the controls show the new one, until the next event/refresh.
- Suggested check: throttle responses, trigger an SSE refresh, change a filter during the request, and delay the older response.

## Extensions of existing bugs (not new)

- None: reviews/BUG_LIST.md has no entries yet, so nothing to extend.

## Not bugs / ruled out

- `hardenSanitizedHtml` (features/job-discovery/job-detail-view.tsx:117-175): robust - recurses before unwrapping disallowed tags, removes event handlers/all attributes except http(s) href on links, and re-relabels anchors. No XSS bypass found.
- `/api/jobs/preview` accepting a URL-only body: `ManualJobImportSchema`'s refine (server/services/jobs.ts:149-158) explicitly allows `url` alone; the client payload matches.
- Cover-letter PDF preview effect (features/applications/cover-letter-answers-panel.tsx:312-379): correctly debounces, aborts on cleanup, and ignores aborted resolutions - no stale response bug here (only the cross-application reset issue noted above).
- `jobLinkPrefill` lifecycle in features/job-discovery/discover-workbench.tsx:1328-1339: cleared on close and consumed by the dialog; no stale prefill across opens.
- CSV import summary contract (features/job-sources/api.ts:59-176 vs server/services/source-csv-import.ts:16-37 and app/api/sources/import-csv/route.ts): field names and statuses match; `enabled` defaults correctly on both sides.
- Auto-resolve contract (features/job-discovery/api.ts:427-483 vs server/services/jobs.ts:3398-3408): result shape matches.
- Bulk scan contract (features/job-sources/api.ts:201-248 vs server/services/sources.ts:1035-1105): `enqueued/deduplicated/skipped/failed` match.
- Default `matchStatus=eligible` hiding unanalyzed jobs in Discover: the empty-state copy (features/job-discovery/discover-workbench.tsx:1013-1028) explicitly instructs switching to "All matches", so this reads as an intentional default rather than a defect.
- `previewJobLink` only sets workplace type when not "unspecified": a second fetch can leave a previous non-unspecified value - same stale-response root cause as the P2 entry above, not a separate bug.

## Summary

- Counts: P0 0, P1 0, P2 4, P3 6 (10 new bugs)
- Confidence that this area has no further undiscovered bugs: medium. All changed/untracked files in this area were reviewed end-to-end and the new client/server contracts were cross-checked; the main residual risk is in the large type-normalization files (job-discovery/types.ts, applications/types.ts, overview/types.ts) where only runtime-used normalizers were read deeply, and in races that require specific interleavings to observe.
