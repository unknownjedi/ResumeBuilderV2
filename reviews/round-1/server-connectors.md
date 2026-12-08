# Round 1 - server connectors

Agent: server-connectors
Files reviewed: `server/connectors/**` - `utils.ts`, `types.ts`, `index.ts`, `adzuna/index.ts`, `ashby/index.ts`, `bamboohr/index.ts`, `breezy/index.ts`, `generic-careers/index.ts`, `greenhouse/index.ts`, `json-feed/index.ts`, `lever/index.ts`, `manual-import/index.ts`, `phenom/index.ts`, `rss-feed/index.ts`, `scrape-recipe/index.ts`, `smartrecruiters/index.ts`, `workable/index.ts`, `workday/index.ts`; registry wiring in `server/connectors/index.ts`.
Coverage: read every connector and the shared utils/types/registry in full, plus the supporting SSRF, rendered-HTML, worker source-fetch and source-config code needed to verify reachability. Read `docs/enterprise-careers-connectors.md` and `PARSER_BUILD_INSTRUCTIONS.md` for intent. I did not review the connector test files line by line (they are outside this area); I used them to confirm intended behavior where a finding depended on it. No source files were modified.

## New bugs

### [P1] rendered_dom scraping bypasses SSRF DNS validation (Playwright navigates any hostname that resolves privately)
- Location: server/connectors/scrape-recipe/index.ts:1625-1628 (validate page URL), 1632-1635 (render branch), 1559-1603 (fetchRenderedHtmlPage, render call at 1566); server/connectors/utils.ts:207-213; server/documents/rendered-html.ts:109-128 and 210-223; worker/handlers/index.ts:467; server/services/sources.ts:351-364
- Confidence: high on the mechanism; medium on exploitability in a given deployment
- Details: for `rendered_dom` recipes the connector never fetches through `safeFetchPublicUrl`; it calls `renderHtmlWithPlaywright()` directly. The only SSRF pre-check is `validateStaticOrConfiguredUrl(pageUrl, config)`, and that helper performs DNS resolution **only when `config.lookup` is supplied** (utils.ts:207-213). The production call path builds the connector config with `buildSourceConfigFromRow(sourceRow, db)` and no options (worker/handlers/index.ts:467), so `lookup` is undefined and only syntax/literal-IP checks run. `renderHtmlWithPlaywright` likewise only rejects non-http(s), credentials, `localhost`/`.local` and literal private IPs (`assertNavigableHttpUrl`, rendered-html.ts:109-128), and its route guard re-checks navigation requests with the same literal-only check (rendered-html.ts:213-223). A hostname such as `127-0-0-1.nip.io` (or any DNS name that resolves to 127.0.0.1 / 10.x / 169.254.x) therefore passes every check and is loaded by Chromium. The same gap applies to redirect hops (each navigation URL is only literal-checked) and to non-main-frame/subresource requests, which the route handler never inspects. The unit tests inject a `lookup` (tests/unit/scrape-recipe-connector.test.ts:61), which masks the production gap.
- Impact: a poisoned `scrape_config_json` row (CSV import is the normal path for these recipes) or a careers page that redirects can make the headless browser open internal/loopback services, and page JavaScript can then read and exfiltrate the responses. It also violates the documented rule that all fetching goes through `safeFetchPublicUrl` with DNS revalidation.
- Suggested check: a `rendered_dom` recipe whose URL hostname resolves to 127.0.0.1 (custom lookup or nip.io) with no `lookup` in the config; observe that Playwright is called with that URL instead of rejecting it, then repeat with a redirect from a public host to the same name.

### [P2] Next.js RSC extraction can scan an unbounded number of multi-megabyte windows (CPU hang)
- Location: server/connectors/scrape-recipe/index.ts:693-714 (RSC keyword loop), 594-626 (`balancedJsonArray`, scan bound at 600-602)
- Confidence: medium
- Details: the loop is `while (blobs.length < RECIPE_MAX_RSC_BLOBS)` but `blobs` only grows when a fragment parses. When `balancedJsonArray()` returns `null` (unbalanced/truncated array) nothing is added, so the loop continues to the next occurrence of the keyword for the whole flight text. Each call scans up to `RECIPE_MAX_BLOB_CHARS` (2,000,000) characters from its start. `flightText` is concatenated from the page's `self.__next_f.push` payloads and the page body is allowed up to `RECIPE_MAX_BYTES` (8 MiB), so a page containing thousands of `"jobs":[` occurrences without a balanced array costs thousands × 2M character steps - hundreds of millions to billions of iterations. There is no cap on the number of keyword occurrences tried and no progress requirement.
- Impact: one crafted/truncated careers page can pin the worker process (no per-task timeout exists in the worker) and block all discovery/source processing. It is reachable from ordinary `embedded_json` recipes, not just a hand-crafted config.
- Suggested check: feed `extractJsonBlobs` an 8 MiB HTML string containing `self.__next_f.push([1,"..."])` with repeated `"jobs":[` fragments that never close, and measure runtime; it should be bounded, not proportional to occurrences × 2M.

### [P2] Feed connectors claim complete snapshots for windowed RSS/JSON feeds, so jobs that roll off the feed are closed
- Location: server/connectors/rss-feed/index.ts:428-434; server/connectors/json-feed/index.ts:340-346; server/connectors/generic-careers/index.ts:697-709 (feed path via `normalizeFeedJob`)
- Confidence: medium
- Details: all three connectors do a single fetch and return `isCompleteSnapshot: true` unconditionally. RSS/Atom feeds and many JSON endpoints are windows (latest N items), not authoritative inventories. The worker ANDs this into `allPagesCompleteSnapshot` and `ingestSourceBatch` closes every source record missing from a complete batch (worker/handlers/index.ts:537-548, 708; server/services/jobs.ts:1680-1727). This is related to BUG-002/BUG-016 but a distinct root cause: nothing here is truncated by a cap - the connector simply assumes a feed window is the full board, so even a perfectly successful fetch closes still-open jobs once newer items push older ones out.
- Impact: recurring silent closure of still-open jobs from every windowed feed source; they disappear from the default job list until they reappear in the feed (if ever).
- Suggested check: ingest two RSS snapshots where the second feed simply omits the oldest item (feed window), and assert no source record is closed; a genuinely authoritative feed can opt in explicitly.

### [P3] SmartRecruiters falls back to the page length when `totalFound` is invalid, which can mark one page as complete
- Location: server/connectors/smartrecruiters/index.ts:227-233, 627-648
- Confidence: medium
- Details: `readPostingsPayload` substitutes `parsed.content.length` when `totalFound` is missing/not a finite number instead of treating the response as malformed. `fetch` then does `offset += items.length` and `offset >= totalFound` is immediately true, so `coveredTotal` is true and `isCompleteSnapshot` is true after page 1. A contract violation by the API (or a changed field name) is silently converted into "whole board covered".
- Impact: if the API ever omits/renames `totalFound`, a multi-page board is ingested as complete and unlisted postings are closed. It also hides the API change instead of surfacing a MALFORMED_RESPONSE.
- Suggested check: list response `{content:[...100 items...]}` without `totalFound` and a second page available; assert the connector does not return `isCompleteSnapshot: true` after the first page.

### [P3] Deferred detail enrichment never happens; the same leading slice is re-fetched on every run
- Location: server/connectors/workable/index.ts:307-310, 665; server/connectors/smartrecruiters/index.ts:382-385, 792; server/connectors/bamboohr/index.ts:267-270, 656; server/connectors/breezy/index.ts:255-258, 674; server/connectors/phenom/index.ts:467-469, 958-961
- Confidence: medium
- Details: when the detail cap is hit, the remaining items are tagged `detailDeferred` "for a later pass". No later pass exists anywhere in the repo (the flag is only written into `rawMetadata`). On the next refresh the targets are rebuilt in list order and the same first N are enriched again, so the tail never receives a description. Phenom's default cap is 150 out of boards that can be thousands of jobs.
- Impact: for large boards most jobs permanently have no description (and, for Workable/SmartRecruiters/BambooHR/Breezy, no detail-derived dates/location), even though the metadata claims enrichment is pending.
- Suggested check: a board with cap+1 jobs; run fetch twice and confirm the last job still has `detailDeferred: true` and no detail in both runs.

### [P3] `parseRecipeDate`'s epoch-seconds branch can never succeed
- Location: server/connectors/scrape-recipe/index.ts:905-919; server/connectors/utils.ts:271-281
- Confidence: high
- Details: the recipe parser accepts 10-13 digit numeric text and passes it to `parseEpochMsToIso`, but that helper rejects anything below 788,918,400,000 (1995-01-01) as "seconds passed instead of ms". Every 10-digit epoch (seconds) value is therefore rejected, and the fallback ISO/feed parsers also fail on a bare number. The code explicitly intends to support the 10-digit form (`/^\d{10,13}$/`), but only 12-13 digit millisecond values can ever pass.
- Impact: recipe items with epoch-second dates silently lose `employerPostedAt` (affects freshness sorting/filters), and the mismatch is invisible because no error is raised.
- Suggested check: recipe JSON with `posted_at: 1700000000`; assert `employerPostedAt` is the expected 2023-11-14 timestamp (currently null).

### [P3] JSON-LD JobPosting nested in an ItemList (or any non-`@graph` container) is not collected
- Location: server/connectors/generic-careers/index.ts:95-123
- Confidence: medium
- Details: `collectSchemaJobPostings` recurses into arrays and `@graph` only. A very common shape - `{"@type":"ItemList","itemListElement":[{"@type":"ListItem","item":{"@type":"JobPosting",...}}]}` - yields zero postings, so `extractStructuredJobsFromDocument` reports UNSUPPORTED_STRUCTURE even though valid JobPosting JSON-LD is present. The function already carries a `seen` set for cycle safety, so the limitation is the narrow recursion, not safety.
- Impact: valid JSON-LD career pages are rejected as unsupported and their sources stay failing/disabled; the jobs are lost to discovery.
- Suggested check: feed a document whose only JSON-LD is an ItemList wrapping one JobPosting and assert one extracted job.

## Extensions of existing bugs (not new)
- BUG-002 (scrape-recipe always claims a complete snapshot): same hardcoded `isCompleteSnapshot: true` also makes a capped `query_param` recipe look complete at server/connectors/scrape-recipe/index.ts:1757-1764 - already covered, no new entry.
- BUG-005 (scheduler omits feed source types): also visible from the connector side - `adzunaConnector.fetch` is effectively unreachable as a scheduled source because `createSource` rejects adzuna (server/services/sources.ts:432-438) and the scheduler omits rss/json/adzuna (worker/scheduler.ts:21-33).

## Not bugs / ruled out
- Adzuna `fetch` returning `isCompleteSnapshot: true` for a single search page: Adzuna cannot be created as a job source (`server/services/sources.ts:432-438`) and discovery ingests it with `isCompleteSnapshot: false` (`server/services/discovery.ts:1868-1878`), so the single-page claim is not reachable.
- Workable returning the same cursor when `nextPage` repeats (`workable/index.ts:530-538`): the unit test deliberately asserts this "stop instead of looping" behavior (tests/unit/workable-bamboohr-breezy-connectors.test.ts:321-351) and the worker bounds the outer loop at MAX_FETCH_PAGES = 50, so it is a bounded waste, not an infinite loop.
- Workday host handling: tenant/site are validated, every CXS URL is rebuilt from the allowlisted `*.myworkdayjobs.com` host, and `assertAllowedWorkdayUrl(response.url)` re-checks the final redirect hop - SSRF-safe as far as this connector is concerned.
- Phenom host handling: checked-in host allowlist plus a final-URL check; a poisoned CSV cannot steer it to an arbitrary host.
- `parseIso8601Date` calendar validation (`isValidCalendarDate` + `Date.UTC` round-trip) correctly rejects overflow dates like 2026-02-31 and timezone-less timestamps.
- BambooHR/Breezy redirect handling: both assert the final response host is the tenant host and map marketing-site redirects to NOT_FOUND, which matches the documented tenant behavior.

## Summary
- Counts: P0 0 - P1 1 - P2 2 - P3 4 (7 new)
- Confidence that this area has no further undiscovered bugs: medium (~60%). The new enterprise connectors are large and mostly well-guarded (allowlists, caps, per-item error markers); the main residual risk is in the browser-rendered path and in the completeness semantics, which I could only partially verify without running the suite.
