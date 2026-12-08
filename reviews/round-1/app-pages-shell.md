# Round 1 - app pages, workspace shell, UI primitives and shared resume modules

Agent: app-pages-shell

Files reviewed: app/layout.tsx; app/(workspace)/layout.tsx; app/(workspace)/page.tsx; app/(workspace)/discover/page.tsx; app/(workspace)/jobs/[id]/page.tsx; app/(workspace)/applications/page.tsx; app/(workspace)/profile/page.tsx; app/(workspace)/resumes/page.tsx; app/(workspace)/resumes/[id]/page.tsx; app/(workspace)/search-profiles/page.tsx; app/(workspace)/settings/page.tsx; components/shell/{workspace-shell,workspace-context,sse-provider,command-palette,notification-bell,nav-items}.tsx|ts; components/ui/{dialog,drawer,select,toast,tabs,accordion,switch,input,textarea,button,badge,skeleton,cn}.tsx|ts; components/motion/{motion-provider,page-transition}.tsx; components/documents/pdf-preview-viewer.tsx; shared/resume-pages.ts; shared/resume-templates.ts.

Coverage: all 11 app files, all 22 component files and both shared modules were read end-to-end. Supporting files read only to verify contracts: app/api/notifications/route.ts, app/api/notifications/[id]/route.ts, app/api/jobs/route.ts, app/api/backup/route.ts, app/api/search-profiles/route.ts, app/api/events/route.ts, server/services/jobs.ts (searchJobs), server/services/notifications.ts, server/documents/resume-renderer.ts, server/ai/resume-content-budget.ts, server/ai/schemas/resume-generation.ts, proxy.ts, features/applications/applications-workbench.tsx (initialApplicationId handling), features/settings/settings-workbench.tsx (Tabs), features/overview (active profile + settings links), node_modules/next route matching docs/source and Radix Toast/DismissableLayer sources. Not reviewed (owned by other agents): features/** implementations, server/**, worker/**, tests/**, scripts/**. Nothing was executed (review-only), so browser-behaviour claims (SSE/bfcache, pdf.js) are static-analysis only.

## New bugs

### [P2] Application notifications link to a route that does not exist (`/applications/<id>` -> 404)
- Location: components/shell/notification-bell.tsx:136-138 (default branch of `notificationHref`, used by due_followup, stale_application, interview_scheduled, offer_deadline); route set: app/(workspace)/applications/page.tsx (no `[id]` segment anywhere under app/(workspace)/applications).
- Confidence: high
- Details: server/services/notifications.ts emits these kinds with `resourceType: "application"` and `resourceId` = application id (lines 218-227, 268-277, 319-328, 369-378). The bell builds `/applications/${resourceId}`. The only applications route is `/applications`, and it explicitly supports deep-linking via the `applicationId` search param (app/(workspace)/applications/page.tsx:4-16), which ApplicationsWorkbench consumes and re-selects on prop changes (features/applications/applications-workbench.tsx:142-188). No rewrite/interception route exists (next.config.ts has no rewrites; proxy.ts only sets headers).
- Impact: clicking any follow-up/stale/interview/offer notification navigates to a Next 404 page (outside the workspace shell) instead of opening that application; the item is still marked read by the onClick. The notification's main action is broken.
- Suggested check: create a due follow-up, open the bell, click the notification: assert the URL is `/applications?applicationId=<id>` and the application is selected, not a 404.

### [P2] SSE leader survives a bfcache restore with a closed EventSource and keeps claiming leadership
- Location: components/shell/sse-provider.tsx:457-465 (`pagehide` reuses the unload handler), 319-328 (heartbeat interval), 379-381 (lower-id heartbeat makes the receiver relinquish), 189-202 (`closeEventSource` also clears the pause timer), 469-481 (cleanup only on real unmount; no `pageshow` handler).
- Confidence: medium
- Details: `pagehide` also fires with `persisted: true` when the page enters the back/forward cache. The handler posts `resign` and closes the EventSource, but leaves `leaderActive === true` and the heartbeat interval running. When the page is restored there is no `pageshow` handler to reopen the stream, while the heartbeat resumes advertising this tab as leader with the last `connectionState` (usually "connected"). Any other tab that is leader sees `msg.leaderId < tabId` and calls `relinquishLeadership()` (lines 379-381), closing its own EventSource too. Because `closeEventSource()` cleared `disconnectPauseTimer`, the "paused" fallback polling never starts either. Reachability depends on the browser keeping the page in bfcache despite the open EventSource/`beforeunload` listener; that is why confidence is medium.
- Impact: after a back/forward navigation, live updates can silently stop for every tab (status pill still says "Live"), so task completions and resource invalidations are missed until a reload. If the restored tab has a higher id it relinquishes and nothing breaks, so it is id-order dependent.
- Suggested check: two tabs; make the lower-id tab enter bfcache (navigate away and back), then emit a task event from the other tab: assert the pill/subscribers still receive events, or that a `pageshow` handler reopens EventSource and re-elects.

### [P3] `/settings?tab=sources` deep links never open the Job Sources tab
- Location: components/shell/notification-bell.tsx:128 (source_failure notification); app/(workspace)/settings/page.tsx:5 (renders `<SettingsWorkbench />` with no searchParams); features/settings/settings-workbench.tsx:1903 (`<Tabs defaultValue="ai">`, no search-param read); same dead link produced by features/overview/overview-workbench.tsx:1079,1600 and features/overview/types.ts:701.
- Confidence: high
- Details: every producer points at `/settings?tab=sources`, but no component calls `useSearchParams` (grep over features/**/*.tsx returns nothing) and the settings page never forwards `searchParams`. The Tabs is uncontrolled with default "ai", so the query string is ignored.
- Impact: clicking a source-health notification or an Overview "review sources" link lands on the AI Provider tab; the user has to find Job Sources manually. The source id is also dropped, so even a fixed tab could not focus the failing source.
- Suggested check: click a source_failure notification and assert the "Job Sources" tab panel is the selected one.

### [P3] Job detail pages highlight "Overview" in the nav and title
- Location: components/shell/nav-items.ts:68-76 (`resolveNavItem` fallback), components/shell/workspace-shell.tsx:152 (`activeRoute = resolveNavItem(pathname)`), 247-249 (top-bar `h1`).
- Confidence: high
- Details: the job detail route is `/jobs/[id]` (app/(workspace)/jobs/[id]/page.tsx) but no nav item has that prefix (the jobs entry is `/discover`). `resolveNavItem` therefore returns `PRIMARY_NAV_ITEMS[0]` (Overview): the sidebar marks Overview with `aria-current="page"` while the user is on a job, and the header title reads "Overview". Any unknown route (including 404s inside the group) gets the same wrong state.
- Impact: misleading navigation state and page title; users lose their place when opening a job from Discover.
- Suggested check: navigate to `/jobs/<uuid>` and inspect `aria-current` on the rail plus the header `h1`; expected Discover/Job detail, not Overview.

### [P3] Dynamic route params are decoded twice
- Location: app/(workspace)/jobs/[id]/page.tsx:9 (`decodeURIComponent(id)`), app/(workspace)/resumes/[id]/page.tsx:11 (`decodeURIComponent(id)`).
- Confidence: high
- Details: App Router dynamic params are already percent-decoded before reaching the page (node_modules/next/dist/shared/lib/router/utils/route-matcher.js:19 calls `decodeURIComponent` on each match). Decoding again corrupts ids that legitimately contain `%` and throws `URIError: URI malformed` for a stray `%`.
- Impact: `/jobs/%25` (param `"%"`) or `/resumes/%25` crashes the route with a URIError (no error boundary exists in app/), and `/jobs/abc%2520def` is looked up as `abc def` instead of `abc%20def`. Normal UUID ids are unaffected, so blast radius is limited to crafted/legacy URLs.
- Suggested check: request `/jobs/%25` and `/resumes/%25`: expect a not-found state, currently a 500/URIError; request `/jobs/abc%2520def` and compare the id passed to the client with the raw path segment.

### [P3] SSE leader failover drops events emitted during the takeover gap
- Location: components/shell/sse-provider.tsx:217-300 (`openLeaderEventSource`), 246-248 (`ready` only calls `markConnected`), 302-330 (`becomeLeader`); server side: app/api/events/route.ts:149-152 (no `Last-Event-ID` -> cursor starts at latest, nothing replayed).
- Confidence: medium
- Details: a follower that becomes leader creates a brand-new EventSource. EventSource cannot send a custom `Last-Event-ID` for a new connection, so the server starts at the latest cursor and only emits `ready`; the client's `ready` handler does not emit `reset`/`poll` to subscribers. Events emitted between the old leader's last delivery and the takeover are therefore never delivered to anyone.
- Impact: subscribers that rely on task/resource events (resume studio, discover, sources manager, applications) can stay stale after a leader change - e.g. a task that succeeded during the gap never invalidates the view - until a manual reload or the 30s paused-poll (which only runs if the connection stays down).
- Suggested check: two tabs, kill the leader while a task is running, let the task finish, assert the surviving tab refetches when it gains leadership (currently it does not).

### [P3] Notification polling can overwrite fresher state after read/dismiss
- Location: components/shell/notification-bell.tsx:182-214 (`load`/`applyPayload`, no sequencing or abort), 232-254 (45s interval + focus + visibility triggers), 277-283 (open), 303-344 (mark-read/dismiss/mark-all then `load(false)`).
- Confidence: medium
- Details: every trigger starts an independent GET and whichever resolves last wins. A poll started before a PATCH/DELETE can resolve after the post-mutation reload and restore the pre-mutation `items`/`unreadTotal`; likewise a slow first response can clobber a faster newer one. There is no request generation counter, abort, or "only apply latest" guard.
- Impact: a notification the user just read/dismissed reappears (and the badge count goes back up) for up to the next 45s poll; the list can flicker between stale and fresh data.
- Suggested check: delay GET /api/notifications by 2s, click "mark read" during the in-flight poll, and observe the item reappear after the poll resolves.

## Extensions of existing bugs (not new)

- None: the current reviews/BUG_LIST.md has no entry for notification deep links, settings tab params, workspace nav resolution, dynamic-param decoding, SSE lifecycle/failover or notification request races (checked the full list at write time, including the entries added by other round-1 reviewers).

## Not bugs / ruled out

- Command palette Escape while the backup confirmation is open closes the whole dialog: Radix registers its Escape listener on document in the capture phase (@radix-ui/react-use-escape-keydown), so the input's React bubble handler (command-palette.tsx:339-346) cannot preventDefault in time. The outcome is benign (no backup is created), so not counted as a defect.
- `useSyncExternalStore` for the Cmd-K label and BroadcastChannel detection (workspace-shell.tsx:41-47, sse-provider.tsx:118-122): server snapshots are provided, so no hydration mismatch; the label swaps after hydration as intended.
- `useReducedMotion()` returning a different value on server and client (page-transition.tsx:19): motion applies `initial` styles on mount, not in the SSR output, so it does not cause a hydration mismatch.
- Toast duration (toast.tsx:74): Radix Toast Root resolves `durationProp || context.duration`, so `undefined` falls back to the provider's 5000ms - toasts do auto-dismiss.
- `getResumeTemplateDefinition` non-null assertion (resume-templates.ts:193): `DEFAULT_RESUME_TEMPLATE_ID` ("ats-modern") is in the catalog, so the fallback can never be undefined.
- Template page estimator (resume-pages.ts:88-107): compared against the Chromium renderer's margins/font math it is systematically conservative (~4-13% fewer lines per page), but the paper factor (A4 1.04), margin bonus (compact +4, relaxed -4) and font/line-height divisors all move in the correct direction. It is a documented heuristic shared with the AI budget, not a wrong calculation.
- Workspace header profile Select (workspace-shell.tsx:256-273): `activeProfileId` is validated against the fetched list in the same batched state update that sets the list, so the trigger never holds a value missing from its items (except for the pre-fetch frame where the placeholder link is shown).
- SSE leader election (sse-provider.tsx:332-455): claim/heartbeat tie-breaks converge on the lowest tab id; the rare mutual-relinquish leaves at most a ~5s leaderless window that the lease monitor recovers.
- Toast `dismiss()` leaves a closed item in state (toast.tsx:44-48): latent API wart, but no caller uses `dismiss` (grep), so there is no runtime impact today.
- pdf-preview-viewer render cancellation (pdf-preview-viewer.tsx:263-349): tasks are cancelled on cleanup and RenderingCancelledException is ignored; the only residual is a possible stale `renderingPages=false` from an old run (cosmetic indicator), not a data or memory bug.

## Summary

- Counts by severity: P0 0, P1 0, P2 2, P3 5 (7 new findings).
- Confidence that this area has no further undiscovered bugs: medium-high (~75%). The app pages are thin and every component/shared file was read fully, so the main risk left is browser-only behaviour (bfcache/EventSource, BroadcastChannel election, pdf.js rendering) that static reading cannot fully exercise, plus interaction bugs that live in the feature components consuming these shared pieces (owned by other reviewers).
