# Parser Build Instructions — Make Every Career Link in the Dataset Fetchable

> **For the implementing agent:** Build the app-side parser so it can import and
> automatically fetch jobs from all companies in
> `product_companies_sde_india.csv` / `.xlsx` (3,248 companies).
> This document is the complete handoff. The dataset side is already done;
> **you own all app-code changes**. Do not change the dataset column names.
> Do not scrape LinkedIn/Naukri or arbitrary HTML (existing product rule).

---

## 0. Why this is needed (root cause, verified in code)

- `server/services/source-csv-import.ts` imports a CSV with `company_name` +
  `careers_page`, and derives the source type **only from the careers_page host**:
  Greenhouse/Lever/Ashby board hosts → native connector; **everything else →
  `generic_career_page`**.
- The generic connector (`server/connectors/generic-careers/index.ts`) only
  parses Schema.org `JobPosting` JSON-LD or RSS/Atom. Branded `company.com/careers`
  pages usually have neither → `UNSUPPORTED_STRUCTURE`.
- Most dataset `careers_page` values were branded/guessed URLs, so most imports
  defaulted to generic, and guessed paths produced the observed
  `ACCESS_DENIED (403)` / `NOT_FOUND (404)` errors.
- **Fix strategy (data-driven, no guessing at fetch time):** the dataset now
  carries, per company, the *verified* platform, board identifier, and exact
  fetch endpoint. Your job is to make the importer + connectors consume those
  fields instead of re-deriving everything from the branded URL.

## 1. Read first (existing contract — reuse, do not reinvent)

| File | What to take from it |
|---|---|
| `server/connectors/types.ts` | `ConnectorSourceType`, `SourceConfig`, `NormalizedJob`, `ConnectorErrorCode`, `sanitizeJobHtml()` |
| `server/connectors/index.ts` | Connector registry — register any new connector here |
| `server/connectors/{greenhouse,lever,ashby,generic-careers,rss-feed,json-feed,adzuna,manual-import}/index.ts` | Existing `validate/fetch/normalize` implementations to reuse/audit |
| `server/services/source-csv-import.ts` | Current CSV import (`resolveSourceType`, `buildCsvConfig`) — this is what you extend |
| `server/services/sources.ts` | `SOURCE_REFRESH_RULES`, `FETCHABLE_SOURCE_TYPES`, source validation/upsert, approval flow |
| `server/db/schema/jobs.ts` | `SourceType` enum + `job_sources` table (`source_type`, `source_identifier`, unique index on type+identifier) |
| `server/connectors/utils.ts`, `server/security/ssrf.ts` | `safeFetchPublicUrl` + SSRF rules — ALL fetching must go through these |
| `personal-job-copilot-spec-v2.0.md` (search "Company-to-ATS-Board Resolver") | Product intent: resolve canonical ATS boards / JSON-LD / RSS; daily `discovery.scan` |
| `tests/unit/slice3-discovery.test.ts` | Existing connector normalization tests — follow this fixture pattern |
| `data/fetch_verification/probe.py` | Reference implementation of the resolver used to verify the dataset (port its logic to TS; do not shell out to Python) |

## 2. Dataset contract

### 2.1 Files
- `product_companies_sde_india.csv` / `.xlsx` — 3,248 companies. Original columns
  (company_name, category, size_tier, employee_count_approx, headquarters,
  india_hiring_locations, company_homepage, careers_page, product_summary,
  pay columns, pay_source, notes) **plus the fetch columns below**, inserted
  before `location_priority`, then `location_priority`, `remote_ist`.
- `product_companies_sde_india_summary.md` — counts by verification status/platform.

### 2.2 New columns (exact header names — importer reads these)

| Column | Meaning | Example |
|---|---|---|
| `detected_platform` | True ATS/careers platform found during verification | `greenhouse`, `lever`, `ashby`, `smartrecruiters`, `workday`, `icims`, `successfactors`, `taleo`, `phenom`, `workable`, `bamboohr`, `breezy`, `jazzhr`, `branded` |
| `app_source_type` | Mapped to your current `ConnectorSourceType` where a connector exists; otherwise `manual` | `greenhouse` … `manual` |
| `source_identifier` | ATS board slug/site id (may be empty for branded pages) | `adyen`, `1password` |
| `fetch_method` | `ats_api` \| `json_ld` \| `rss` \| `atom` \| `unsupported` \| `manual` | `ats_api` |
| `fetch_url` | Exact endpoint to poll (API URL template already instantiated, or the page/feed URL) | `https://boards-api.greenhouse.io/v1/boards/adyen/jobs?content=true` |
| `ats_board_url` | Canonical public board page URL, if ATS | `https://job-boards.greenhouse.io/adyen` |
| `careers_page_final_url` | careers_page after redirects (verified final URL — use this, not the guessed original) | `https://careers.adyen.com/` |
| `verification_status` | `verified` \| `pattern_inferred` \| `unsupported_structure` \| `access_denied_403` \| `not_found_404` \| `network_error` \| `manual_only` | `verified` |
| `http_status` | HTTP status observed when probing `careers_page` (blank = network error / not applicable because API verified) | `200` |
| `json_ld_present` | `yes` / `no` / `unknown` — Schema.org JobPosting JSON-LD on the final page | `no` |
| `rss_feed_url` | RSS/Atom alternate feed URL if present on the page | … |
| `sample_listing_count` | Live listings observed at verification time (evidence the endpoint works; may be `0` legitimately) | `247` |
| `app_supported` | `yes` if a current app connector can fetch it, else `no` | `yes` |
| `fetch_config_json` | Full per-company JSON (schema §2.3). Parse it; fall back to host-derivation if absent/invalid. | see §2.3 |

### 2.3 `fetch_config_json` schema (one JSON object per row, compact string)

```json
{
  "companyName": "Adyen",
  "sourceType": "greenhouse",
  "detectedPlatform": "greenhouse",
  "sourceIdentifier": "adyen",
  "baseUrl": "https://job-boards.greenhouse.io/adyen",
  "displayName": "Adyen",
  "appSupported": true,
  "fetch": {
    "method": "ats_api",
    "endpoint": "https://boards-api.greenhouse.io/v1/boards/adyen/jobs?content=true",
    "boardPageUrl": "https://job-boards.greenhouse.io/adyen",
    "fallback": null
  },
  "verification": {
    "status": "verified",
    "httpStatus": 200,
    "finalUrl": "https://careers.adyen.com/",
    "verifiedAt": "2026-12-06",
    "jsonLdPresent": false,
    "rssFeedUrl": null,
    "sampleListingCount": 247
  }
}
```

Field rules:
- `sourceType` = value of `app_source_type` (current app enum). For platforms
  with no connector yet it is `"manual"` **and** `appSupported:false`, while
  `detectedPlatform` + `fetch.endpoint` still record the truth — that is how a
  future connector finds its companies (query `configJson.detectedPlatform`).
- `fetch.method ∈ ats_api | json_ld | rss | atom | unsupported | manual`.
- `fetch.fallback` = `{"method": "...", "endpoint": "..."}` or `null`
  (e.g. ats_api primary with a JSON-LD page as fallback).
- `verification.status` uses the enum in §2.2. `verified` means: the ATS API
  returned a job list, **or** the final page contained JobPosting JSON-LD,
  **or** an RSS/Atom feed was found. `pattern_inferred` means the platform was
  detected from URL/page signals but the endpoint was bot-walled (403) during
  dataset verification — your server-side validate fetch gets one chance to
  confirm it (different IP/UA may succeed).

### 2.4 Job field mapping per source type → `NormalizedJob` (existing types.ts)

The mapping is determined by `sourceType` (your connectors already implement
the first four — audit, don't rewrite):

| sourceType / method | Title | Description | Location | Dates | URLs | External ID |
|---|---|---|---|---|---|---|
| `greenhouse` (ats_api) | `jobs[].title` | `jobs[].content` (HTML → `sanitizeJobHtml`) | `jobs[].location.name` | `jobs[].updated_at`; `published` if present | `absolute_url` → canonical + apply | `jobs[].id` |
| `lever` (ats_api) | `text` | `descriptionHtml` + lists/plain (`description`, `lists[]`, `additional`) | `categories.location` (+ country from `country`) | `createdAt` | `hostedUrl` / `applyUrl` | `id` |
| `ashby` (ats_api) | `title` | `descriptionHtml` | `location` (+ `workplaceType` if present) | `publishedAt` | `jobUrl` / `applyUrl` | `id` |
| `generic_career_page` (json_ld) | Schema `title`/`name` | `description` | `jobLocation[].address` (addressLocality/Region/Country) | `datePosted` | `url` | hash of canonical URL if no `identifier` |
| `rss_feed` (rss/atom) | item `title` | item `description`/`content:encoded` | item `location` if present else null | `pubDate`/`updated` | item `link`/`guid` | guid or hash of link |
| `smartrecruiters` (NEW, §3.3) | `name` | detail endpoint sections (see below) | `location.fullLocation` (+ country) | `releasedDate` | `ref` | `id` |
| `workday` (NEW, §3.3) | `jobPostings[].title` | detail CXS `jobPosting` description | `bulletFields` / detail locations | `postedOn` | board URL + `externalPath` | `externalPath` |

Always populate: `companyName` (from config, not scraped), `workplaceType`
(map remote/hybrid/onsite text → enum, else `unspecified`), `countryCode`
(ISO from location/country fields; do not guess from company HQ),
`employmentType` when the source states it, salary fields only if the source
discloses them (`salarySourceType:"employer_disclosed"`), and stash the rest
in `rawMetadata`. Canonicalize URLs with the existing `canonicalizeJobUrl()`.

## 3. Implementation steps

### Phase 1 — CSV import consumes the new columns (required, do first)
In `server/services/source-csv-import.ts`:
1. Extend `buildCsvConfig()` to also read: `detected_platform, app_source_type,
   source_identifier, fetch_method, fetch_url, ats_board_url,
   careers_page_final_url, verification_status, http_status, json_ld_present,
   rss_feed_url, sample_listing_count, app_supported` into `configJson`
   (keep all pre-existing keys untouched), and store the **parsed**
   `fetch_config_json` object (if valid JSON) as `configJson.fetchConfig`.
2. Change type resolution precedence in `resolveSourceType`:
   1. If `app_source_type` is a fetchable type **and** `source_identifier`
      is non-empty → use both as-is. (Dataset-verified beats re-derivation;
      this is the entire fix for branded careers URLs.)
   2. Else if `fetch_config_json.sourceType` is fetchable → use it + its
      `sourceIdentifier`.
   3. Else existing host-based derivation from `careers_page` (back-compat).
   4. Else `generic_career_page`.
3. `baseUrl` precedence: `ats_board_url` → `careers_page_final_url` →
   `careers_page`. Dedupe key: existing unique index
   `(source_type, source_identifier)` when identifier present, else
   `(company_name.lower(), baseUrl)` as today.
4. Enabled/import state rules:

   | app_supported | verification_status | Import as |
   |---|---|---|
   | yes | `verified` | enabled per import option; normal refresh rule for its type |
   | yes (greenhouse/lever/ashby with identifier) | `pattern_inferred` | enabled, but run connector `validate()` once at import; on failure set disabled + `lastError` (do not delete) |
   | yes | `unsupported_structure` / `access_denied_403` / `not_found_404` / `network_error` | imported **disabled**, `sourceType` as mapped, config keeps final URL + reason — UI shows "Apply on careers page" + Manual Import |
   | no (workday, smartrecruiters, icims, …) | any | imported **disabled** as `manual` with full fetch config preserved in `configJson` (see §3.3 for when SmartRecruiters/Workday connectors land and reclassify) |

5. Refresh intervals: keep `SOURCE_REFRESH_RULES` (ATS 360m, generic 720m).
   When adding a new `SourceType`, add its rule in **all three** places
   together: `server/db/schema/jobs.ts`, `server/connectors/types.ts`,
   `server/services/sources.ts` (+ `FETCHABLE_SOURCE_TYPES`).

### Phase 2 — Connector audit (mostly reuse)
1. **Greenhouse / Lever / Ashby:** confirm each connector builds its request
   from `sourceIdentifier` (slug) — endpoints:
   - Greenhouse: `GET https://boards-api.greenhouse.io/v1/boards/{slug}/jobs?content=true`
   - Lever: `GET https://api.lever.co/v0/postings/{slug}?mode=json`
   - Ashby: `GET https://api.ashbyhq.com/posting-api/job-board/{slug}`
   Slug case: Ashby board names are case-insensitive in practice but preserve
   the sheet's `source_identifier` exactly. **Never fetch an arbitrary
   `fetch_url` from the CSV** — reconstruct the endpoint from
   type+identifier and check the host against a per-platform allowlist
   (SSRF). Use the sheet's `fetch_url` only as a consistency cross-check.
2. **generic_career_page:** fetch `careers_page_final_url` (fall back to
   `baseUrl`); existing JSON-LD/RSS extraction applies. It is acceptable —
   and expected — that branded pages with no structure still return
   `UNSUPPORTED_STRUCTURE`; Phase 1 ensures those rows are imported disabled
   instead of failing the whole import.
3. **rss_feed:** fetch `rss_feed_url` when present (config must carry it);
   keep the existing generic-page RSS detection as fallback.
4. Respect existing transport rules everywhere: `safeFetchPublicUrl`,
   redirect/DNS revalidation, timeouts, ETag/Last-Modified, `sanitizeJobHtml`,
   tracking-param stripping via `canonicalizeJobUrl()`.

### Phase 3 — New connectors for recorded-but-unsupported platforms
Build in this order (value ÷ effort). Each follows the existing
`JobSourceConnector { validate, fetch, normalize }` interface, registers in
`server/connectors/index.ts`, and gets fixtures like
`tests/unit/slice3-discovery.test.ts`. After a connector lands, run a
one-off reclassification: rows with matching `detectedPlatform` get
`sourceType` updated from `manual` → new type + `appSupported:true`.

1. **SmartRecruiters (do first — simple public REST, many dataset rows):**
   - List: `GET https://api.smartrecruiters.com/v1/companies/{slug}/postings?limit=100&offset={n}`
     → `{ totalFound, content[] }`; paginate by offset until `totalFound` covered (cap pages).
   - **Gotcha:** the API returns HTTP 200 with `totalFound: 0` for nonexistent
     companies. `validate()` must therefore require (a) slug came from a verified
     sheet row, or (b) `totalFound > 0`, or the company-detail endpoint succeeds.
   - Detail (description): `GET …/companies/{slug}/postings/{id}` → `sections`
     (jobDescription/companyDescription text+html) when the list payload lacks it.
   - Map per §2.4. Refresh rule `{minMinutes:60, defaultMinutes:360}`.
2. **Workday (experimental, behind the same interface):**
   - Board URL pattern: `https://{tenant}.wd{N}.myworkdayjobs.com/{locale}/{site}`.
   - Jobs (POST, public CXS, no auth): `POST https://{host}/wday/cxs/{tenant}/{site}/jobs`
     body `{"appliedFacets":{},"limit":20,"offset":0,"searchText":""}` →
     `{ total, jobPostings[] }` (`title`, `bulletFields`, `externalPath`, `postedOn`).
   - Detail: `GET …/wday/cxs/{tenant}/{site}/job/{externalPath}` for description.
   - Treat as experimental: POST-based, stricter rate limits, tenant host
     from `ats_board_url` only (allowlist `*.wd*.myworkdayjobs.com`).
3. **Optional quick wins:** Workable (`GET https://apply.workable.com/api/v1/widget/accounts/{slug}`),
   Breezy (`GET https://{slug}.breezy.hr/json`), BambooHR (`GET https://{slug}.bamboohr.com/careers/list`).
   Same interface; only if rows exist in the sheet with those platforms.
4. **Explicitly do NOT build:** iCIMS, SAP SuccessFactors, Taleo, Phenom HTML
   scrapers — no simple public JSON API; they stay `manual` + Apply link.
   Arbitrary HTML/CSS-selector scraping of branded pages is also out of scope
   (product rule, spec v1.4 §"Generic public career page").

### Phase 4 — Resolver for future companies (port of probe.py)
Implement `resolveCompanySource(companyName, homepageUrl, careersUrl?)` in the
sources/discovery service, reusing connector `validate()` calls — logic
reference: `data/fetch_verification/probe.py`:
1. Try the given careers URL; follow redirects; record final URL + HTTP status.
2. Detect platform from final-URL host, then page signals (ATS hosts in
   links/iframes/scripts, Greenhouse embed `?for={slug}`, etc.).
3. Slug candidates in order: detected slug → company-name-nospace →
   homepage domain label → slugified company name.
4. For Greenhouse → Lever → Ashby → SmartRecruiters: call `validate()` with
   each candidate until one succeeds (SmartRecruiters: `totalFound > 0` rule).
5. Else check the final page for JobPosting JSON-LD / RSS alternate links
   → `generic_career_page` / `rss_feed`.
6. Else persist as disabled `manual` with the best URL + reason. Never guess
   a board slug into an *enabled* source without a successful validate.

### Phase 5 — Errors, health, scheduling
- Map probe/import outcomes to existing `ConnectorErrorCode`s only
  (`ACCESS_DENIED`, `NOT_FOUND`, `UNSUPPORTED_STRUCTURE`, `NETWORK_TIMEOUT`,
  `RATE_LIMITED`, …). Retry **only** retryable codes (existing default:
  timeout/rate-limit) with exponential backoff; 403/404/unsupported are
  terminal for that source until manual re-validation — do not retry forever.
- On repeated terminal failures, disable the source schedule and surface
  `lastError` + careers final URL in the UI (Apply manually / Manual Import).
- `pattern_inferred` sources: one validate fetch at import (Phase 1 rule 4);
  success → normal schedule; failure → disabled with reason preserved.
- Keep daily discovery (`discovery.scan`, 1440m) semantics unchanged; new
  sources join the same per-type refresh rules/cooldowns.

## 3b. Scrape recipes (`scrape_config_json`) for branded career pages

For companies without a supported ATS/JSON-LD/RSS source, the sheet also carries a
deterministic scrape recipe in `scrape_config_json` (with helper columns
`scrape_method`, `scrape_url`, `scrape_confidence`, `scrape_item_count`,
`scrape_sample_titles`, `resolved_careers_url`, `resolution_status`). Selectors are
accepted by product decision; a broken selector is repaired later by re-running the
deep probe (`data/deep_scrape/deep_probe.py`) for that company.

### Recipe schema (one JSON object per row)

```json
{
  "method": "internal_api | embedded_json | ats_embed | html_selector",
  "url": "https://example.com/api/jobs",
  "json_path": "$.data.jobs",
  "field_map": {"title": "title", "url": "apply_url", "location": "location.name",
                "description": "description_html", "id": "id", "date": "posted_at"},
  "source": "next_data | rsc_flight | ld_json[0] | json_script[0]",
  "platform": "workable",
  "slug": "huggingface",
  "selectors": {"container": ".job-card", "title": "h3", "link": "a[href]", "location": ".location"},
  "pagination": {"type": "none"}
}
```

Pagination variants: `{"type":"none"}` · `{"type":"query_param","param":"page","start":1,"step":1,"max_pages":10}` ·
`{"type":"offset","param":"offset","step":20}` · `{"type":"cursor","json_field":"nextCursor"}`.

### How to consume each method

| method | Fetch | Extract | Map to `NormalizedJob` |
|---|---|---|---|
| `internal_api` | GET `url` (JSON) via `safeFetchPublicUrl` | resolve `json_path` (dot path with `[n]` indexes) | `field_map` keys → title/url/location/description/id/date |
| `embedded_json` | GET `url` (HTML), parse the embedded blob named `source` (reuse `extract_json_blobs` logic) | same `json_path` | same `field_map` |
| `ats_embed` | reconstruct the ATS API from `platform` + `slug` (see §3/§3b) | platform payload | platform mapping from §2.4 |
| `html_selector` | GET `url` | CSS: `container` then within it `title`, `link` (read href), `location` | selector key → field |

Rules:
- Build requests from the recipe's `url` + `pagination`, never from arbitrary page links;
  validate the host against the allowlist (same SSRF rules as §4).
- Sanitize description HTML with the existing `sanitizeJobHtml()`; canonicalize the job
  URL with `canonicalizeJobUrl()`; use `field_map.id` when present, else a hash of the
  canonical URL as `externalId`.
- Verify a recipe at import: extract once, require ≥1 item with non-empty title; store
  `scrape_item_count` and mark invalid recipes disabled (never let a broken selector
  abort the import batch).
- Health: if a source returns 0 items twice in a row while `scrape_item_count > 0`, mark
  it `needs_repair` (surface the company + URL in the UI) rather than deleting it.
- Respect robots.txt, rate limits and terms of use; never scrape login-gated pages.
- Cache/dedupe per source; prefer the ATS/API recipe over HTML when both exist.

### Repairing a broken selector later
Re-run `python3 data/deep_scrape/deep_probe.py --input <one-company slice> --output <out>`
or import the module and call `dp.analyze(page_html, url, company)`; update the row's
`scrape_config_json` with the new verified selector. Determinism matters: always record
the exact URL + selector + pagination used.

## 4. Security / compliance checklist
- [ ] All fetches via `safeFetchPublicUrl` (SSRF: block private/loopback/link-local, revalidate redirects + DNS, size/time limits).
- [ ] Endpoint hosts allowlisted per platform (Greenhouse/Lever/Ashby/SmartRecruiters APIs, `*.myworkdayjobs.com` for Workday); a poisoned CSV `fetch_url` must not steer the fetcher to arbitrary hosts.
- [ ] LinkedIn/Naukri and login-gated portals: never auto-fetch (`RESTRICTED_SOURCE` path as today; Manual Import only).
- [ ] Descriptions sanitized via existing `sanitizeJobHtml()`; no scripts/forms/dangerous URLs.
- [ ] No credentials stored for public APIs; rate-limit/backoff respected; ETag/304 honored where connectors support it.

## 5. Tests required (acceptance)
- [ ] **Importer unit tests** (mocked DB/fetch): one sample row per
  `fetch_method` (ats_api ×3 platforms, json_ld, rss, unsupported, manual)
  asserting resulting `sourceType`, `sourceIdentifier`, `baseUrl`,
  `enabled`, and `configJson` contents; plus a row with invalid
  `fetch_config_json` falling back to host derivation; plus duplicate-row skip.
- [ ] **Connector fixtures** per platform (extend `slice3-discovery.test.ts`
  style): realistic list payloads → `NormalizedJob[]` field assertions
  (title, descriptionText, locationText, canonical/apply URL, dates, externalId).
- [ ] **SmartRecruiters**: pagination over `totalFound`; nonexistent slug
  (`200 + totalFound:0`) → validation failure in resolver mode.
- [ ] **Workday** (if built): POST fixture for list + detail; tenant/site
  parsing from board URL; non-`myworkdayjobs.com` host rejected.
- [ ] **Error mapping**: 403 → `ACCESS_DENIED` (non-retryable), 404 →
  `NOT_FOUND`, page without structure → `UNSUPPORTED_STRUCTURE`; import of a
  mixed sheet completes with per-row statuses (no whole-import abort).
- [ ] **SSRF tests**: `fetch_url` with private-IP / non-allowlisted host is
  rejected/ignored in favour of constructed endpoint.
- [ ] Existing test suite still green; **no live-network calls in CI** (mock fetch).

## 6. Rollout
1. Import in batches by value: `verified + ats_api` → `verified + json_ld/rss`
   → `pattern_inferred` (validate-on-import) → everything else disabled.
2. Watch source-health counts by `verification_status` / `detected_platform`
   (seed queries in `product_companies_sde_india_summary.md` §QA).
3. Re-probe quarterly or when many `NOT_FOUND` accumulate: rerun
   `data/fetch_verification/probe.py` on affected slices (data task, not app code).
4. As SmartRecruiters/Workday connectors ship, reclassify their rows
   (Phase 3) and enable in batches.

## 7. Acceptance criteria (done = all true)
- [ ] Importing the full sheet succeeds: verified app-supported rows become
  enabled sources that return jobs via their connectors with correct
  `NormalizedJob` fields; unsupported/manual rows exist disabled with a
  working Apply/manual-import path — no row crashes the import.
- [ ] No `UNSUPPORTED_STRUCTURE` surprises for ATS rows: Greenhouse/Lever/
  Ashby companies fetch via API from `source_identifier`, regardless of
  their branded careers URL.
- [ ] LinkedIn/Naukri-type URLs remain blocked for auto-fetch.
- [ ] Tests in §5 pass; dataset columns unchanged; this file + summary updated
  with final counts if behaviour differs from the spec.

---

*Dataset side (done by research subagents, Dec 2026): every row's
`fetch_config_json` was produced by live probing — HTTP status, final URL,
platform detection, public-API listing counts, JSON-LD/RSS checks — see
`data/fetch_verification/probe.py` and per-slice outputs in
`data/fetch_verification/out/`. Bot-walled (403) pages are marked
`pattern_inferred`/`access_denied_403`, never guessed as verified.*

---

## Implementation status (app side, 2026-12-06)

- CSV importer now reads `detected_platform`, `app_source_type`, `source_identifier`,
  `fetch_method`, `fetch_url`, `ats_board_url`, `careers_page_final_url`,
  `verification_status`, `http_status`, `json_ld_present`, `rss_feed_url`,
  `sample_listing_count`, `app_supported`, and the parsed `fetch_config_json`.
  Dataset mapping wins over URL re-derivation.
- Re-import reclassifies existing CSV sources by company name when the verified
  platform/link changes, so old generic/manual rows are updated rather than duplicated.
- Native connectors now available: Greenhouse, Lever, Ashby, SmartRecruiters,
  Workday, Workable, BambooHR, Breezy HR, Phenom People, plus generic JSON-LD/RSS/Atom.
- iCIMS, SAP SuccessFactors and Taleo remain disabled `manual` sources: they have no
  public no-auth JSON/RSS listing API (iCIMS robots also disallows the board path).
  Their final careers URL and verification reason stay in `configJson` for manual apply.
- Complete-snapshot scans close missing roles immediately; partial/incremental/304
  scans do not archive anything. Closed roles are hidden from the default job list but
  retained for drafts/applications.
- In-memory benchmark of the current 3,248-row sheet: ~1.1s, 3,235 unique sources
  imported, 1,065 enabled fetchable sources, 2,174 paused/manual sources, 9 duplicate rows.
- Tests: connector fixtures, CSV importer, closure/reopen, matching and ATS suites all green.

### Scrape recipe support (added)

- `scrape_config_json` and its helper columns are parsed during CSV import.
- `ats_embed` recipes are reclassified to the native ATS connector when
  `platform` + `slug` map to a supported connector.
- `internal_api`, `embedded_json`, and `html_selector` recipes become the
  `scrape_recipe` source type and are executed by
  `server/connectors/scrape-recipe/index.ts`.
- Supported recipe mechanics: `$`-prefixed dot paths with `[n]` indexes,
  JSON blob extraction (`ld_json[n]`, `next_data`, `json_script[n]`, basic
  RSC flight arrays), CSS container/field selectors, and
  none/query_param/offset/cursor pagination.
- Low-confidence or zero-item recipes import disabled; broken selectors do not
  abort the import.

### Auto-repair (added)

- `server/services/source-repair.ts` ports the deep-probe analysis to TypeScript:
  ATS re-detection, embedded JSON job arrays, basic internal API discovery,
  validated HTML selectors, and JSON-LD/RSS fallback.
- On a terminal source fetch failure the worker runs a repair pass and updates
  `job_sources` in place (`scrapeConfig`, method, source type/identifier, links,
  repair metadata) with a six-hour cooldown.
- A source that previously returned jobs but suddenly returns zero on a
  selector-based scan is treated as suspect: it is not ingested as a complete
  snapshot (so roles are not mass-archived), and a repair pass runs.
- `POST /api/sources/:id/repair` and the **Repair parser** button expose the same
  pass manually with `force:true`.

### 1,247-row job-source CSV applied (2026-12-06)

- Imported `product_companies_job_sources.csv`: 1,247 rows → 1,233 unique CSV sources
  plus 5 system/manual sources remaining in the registry after pruning.
- Removed 2,014 stale CSV sources from the previous import (old broken branded URLs).
- Enabled 1,169 fetchable sources; 69 unsupported-platform/manual sources stay paused
  with their verified careers URL.
- Source mix: Greenhouse 302 · custom scrape recipes 286 · Ashby 266 · RSS 208 ·
  Lever 67 · JSON-LD 20 · Workday 17 · SmartRecruiters 2 · Workable 1 · manual 69.
- New recipe methods supported: `internal_api_rendered` (direct JSON) and
  `rendered_dom` (Playwright-rendered HTML then CSS selectors).
