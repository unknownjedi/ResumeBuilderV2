# Enterprise Careers Connectors — Feasibility & Implementation Notes

**Scope:** iCIMS, SAP SuccessFactors, Phenom People, Taleo, Workable, BambooHR,
Breezy HR, JazzHR.

**Question:** can the app fetch live jobs from these platforms through public,
no-auth JSON/XML/RSS endpoints, and is a safe `JobSourceConnector` worth building?

**Status:** research complete, 2026-12-06. Live checks were run against real
tenants from `product_companies_sde_india.csv`; dataset technical columns were
aggregated without reviewing company content.

**Rule applied throughout:** a platform is "feasible" only if a public endpoint
returns a machine-readable job list **and** the connector can operate within the
existing `JobSourceConnector { validate, fetch, normalize }` contract, the SSRF
allowlist model, and the product rule against arbitrary HTML scraping.

---

## 0. TL;DR

| Platform | Dataset rows | Public no-auth job list? | Description source | Verdict | Build? |
|---|---:|---|---|---|---|
| **Workable** | 11 (8 still `manual`) | **Yes** — `POST /api/v2/accounts/{slug}/jobs` | Per-job JSON detail | **Feasible now** | **Yes — first** |
| **BambooHR** | 6 | **Yes** — `GET /careers/list` | Per-job JSON detail | **Feasible now** | **Yes — second** |
| **Breezy HR** | 2 | **Yes** — `GET /{slug}.breezy.hr/json` | Per-job page JSON-LD | **Feasible now** | **Yes — third** |
| **Phenom People** | 24 | **Yes** — `POST /widgets` (`refineSearch`) | Same endpoint (`jobDetail`) | **Feasible, medium effort** | **Yes — fourth** |
| **JazzHR** | 5 | **No** — HTML board; per-job JSON-LD only | Job page JSON-LD | HTML-list parser required | **No — manual-only for now** |
| **iCIMS** | 14 (12 `manual`) | **No** — server-rendered HTML only | Job page HTML | HTML parser; robots often `Disallow: /` | **No — manual-only** |
| **SAP SuccessFactors** | 15 | **No** generic JSON; theme-dependent | HTML detail (or tenant-specific POST) | Per-tenant HTML/theme branch | **No — manual-only** |
| **Taleo** | 1 (and it is misclassified) | **Semi-public JSON search** but portal id + HTML detail | HTML hidden page state | Fragile, no real dataset demand | **No — manual-only** |

**New-connector candidates:** 40 rows total (Workable 8 + BambooHR 6 + Breezy 2 +
Phenom 24). Some identifiers are wrong and must be revalidated; expect roughly
30–35 live sources after a re-probe.

**Manual-only:** 33 rows (iCIMS 12 + SuccessFactors 15 + Taleo 1 + JazzHR 5),
plus 2 iCIMS rows and 3 Workable rows that are already handled by RSS/JSON-LD.

**Do not build:** iCIMS, SuccessFactors, Taleo, JazzHR connectors in this phase.
They are either HTML-only, theme-dependent, or have no real dataset demand. The
existing `generic_career_page` + manual import path is the correct fallback.

---

## 1. How the dataset describes these rows (and why it cannot be trusted yet)

All eight platforms were detected by URL/page-pattern in `probe.py`, not by a
successful API call. Consequences visible in the CSV:

| Column | What it contains for these platforms | Problem |
|---|---|---|
| `verification_status` | `pattern_inferred` for every row except 2 iCIMS + 2 Workable RSS rows | Never API-verified |
| `sample_listing_count` | Empty for all | No proof of live jobs |
| `source_identifier` | Often a URL fragment, not a real tenant id | e.g. iCIMS `www`, Workable `api` / `j` / `careers`, SuccessFactors `performancemanager4` |
| `fetch_url` | Placeholder prose, not a URL | e.g. `https://careers.abb/ (Phenom people experience; API varies by tenant)` |
| `fetch_config_json.fetch.endpoint` | Same prose | Not machine-usable |

**Implication for the importer:** these rows must be imported **disabled**, with
the verified host/board page preserved, and revalidated by the new connector's
`validate()` before being enabled. Do not attempt to fetch `fetch_url` as-is.

A small data-repair pass is also needed:

- Phenom: `source_identifier` is empty for all 24; use the host from
  `careers_page_final_url` / `careers_page`, after fixing typos (e.g. ABB's
  `https://careers.abb/` is not a valid host).
- SuccessFactors: `source_identifier` holds RMK site ids (`performancemanager4`,
  `career4`, `career8`, `rmkcdn`), not the `company=` code; the endpoint also
  needs the branded host.
- iCIMS/BambooHR/Workable: reject `www`, `api`, `j`, `careers` as impossible
  tenant slugs during revalidation.

---

## 2. Platform-by-platform findings

### 2.1 Workable — **FEASIBLE NOW**

**Verdict:** the cleanest of the eight. Public JSON list + JSON detail, no auth,
no cookies, no HTML parsing.

#### Endpoints

```text
# Tenant metadata / validation
GET https://apply.workable.com/api/v1/accounts/{slug}
    -> 200: { id, uid, subdomain, name, url, details: {...} }
    -> 404 for a nonexistent tenant

# Job list (10 per page, cursor-paginated)
POST https://apply.workable.com/api/v2/accounts/{slug}/jobs
Content-Type: application/json
{}
    -> { results: [...], total: 518, nextPage: "WzE3...=" | null }

# Next page: send the opaque cursor as "token"
POST https://apply.workable.com/api/v2/accounts/{slug}/jobs
{"token":"WzE3...="}

# Job detail (description)
GET https://apply.workable.com/api/v1/accounts/{slug}/jobs/{shortcode}
    -> { shortcode, title, description, requirements, benefits,
         published, type, workplace, remote,
         location:{city,country,countryCode,region}, department:[...] }
```

**Verified live:** Hugging Face (`huggingface`) list returned `total: 9`,
`results: 9`; detail for `2F83B48969` returned a 2,034-char `description` and a
1,645-char `requirements`. Huzzle returned `total: 518`, 10 results on page 1,
and a working `token` cursor.

#### Description strategy

List payload has **no description**. One detail GET per job is required.
`description`, `requirements`, and `benefits` are HTML fragments; concatenate
(e.g. description + `<h3>Requirements</h3>` + requirements + benefits) and pass
through `sanitizeJobHtml()`.

#### Pagination / page size

- Fixed **10 per page**; `limit`, `page`, `offset`, `sortBy`, `posted`,
  `workplace` are rejected by the API (`{"limit":"Not allowed"}` etc.).
- Paginate by taking `nextPage` from the response and sending it back as
  `{"token": nextPage}`. Stop when `nextPage` is `null`.
- `total` is reliable for progress; cap pages (e.g. 100 pages = 1,000 jobs) to
  bound a refresh.

#### Required identifiers

- `sourceIdentifier` = Workable slug (`huggingface`).
- `baseUrl` = `https://apply.workable.com/{slug}/` (board page).
- Validate the slug against `^[a-z0-9][a-z0-9-]*$`; construct the endpoint from
  the slug. Do **not** fetch a CSV-supplied URL.

#### Validation rules

1. `GET /api/v1/accounts/{slug}` → 200 and `subdomain` equals the slug
   (case-insensitive). 404 → `NOT_FOUND`.
2. Optional: `POST /jobs` `{}` → 200; a 200 with `total: 0` is a valid empty
   board, but for dataset import require the account call to succeed.
3. Reject any slug that is `www`, `api`, `j`, `careers`, or otherwise not a
   single path segment.

#### Bot-wall / ToS / security

- `https://apply.workable.com/robots.txt` is `User-agent: * / Disallow:` — no
  paths closed. Still respect the 10/page limit and add a small inter-page delay.
- The **old widget endpoint** `GET /api/v1/widget/accounts/{slug}?details=true`
  currently answers `429` with “resources that do not exist (404)” for valid
  tenants. Do not use it; use `/api/v1/accounts/{slug}` + `/api/v2/.../jobs`.
- Allowlist host: `apply.workable.com` only.

#### Connector design

| `NormalizedJob` | Source |
|---|---|
| `externalId` | `shortcode` |
| `title` | `title` |
| `descriptionHtmlSanitized` / `descriptionText` | detail `description` + `requirements` + `benefits` |
| `locationText` | `location.city` / `region` / `country` joined |
| `countryCode` | `location.countryCode` (ISO alpha-2) |
| `workplaceType` | `workplace` (`remote`/`hybrid`/`onsite`) + `remote` |
| `employmentType` | `type` (`full`, `part`, `contract`, …) |
| `employerPostedAt` / `sourceUpdatedAt` | `published` |
| `canonicalUrl` | `https://apply.workable.com/{slug}/j/{shortcode}/` |
| `applyUrl` | same as canonical |
| `rawMetadata` | `department`, `state`, `code`, `locations` |

**Dataset evidence:**

| Company | Endpoint |
|---|---|
| Hugging Face | `https://apply.workable.com/api/v2/accounts/huggingface/jobs` |
| Soda | `https://apply.workable.com/api/v2/accounts/soda-data-nv/jobs` |
| Velsera | `https://apply.workable.com/api/v2/accounts/velsera/jobs` |
| Apna | `https://apply.workable.com/api/v2/accounts/apna/jobs` |

> Note: the dataset also marks Covergo and Dodge Construction as `workable`,
> but those rows already resolve to RSS (`app_source_type: rss_feed`) and should
> not be moved. `Prezent` (`api`), `Zyte` (`j`), and `Workable` (`careers`) have
> invalid slugs and will fail validation.

---

### 2.2 BambooHR — **FEASIBLE NOW**

**Verdict:** simple two-call JSON API. Whole board in one list response, one
detail call per job for description/date/pay.

#### Endpoints

```text
# Whole board
GET https://{slug}.bamboohr.com/careers/list
    -> { meta: { totalCount: 16 },
         result: [ { id, jobOpeningName, departmentLabel,
                     employmentStatusLabel, employmentType,
                     location:{city,state}, atsLocation:{country,...},
                     isRemote, locationType } ] }

# Job detail
GET https://{slug}.bamboohr.com/careers/{id}/detail
    -> { result: { jobOpening: {
           jobOpeningName, jobOpeningShareUrl, description,
           datePosted, compensation, employmentStatusLabel,
           employmentType, location, atsLocation, locationType } } }
```

**Verified live:** Beehiiv `beehiiv` returned `meta.totalCount: 16` with 16
rows; detail for id `66` returned a 10,552-char `description`, `datePosted:
2026-10-22`, and `compensation: "USD 90,000 / annual"`. HeadSpin returned 1 job.

#### Description strategy

List has no description. Detail `result.jobOpening.description` is HTML (about
10 KB on Beehiiv) → `sanitizeJobHtml()`. The same detail call also supplies
`datePosted` and `compensation`, so the N+1 call is not wasted.

#### Pagination / page size

None. The whole board is one response; `meta.totalCount` is the count to check.
BambooHR boards in this dataset are small (1–16 jobs).

#### Required identifiers

- `sourceIdentifier` = BambooHR subdomain (`beehiiv`).
- `baseUrl` = `https://{slug}.bamboohr.com/careers`.
- Validate subdomain as a single DNS label, lowercase alphanumeric/hyphen,
  length 1–63; reject `www`.

#### Validation rules

1. `GET /careers/list` must return `application/json` and parse to an object
   with `result` array and numeric `meta.totalCount`.
2. A nonexistent tenant redirects to `https://www.bamboohr.com/` and returns
   **200 HTML**, not 404. Therefore: JSON-parse failure or a redirect to the
   marketing host → `NOT_FOUND` (not `MALFORMED_RESPONSE`).
3. Empty `result: []` is a valid board.

#### Bot-wall / ToS / security

- `https://{tenant}.bamboohr.com/robots.txt` is `User-agent: * / Disallow:` —
  no paths closed.
- Allowlist host pattern: `^[a-z0-9-]+\.bamboohr\.com$`, HTTPS only.
- Detail calls are one per job; cap at ~100 per refresh and leave older
  descriptions intact if the cap is hit.

#### Connector design

| `NormalizedJob` | Source |
|---|---|
| `externalId` | `id` |
| `title` | `jobOpeningName` |
| `descriptionHtmlSanitized` / `descriptionText` | detail `description` |
| `locationText` | `location.city`/`state` + `atsLocation.country` |
| `countryCode` | `atsLocation.country` (may be null; do not guess from HQ) |
| `workplaceType` | `isRemote` / `locationType` |
| `employmentType` | `employmentStatusLabel` / `employmentType` |
| `employerPostedAt` | detail `datePosted` (date only) |
| `salary*` | parse `compensation` only when the format is unambiguous; otherwise `rawMetadata.compensation` |
| `canonicalUrl` / `applyUrl` | `jobOpeningShareUrl` or `https://{slug}.bamboohr.com/careers/{id}` |
| `rawMetadata` | `departmentLabel`, `locationType`, `compensation` |

**Dataset evidence:**

| Company | Endpoint |
|---|---|
| Beehiiv | `https://beehiiv.bamboohr.com/careers/list` |
| HeadSpin | `https://headspin.bamboohr.com/careers/list` |
| Instabug | `https://instabug.bamboohr.com/careers/list` |
| Lemon.io | `https://lemonio.bamboohr.com/careers/list` |
| Teckro | `https://teckro.bamboohr.com/careers/list` |

> The dataset's BambooHR row with `source_identifier: www` is BambooHR's own
> marketing site, not a tenant; reject it.

---

### 2.3 Breezy HR — **FEASIBLE NOW** (list JSON + detail JSON-LD)

**Verdict:** public JSON list is trivial; descriptions are only on the job page,
but that page carries a clean Schema.org `JobPosting` JSON-LD block, which the
app already knows how to parse.

#### Endpoints

```text
# Whole board
GET https://{slug}.breezy.hr/json
    -> [ { id, friendly_id, name, url, published_date,
           type:{id,name}, location:{...}, department, salary, company } ]

# Job detail (HTML, but contains JSON-LD)
GET https://{slug}.breezy.hr/p/{friendly_id}
    -> <script type="application/ld+json">
       { "@type":"JobPosting", "title", "datePosted", "employmentType",
         "jobLocation":{ "@type":"Place", "address":{ "addressCountry":"TR",
                        "addressLocality":"Izmir" } },
         "description":"...", "url":"..." }
```

**Verified live:** HotelRunner returned a 3-item array; the first job's detail
page contained a `JobPosting` JSON-LD with a 2,133-char `description`.
`raven-ai.breezy.hr/json` returned 404, proving the nonexistent-tenant signal.

#### Description strategy

One detail page per job. Prefer the `JobPosting.description` JSON-LD over
scraping rendered HTML; reuse `extractStructuredJobsFromDocument()` from
`server/connectors/generic-careers/index.ts` (or a small cheerio JSON-LD read).
`datePosted`, `employmentType`, and `jobLocation.address.addressCountry` come
from the same block.

#### Pagination / page size

None. One list response returns the whole board. Breezy boards can be large
(third-party example: 1,084 jobs), so cap per-job detail fetches (e.g. 100 per
refresh) and mark descriptions as partially enriched rather than failing the
source.

#### Required identifiers

- `sourceIdentifier` = Breezy subdomain (`hotelrunner`).
- `baseUrl` = `https://{slug}.breezy.hr/`.
- Validate a single DNS label; reject `www`.

#### Validation rules

1. `GET /json` → 200 `application/json`, parse to an array.
2. 404 or an HTML “Career portal not found” page → `NOT_FOUND`.
3. An empty array is a valid empty board.

#### Bot-wall / ToS / security

- `robots.txt` allows the board and job pages; it only disallows `/css`,
  `/fonts`, `/stylesheets`, `/javascripts`, and blocks `AhrefsBot`.
- Allowlist host pattern: `^[a-z0-9-]+\.breezy\.hr$`, HTTPS only.
- Detail pages are HTML; do not fetch `/apply` or any form/application URL.

#### Connector design

| `NormalizedJob` | Source |
|---|---|
| `externalId` | `id` (fallback `friendly_id`) |
| `title` | `name` / JSON-LD `title` |
| `descriptionHtmlSanitized` / `descriptionText` | detail JSON-LD `description` |
| `locationText` | `location.name` / JSON-LD `jobLocation.address` |
| `countryCode` | `location.country.id` / JSON-LD `addressCountry` |
| `workplaceType` | `location.is_remote` |
| `employmentType` | JSON-LD `employmentType` (`FULL_TIME`), not the localized `type.name` |
| `employerPostedAt` | `published_date` / JSON-LD `datePosted` |
| `canonicalUrl` | list `url` (strip `?source=`) |
| `applyUrl` | same |
| `rawMetadata` | `department`, `salary`, `company`, `type` |

**Dataset evidence:**

| Company | Endpoint |
|---|---|
| HotelRunner | `https://hotelrunner.breezy.hr/json` |
| Raven | `https://raven-ai.breezy.hr/json` (404 — identifier needs repair) |

---

### 2.4 Phenom People — **FEASIBLE, MEDIUM EFFORT**

**Verdict:** one public `POST /widgets` endpoint serves both the search list and
the job detail. No auth, no cookies. The cost is scale and host-specific bot
protection.

> **Important:** `/api/apply/v2/jobs?domain=...` is **Eightfold**, not Phenom.
> On Phenom hosts it answers `{"status":"failure","errorMsg":"Tenant not
> identified"}`. Do not use it. The Phenom endpoint is `/widgets`.

#### Endpoints

```text
# List
POST https://{careers_host}/widgets
Content-Type: application/json
{
  "ddoKey": "refineSearch",
  "jobs": true,
  "from": 0,
  "size": 500,
  "sort": { "order": "desc", "field": "dateCreated" }
}
  -> { "refineSearch": {
         "status": 200,
         "hits": 500,
         "totalHits": 3787,
         "data": { "jobs": [ { jobId, reqId, jobSeqNo, title,
                               location, city, state, country,
                               dateCreated, postedDate, descriptionTeaser,
                               category, type, experienceLevel,
                               locationType, applyUrl, locale, ... } ] } } }

# Detail (full description)
POST https://{careers_host}/widgets
Content-Type: application/json
{ "ddoKey": "jobDetail", "jobId": "01887587" }
  -> { "jobDetail": { "status": 200, "hits": 1,
        "data": { "job": { title, description, description1,
                           ml_Description, postedDate, dateCreated,
                           location, country, applyUrl, reqId, ... } } } }
```

**Verified live:**

| Tenant | List result |
|---|---|
| `careers.rtx.com` | `totalHits: 3787` |
| `careers.cisco.com` | `totalHits: 1387` |
| `careers.hpe.com` | `totalHits: 1705` |
| `careers.gehealthcare.com` | `totalHits: 1095` |

Detail for RTX job `01887587` returned a 10,130-char `description` (HTML) and a
6,937-char `ml_Description` (plain text). Cisco job `2032672` returned a
10,357-char `description`.

#### Description strategy

`jobDetail` returns the full description in the same endpoint family. Use
`description` (HTML) → `sanitizeJobHtml()`; fall back to `ml_Description` for
plain text. No HTML page fetch is needed.

#### Pagination / page size

- `size` up to **500** (all tested sites accepted 500).
- Paginate with `from` (`0, 500, 1000, ...`).
- `from + size` must stay under **10,000**; past that the API returns HTTP 200
  with `totalHits: 0` and no jobs, indistinguishable from an empty board.
- Stop when `from >= totalHits`, when `jobs` is empty, or at the 10,000 cap.
- `sort.field` must be `dateCreated`. `postedDate` is a day at midnight and ties
  reorder between requests; paging by it loses/duplicates jobs. An unknown sort
  field returns `totalHits: 0` with HTTP 200 — validate the response shape.
- Detail is one POST per job. Cap detail fetches per refresh (e.g. 100–200) or
  pre-filter by India/SDE before enrichment; a 3,787-job board otherwise means
  thousands of POSTs.

#### Required identifiers

- Phenom has **no slug**. The tenant is implicit in the host:
  `sourceIdentifier` = host (`careers.rtx.com`) and `baseUrl` =
  `https://{host}/`.
- The host is **not** a fixed platform domain. This is the one connector where
  an allowlist cannot come from a wildcard pattern. Build a checked-in set of
  verified hosts from the dataset (`detected_platform = 'phenom'`, host from
  `careers_page_final_url`) and reject anything else. That preserves the SSRF
  guarantee even with a poisoned CSV.

#### Validation rules

1. `POST /widgets` with `size: 1` → 200 JSON, `refineSearch.status === 200`,
   and an integer `totalHits`.
2. A Cloudflare/HTML response (403 or 200 HTML) → `ACCESS_DENIED` (or
   `MALFORMED_RESPONSE` if it is a challenge page with 200).
3. `totalHits: 0` with a valid `refineSearch.status` is a valid empty board,
   but for dataset import require a successful earlier probe/host allowlist.
4. Reject `http://`, non-allowlisted hosts, and redirects to a different host.

#### Bot-wall / ToS / security

- `robots.txt` is per tenant. RTX allows `/widgets` but disallows `/apply`,
  `/jobcart`, `/px-widgets`, `/chatbot`, and tracking assets. Read each tenant's
  robots before enabling it; do not fetch apply pages.
- Third-party testing observed `careers.rtx.com` answering **403 to a cloud
  server** in the same hour it answered a home connection. Treat 403 as a
  deployment-environment issue, not necessarily a dead tenant; surface it as
  `ACCESS_DENIED` and disable rather than retry forever.
- Phenom often sits in front of Workday (RTX, Cisco, CVS, Eli Lilly). The same
  jobs are often readable through the Workday CXS API. `reqId` is the number in
  the Workday URL, so dedupe across sources on `reqId` if a Workday connector
  lands.

#### Connector design

| `NormalizedJob` | Source |
|---|---|
| `externalId` | `reqId` (dedupes with Workday); fallback `jobId` |
| `title` | `title` |
| `descriptionHtmlSanitized` / `descriptionText` | detail `description` / `ml_Description` |
| `locationText` | `location` (already a full string) |
| `countryCode` | map `country` (full name, e.g. “United States of America”) to ISO; `standardisedCountry` is often null |
| `workplaceType` | `locationType` (`Onsite`/`Remote`/`Hybrid`) |
| `employmentType` | `type` (`Full time`) / `jobType` |
| `employerPostedAt` / `sourceUpdatedAt` | `postedDate` / `dateCreated` |
| `canonicalUrl` | `https://{host}/global/en/job/{jobId}` (verified for RTX/Cisco); for non-global locales, derive the locale path or fall back to `applyUrl` |
| `applyUrl` | `applyUrl` (often a Workday apply link) |
| `rawMetadata` | `category`, `experienceLevel`, `jobSeqNo`, `reqId`, `locale`, `descriptionTeaser` |

**Dataset evidence:**

| Company | Endpoint |
|---|---|
| RTX | `https://careers.rtx.com/widgets` |
| Cisco | `https://careers.cisco.com/widgets` |
| Hewlett Packard Enterprise | `https://careers.hpe.com/widgets` |
| GE HealthCare | `https://careers.gehealthcare.com/widgets` |

> The dataset currently stores prose placeholders for Phenom (e.g.
> `https://careers.abb/ (Phenom people experience; API varies by tenant)`).
> Repair the host before enabling; do not fetch the placeholder.

---

### 2.5 iCIMS — **NOT FEASIBLE AS A CONNECTOR (manual-only)**

**Verdict:** no public JSON or RSS job list. The only complete source is the
server-rendered HTML search page, and at least one tenant closes the whole site
to robots.

#### What exists

```text
GET https://{host}/jobs/search?ss=1&in_iframe=1
    -> 200 text/html; server-rendered job table (~50 links on page 1)
```

**Verified live:** `career-schwab.icims.com` returned 133 KB of HTML with 50 job
links; `jobs/rss` returns the same HTML wrapper, not an RSS feed; the pages
contain **no** `JobPosting` JSON-LD. `careers-schwab.icims.com/sitemap.xml`
returned 403 “Your IP address is not on a trusted network”.

#### Why not build

- No JSON/RSS; a connector would be an arbitrary HTML scraper of a
  platform-specific layout. That violates the product rule and is exactly the
  kind of parser that breaks silently.
- `https://career-schwab.icims.com/robots.txt` is `User-agent: * / Disallow: /`.
  Fetching it automatically is not defensible.
- Some iCIMS portals are fronted by branded domains and behave differently;
  there is no stable tenant-independent contract.

#### Exception worth noting

Atlassian's careers site is iCIMS-backed but exposes a first-party public JSON
feed:

```text
GET https://www.atlassian.com/endpoint/careers/listings
    -> [ { portalJobPost: { portalId, portalUrl, id, updatedDate },
           id, portalId, title, locations: [...] } ]
```

**Verified live:** 200 `application/json`, ~799 KB. This is a one-off
company-specific feed, not an iCIMS platform API. If Atlassian is important,
add it as a small dedicated source or a manual `json_feed` entry — do not treat
it as evidence that iCIMS is connector-feasible.

**Dataset:** 14 rows; 12 are `manual` (Atlassian, Booking.com, GitHub, Mambu,
Medallia, AMD, Arm, Avalara, Charles Schwab, MaxLinear, Paychex, PepsiCo) and 2
already use RSS (Rambus, Riverbed). Leave the 12 manual.

---

### 2.6 SAP SuccessFactors — **NOT FEASIBLE AS A GENERIC CONNECTOR (manual-only)**

**Verdict:** no stable public JSON API across tenants. There are two Career Site
Builder theme generations, and only one exposes JSON — per tenant, with a
different request shape and no description.

#### What exists

**Classic CSB theme** (most dataset rows):

```text
GET https://{branded_host}/search-jobs/?q=&startrow=0
    -> HTML table, 25 jobs per page, paged by `startrow`
```

**Verified live:** `https://careers.ey.com/search-jobs/?q=&startrow=0` returned
200 HTML with `of <b>9,407</b>` and 50 job-detail links (25 jobs printed twice,
desktop + mobile). No JSON job records.

**Unify CSB theme** (some tenants):

```text
POST https://{branded_host}/services/recruiting/v1/jobs
    -> { jobSearchResult: [ { response: { id, unifiedStandardTitle,
         custprimecity, custCountryRegion, ... } } ], totalJobs: N }
```

- Requires normal session cookies, but no API key.
- **No description** in the response; detail is still an HTML page
  (`GET /job/{urlTitle}/{id}-{locale}/`).
- The request body/pagination parameters were not fully captured by the public
  research; each tenant must be inspected.
- Detect the theme by `reactWidgetLoader.js` / `j2w.searchResultsUnify.min.js`
  vs `coreCSB` / `BS3ColumnizedSearch`.

**Bot walls:** `jobs.sap.com` answers a plain curl with Cloudflare
`403 Just a moment...` for both `/services/jobs` and `/search/`. `careers.ey.com`
is readable. Robots varies by tenant; `career4.successfactors.com`,
`career8.successfactors.com`, and `career2.successfactors.eu` answer
`Disallow: /`.

#### Why not build

- Two theme branches, per-tenant request shapes, and HTML detail pages.
- The dataset's `source_identifier` is the RMK site id (`performancemanager4`,
  `career4`, `career8`, `rmkcdn`), **not** the `company=` code needed by the
  candidate portal. The company code must be scraped from an apply link; it is
  not in the dataset.
- Even the JSON branch yields no descriptions, so every job still needs an HTML
  fetch.
- The value is 15 rows; the maintenance cost is high and brittle.

**Dataset:** 15 rows, all `pattern_inferred`, all currently `manual`. Leave them
manual with the branded careers URL as the Apply link.

---

### 2.7 Taleo — **TECHNICALLY PARTIAL, NOT WORTH BUILDING (manual-only)**

**Verdict:** a semi-public JSON search exists, but it needs a portal id scraped
from the page, returns HTML-only details, and overstates the board. The dataset
has exactly one “Taleo” row and it is misclassified.

#### What exists

```text
# Search (25 rows/page)
POST https://{tenant}.taleo.net/careersection/rest/jobboard/searchjobs?lang=en&portal={portal}
Headers: Content-Type: application/json, tz: GMT+00:00
Body:    { "multilineEnabled": false, "pageNo": 1 }

# Sitemap (true id list; a superset of search)
GET https://{tenant}.taleo.net/careersection/sitemap.jss?portalCode={section}&lang=en

# Detail (HTML; no JSON-LD; posting in a hidden form field)
GET https://{tenant}.taleo.net/careersection/{section}/jobdetail.ftl?job={id}&lang=en
```

- The `tz` header is mandatory; without it the REST search returns 500.
- `portal` is read from `jobsearch.ftl` page state, per board — never guessed.
- `totalCount` counts requisitions it never serves; pages run short/empty long
  before the count. The sitemap is the real list.
- Detail is server-side hidden form state, not JSON or JSON-LD.
- Some tenants use an older XHTML search template with a form-post pager.

**Live check:** DNS for `*.taleo.net` did not resolve from this environment, so
the endpoint could not be re-verified here. The shape above is from multiple
independent implementations (HyperJobs, career-ops, public gists) and is
consistent.

#### Why not build

- Portal id + section + tenant host must all be discovered; the detail is HTML.
- The one dataset row (Optum → `https://careers.unitedhealthgroup.com/`) is
  **Radancy/TalentBrew**, not Taleo. There is no real Taleo tenant in the
  dataset to justify the connector.
- If a Taleo tenant is added later, prefer the existing
  `generic_career_page`/JSON-LD path for its job pages before writing a Taleo
  client.

---

### 2.8 JazzHR — **NO JSON/RSS; HTML LIST + JSON-LD DETAIL (manual-only for now)**

**Verdict:** no public per-tenant JSON or RSS list. The board is HTML; each job
page has a clean Schema.org `JobPosting`, so a bounded HTML-list + JSON-LD-detail
connector is possible, but the value is low (5 rows).

#### What exists

```text
# Board (HTML; title, place, department only)
GET https://{slug}.applytojob.com/apply

# Job page (HTML with Schema.org JobPosting)
GET https://{slug}.applytojob.com/apply/{token}/{slug}
    -> <script type="application/ld+json">
       { "@type":"JobPosting", "title", "datePosted", "employmentType",
         "description", "jobLocation", "url", "validThrough",
         "uniqueJobCode", "experienceRequirements" }
```

**Verified live:** `https://h2oai.applytojob.com/apply` returned 22 job links;
`.../apply/auLN1iviWT/Software-Engineer-DevOps` returned one `JobPosting` with a
29,928-char `description`.

**No RSS:** `/apply/jobs/rss`, `/apply/rss`, `/apply/jobs/json`, and
`/apply/jobs.xml` all returned HTML 404/410 pages, not feeds.

#### Robots / sitemaps

`https://h2oai.applytojob.com/robots.txt` allows the board and job pages
(`Disallow: /cb` only) and advertises global Google sitemaps:

```text
Sitemap: http://app.jazz.co/feeds/google/xml/0
... /1 ... /2 ... /3 ... /4
```

Those sitemaps are **global across all JazzHR tenants** (`urlset` of
`https://{tenant}.applytojob.com/apply/...`), not per-company. Filtering them by
host is possible but wasteful and couples the app to a global feed. A per-tenant
HTML list is cleaner.

#### Why not build now

- The list is HTML-only; a connector must parse job links from the board page,
  then fetch one JSON-LD page per job. That is a platform-specific HTML parser
  plus N+1 requests for 5 rows.
- If built later, the correct shape is “HTML list → JSON-LD detail”, not a JSON
  API. It would also work for Radancy/TalentBrew sites, so it may be worth
  generalizing as a `jsonld-sitemap`/`jsonld-list` connector rather than a
  JazzHR-specific one.

**Dataset:** 5 rows (H2O.ai, Richpanel, HackerEarth, iManage, Jar). Leave manual.

---

## 3. Cross-cutting security & compliance

1. **All fetches through `safeFetchPublicUrl`.** It already accepts a
   `method` option, so Workable/Phenom POSTs are possible. Add a small
   `postPublicJson()` helper in `server/connectors/utils.ts` that:
   - sets `Content-Type: application/json`, a stable UA, and a body;
   - reuses `safeFetchPublicUrl` (SSRF, redirect/DNS revalidation, size/time
     limits);
   - maps errors with `mapSsrfErrorToConnectorError` and
     `throwIfHttpErrorStatus`.
2. **Allowlist per platform.**
   - Workable: `apply.workable.com`.
   - BambooHR: `^[a-z0-9-]+\.bamboohr\.com$`.
   - Breezy: `^[a-z0-9-]+\.breezy\.hr$`.
   - Phenom: a checked-in set of verified hosts (no wildcard). This is the only
     platform where the host is the tenant, so the allowlist is mandatory.
   Never fetch a CSV `fetch_url` that is not on the allowlist.
3. **Do not fetch apply/login pages.** For every platform, stop at the public
   board/list/detail JSON. Never post to application forms, never store
   credentials, never bypass a Cloudflare challenge.
4. **Descriptions:** always `sanitizeJobHtml()`; strip scripts/forms/tracking
   URLs; canonicalize job links with `canonicalizeJobUrl()`.
5. **Rate limits / caching:** honor `ETag`/`Last-Modified` where the GET
   endpoints provide them (BambooHR, Breezy); for POST endpoints, cache the
   last-seen job ids and skip unchanged detail fetches. Cap detail enrichment
   per refresh. Use 360-minute refresh for the three simple ATSes and 720 for
   Phenom (or a list-only 360 + lazy detail).
6. **403/429/5xx mapping:** 403 → `ACCESS_DENIED` (non-retryable; disable and
   surface the reason), 404 → `NOT_FOUND`, 429 → `RATE_LIMITED` (retryable),
   timeouts → `NETWORK_TIMEOUT`, HTML where JSON was expected →
   `MALFORMED_RESPONSE`/`UNSUPPORTED_STRUCTURE`.

---

## 4. Recommended implementation order

Ordered by value ÷ effort, using current dataset row counts.

| Order | Platform | Rows | Effort | Why this order |
|---:|---|---:|---|---|
| 1 | **Workable** | 8 new | Low (1 connector, 1 POST helper) | Cleanest JSON, cursor pagination, account validation, no HTML |
| 2 | **BambooHR** | 6 | Low (2 GETs, no pagination) | Whole board in one call; detail gives description + date + pay |
| 3 | **Breezy HR** | 2 | Low–medium (JSON list + JSON-LD detail) | Tiny row count, but the detail parser is reusable for other JSON-LD sites |
| 4 | **Phenom** | 24 | Medium–high (POST list + POST detail, host allowlist, bot walls) | Largest row count of the eight; do it after the simple ones prove the POST helper and detail-cap pattern |
| — | JazzHR | 5 | Medium (HTML list + JSON-LD) | Optional later; better generalized as a JSON-LD-list connector |
| — | iCIMS | 12 | High (HTML, robots closed) | Do not build |
| — | SuccessFactors | 15 | High (theme-dependent, HTML detail) | Do not build |
| — | Taleo | 1 | High (portal scraping, HTML detail) | Do not build; no real tenant in dataset |

### Wiring checklist for each new `SourceType`

When adding `workable`, `bamboohr`, `breezy`, `phenom`, update all of these
together (per `PARSER_BUILD_INSTRUCTIONS.md` §3.1.5):

1. `server/db/schema/jobs.ts` — `SOURCE_TYPES`.
2. `server/connectors/types.ts` — `ConnectorSourceType`.
3. `server/services/sources.ts` — `SOURCE_REFRESH_RULES` and
   `FETCHABLE_SOURCE_TYPES`.
4. `server/connectors/index.ts` — register the connector.
5. `server/services/source-csv-import.ts` — map `detected_platform` →
   `sourceType` for rows that were imported as `manual`.
6. `tests/unit/slice3-discovery.test.ts` (or a new fixture file) — list +
   detail fixtures, pagination, invalid tenant, malformed response, SSRF host
   rejection.

### Reclassification pass

After a connector lands, re-run validation for rows with the matching
`detected_platform` and update:

```text
sourceType: manual -> workable | bamboohr | breezy | phenom
appSupported: false -> true
sourceIdentifier: repaired slug/subdomain/host
fetch.method: unsupported -> ats_api
fetch.endpoint: real endpoint template (not prose)
```

Only enable rows whose `validate()` succeeds. Keep the rest disabled with the
final URL and error reason preserved.

---

## 5. Test plan / acceptance (per connector)

- **List fixture** with 2–3 jobs → assert `NormalizedJob` title, externalId,
  location, dates, canonical/apply URL.
- **Detail fixture** → assert description HTML is sanitized and plain text is
  derived; assert salary parsing only when unambiguous.
- **Pagination**:
  - Workable: first page `nextPage` token → second page distinct ids → null ends.
  - Phenom: `from` 0/500 → distinct ids; `totalHits` respected; 10k cap stops.
  - BambooHR/Breezy: `meta.totalCount` / array length; no cursor.
- **Invalid tenant**:
  - Workable: 404 account → `NOT_FOUND`.
  - BambooHR: redirect to marketing HTML → `NOT_FOUND`.
  - Breezy: 404 → `NOT_FOUND`.
  - Phenom: 403/HTML challenge → `ACCESS_DENIED`; `totalHits: 0` on a valid
    response is an empty board, not an error.
- **SSRF**: a `fetch_url`/host outside the platform allowlist is rejected
  before any request; private IPs blocked by `safeFetchPublicUrl`.
- **No live network in CI**: all fixtures mocked, including POST bodies.
- **Import**: a mixed CSV imports with per-row statuses; these rows are created
  disabled and do not abort the import.

---

## 6. Exact endpoint cheat sheet

```text
WORKABLE
  validate  GET  https://apply.workable.com/api/v1/accounts/{slug}
  list      POST https://apply.workable.com/api/v2/accounts/{slug}/jobs
                 body {} then {"token":"<nextPage>"}   (10/page)
  detail    GET  https://apply.workable.com/api/v1/accounts/{slug}/jobs/{shortcode}
  job URL        https://apply.workable.com/{slug}/j/{shortcode}/

BAMBOOHR
  list      GET  https://{slug}.bamboohr.com/careers/list
  detail    GET  https://{slug}.bamboohr.com/careers/{id}/detail
  job URL        https://{slug}.bamboohr.com/careers/{id}

BREEZY
  list      GET  https://{slug}.breezy.hr/json
  detail    GET  https://{slug}.breezy.hr/p/{friendly_id}   (JSON-LD JobPosting)
  job URL        https://{slug}.breezy.hr/p/{friendly_id}

PHENOM
  list      POST https://{careers_host}/widgets
                 {"ddoKey":"refineSearch","jobs":true,"from":0,"size":500,
                  "sort":{"order":"desc","field":"dateCreated"}}
  detail    POST https://{careers_host}/widgets
                 {"ddoKey":"jobDetail","jobId":"<jobId>"}
  job URL        https://{careers_host}/global/en/job/{jobId}

JAZZHR (not building)
  board     GET  https://{slug}.applytojob.com/apply
  detail    GET  https://{slug}.applytojob.com/apply/{token}/{slug}  (JSON-LD)

iCIMS (not building)
  board     GET  https://{host}/jobs/search?ss=1&in_iframe=1  (HTML only)

SUCCESSFACTORS (not building)
  classic   GET  https://{host}/search-jobs/?q=&startrow=0  (HTML, 25/page)
  unify     POST https://{host}/services/recruiting/v1/jobs  (tenant-specific)

TALEO (not building)
  search    POST https://{tenant}.taleo.net/careersection/rest/jobboard/searchjobs?lang=en&portal={portal}
                 header tz: GMT+00:00, body {"multilineEnabled":false,"pageNo":1}
  detail    GET  https://{tenant}.taleo.net/careersection/{section}/jobdetail.ftl?job={id}&lang=en
```

---

## 7. Final recommendation

**Build now (in this order):** Workable → BambooHR → Breezy HR → Phenom People.

These four are public, no-auth, and return structured job data. Workable,
BambooHR, and Breezy are low-effort and can land quickly; Phenom is the largest
single win (24 rows) but needs a host allowlist, POST support, detail caps, and
bot-wall handling.

**Keep manual-only:** iCIMS, SAP SuccessFactors, Taleo, JazzHR.

- iCIMS: HTML-only and `robots.txt` often `Disallow: /`.
- SuccessFactors: theme-dependent, no generic JSON, HTML detail, Cloudflare on
  `jobs.sap.com`.
- Taleo: semi-public JSON search but portal-id scraping and HTML detail; the
  only dataset row is actually Radancy.
- JazzHR: HTML list + JSON-LD detail; no JSON/RSS list; 5 rows. Revisit only if
  a general “HTML list → JSON-LD detail” connector is built for other platforms.

For all of them, keep the branded careers URL as the Apply link and preserve the
verified host in `configJson` so a future connector or a manual re-probe can
reclassify without redoing the whole dataset.
