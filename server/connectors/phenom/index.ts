import { safeFetchPublicUrl, type SafeFetchResult } from "../../security/ssrf";
import {
  ConnectorError,
  type FetchBatch,
  type JobSourceConnector,
  type NormalizedJob,
  type SourceConfig,
  type ValidationResult,
  type WorkplaceType,
} from "../types";
import {
  DEFAULT_CONNECTOR_USER_AGENT,
  extractRawItems,
  inferCountryCode,
  isRecord,
  mapSsrfErrorToConnectorError,
  nonEmptyString,
  normalizeDescription,
  normalizeWorkplaceType,
  parseFeedDateToIso,
  safeCanonicalUrl,
  selectDetailEnrichmentWindow,
  stableHashId,
  throwIfHttpErrorStatus,
  validateStaticOrConfiguredUrl,
} from "../utils";

/**
 * Phenom People has no tenant slug: the tenant is implicit in the careers host.
 * A wildcard is therefore not possible, so this is a checked-in allowlist derived
 * from `product_companies_sde_india.csv` rows where `detected_platform=phenom`,
 * using `ats_board_url` when present and `careers_page_final_url` otherwise.
 *
 * 24 dataset rows resolve to 23 unique hosts (RTX and Collins Aerospace share
 * `careers.rtx.com`). Hosts are stored lowercase and compared exactly; no
 * user-supplied host is ever fetched.
 *
 *   ABB                               -> careers.abb
 *   Blue Yonder                       -> careers.blueyonder.com
 *   Cisco                             -> careers.cisco.com
 *   Collins Aerospace India / RTX     -> careers.rtx.com
 *   Danaher                           -> jobs.danaher.com
 *   Fiserv                            -> careers.fiserv.com
 *   GE HealthCare                     -> careers.gehealthcare.com
 *   Hewlett Packard Enterprise        -> careers.hpe.com
 *   Lowe's                            -> talent.lowes.com
 *   Mars                              -> careers.mars.com
 *   OpenText                          -> careers.opentext.com
 *   Phenom                            -> www.phenom.com
 *   Philips                           -> www.careers.philips.com
 *   Procter & Gamble                  -> www.pgcareers.com
 *   Roche                             -> careers.roche.com
 *   Route Mobile                      -> jobs.proximus.com
 *   Royal Bank of Canada              -> jobs.rbc.com
 *   Siemens Healthineers              -> careers.siemens-healthineers.com
 *   Thermo Fisher Scientific          -> jobs.thermofisher.com
 *   Trane Technologies                -> careers.tranetechnologies.com
 *   Warner Bros. Discovery            -> careers.wbd.com
 *   CVS Health                        -> jobs.cvshealth.com
 *   Evernorth                         -> jobs.thecignagroup.com
 */
export const PHENOM_ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  "careers.abb",
  "careers.blueyonder.com",
  "careers.cisco.com",
  "careers.fiserv.com",
  "careers.gehealthcare.com",
  "careers.hpe.com",
  "careers.mars.com",
  "careers.opentext.com",
  "careers.roche.com",
  "careers.rtx.com",
  "careers.siemens-healthineers.com",
  "careers.tranetechnologies.com",
  "careers.wbd.com",
  "jobs.cvshealth.com",
  "jobs.danaher.com",
  "jobs.proximus.com",
  "jobs.rbc.com",
  "jobs.thermofisher.com",
  "jobs.thecignagroup.com",
  "talent.lowes.com",
  "www.careers.philips.com",
  "www.pgcareers.com",
  "www.phenom.com",
]);

/** Phenom accepts `size` up to 500 on all tested tenants. */
const PHENOM_PAGE_SIZE = 500;
/**
 * `from + size` must stay at or below 10,000; beyond that Phenom answers HTTP
 * 200 with `totalHits: 0`, which is indistinguishable from an empty board.
 */
const PHENOM_MAX_JOBS = 10_000;
const PHENOM_MAX_PAGES = Math.ceil(PHENOM_MAX_JOBS / PHENOM_PAGE_SIZE);
/** Detail is one POST per job; cap fan-out per refresh and mark the rest. */
const PHENOM_DEFAULT_DETAIL_LIMIT = 150;
const PHENOM_MAX_DETAIL_LIMIT = 200;
const PHENOM_DETAIL_CONCURRENCY = 5;
const PHENOM_WIDGETS_PATH = "/widgets";
/** `dateCreated` is required: `postedDate` ties at midnight and reorders pages. */
const PHENOM_SORT = { order: "desc", field: "dateCreated" } as const;

const PHENOM_HOST_RE =
  /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

interface PhenomListPage {
  totalHits: number;
  jobs: unknown[];
}

interface PhenomDetailMarker {
  detail?: Record<string, unknown>;
  deferred?: boolean;
  error?: { code: string; message: string };
}

/**
 * Parses a Phenom careers host from a bare host (`careers.rtx.com`) or an
 * `https://` careers URL. Rejects `http://`, credentials, non-443 ports, and
 * any host outside the checked-in tenant allowlist.
 */
export function parsePhenomHost(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new ConnectorError(
      "INVALID_CONFIG",
      "Phenom host or careers URL is required.",
      { retryable: false }
    );
  }

  let hostname: string;

  if (trimmed.includes("://")) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch (err) {
      throw new ConnectorError("INVALID_CONFIG", "Invalid Phenom careers URL.", {
        retryable: false,
        cause: err,
      });
    }

    if (parsed.protocol !== "https:") {
      throw new ConnectorError(
        "INVALID_CONFIG",
        "Phenom careers URLs must use https.",
        { retryable: false }
      );
    }

    if (parsed.username || parsed.password) {
      throw new ConnectorError(
        "INVALID_CONFIG",
        "Phenom careers URLs must not contain embedded credentials.",
        { retryable: false }
      );
    }

    if (parsed.port && parsed.port !== "443") {
      throw new ConnectorError(
        "INVALID_CONFIG",
        "Phenom careers URLs must use the default https port.",
        { retryable: false }
      );
    }

    hostname = parsed.hostname;
  } else {
    if (/[/?#@:]/.test(trimmed)) {
      throw new ConnectorError(
        "INVALID_CONFIG",
        "Phenom host must be a bare hostname; supply a full https URL instead.",
        { retryable: false }
      );
    }
    hostname = trimmed;
  }

  hostname = hostname.replace(/\.+$/, "").toLowerCase();

  if (!PHENOM_HOST_RE.test(hostname)) {
    throw new ConnectorError("INVALID_CONFIG", "Invalid Phenom hostname.", {
      retryable: false,
    });
  }

  if (!PHENOM_ALLOWED_HOSTS.has(hostname)) {
    throw new ConnectorError(
      "ACCESS_DENIED",
      `Phenom host "${hostname}" is not in the verified tenant allowlist.`,
      { retryable: false }
    );
  }

  return hostname;
}

function resolvePhenomHost(config: SourceConfig): string {
  const candidate =
    nonEmptyString(config.sourceIdentifier) ?? nonEmptyString(config.baseUrl);
  if (!candidate) {
    throw new ConnectorError(
      "INVALID_CONFIG",
      "Phenom source requires sourceIdentifier (careers host) or baseUrl.",
      { retryable: false }
    );
  }
  return parsePhenomHost(candidate);
}

function assertAllowedPhenomUrl(urlString: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(urlString);
  } catch (err) {
    throw new ConnectorError("ACCESS_DENIED", "Invalid Phenom response URL.", {
      retryable: false,
      cause: err,
    });
  }

  const hostname = parsed.hostname.replace(/\.+$/, "").toLowerCase();
  if (parsed.protocol !== "https:" || !PHENOM_ALLOWED_HOSTS.has(hostname)) {
    throw new ConnectorError(
      "ACCESS_DENIED",
      "Phenom requests are restricted to the verified tenant allowlist over https.",
      { retryable: false }
    );
  }

  return parsed;
}

function buildWidgetsUrl(host: string): string {
  return `https://${host}${PHENOM_WIDGETS_PATH}`;
}

async function phenomRequest(
  host: string,
  payload: Record<string, unknown>,
  config: SourceConfig
): Promise<SafeFetchResult> {
  const url = buildWidgetsUrl(host);
  assertAllowedPhenomUrl(url);

  let response: SafeFetchResult;
  try {
    response = await safeFetchPublicUrl(url, {
      method: "POST",
      headers: {
        "User-Agent": DEFAULT_CONNECTOR_USER_AGENT,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      fetchImpl: config.fetchImpl,
      lookup: config.lookup,
      timeoutMs: config.timeoutMs,
    });
  } catch (err) {
    throw mapSsrfErrorToConnectorError(err);
  }

  // safeFetchPublicUrl validates redirect hops for SSRF, but the Phenom tenant
  // allowlist must also hold for the final URL.
  assertAllowedPhenomUrl(response.url);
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
      `${label} returned invalid JSON (possible bot challenge page).`,
      { retryable: false, httpStatus: response.status, cause: err }
    );
  }
}

function readRefineSearchNode(parsed: unknown, label: string): Record<string, unknown> {
  if (!isRecord(parsed) || !isRecord(parsed.refineSearch)) {
    throw new ConnectorError(
      "MALFORMED_RESPONSE",
      `${label} response is missing refineSearch.`,
      { retryable: false }
    );
  }

  const refine = parsed.refineSearch;
  if (refine.status !== 200 && refine.status !== "200") {
    throw new ConnectorError(
      "MALFORMED_RESPONSE",
      `${label} response has a non-200 refineSearch.status.`,
      { retryable: false }
    );
  }

  return refine;
}

function readTotalHits(
  refine: Record<string, unknown>,
  label: string
): number {
  const rawTotal = refine.totalHits;
  if (
    typeof rawTotal !== "number" ||
    !Number.isInteger(rawTotal) ||
    rawTotal < 0
  ) {
    throw new ConnectorError(
      "MALFORMED_RESPONSE",
      `${label} response is missing an integer totalHits.`,
      { retryable: false }
    );
  }
  return rawTotal;
}

async function fetchPhenomListPage(
  host: string,
  config: SourceConfig,
  from: number,
  size: number
): Promise<PhenomListPage> {
  const response = await phenomRequest(
    host,
    {
      ddoKey: "refineSearch",
      jobs: true,
      from,
      size,
      sort: { ...PHENOM_SORT },
    },
    config
  );

  throwIfHttpErrorStatus(response.status, "Phenom job search");

  const label = "Phenom job search";
  const parsed = parseJsonResponse(response, label);
  const refine = readRefineSearchNode(parsed, label);
  const totalHits = readTotalHits(refine, label);

  const data = refine.data;
  if (!isRecord(data) || !Array.isArray(data.jobs)) {
    // Phenom omits the wrapper entirely for a valid empty result set.
    if (totalHits === 0) {
      return { totalHits, jobs: [] };
    }
    throw new ConnectorError(
      "MALFORMED_RESPONSE",
      `${label} response is missing refineSearch.data.jobs.`,
      { retryable: false, httpStatus: response.status }
    );
  }

  return { totalHits, jobs: data.jobs };
}

function readIdentifier(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return nonEmptyString(value);
}

async function fetchPhenomJobDetail(
  host: string,
  jobId: string,
  config: SourceConfig
): Promise<Record<string, unknown>> {
  const label = `Phenom job detail ${jobId}`;
  const response = await phenomRequest(
    host,
    { ddoKey: "jobDetail", jobId },
    config
  );

  throwIfHttpErrorStatus(response.status, label);

  const parsed = parseJsonResponse(response, label);
  if (!isRecord(parsed) || !isRecord(parsed.jobDetail)) {
    throw new ConnectorError(
      "MALFORMED_RESPONSE",
      `${label} response is missing jobDetail.`,
      { retryable: false, httpStatus: response.status }
    );
  }

  const detail = parsed.jobDetail;
  if (Number(detail.status) !== 200) {
    throw new ConnectorError(
      "MALFORMED_RESPONSE",
      `${label} response has a non-200 jobDetail.status.`,
      { retryable: false, httpStatus: response.status }
    );
  }

  if (!isRecord(detail.data) || !isRecord(detail.data.job)) {
    throw new ConnectorError(
      "MALFORMED_RESPONSE",
      `${label} response is missing jobDetail.data.job.`,
      { retryable: false, httpStatus: response.status }
    );
  }

  return detail.data.job;
}

function toDetailError(err: unknown): { code: string; message: string } {
  if (err instanceof ConnectorError) {
    return { code: err.code, message: err.message };
  }
  return {
    code: "MALFORMED_RESPONSE",
    message:
      err instanceof Error ? err.message : "Phenom detail request failed.",
  };
}

function resolveDetailLimit(config: SourceConfig): number {
  const raw = isRecord(config.config)
    ? config.config.maxDetailFetches
    : undefined;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.min(
      PHENOM_MAX_DETAIL_LIMIT,
      Math.max(0, Math.trunc(raw))
    );
  }
  return PHENOM_DEFAULT_DETAIL_LIMIT;
}

/**
 * Enriches up to the detail cap with `jobDetail` responses. Detail failures and
 * skipped jobs are marked on the item so normalization can keep the listing and
 * record `detailDeferred` / `detailFetchError` / `partial` in rawMetadata.
 */
async function attachPhenomDetails(
  host: string,
  items: unknown[],
  config: SourceConfig
): Promise<unknown[]> {
  const limit = resolveDetailLimit(config);
  const markers = new Map<number, PhenomDetailMarker>();
  const targets: Array<{ index: number; jobId: string }> = [];

  items.forEach((item, index) => {
    if (!isRecord(item)) return;
    const jobId =
      readIdentifier(item.jobId) ?? readIdentifier(item.id);
    if (!jobId) {
      markers.set(index, { deferred: true });
      return;
    }
    targets.push({ index, jobId });
  });

  const selected = selectDetailEnrichmentWindow(targets, limit, config);
  const selectedIndexes = new Set(selected.map((target) => target.index));
  for (const target of targets) {
    if (!selectedIndexes.has(target.index)) {
      markers.set(target.index, { deferred: true });
    }
  }

  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= selected.length) return;

      const { index: itemIndex, jobId } = selected[index];
      try {
        const detail = await fetchPhenomJobDetail(host, jobId, config);
        markers.set(itemIndex, { detail });
      } catch (err) {
        markers.set(itemIndex, { error: toDetailError(err) });
      }
    }
  };

  await Promise.all(
    Array.from(
      { length: Math.min(PHENOM_DETAIL_CONCURRENCY, selected.length) },
      () => worker()
    )
  );

  return items.map((item, index) => {
    if (!isRecord(item)) return item;
    const marker = markers.get(index);
    return {
      ...item,
      __phenomDetail: marker?.detail ?? null,
      __phenomDetailDeferred: marker?.deferred === true,
      __phenomDetailError: marker?.error ?? null,
    };
  });
}

function parseCursor(cursor?: string): number {
  if (cursor === undefined || cursor === "") return 0;

  const parsed = Number.parseInt(cursor, 10);
  if (
    !Number.isFinite(parsed) ||
    parsed < 0 ||
    String(parsed) !== cursor.trim()
  ) {
    throw new ConnectorError(
      "INVALID_CONFIG",
      "Invalid Phenom pagination cursor.",
      { retryable: false }
    );
  }
  return parsed;
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (isRecord(value)) {
      const nested =
        nonEmptyString(value.name) ??
        nonEmptyString(value.fullLocation) ??
        nonEmptyString(value.text);
      if (nested) return nested;
    } else {
      const str = nonEmptyString(value);
      if (str) return str;
    }
  }
  return null;
}

function readLocation(value: unknown): string | null {
  const direct = nonEmptyString(value);
  if (direct) return direct;
  if (!isRecord(value)) return null;

  const nested =
    nonEmptyString(value.fullLocation) ??
    nonEmptyString(value.name) ??
    nonEmptyString(value.location);
  if (nested) return nested;

  const parts = [
    nonEmptyString(value.city),
    nonEmptyString(value.state),
    firstString(value.country),
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(", ") : null;
}

function readCountry(value: unknown): string | null {
  if (isRecord(value)) {
    return (
      nonEmptyString(value.name) ??
      nonEmptyString(value.id) ??
      nonEmptyString(value.code) ??
      nonEmptyString(value.countryCode)
    );
  }
  return nonEmptyString(value);
}

function normalizePhenomEmploymentType(value: unknown): string | null {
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

function resolveJobUrl(
  value: unknown,
  baseHost: string | null
): string | null {
  const raw = nonEmptyString(value);
  if (!raw) return null;

  let absolute = raw;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(raw)) {
    if (!baseHost) return null;
    try {
      absolute = new URL(raw, `https://${baseHost}/`).toString();
    } catch {
      return null;
    }
  }

  return safeCanonicalUrl(absolute);
}

/**
 * Derives the locale path for the public job URL (`/global/en`, `/us/en`, ...)
 * from the configured careers URL, since the canonical URL is host-relative.
 * Falls back to the verified RTX/Cisco `global/en` shape.
 */
function deriveSitePath(config: SourceConfig, host: string): string {
  const boardUrl = isRecord(config.config)
    ? nonEmptyString(config.config.boardUrl)
    : null;
  const candidates = [config.baseUrl, boardUrl];

  for (const candidate of candidates) {
    if (!candidate) continue;

    let parsed: URL;
    try {
      parsed = new URL(
        candidate.includes("://") ? candidate : `https://${candidate}`
      );
    } catch {
      continue;
    }

    if (
      parsed.hostname.replace(/\.+$/, "").toLowerCase() !== host ||
      parsed.protocol !== "https:"
    ) {
      continue;
    }

    const segments = parsed.pathname.split("/").filter(Boolean);
    if (
      segments.length >= 2 &&
      /^(global|[a-z]{2})$/i.test(segments[0]) &&
      /^[a-z]{2}$/i.test(segments[1])
    ) {
      return `${segments[0].toLowerCase()}/${segments[1].toLowerCase()}`;
    }
  }

  return "global/en";
}

export const phenomConnector: JobSourceConnector = {
  async validate(config: SourceConfig): Promise<ValidationResult> {
    try {
      const host = resolvePhenomHost(config);
      await validateStaticOrConfiguredUrl(buildWidgetsUrl(host), config);
      const page = await fetchPhenomListPage(host, config, 0, 1);

      return {
        valid: true,
        normalizedIdentifier: host,
        normalizedBaseUrl: `https://${host}`,
        warnings:
          page.totalHits === 0
            ? [
                `Phenom tenant "${host}" is valid but currently reports totalHits:0.`,
              ]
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
            : "Phenom validation request failed.",
      };
    }
  },

  async fetch(config: SourceConfig, cursor?: string): Promise<FetchBatch> {
    const host = resolvePhenomHost(config);
    const fetchedAt = new Date().toISOString();
    const initialOffset = parseCursor(cursor);

    const collectedJobs: unknown[] = [];
    let offset = initialOffset;
    let totalHits = 0;
    let covered = false;
    let truncated = false;
    let stalled = false;
    let pageCount = 0;

    while (pageCount < PHENOM_MAX_PAGES) {
      if (offset >= PHENOM_MAX_JOBS) {
        truncated = offset < totalHits;
        break;
      }

      const size = Math.min(PHENOM_PAGE_SIZE, PHENOM_MAX_JOBS - offset);
      if (size <= 0) {
        truncated = offset < totalHits;
        break;
      }

      const page = await fetchPhenomListPage(host, config, offset, size);
      pageCount += 1;
      totalHits = page.totalHits;

      collectedJobs.push(...page.jobs);
      if (collectedJobs.length > PHENOM_MAX_JOBS) {
        collectedJobs.length = PHENOM_MAX_JOBS;
        truncated = true;
      }

      const previousOffset = offset;
      offset += page.jobs.length;

      if (page.jobs.length === 0) {
        covered = offset >= totalHits;
        // An empty page below totalHits is a stalled/truncated cursor. Do not
        // emit the same offset again: the worker would re-fetch it up to its
        // page cap and the run would stay permanently partial.
        if (!covered) stalled = true;
        break;
      }

      if (offset >= totalHits) {
        covered = true;
        break;
      }

      if (offset <= previousOffset) {
        stalled = true;
        break;
      }

      if (collectedJobs.length >= PHENOM_MAX_JOBS) {
        truncated = offset < totalHits;
        break;
      }
    }

    const jobs = (
      await attachPhenomDetails(host, collectedJobs, config)
    ).map((item) =>
      isRecord(item)
        ? { ...item, __phenomListPartial: truncated || !covered }
        : item
    );

    return {
      jobs,
      nextCursor: covered || truncated || stalled ? undefined : String(offset),
      isCompleteSnapshot: initialOffset === 0 && covered && !truncated && !stalled,
      fetchedAt,
    };
  },

  normalize(raw: unknown, config: SourceConfig): NormalizedJob[] {
    const items = extractRawItems(raw, "jobs");

    let host: string | null = null;
    try {
      host = resolvePhenomHost(config);
    } catch {
      host = null;
    }

    const defaultCompany =
      nonEmptyString(config.companyName) ??
      nonEmptyString(config.displayName) ??
      host ??
      "Unknown Company";
    const sitePath = host ? deriveSitePath(config, host) : "global/en";

    const normalized: NormalizedJob[] = [];

    for (const item of items) {
      if (!isRecord(item)) {
        throw new ConnectorError(
          "MALFORMED_RESPONSE",
          "Phenom job item must be an object.",
          { retryable: false }
        );
      }

      const detail = isRecord(item.__phenomDetail)
        ? item.__phenomDetail
        : isRecord(item.jobDetail)
          ? item.jobDetail
          : null;

      const title =
        nonEmptyString(item.title) ?? nonEmptyString(detail?.title);
      if (!title) {
        throw new ConnectorError(
          "MALFORMED_RESPONSE",
          "Phenom job item is missing required title.",
          { retryable: false }
        );
      }

      const jobId =
        readIdentifier(item.jobId) ??
        readIdentifier(item.id) ??
        readIdentifier(detail?.jobId) ??
        readIdentifier(detail?.id);
      const reqId =
        readIdentifier(item.reqId) ?? readIdentifier(detail?.reqId);

      const locationText =
        readLocation(item.location) ??
        readLocation(detail?.location) ??
        nonEmptyString(item.city);
      const explicitCountry =
        readCountry(item.country) ??
        readCountry(detail?.country) ??
        readCountry(item.countryCode) ??
        readCountry(detail?.countryCode);

      const workplaceRaw = firstString(
        item.locationType,
        detail?.locationType,
        item.workplaceType,
        detail?.workplaceType,
        item.remoteType,
        detail?.remoteType
      );
      let workplaceType: WorkplaceType = normalizeWorkplaceType(
        workplaceRaw,
        locationText
      );
      if (
        workplaceType === "unspecified" &&
        (item.isRemote === true || detail?.isRemote === true)
      ) {
        workplaceType = "remote";
      }

      const employmentType = normalizePhenomEmploymentType(
        firstString(
          item.type,
          detail?.type,
          item.jobType,
          detail?.jobType,
          item.employmentType,
          detail?.employmentType
        )
      );

      const applyUrl =
        resolveJobUrl(item.applyUrl, host) ??
        resolveJobUrl(detail?.applyUrl, host);
      const canonicalConstructed =
        host && jobId
          ? safeCanonicalUrl(
              `https://${host}/${sitePath}/job/${encodeURIComponent(jobId)}`
            )
          : null;
      const canonicalUrl = canonicalConstructed ?? applyUrl;
      const finalApplyUrl = applyUrl ?? canonicalUrl;

      const externalId =
        reqId ??
        jobId ??
        stableHashId("phenom", host, title, locationText);

      const detailHtml = firstString(
        detail?.description,
        detail?.description1,
        detail?.descriptionHtml
      );
      const detailPlain = firstString(
        detail?.ml_Description,
        detail?.descriptionText,
        detail?.descriptionPlain
      );
      const teaser =
        nonEmptyString(item.descriptionTeaser) ??
        nonEmptyString(detail?.descriptionTeaser);
      const teaserIsHtml = teaser
        ? /<[a-z!/][^>]*>/i.test(teaser)
        : false;

      const { descriptionText, descriptionHtmlSanitized } =
        normalizeDescription(
          detailHtml ?? (teaserIsHtml ? teaser : null),
          detailPlain ?? (teaserIsHtml ? null : teaser)
        );

      const postedDateRaw = firstString(
        item.postedDate,
        detail?.postedDate
      );
      const dateCreatedRaw = firstString(
        item.dateCreated,
        detail?.dateCreated
      );
      const employerPostedAt =
        parseFeedDateToIso(postedDateRaw) ??
        parseFeedDateToIso(dateCreatedRaw);
      const sourceUpdatedAt =
        parseFeedDateToIso(dateCreatedRaw) ?? employerPostedAt;

      const detailDeferred = item.__phenomDetailDeferred === true;
      const detailError = item.__phenomDetailError;
      const listPartial = item.__phenomListPartial === true;
      const detailErrorRecord = isRecord(detailError) ? detailError : null;

      normalized.push({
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
        sourceUpdatedAt,
        canonicalUrl,
        applyUrl: finalApplyUrl,
        rawMetadata: {
          sourceType: "phenom",
          host,
          jobId,
          reqId,
          jobSeqNo: item.jobSeqNo ?? null,
          locale: nonEmptyString(item.locale) ?? null,
          category: item.category ?? null,
          experienceLevel: item.experienceLevel ?? null,
          descriptionTeaser: teaser,
          type: item.type ?? null,
          jobType: item.jobType ?? null,
          locationType: workplaceRaw,
          isRemote: item.isRemote ?? null,
          countryRaw: explicitCountry,
          postedDate: postedDateRaw,
          dateCreated: dateCreatedRaw,
          applyUrlRaw: nonEmptyString(item.applyUrl) ?? null,
          detailFetched: detail !== null,
          detailDeferred,
          detailFetchError: detailErrorRecord,
          listPartial,
          partial: detailDeferred || detailErrorRecord !== null || listPartial,
        },
      });
    }

    return normalized;
  },
};
