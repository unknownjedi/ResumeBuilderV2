import { safeFetchPublicUrl, type SafeFetchResult } from "../../security/ssrf";
import {
  ConnectorError,
  type FetchBatch,
  type JobSourceConnector,
  type NormalizedJob,
  type SourceConfig,
  type ValidationResult,
} from "../types";
import {
  DEFAULT_CONNECTOR_USER_AGENT,
  decodeHtmlEntities,
  inferCountryCode,
  isRecord,
  mapSsrfErrorToConnectorError,
  nonEmptyString,
  normalizeDescription,
  normalizeWorkplaceType,
  parseIso8601Date,
  safeCanonicalUrl,
  stableHashId,
  throwIfHttpErrorStatus,
  validateStaticOrConfiguredUrl,
} from "../utils";

/**
 * Workday public CXS boards are always hosted on
 * `{tenant}.wd{N}.myworkdayjobs.com`. This is the hard host allowlist: the
 * tenant and wd number in the host are also the tenant/site identifiers used
 * to construct every CXS request. No user-supplied host is ever fetched
 * directly.
 */
const WORKDAY_HOST_RE =
  /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)\.(wd\d{1,3})\.myworkdayjobs\.com$/;
const WORKDAY_TENANT_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;
const WORKDAY_SITE_RE = /^[A-Za-z0-9][A-Za-z0-9._~-]*$/;
const WORKDAY_LOCALE_RE = /^[a-z]{2}(?:[-_][A-Za-z]{2})?$/;
const WORKDAY_TENANT_WD_RE = /^([a-z0-9-]+)\.(wd\d{1,3})$/i;

const WORKDAY_PAGE_LIMIT = 20;
/**
 * Workday CXS is rate limited and experimental. Cap list pagination and detail
 * fan-out so one unusually large board cannot turn a refresh into hundreds of
 * requests.
 */
const WORKDAY_MAX_PAGES = 25;
const WORKDAY_DETAIL_CONCURRENCY = 5;
const DEFAULT_WD = "wd1";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface WorkdayBoard {
  tenant: string;
  /** Canonical CXS host, always `{tenant}.{wd}.myworkdayjobs.com`. */
  host: string;
  /** `wd` prefix plus the tenant's shard number, e.g. `wd5`. */
  wd: string;
  site: string;
  locale: string | null;
  /** Public board URL (`https://{host}/{locale?}/{site}`). */
  boardUrl: string;
}

interface WorkdayHostParts {
  tenant: string;
  host: string;
  wd: string;
}

type WorkdayReference =
  | { kind: "board"; board: WorkdayBoard }
  | ({ kind: "host" } & WorkdayHostParts)
  | { kind: "tenantSite"; tenant: string; wd: string | null; site: string }
  | { kind: "tenant"; tenant: string; wd: string | null }
  | { kind: "invalidHost"; host: string };

interface WorkdayListPage {
  total: number | null;
  postings: unknown[];
  etag?: string;
  lastModified?: string;
}

function assertValidSite(site: string): void {
  if (
    !WORKDAY_SITE_RE.test(site) ||
    site === "." ||
    site === ".." ||
    site.includes("..") ||
    site.includes("/")
  ) {
    throw new ConnectorError(
      "INVALID_CONFIG",
      "Workday site name contains invalid characters.",
      { retryable: false }
    );
  }
}

function normalizeWd(value: unknown): string | null {
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 999
  ) {
    return `wd${value}`;
  }

  const raw = nonEmptyString(value)?.toLowerCase();
  if (!raw) return null;
  const match = /^(?:wd)?(\d{1,3})$/.exec(raw);
  return match ? `wd${match[1]}` : null;
}

function buildHostParts(tenant: string, wd: string | null): WorkdayHostParts {
  const cleanTenant = tenant.trim().toLowerCase();
  if (!WORKDAY_TENANT_RE.test(cleanTenant)) {
    throw new ConnectorError(
      "INVALID_CONFIG",
      "Workday tenant contains invalid characters.",
      { retryable: false }
    );
  }

  const cleanWd = normalizeWd(wd) ?? DEFAULT_WD;
  return {
    tenant: cleanTenant,
    wd: cleanWd,
    host: `${cleanTenant}.${cleanWd}.myworkdayjobs.com`,
  };
}

function buildBoard(
  hostParts: WorkdayHostParts,
  site: string,
  locale: string | null
): WorkdayBoard {
  assertValidSite(site);
  const cleanLocale = locale && WORKDAY_LOCALE_RE.test(locale) ? locale : null;
  const boardUrl = `https://${hostParts.host}${
    cleanLocale ? `/${cleanLocale}` : ""
  }/${site}`;

  return {
    tenant: hostParts.tenant,
    host: hostParts.host,
    wd: hostParts.wd,
    site,
    locale: cleanLocale,
    boardUrl,
  };
}

function parseWorkdayUrlReference(input: string): WorkdayReference {
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    return { kind: "invalidHost", host: "" };
  }

  const hostname = parsed.hostname.replace(/\.+$/, "").toLowerCase();
  const hostMatch = WORKDAY_HOST_RE.exec(hostname);
  if (!hostMatch) {
    return { kind: "invalidHost", host: hostname };
  }

  const hostParts: WorkdayHostParts = {
    tenant: hostMatch[1],
    wd: hostMatch[2],
    host: hostname,
  };

  const segments = parsed.pathname
    .split("/")
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });

  if (segments.length === 0) {
    return { kind: "host", ...hostParts };
  }

  // A single locale-looking segment is ambiguous; treat it as `host` so the
  // caller can supply the site explicitly.
  if (segments.length === 1 && WORKDAY_LOCALE_RE.test(segments[0])) {
    return { kind: "host", ...hostParts };
  }

  let locale: string | null = null;
  let site: string | null = null;
  if (segments.length >= 2 && WORKDAY_LOCALE_RE.test(segments[0])) {
    locale = segments[0];
    site = segments[1];
  } else {
    site = segments[0];
  }

  if (!site || !isValidSiteCandidate(site)) {
    return { kind: "host", ...hostParts };
  }

  return { kind: "board", board: buildBoard(hostParts, site, locale) };
}

function isValidSiteCandidate(site: string): boolean {
  return (
    WORKDAY_SITE_RE.test(site) &&
    site !== "." &&
    site !== ".." &&
    !site.includes("..") &&
    !site.includes("/")
  );
}

/**
 * Parses a Workday board URL or an equivalent host/tenant/site reference.
 * Raw values may be:
 *   - `https://{tenant}.wd{N}.myworkdayjobs.com/{locale?}/{site}`
 *   - `{tenant}.wd{N}.myworkdayjobs.com/{locale?}/{site}` (scheme omitted)
 *   - `{tenant}.wd{N}.myworkdayjobs.com` (host only; site supplied separately)
 *   - `{tenant}/{site}`, `{tenant}.{wd}/{site}`
 *   - `{tenant}` (tenant only; site supplied separately)
 */
export function parseWorkdayReference(input: string): WorkdayReference {
  const trimmed = input.trim();
  if (!trimmed) return { kind: "invalidHost", host: "" };

  if (trimmed.includes("://")) {
    return parseWorkdayUrlReference(trimmed);
  }

  const separator = trimmed.includes("/")
    ? "/"
    : trimmed.includes("|")
      ? "|"
      : trimmed.includes(":")
        ? ":"
        : null;

  if (separator) {
    const [firstRaw, ...rest] = trimmed.split(separator);
    const first = firstRaw.trim();
    const remainder = rest.join(separator).trim();

    if (!first) {
      return { kind: "invalidHost", host: "" };
    }

    const tenantWd = WORKDAY_TENANT_WD_RE.exec(first);
    if (tenantWd) {
      const site = remainder.split(/[/|:?#]/).find(Boolean) ?? "";
      if (site && isValidSiteCandidate(site)) {
        return {
          kind: "tenantSite",
          tenant: tenantWd[1].toLowerCase(),
          wd: tenantWd[2].toLowerCase(),
          site,
        };
      }
      return { kind: "invalidHost", host: first.toLowerCase() };
    }

    if (WORKDAY_HOST_RE.test(first.toLowerCase())) {
      return parseWorkdayUrlReference(
        `https://${trimmed.replace(separator, "/")}`
      );
    }

    if (WORKDAY_TENANT_RE.test(first) && remainder) {
      const site = remainder.split(/[/|:?#]/).find(Boolean) ?? "";
      if (site && isValidSiteCandidate(site)) {
        return {
          kind: "tenantSite",
          tenant: first.toLowerCase(),
          wd: null,
          site,
        };
      }
    }

    if (first.includes(".")) {
      return { kind: "invalidHost", host: first.toLowerCase() };
    }
    return { kind: "invalidHost", host: first.toLowerCase() };
  }

  const hostMatch = WORKDAY_HOST_RE.exec(trimmed.toLowerCase());
  if (hostMatch) {
    return {
      kind: "host",
      tenant: hostMatch[1],
      wd: hostMatch[2],
      host: `${hostMatch[1]}.${hostMatch[2]}.myworkdayjobs.com`,
    };
  }

  const tenantWd = WORKDAY_TENANT_WD_RE.exec(trimmed);
  if (tenantWd) {
    const hostParts = buildHostParts(tenantWd[1], tenantWd[2]);
    return { kind: "host", ...hostParts };
  }

  if (trimmed.includes(".")) {
    return { kind: "invalidHost", host: trimmed.toLowerCase() };
  }

  if (WORKDAY_TENANT_RE.test(trimmed)) {
    return { kind: "tenant", tenant: trimmed.toLowerCase(), wd: null };
  }

  return { kind: "invalidHost", host: trimmed.toLowerCase() };
}

/**
 * Parses a full Workday board URL, extracting tenant, wd shard, optional
 * locale, and site. Throws `ACCESS_DENIED` for non-`myworkdayjobs.com` hosts
 * and `INVALID_CONFIG` when the URL does not contain a site.
 */
export function parseWorkdayBoardUrl(input: string): WorkdayBoard {
  const reference = parseWorkdayReference(input);
  if (reference.kind === "board") {
    return reference.board;
  }
  if (reference.kind === "invalidHost") {
    throw new ConnectorError(
      "ACCESS_DENIED",
      "Workday host must be <tenant>.wd<N>.myworkdayjobs.com.",
      { retryable: false }
    );
  }
  throw new ConnectorError(
    "INVALID_CONFIG",
    "Workday board URL must include a site (/{locale?}/{site}).",
    { retryable: false }
  );
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (isRecord(value)) {
      const nested =
        nonEmptyString(value.descriptor) ??
        nonEmptyString(value.name) ??
        nonEmptyString(value.text);
      if (nested) return nested;
    } else {
      const str = nonEmptyString(value);
      if (str) return str;
    }
  }
  return null;
}

/**
 * Resolves a board from a `SourceConfig`, combining host-only identifiers,
 * full board URLs, and explicit tenant/site config. Never accepts an arbitrary
 * host as the fetch target.
 */
export function resolveWorkdayBoard(config: SourceConfig): WorkdayBoard {
  const rawConfig = isRecord(config.config) ? config.config : {};
  const fetchConfig = isRecord(rawConfig.fetchConfig)
    ? rawConfig.fetchConfig
    : {};
  const fetchNode = isRecord(fetchConfig.fetch) ? fetchConfig.fetch : {};

  const explicitSite = firstString(
    rawConfig.site,
    rawConfig.workdaySite,
    rawConfig.jobSite
  );
  const explicitLocale = firstString(
    rawConfig.locale,
    rawConfig.workdayLocale
  );
  const explicitTenant = firstString(
    rawConfig.tenant,
    rawConfig.workdayTenant
  );
  const explicitHost = firstString(
    rawConfig.host,
    rawConfig.wdHost,
    rawConfig.workdayHost
  );
  const explicitWd = normalizeWd(
    rawConfig.wd ?? rawConfig.wdNumber ?? rawConfig.workdayWd
  );

  const candidates = [
    config.sourceIdentifier,
    config.baseUrl,
    rawConfig.boardUrl,
    rawConfig.atsBoardUrl,
    fetchNode.boardPageUrl,
    fetchConfig.baseUrl,
  ]
    .map((candidate) => nonEmptyString(candidate))
    .filter((candidate): candidate is string => candidate !== null);

  const references = candidates.map((value) => ({
    value,
    reference: parseWorkdayReference(value),
  }));

  // A complete board URL is authoritative and already contains the site.
  for (const { reference } of references) {
    if (reference.kind === "board") {
      return buildBoard(
        {
          tenant: reference.board.tenant,
          wd: reference.board.wd,
          host: reference.board.host,
        },
        reference.board.site,
        reference.board.locale ?? explicitLocale
      );
    }
  }

  let hostParts: WorkdayHostParts | null = null;
  let site: string | null = explicitSite;
  let invalidHost: string | null = null;

  for (const { reference } of references) {
    switch (reference.kind) {
      case "host":
        hostParts ??= {
          tenant: reference.tenant,
          wd: reference.wd,
          host: reference.host,
        };
        break;
      case "tenantSite":
        hostParts ??= buildHostParts(
          reference.tenant,
          reference.wd ?? explicitWd
        );
        site ??= reference.site;
        break;
      case "tenant":
        hostParts ??= buildHostParts(
          reference.tenant,
          reference.wd ?? explicitWd
        );
        break;
      case "invalidHost":
        invalidHost ??= reference.host;
        break;
      default:
        break;
    }
  }

  if (!hostParts && explicitHost) {
    const reference = parseWorkdayReference(explicitHost);
    if (reference.kind === "board") {
      return buildBoard(
        {
          tenant: reference.board.tenant,
          wd: reference.board.wd,
          host: reference.board.host,
        },
        reference.board.site,
        reference.board.locale ?? explicitLocale
      );
    }
    if (reference.kind === "host") {
      hostParts = {
        tenant: reference.tenant,
        wd: reference.wd,
        host: reference.host,
      };
    } else if (reference.kind === "tenantSite") {
      hostParts = buildHostParts(
        reference.tenant,
        reference.wd ?? explicitWd
      );
      site ??= reference.site;
    } else if (reference.kind === "invalidHost") {
      invalidHost ??= reference.host;
    }
  }

  if (!hostParts && explicitTenant) {
    const tenantWd = WORKDAY_TENANT_WD_RE.exec(explicitTenant);
    if (tenantWd) {
      hostParts = buildHostParts(tenantWd[1], tenantWd[2]);
    } else {
      const reference = parseWorkdayReference(explicitTenant);
      if (reference.kind === "host") {
        hostParts = {
          tenant: reference.tenant,
          wd: reference.wd,
          host: reference.host,
        };
      } else {
        hostParts = buildHostParts(explicitTenant, explicitWd);
      }
    }
  }

  if (!hostParts) {
    if (invalidHost) {
      throw new ConnectorError(
        "ACCESS_DENIED",
        "Workday source host must be <tenant>.wd<N>.myworkdayjobs.com.",
        { retryable: false }
      );
    }
    throw new ConnectorError(
      "INVALID_CONFIG",
      "Workday source requires a board URL or tenant/site configuration.",
      { retryable: false }
    );
  }

  if (!site) {
    throw new ConnectorError(
      "INVALID_CONFIG",
      "Workday source requires a site name (board URL /{locale?}/{site}).",
      { retryable: false }
    );
  }

  return buildBoard(hostParts, site, explicitLocale);
}

function assertAllowedWorkdayUrl(urlString: string): void {
  let parsed: URL;
  try {
    parsed = new URL(urlString);
  } catch (err) {
    throw new ConnectorError("ACCESS_DENIED", "Invalid Workday response URL.", {
      retryable: false,
      cause: err,
    });
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ConnectorError(
      "ACCESS_DENIED",
      "Workday response URL must use http or https.",
      { retryable: false }
    );
  }

  if (!WORKDAY_HOST_RE.test(parsed.hostname.toLowerCase())) {
    throw new ConnectorError(
      "ACCESS_DENIED",
      "Workday response host is not an allowed *.myworkdayjobs.com tenant host.",
      { retryable: false }
    );
  }
}

function buildCxsBase(board: WorkdayBoard): string {
  return `https://${board.host}/wday/cxs/${encodeURIComponent(
    board.tenant
  )}/${encodeURIComponent(board.site)}`;
}

function buildListUrl(board: WorkdayBoard): string {
  return `${buildCxsBase(board)}/jobs`;
}

function normalizeExternalPath(value: unknown): string | null {
  const raw = nonEmptyString(value);
  if (!raw) return null;

  let pathname = raw;
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("//")) {
    try {
      pathname = new URL(raw, "https://myworkdayjobs.com").pathname;
    } catch {
      return null;
    }
  }

  const withoutQuery = pathname.split(/[?#]/, 1)[0];
  const trimmed = withoutQuery.replace(/^\/+/, "").replace(/\/+$/, "");
  if (!trimmed) return null;
  const segments = trimmed.split("/");
  if (segments.some((segment) => segment === ".." || segment === ".")) {
    return null;
  }
  return `/${trimmed}`;
}

function buildJobPath(externalPath: string): string {
  const relative = externalPath.replace(/^\/+/, "");
  return relative.startsWith("job/") ? relative : `job/${relative}`;
}

function buildJobUrl(board: WorkdayBoard, externalPath: string): string {
  return `${board.boardUrl}/${buildJobPath(externalPath)}`;
}

function buildDetailUrl(board: WorkdayBoard, externalPath: string): string {
  return `${buildCxsBase(board)}/${buildJobPath(externalPath)}`;
}

async function workdayRequest(
  url: string,
  config: SourceConfig,
  options: { method: "GET" | "POST"; body?: string }
): Promise<SafeFetchResult> {
  const headers: Record<string, string> = {
    "User-Agent": DEFAULT_CONNECTOR_USER_AGENT,
    Accept: "application/json",
  };
  if (options.method === "POST") {
    headers["Content-Type"] = "application/json";
  }

  let response: SafeFetchResult;
  try {
    response = await safeFetchPublicUrl(url, {
      method: options.method,
      headers,
      body: options.body,
      fetchImpl: config.fetchImpl,
      lookup: config.lookup,
      timeoutMs: config.timeoutMs,
    });
  } catch (err) {
    throw mapSsrfErrorToConnectorError(err);
  }

  // Redirects are validated by safeFetchPublicUrl's SSRF checks, but the
  // Workday allowlist must also hold for the final hop.
  assertAllowedWorkdayUrl(response.url);
  return response;
}

function parseJsonResponse(
  response: SafeFetchResult,
  label: string
): unknown {
  try {
    return JSON.parse(response.text());
  } catch (err) {
    throw new ConnectorError(
      "MALFORMED_RESPONSE",
      `${label} returned invalid JSON.`,
      { retryable: false, httpStatus: response.status, cause: err }
    );
  }
}

async function fetchWorkdayListPage(
  board: WorkdayBoard,
  config: SourceConfig,
  offset: number,
  limit: number
): Promise<WorkdayListPage> {
  const response = await workdayRequest(buildListUrl(board), config, {
    method: "POST",
    body: JSON.stringify({
      appliedFacets: {},
      limit,
      offset,
      searchText: "",
    }),
  });

  throwIfHttpErrorStatus(response.status, "Workday CXS");

  const parsed = parseJsonResponse(response, "Workday CXS");
  if (!isRecord(parsed) || !Array.isArray(parsed.jobPostings)) {
    throw new ConnectorError(
      "MALFORMED_RESPONSE",
      "Workday CXS response is missing a jobPostings array.",
      { retryable: false, httpStatus: response.status }
    );
  }

  let total: number | null = null;
  const rawTotal = parsed.total;
  if (rawTotal !== undefined && rawTotal !== null) {
    if (
      typeof rawTotal !== "number" ||
      !Number.isFinite(rawTotal) ||
      rawTotal < 0
    ) {
      throw new ConnectorError(
        "MALFORMED_RESPONSE",
        "Workday CXS response has an invalid total.",
        { retryable: false, httpStatus: response.status }
      );
    }
    total = rawTotal;
  }

  return {
    total,
    postings: parsed.jobPostings,
    etag: response.headers.get("etag") ?? undefined,
    lastModified: response.headers.get("last-modified") ?? undefined,
  };
}

async function fetchWorkdayDetail(
  board: WorkdayBoard,
  config: SourceConfig,
  externalPath: string
): Promise<Record<string, unknown> | null> {
  try {
    const response = await workdayRequest(
      buildDetailUrl(board, externalPath),
      config,
      { method: "GET" }
    );

    if (
      response.status === 403 ||
      response.status === 404 ||
      response.status === 410 ||
      response.status === 429
    ) {
      return null;
    }

    throwIfHttpErrorStatus(response.status, "Workday job detail");
    const parsed = parseJsonResponse(response, "Workday job detail");
    if (!isRecord(parsed)) return null;

    if (isRecord(parsed.jobPosting)) return parsed.jobPosting;
    if (isRecord(parsed.jobPostingInfo)) return parsed.jobPostingInfo;
    return null;
  } catch {
    // Detail is best-effort: a failed description fetch must not drop a valid
    // list posting. The list fields are used as a fallback by normalize().
    return null;
  }
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  if (items.length === 0) return results;

  let nextIndex = 0;
  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (true) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= items.length) return;
        results[index] = await mapper(items[index], index);
      }
    }
  );

  await Promise.all(workers);
  return results;
}

function parseWorkdayPostedOn(value: unknown): string | null {
  const raw = nonEmptyString(value);
  if (!raw) return null;

  const iso = parseIso8601Date(raw);
  if (iso) return iso;

  const dateMatch = /(\d{4}-\d{2}-\d{2})/.exec(raw);
  if (dateMatch) {
    const parsed = parseIso8601Date(dateMatch[1]);
    if (parsed) return parsed;
  }

  const lower = raw.toLowerCase();
  const now = Date.now();
  const relative = /(\d+)\s*\+?\s*(hour|hours|day|days|week|weeks|month|months)\s+ago/.exec(
    lower
  );
  if (relative) {
    const amount = Number.parseInt(relative[1], 10);
    const unit = relative[2];
    let deltaMs = 0;
    if (unit.startsWith("hour")) deltaMs = amount * 60 * 60 * 1000;
    else if (unit.startsWith("day")) deltaMs = amount * DAY_MS;
    else if (unit.startsWith("week")) deltaMs = amount * 7 * DAY_MS;
    else deltaMs = amount * 30 * DAY_MS;
    return new Date(now - deltaMs).toISOString();
  }

  if (/\btoday\b/.test(lower)) {
    return new Date(now).toISOString();
  }
  if (/\byesterday\b/.test(lower)) {
    return new Date(now - DAY_MS).toISOString();
  }

  return null;
}

function normalizeWorkdayEmploymentType(value: unknown): string | null {
  const raw = nonEmptyString(value);
  if (!raw) return null;

  const compact = raw.toLowerCase().replace(/[_\s-]+/g, "");
  switch (compact) {
    case "fulltime":
      return "Full-time";
    case "parttime":
      return "Part-time";
    case "intern":
    case "internship":
      return "Internship";
    case "contract":
    case "contractor":
      return "Contract";
    case "temporary":
      return "Temporary";
    default:
      return raw;
  }
}

function readWorkdayLocation(
  value: Record<string, unknown> | null
): string | null {
  if (!value) return null;

  const direct =
    nonEmptyString(value.locationsText) ??
    nonEmptyString(value.locationText);
  if (direct) return direct;

  const single = firstString(value.location, value.locationName);
  if (single) return single;

  for (const key of ["locations", "additionalLocations"]) {
    const list = value[key];
    if (!Array.isArray(list)) continue;
    const parts = list
      .map((entry) =>
        isRecord(entry)
          ? firstString(entry.descriptor, entry.name, entry.text)
          : nonEmptyString(entry)
      )
      .filter((entry): entry is string => entry !== null);
    if (parts.length > 0) {
      return parts.join(" / ");
    }
  }

  return null;
}

function readWorkdayCountry(
  value: Record<string, unknown> | null
): string | null {
  if (!value) return null;
  return firstString(value.country, value.countryCode, value.countryName);
}

function readWorkdayDescription(
  value: Record<string, unknown> | null
): { html: string | null; plain: string | null } {
  if (!value) return { html: null, plain: null };

  const rawHtml = firstString(
    value.jobDescription,
    value.description,
    value.jobDescriptionHtml,
    value.descriptionHtml
  );
  const plain = firstString(
    value.jobDescriptionText,
    value.descriptionText,
    value.jobDescriptionPlain
  );

  // Some CXS tenants return the description as entity-encoded HTML.
  const html =
    rawHtml && !rawHtml.includes("<") && /&lt;[a-z!/]/i.test(rawHtml)
      ? decodeHtmlEntities(rawHtml)
      : rawHtml;

  return { html, plain };
}

function firstStringFromArray(values: unknown[]): string | null {
  for (const value of values) {
    const str = nonEmptyString(value);
    if (str) return str;
  }
  return null;
}

function extractWorkdayItems(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (isRecord(raw)) {
    if (Array.isArray(raw.jobPostings)) return raw.jobPostings;
    return [raw];
  }
  throw new ConnectorError(
    "MALFORMED_RESPONSE",
    "Expected Workday job postings as an array or object.",
    { retryable: false }
  );
}

export const workdayConnector: JobSourceConnector = {
  async validate(config: SourceConfig): Promise<ValidationResult> {
    try {
      const board = resolveWorkdayBoard(config);
      await validateStaticOrConfiguredUrl(buildListUrl(board), config);
      const page = await fetchWorkdayListPage(board, config, 0, 1);

      if (page.total === null) {
        throw new ConnectorError(
          "MALFORMED_RESPONSE",
          "Workday CXS validation response is missing a numeric total.",
          { retryable: false }
        );
      }

      return {
        valid: true,
        normalizedIdentifier: `${board.tenant}/${board.site}`,
        normalizedBaseUrl: board.boardUrl,
        warnings:
          page.postings.length === 0 && page.total === 0
            ? ["Workday board is valid but currently has no postings."]
            : undefined,
      };
    } catch (err) {
      if (err instanceof ConnectorError) {
        return {
          valid: false,
          errorCode: err.code,
          errorMessage: err.message,
        };
      }
      return {
        valid: false,
        errorCode: "NETWORK_TIMEOUT",
        errorMessage:
          err instanceof Error
            ? err.message
            : "Workday validation request failed.",
      };
    }
  },

  async fetch(config: SourceConfig, cursor?: string): Promise<FetchBatch> {
    const board = resolveWorkdayBoard(config);
    const fetchedAt = new Date().toISOString();

    let currentOffset = 0;
    if (cursor !== undefined && cursor !== "") {
      const parsedCursor = Number.parseInt(cursor, 10);
      if (
        !Number.isFinite(parsedCursor) ||
        parsedCursor < 0 ||
        String(parsedCursor) !== cursor.trim()
      ) {
        throw new ConnectorError(
          "INVALID_CONFIG",
          "Invalid Workday pagination cursor.",
          { retryable: false }
        );
      }
      currentOffset = parsedCursor;
    }
    const initialOffset = currentOffset;

    const collectedJobs: unknown[] = [];
    let total: number | null = null;
    let fullyCovered = false;
    let pageCount = 0;
    let sourceEtag: string | undefined;
    let sourceLastModified: string | undefined;

    while (pageCount < WORKDAY_MAX_PAGES) {
      const page = await fetchWorkdayListPage(
        board,
        config,
        currentOffset,
        WORKDAY_PAGE_LIMIT
      );
      pageCount += 1;

      if (pageCount === 1) {
        sourceEtag = page.etag;
        sourceLastModified = page.lastModified;
      }
      if (total === null) {
        total = page.total;
      }

      const count = page.postings.length;
      collectedJobs.push(...page.postings);
      currentOffset += count;

      if (count === 0) {
        fullyCovered = total !== null ? currentOffset >= total : true;
        break;
      }

      if (total !== null) {
        if (currentOffset >= total) {
          fullyCovered = true;
          break;
        }
        // Workday may return fewer than `limit` items while more remain; keep
        // paging until the reported total is covered.
        continue;
      }

      if (count < WORKDAY_PAGE_LIMIT) {
        fullyCovered = true;
        break;
      }
    }

    const detailResults = await mapWithConcurrency(
      collectedJobs,
      WORKDAY_DETAIL_CONCURRENCY,
      async (posting) => {
        if (!isRecord(posting)) return null;
        const externalPath = normalizeExternalPath(posting.externalPath);
        if (!externalPath) return null;
        return fetchWorkdayDetail(board, config, externalPath);
      }
    );

    const jobs = collectedJobs.map((posting, index) => {
      if (!isRecord(posting)) return posting;
      return {
        ...posting,
        __workdayDetail: detailResults[index] ?? null,
      };
    });

    return {
      jobs,
      nextCursor: fullyCovered ? undefined : String(currentOffset),
      isCompleteSnapshot: initialOffset === 0 && fullyCovered,
      fetchedAt,
      sourceEtag,
      sourceLastModified,
    };
  },

  normalize(raw: unknown, config: SourceConfig): NormalizedJob[] {
    const items = extractWorkdayItems(raw);

    let board: WorkdayBoard | null = null;
    try {
      board = resolveWorkdayBoard(config);
    } catch {
      board = null;
    }

    const defaultCompany =
      nonEmptyString(config.companyName) ??
      nonEmptyString(config.displayName) ??
      board?.tenant ??
      "Unknown Company";

    return items.map((item) => {
      if (!isRecord(item)) {
        throw new ConnectorError(
          "MALFORMED_RESPONSE",
          "Workday job posting must be an object.",
          { retryable: false }
        );
      }

      const detailWrapper = isRecord(item.jobPosting)
        ? item.jobPosting
        : isRecord(item.jobPostingInfo)
          ? item.jobPostingInfo
          : null;
      const attachedDetail = isRecord(item.__workdayDetail)
        ? item.__workdayDetail
        : isRecord(item.detail)
          ? item.detail
          : null;
      const detail = attachedDetail ?? detailWrapper;
      const base = detailWrapper ?? item;

      const title =
        nonEmptyString(base.title) ?? nonEmptyString(detail?.title);
      if (!title) {
        throw new ConnectorError(
          "MALFORMED_RESPONSE",
          "Workday job posting is missing a required title.",
          { retryable: false }
        );
      }

      const externalPath = normalizeExternalPath(
        nonEmptyString(base.externalPath) ??
          nonEmptyString(detail?.externalPath)
      );
      const bulletFields = Array.isArray(base.bulletFields)
        ? base.bulletFields
        : Array.isArray(detail?.bulletFields)
          ? detail.bulletFields
          : [];

      const locationText =
        readWorkdayLocation(base) ?? readWorkdayLocation(detail);
      const explicitCountry =
        readWorkdayCountry(detail) ?? readWorkdayCountry(base);

      const workplaceRaw = firstString(
        detail?.remoteType,
        detail?.workplaceType,
        detail?.locationType,
        base.remoteType,
        base.workplaceType,
        base.locationType
      );
      const workplaceType = normalizeWorkplaceType(
        workplaceRaw,
        locationText
      );

      const employmentType = normalizeWorkdayEmploymentType(
        firstString(
          detail?.timeType,
          detail?.jobType,
          detail?.employmentType,
          detail?.workerType,
          base.timeType,
          base.jobType,
          base.employmentType
        )
      );

      const detailDescription = readWorkdayDescription(detail);
      const descriptionSource =
        detailDescription.html || detailDescription.plain
          ? detailDescription
          : readWorkdayDescription(base);
      const { descriptionText, descriptionHtmlSanitized } =
        normalizeDescription(descriptionSource.html, descriptionSource.plain);

      const postedOnRaw =
        nonEmptyString(base.postedOn) ??
        nonEmptyString(detail?.postedOn) ??
        nonEmptyString(detail?.startDate);
      const employerPostedAt = parseWorkdayPostedOn(postedOnRaw);

      const boardCanonical =
        board && externalPath
          ? safeCanonicalUrl(buildJobUrl(board, externalPath))
          : null;
      const externalUrl =
        safeCanonicalUrl(detail?.externalUrl) ??
        safeCanonicalUrl(base.externalUrl);
      const canonicalUrl = boardCanonical ?? externalUrl;
      const applyUrl = boardCanonical ?? externalUrl;

      const externalId =
        externalPath ??
        firstStringFromArray(bulletFields) ??
        (canonicalUrl ? stableHashId("workday", canonicalUrl) : null);
      if (!externalId) {
        throw new ConnectorError(
          "MALFORMED_RESPONSE",
          "Workday job posting is missing externalPath and usable identifiers.",
          { retryable: false }
        );
      }

      return {
        externalId,
        title,
        companyName: defaultCompany,
        descriptionText,
        descriptionHtmlSanitized,
        locationText,
        countryCode: inferCountryCode(locationText, explicitCountry),
        workplaceType,
        employmentType,
        seniorityMin: null,
        seniorityMax: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        salaryPeriod: null,
        salarySourceType: null,
        employerPostedAt,
        sourceUpdatedAt: parseIso8601Date(
          detail?.lastUpdated ?? detail?.updatedOn ?? base.updatedOn
        ),
        canonicalUrl,
        applyUrl,
        rawMetadata: {
          sourceType: "workday",
          tenant: board?.tenant ?? null,
          wd: board?.wd ?? null,
          host: board?.host ?? null,
          site: board?.site ?? null,
          locale: board?.locale ?? null,
          externalPath: externalPath ?? null,
          bulletFields,
          postedOn: postedOnRaw,
          locationsText: nonEmptyString(base.locationsText) ?? null,
          jobRequisitionId:
            firstString(detail?.jobRequisitionId) ??
            firstStringFromArray(bulletFields),
          timeType: firstString(detail?.timeType) ?? null,
          remoteType: firstString(detail?.remoteType) ?? null,
          externalUrl: nonEmptyString(detail?.externalUrl) ?? null,
          detailFetched: detail !== null,
        },
      };
    });
  },
};
