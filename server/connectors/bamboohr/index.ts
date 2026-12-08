import type { SafeFetchResult } from "../../security/ssrf";
import {
  ConnectorError,
  type FetchBatch,
  type JobSourceConnector,
  type NormalizedJob,
  type SalaryPeriod,
  type SalarySourceType,
  type SourceConfig,
  type ValidationResult,
  type WorkplaceType,
} from "../types";
import {
  extractRawItems,
  fetchPublicWithConditional,
  inferCountryCode,
  isRecord,
  nonEmptyString,
  normalizeDescription,
  normalizeSalaryPeriod,
  normalizeWorkplaceType,
  parseIso8601Date,
  safeCanonicalUrl,
  selectDetailEnrichmentWindow,
  stableHashId,
  throwIfHttpErrorStatus,
  validateStaticOrConfiguredUrl,
} from "../utils";

/**
 * BambooHR public careers API.
 *
 * The tenant subdomain is the only attacker-influenced part of the URL. It is
 * validated as a single DNS label and every request is built from it, so a
 * poisoned `fetch_url` can never steer the fetcher to another host.
 */
const BAMBOO_HR_DOMAIN = "bamboohr.com";
const BAMBOO_HR_HOST_RE = /^[a-z0-9-]+\.bamboohr\.com$/;
const BAMBOO_HR_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const BAMBOO_HR_DETAIL_ID_RE = /^[A-Za-z0-9_-]+$/;

/** Boards in this dataset are small; cap per-job detail fan-out anyway. */
const BAMBOO_HR_MAX_DETAIL_FETCHES = 100;
const BAMBOO_HR_DETAIL_CONCURRENCY = 5;

/**
 * Extracts a BambooHR subdomain from either a raw subdomain or a public
 * careers URL (`https://{slug}.bamboohr.com/careers`).
 */
export function parseBambooHrSubdomain(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new ConnectorError(
      "INVALID_CONFIG",
      "BambooHR subdomain or careers URL is required.",
      { retryable: false }
    );
  }

  if (!trimmed.includes("://") && !trimmed.includes("/")) {
    return validateBambooHrSubdomain(trimmed);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
  } catch (err) {
    throw new ConnectorError("INVALID_CONFIG", "Invalid BambooHR careers URL.", {
      retryable: false,
      cause: err,
    });
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new ConnectorError(
      "INVALID_CONFIG",
      "BambooHR careers URL must use http or https.",
      { retryable: false }
    );
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!BAMBOO_HR_HOST_RE.test(hostname)) {
    throw new ConnectorError(
      "ACCESS_DENIED",
      `BambooHR boards must be hosted on <tenant>.${BAMBOO_HR_DOMAIN}.`,
      { retryable: false }
    );
  }

  return validateBambooHrSubdomain(hostname.slice(0, -(BAMBOO_HR_DOMAIN.length + 1)));
}

function validateBambooHrSubdomain(rawSubdomain: string): string {
  const subdomain = rawSubdomain.trim().toLowerCase();
  if (
    !BAMBOO_HR_LABEL_RE.test(subdomain) ||
    subdomain.length > 63 ||
    subdomain === "www"
  ) {
    throw new ConnectorError(
      "INVALID_CONFIG",
      `"${rawSubdomain}" is not a valid BambooHR tenant subdomain.`,
      { retryable: false }
    );
  }
  return subdomain;
}

function resolveBambooHrSubdomain(config: SourceConfig): string {
  const candidate =
    nonEmptyString(config.sourceIdentifier) ?? nonEmptyString(config.baseUrl);
  if (!candidate) {
    throw new ConnectorError(
      "INVALID_CONFIG",
      "BambooHR source requires sourceIdentifier or baseUrl.",
      { retryable: false }
    );
  }
  return parseBambooHrSubdomain(candidate);
}

function isTenantHost(urlString: string, subdomain: string): boolean {
  try {
    const parsed = new URL(urlString);
    return (
      parsed.protocol === "https:" &&
      parsed.hostname.toLowerCase() === `${subdomain}.${BAMBOO_HR_DOMAIN}`
    );
  } catch {
    return false;
  }
}

/**
 * BambooHR answers a nonexistent tenant with a redirect to the marketing site
 * (HTTP 200 HTML), so a final URL outside the tenant host is NOT_FOUND rather
 * than a generic malformed response.
 */
function assertTenantResponseUrl(
  response: SafeFetchResult,
  subdomain: string
): void {
  if (isTenantHost(response.url, subdomain)) return;

  let host = "";
  try {
    host = new URL(response.url).hostname.toLowerCase();
  } catch {
    host = "";
  }

  if (host.endsWith(`.${BAMBOO_HR_DOMAIN}`) || host === BAMBOO_HR_DOMAIN) {
    throw new ConnectorError(
      "NOT_FOUND",
      `BambooHR tenant "${subdomain}" redirected to ${host || "another host"}; the subdomain is probably not a live tenant.`,
      { retryable: false, httpStatus: response.status }
    );
  }

  throw new ConnectorError(
    "ACCESS_DENIED",
    `BambooHR response host "${host}" is outside the *.${BAMBOO_HR_DOMAIN} allowlist.`,
    { retryable: false, httpStatus: response.status }
  );
}

function buildListUrl(subdomain: string): string {
  return `https://${subdomain}.${BAMBOO_HR_DOMAIN}/careers/list`;
}

function buildDetailUrl(subdomain: string, jobId: string): string {
  return `https://${subdomain}.${BAMBOO_HR_DOMAIN}/careers/${encodeURIComponent(
    jobId
  )}/detail`;
}

function buildJobUrl(subdomain: string, jobId: string): string {
  return `https://${subdomain}.${BAMBOO_HR_DOMAIN}/careers/${encodeURIComponent(
    jobId
  )}`;
}

function parseJsonResponse(
  response: { text: () => string; status: number },
  label: string,
  errorCode: "NOT_FOUND" | "MALFORMED_RESPONSE" = "MALFORMED_RESPONSE"
): unknown {
  try {
    return JSON.parse(response.text());
  } catch (err) {
    throw new ConnectorError(errorCode, `${label} returned invalid JSON.`, {
      retryable: false,
      httpStatus: response.status,
      cause: err,
    });
  }
}

interface BambooHrBoard {
  items: unknown[];
  totalCount: number;
  etag?: string;
  lastModified?: string;
}

function readBambooHrBoard(
  response: SafeFetchResult,
  label: string,
  invalidJsonCode: "NOT_FOUND" | "MALFORMED_RESPONSE" = "MALFORMED_RESPONSE"
): BambooHrBoard {
  const parsed = parseJsonResponse(response, label, invalidJsonCode);
  if (!isRecord(parsed) || !Array.isArray(parsed.result)) {
    throw new ConnectorError(
      "MALFORMED_RESPONSE",
      "BambooHR board is missing a result array.",
      { retryable: false, httpStatus: response.status }
    );
  }

  const meta = isRecord(parsed.meta) ? parsed.meta : null;
  const totalCount = meta?.totalCount;
  if (
    typeof totalCount !== "number" ||
    !Number.isFinite(totalCount) ||
    totalCount < 0
  ) {
    throw new ConnectorError(
      "MALFORMED_RESPONSE",
      "BambooHR board is missing a numeric meta.totalCount.",
      { retryable: false, httpStatus: response.status }
    );
  }

  return {
    items: parsed.result,
    totalCount,
    etag: response.headers.get("etag") ?? undefined,
    lastModified: response.headers.get("last-modified") ?? undefined,
  };
}

function readBambooHrJobId(item: Record<string, unknown>): string | null {
  if (typeof item.id === "number" && Number.isFinite(item.id)) {
    return String(Math.trunc(item.id));
  }
  return nonEmptyString(item.id);
}

/**
 * Fetches one detail document per job. The list has no description, but the
 * same response also supplies `datePosted` and `compensation`, so the N+1
 * call is worth it. Failures are recorded per job.
 */
async function attachBambooHrDetails(
  subdomain: string,
  items: unknown[],
  config: SourceConfig
): Promise<void> {
  const targets: Array<{ item: Record<string, unknown>; jobId: string }> = [];
  for (const rawItem of items) {
    if (!isRecord(rawItem)) continue;
    const jobId = readBambooHrJobId(rawItem);
    if (!jobId || !BAMBOO_HR_DETAIL_ID_RE.test(jobId)) continue;
    targets.push({ item: rawItem, jobId });
  }

  const selected = selectDetailEnrichmentWindow(
    targets,
    BAMBOO_HR_MAX_DETAIL_FETCHES,
    config
  );
  const selectedItems = new Set(selected);
  for (const target of targets) {
    if (!selectedItems.has(target)) {
      target.item.detailDeferred = true;
    }
  }

  let index = 0;
  const worker = async (): Promise<void> => {
    while (true) {
      const current = index++;
      if (current >= selected.length) return;
      const { item, jobId } = selected[current];
      const detailUrl = buildDetailUrl(subdomain, jobId);
      try {
        const response = await fetchPublicWithConditional(detailUrl, config, {
          accept: "application/json",
          useConditionalHeaders: false,
        });
        throwIfHttpErrorStatus(response.status, `BambooHR job ${jobId}`);
        assertTenantResponseUrl(response, subdomain);

        const parsed = parseJsonResponse(response, "BambooHR job detail");
        const result = isRecord(parsed) && isRecord(parsed.result)
          ? parsed.result
          : null;
        const jobOpening = result && isRecord(result.jobOpening)
          ? result.jobOpening
          : null;

        if (jobOpening) {
          item.__bambooHrDetail = jobOpening;
        } else {
          item.detailFetchError = {
            code: "MALFORMED_RESPONSE",
            message: "BambooHR detail is missing result.jobOpening.",
          };
        }
      } catch (err) {
        item.detailFetchError =
          err instanceof ConnectorError
            ? { code: err.code, message: err.message }
            : {
                code: "MALFORMED_RESPONSE",
                message:
                  err instanceof Error
                    ? err.message
                    : "BambooHR detail request failed.",
              };
      }
    }
  };

  await Promise.all(
    Array.from(
      { length: Math.min(BAMBOO_HR_DETAIL_CONCURRENCY, selected.length) },
      () => worker()
    )
  );
}

function readBambooHrLocation(
  value: Record<string, unknown>
): {
  locationText: string | null;
  explicitCountry: unknown;
} | null {
  const location = isRecord(value.location) ? value.location : null;
  const atsLocation = isRecord(value.atsLocation) ? value.atsLocation : null;

  const parts: string[] = [];
  for (const candidate of [
    nonEmptyString(location?.city),
    nonEmptyString(location?.state),
    nonEmptyString(atsLocation?.country),
  ]) {
    if (!candidate) continue;
    if (!parts.some((part) => part.toLowerCase() === candidate.toLowerCase())) {
      parts.push(candidate);
    }
  }

  if (parts.length === 0) return null;

  return {
    locationText: parts.join(", "),
    explicitCountry: nonEmptyString(atsLocation?.country),
  };
}

/**
 * Parses BambooHR's free-form `compensation` string only when the format is
 * unambiguous, e.g. `"USD 90,000 / annual"` or `"USD 90,000 - 120,000 / year"`.
 * Anything else stays in `rawMetadata.compensation`.
 */
function parseBambooHrCompensation(value: unknown): {
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: SalaryPeriod | null;
  salarySourceType: SalarySourceType | null;
} {
  const empty = {
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    salaryPeriod: null,
    salarySourceType: null,
  };

  const raw = nonEmptyString(value);
  if (!raw) return empty;

  const match =
    /^([A-Z]{3})\s+([\d,]+(?:\.\d+)?)(?:\s*(?:-|–|—|to)\s*([\d,]+(?:\.\d+)?))?\s*\/\s*(annual|annually|year|yearly|month|monthly|hour|hourly)$/i.exec(
      raw
    );
  if (!match) return empty;

  const currency = match[1].toUpperCase();
  const min = Number(match[2].replace(/,/g, ""));
  const max = match[3] ? Number(match[3].replace(/,/g, "")) : min;
  const period = normalizeSalaryPeriod(match[4]);

  if (
    !Number.isFinite(min) ||
    !Number.isFinite(max) ||
    min < 0 ||
    max < min ||
    !period ||
    period === "unknown"
  ) {
    return empty;
  }

  return {
    salaryMin: min,
    salaryMax: max,
    salaryCurrency: currency,
    salaryPeriod: period,
    salarySourceType: "employer_disclosed",
  };
}

function normalizeBambooHrEmploymentType(value: unknown): string | null {
  const raw = nonEmptyString(value);
  if (!raw) return null;
  switch (raw.toLowerCase().replace(/[_\s-]+/g, "")) {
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

/** Only keeps a share URL that points at the same BambooHR tenant host. */
function safeTenantShareUrl(value: unknown, subdomain: string): string | null {
  const canonical = safeCanonicalUrl(value);
  if (!canonical) return null;
  return isTenantHost(canonical, subdomain) ? canonical : null;
}

export const bambooHrConnector: JobSourceConnector = {
  async validate(config: SourceConfig): Promise<ValidationResult> {
    try {
      const subdomain = resolveBambooHrSubdomain(config);
      const listUrl = buildListUrl(subdomain);
      await validateStaticOrConfiguredUrl(listUrl, config);

      const response = await fetchPublicWithConditional(listUrl, config, {
        accept: "application/json",
        useConditionalHeaders: false,
      });
      throwIfHttpErrorStatus(response.status, "BambooHR careers board");
      assertTenantResponseUrl(response, subdomain);

      const board = readBambooHrBoard(
        response,
        "BambooHR careers board",
        "NOT_FOUND"
      );

      return {
        valid: true,
        normalizedIdentifier: subdomain,
        normalizedBaseUrl: `https://${subdomain}.${BAMBOO_HR_DOMAIN}/careers`,
        warnings:
          board.items.length === 0
            ? ["BambooHR board is valid but currently has no postings."]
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
            : "BambooHR validation request failed.",
      };
    }
  },

  async fetch(config: SourceConfig): Promise<FetchBatch> {
    const subdomain = resolveBambooHrSubdomain(config);
    const listUrl = buildListUrl(subdomain);
    await validateStaticOrConfiguredUrl(listUrl, config);
    const fetchedAt = new Date().toISOString();

    const response = await fetchPublicWithConditional(listUrl, config, {
      accept: "application/json",
    });

    if (response.status === 304) {
      return {
        jobs: [],
        isCompleteSnapshot: false,
        notModified: true,
        fetchedAt,
        sourceEtag: response.headers.get("etag") ?? config.lastEtag ?? undefined,
        sourceLastModified:
          response.headers.get("last-modified") ??
          config.lastModified ??
          undefined,
      };
    }

    throwIfHttpErrorStatus(response.status, "BambooHR careers board");
    assertTenantResponseUrl(response, subdomain);

    const board = readBambooHrBoard(response, "BambooHR careers board");
    await attachBambooHrDetails(subdomain, board.items, config);

    return {
      jobs: board.items,
      isCompleteSnapshot: true,
      fetchedAt,
      sourceEtag: board.etag,
      sourceLastModified: board.lastModified,
    };
  },

  normalize(raw: unknown, config: SourceConfig): NormalizedJob[] {
    const items = extractRawItems(raw, "result");

    let fallbackSubdomain = "";
    try {
      fallbackSubdomain = resolveBambooHrSubdomain(config);
    } catch {
      fallbackSubdomain = nonEmptyString(config.sourceIdentifier) ?? "";
    }

    const defaultCompany =
      nonEmptyString(config.companyName) ??
      nonEmptyString(config.displayName) ??
      (fallbackSubdomain || "Unknown Company");

    return items.map((item) => {
      if (!isRecord(item)) {
        throw new ConnectorError(
          "MALFORMED_RESPONSE",
          "BambooHR job item must be an object.",
          { retryable: false }
        );
      }

      const detail = isRecord(item.__bambooHrDetail)
        ? item.__bambooHrDetail
        : null;

      const jobId = readBambooHrJobId(item);
      const title =
        nonEmptyString(item.jobOpeningName) ??
        nonEmptyString(detail?.jobOpeningName);
      if (!title) {
        throw new ConnectorError(
          "MALFORMED_RESPONSE",
          "BambooHR job item is missing required jobOpeningName.",
          { retryable: false }
        );
      }

      const shareUrl = safeTenantShareUrl(
        detail?.jobOpeningShareUrl ?? item.jobOpeningShareUrl,
        fallbackSubdomain
      );
      const canonicalUrl =
        shareUrl ??
        (fallbackSubdomain && jobId
          ? safeCanonicalUrl(buildJobUrl(fallbackSubdomain, jobId))
          : null);
      const externalId =
        jobId ??
        (canonicalUrl ? stableHashId("bamboohr", canonicalUrl) : null);
      if (!externalId) {
        throw new ConnectorError(
          "MALFORMED_RESPONSE",
          "BambooHR job item is missing required id.",
          { retryable: false }
        );
      }

      const locationInfo =
        readBambooHrLocation(detail ?? item) ?? readBambooHrLocation(item);
      const locationText = locationInfo?.locationText ?? null;
      const explicitCountry = locationInfo?.explicitCountry ?? null;

      const isRemote = (detail?.isRemote ?? item.isRemote) === true;
      let workplaceType: WorkplaceType = normalizeWorkplaceType(
        detail?.locationType ?? item.locationType,
        locationText
      );
      if (workplaceType === "unspecified" && isRemote) {
        workplaceType = "remote";
      }

      const rawDescription = nonEmptyString(detail?.description);
      const { descriptionText, descriptionHtmlSanitized } =
        normalizeDescription(rawDescription, null);

      const employmentType = normalizeBambooHrEmploymentType(
        detail?.employmentStatusLabel ??
          item.employmentStatusLabel ??
          detail?.employmentType ??
          item.employmentType
      );

      const compensationRaw =
        detail?.compensation ?? item.compensation ?? null;
      const salary = parseBambooHrCompensation(compensationRaw);

      return {
        externalId,
        title,
        companyName: defaultCompany,
        descriptionText,
        descriptionHtmlSanitized,
        locationText,
        // Never infer a country from company HQ: only atsLocation.country.
        countryCode: inferCountryCode(locationText, explicitCountry),
        workplaceType,
        employmentType,
        seniorityMin: null,
        seniorityMax: null,
        salaryMin: salary.salaryMin,
        salaryMax: salary.salaryMax,
        salaryCurrency: salary.salaryCurrency,
        salaryPeriod: salary.salaryPeriod,
        salarySourceType: salary.salarySourceType,
        employerPostedAt: parseIso8601Date(detail?.datePosted),
        sourceUpdatedAt: null,
        canonicalUrl,
        applyUrl: canonicalUrl,
        rawMetadata: {
          sourceType: "bamboohr",
          subdomain: fallbackSubdomain || null,
          departmentLabel:
            item.departmentLabel ?? detail?.departmentLabel ?? null,
          employmentStatusLabel:
            item.employmentStatusLabel ??
            detail?.employmentStatusLabel ??
            null,
          employmentType:
            item.employmentType ?? detail?.employmentType ?? null,
          locationType:
            item.locationType ?? detail?.locationType ?? null,
          atsLocation: item.atsLocation ?? detail?.atsLocation ?? null,
          isRemote,
          datePosted: detail?.datePosted ?? null,
          compensation: compensationRaw,
          jobOpeningShareUrl:
            item.jobOpeningShareUrl ?? detail?.jobOpeningShareUrl ?? null,
          detailFetched: detail !== null,
          detailFetchError: item.detailFetchError ?? null,
          detailDeferred: item.detailDeferred === true,
        },
      };
    });
  },
};
