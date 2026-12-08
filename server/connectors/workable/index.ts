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
  parseIso8601Date,
  safeCanonicalUrl,
  selectDetailEnrichmentWindow,
  throwIfHttpErrorStatus,
} from "../utils";

/**
 * Workable public postings API.
 *
 * The host is hard-coded: the dataset's `baseUrl`/`fetch_url` must never be
 * able to steer the fetcher to another host. The tenant slug is the only
 * attacker-influenced part of the URL and is strictly validated below.
 */
const WORKABLE_HOST = "apply.workable.com";
const WORKABLE_SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;
const WORKABLE_SHORTCODE_RE = /^[A-Za-z0-9_-]+$/;
/** Slugs that appear in the CSV by mistake and are not real tenants. */
const RESERVED_SLUGS = new Set(["www", "api", "j", "careers"]);

/** The list endpoint is fixed at 10 jobs per page. */
const WORKABLE_MAX_PAGES = 100;
const WORKABLE_MAX_DETAIL_FETCHES = 500;
const WORKABLE_DETAIL_CONCURRENCY = 5;

/**
 * Extracts a Workable slug from either a raw slug or a public Workable URL
 * (`https://apply.workable.com/{slug}/`).
 */
export function parseWorkableSlug(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new ConnectorError(
      "INVALID_CONFIG",
      "Workable slug or board URL is required.",
      { retryable: false }
    );
  }

  if (!trimmed.includes("://") && !trimmed.includes("/")) {
    return validateWorkableSlug(trimmed);
  }

  let parsed: URL;
  try {
    parsed = new URL(
      trimmed.includes("://") ? trimmed : `https://${trimmed}`
    );
  } catch (err) {
    throw new ConnectorError("INVALID_CONFIG", "Invalid Workable board URL.", {
      retryable: false,
      cause: err,
    });
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new ConnectorError(
      "INVALID_CONFIG",
      "Workable board URL must use http or https.",
      { retryable: false }
    );
  }

  if (parsed.hostname.toLowerCase() !== WORKABLE_HOST) {
    throw new ConnectorError(
      "ACCESS_DENIED",
      `Workable boards must be hosted on https://${WORKABLE_HOST}.`,
      { retryable: false }
    );
  }

  const firstSegment = parsed.pathname.split("/").filter(Boolean)[0];
  if (!firstSegment) {
    throw new ConnectorError(
      "INVALID_CONFIG",
      "Could not extract a Workable slug from the board URL.",
      { retryable: false }
    );
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(firstSegment);
  } catch {
    throw new ConnectorError(
      "INVALID_CONFIG",
      "Workable board URL contains an invalid slug.",
      { retryable: false }
    );
  }

  return validateWorkableSlug(decoded);
}

function validateWorkableSlug(rawSlug: string): string {
  if (!WORKABLE_SLUG_RE.test(rawSlug) || RESERVED_SLUGS.has(rawSlug)) {
    throw new ConnectorError(
      "INVALID_CONFIG",
      `"${rawSlug}" is not a valid Workable tenant slug.`,
      { retryable: false }
    );
  }
  return rawSlug;
}

function resolveWorkableSlug(config: SourceConfig): string {
  const candidate =
    nonEmptyString(config.sourceIdentifier) ?? nonEmptyString(config.baseUrl);
  if (!candidate) {
    throw new ConnectorError(
      "INVALID_CONFIG",
      "Workable source requires sourceIdentifier or baseUrl.",
      { retryable: false }
    );
  }
  return parseWorkableSlug(candidate);
}

/** Rejects any URL that is not exactly the allowlisted Workable API host. */
function assertAllowedWorkableUrl(urlString: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(urlString);
  } catch (err) {
    throw new ConnectorError("INVALID_CONFIG", "Invalid Workable API URL.", {
      retryable: false,
      cause: err,
    });
  }

  if (
    parsed.protocol !== "https:" ||
    parsed.hostname.toLowerCase() !== WORKABLE_HOST
  ) {
    throw new ConnectorError(
      "ACCESS_DENIED",
      `Workable requests are restricted to https://${WORKABLE_HOST}.`,
      { retryable: false }
    );
  }

  return parsed;
}

function buildAccountUrl(slug: string): string {
  return `https://${WORKABLE_HOST}/api/v1/accounts/${encodeURIComponent(slug)}`;
}

function buildListUrl(slug: string): string {
  return `https://${WORKABLE_HOST}/api/v2/accounts/${encodeURIComponent(slug)}/jobs`;
}

function buildDetailUrl(slug: string, shortcode: string): string {
  return `https://${WORKABLE_HOST}/api/v1/accounts/${encodeURIComponent(
    slug
  )}/jobs/${encodeURIComponent(shortcode)}`;
}

function buildJobUrl(slug: string, shortcode: string): string {
  return `https://${WORKABLE_HOST}/${encodeURIComponent(
    slug
  )}/j/${encodeURIComponent(shortcode)}/`;
}

async function workableRequest(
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

  // Redirects are SSRF-checked by safeFetchPublicUrl, but the Workable
  // allowlist must also hold for the final hop.
  assertAllowedWorkableUrl(response.url);
  return response;
}

function parseJsonResponse(
  response: { text: () => string; status: number },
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

interface WorkableListPage {
  results: unknown[];
  total: number | null;
  nextPage: string | null;
  etag?: string;
  lastModified?: string;
}

async function fetchWorkableListPage(
  slug: string,
  config: SourceConfig,
  token: string | null
): Promise<WorkableListPage> {
  const listUrl = buildListUrl(slug);
  assertAllowedWorkableUrl(listUrl);

  const body = token ? JSON.stringify({ token }) : "{}";
  const response = await workableRequest(listUrl, config, {
    method: "POST",
    body,
  });

  throwIfHttpErrorStatus(response.status, "Workable job list");

  const parsed = parseJsonResponse(response, "Workable job list");
  if (!isRecord(parsed) || !Array.isArray(parsed.results)) {
    throw new ConnectorError(
      "MALFORMED_RESPONSE",
      "Workable job list is missing a results array.",
      { retryable: false, httpStatus: response.status }
    );
  }

  let total: number | null = null;
  if (parsed.total !== undefined && parsed.total !== null) {
    if (
      typeof parsed.total !== "number" ||
      !Number.isFinite(parsed.total) ||
      parsed.total < 0
    ) {
      throw new ConnectorError(
        "MALFORMED_RESPONSE",
        "Workable job list has an invalid total.",
        { retryable: false, httpStatus: response.status }
      );
    }
    total = parsed.total;
  }

  return {
    results: parsed.results,
    total,
    nextPage: nonEmptyString(parsed.nextPage),
    etag: response.headers.get("etag") ?? undefined,
    lastModified: response.headers.get("last-modified") ?? undefined,
  };
}

/**
 * Workable's list payload carries no description, so one detail request per
 * job is required. Failures are recorded per job (`detailFetchError`) because
 * one broken detail response must not discard a whole board refresh.
 */
async function attachWorkableDetails(
  slug: string,
  items: unknown[],
  config: SourceConfig
): Promise<void> {
  const targets: Array<{ item: Record<string, unknown>; shortcode: string }> =
    [];
  for (const rawItem of items) {
    if (!isRecord(rawItem)) continue;
    const shortcode = nonEmptyString(rawItem.shortcode);
    if (!shortcode || !WORKABLE_SHORTCODE_RE.test(shortcode)) continue;
    targets.push({ item: rawItem, shortcode });
  }

  const selected = selectDetailEnrichmentWindow(
    targets,
    WORKABLE_MAX_DETAIL_FETCHES,
    config
  );
  const selectedTargets = new Set(selected);
  for (const skipped of targets) {
    if (!selectedTargets.has(skipped)) {
      skipped.item.detailDeferred = true;
    }
  }

  let index = 0;
  const worker = async (): Promise<void> => {
    while (true) {
      const current = index++;
      if (current >= selected.length) return;
      const { item, shortcode } = selected[current];
      const detailUrl = buildDetailUrl(slug, shortcode);
      try {
        assertAllowedWorkableUrl(detailUrl);
        const response = await workableRequest(detailUrl, config, {
          method: "GET",
        });
        throwIfHttpErrorStatus(
          response.status,
          `Workable job ${shortcode}`
        );
        const parsed = parseJsonResponse(response, "Workable job detail");
        if (isRecord(parsed)) {
          item.__workableDetail = parsed;
        } else {
          item.detailFetchError = {
            code: "MALFORMED_RESPONSE",
            message: "Workable job detail must be a JSON object.",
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
                    : "Workable detail request failed.",
              };
      }
    }
  };

  await Promise.all(
    Array.from(
      { length: Math.min(WORKABLE_DETAIL_CONCURRENCY, selected.length) },
      () => worker()
    )
  );
}

function readWorkableLocation(value: Record<string, unknown>): {
  locationText: string | null;
  explicitCountry: unknown;
} | null {
  const location = isRecord(value.location)
    ? value.location
    : Array.isArray(value.locations) && isRecord(value.locations[0])
      ? value.locations[0]
      : null;

  if (!location) return null;

  const parts: string[] = [];
  for (const candidate of [
    nonEmptyString(location.city),
    nonEmptyString(location.region),
    nonEmptyString(location.country),
  ]) {
    if (!candidate) continue;
    if (!parts.some((part) => part.toLowerCase() === candidate.toLowerCase())) {
      parts.push(candidate);
    }
  }

  return {
    locationText: parts.length > 0 ? parts.join(", ") : null,
    explicitCountry:
      nonEmptyString(location.countryCode) ??
      nonEmptyString(location.country),
  };
}

function normalizeWorkableEmploymentType(value: unknown): string | null {
  const raw = nonEmptyString(value);
  if (!raw) return null;
  switch (raw.toLowerCase().replace(/[_\s-]+/g, "")) {
    case "full":
    case "fulltime":
      return "Full-time";
    case "part":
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

const DESCRIPTION_HEADINGS = {
  requirements: "Requirements",
  benefits: "Benefits",
} as const;

function buildWorkableDescription(
  detail: Record<string, unknown> | null
): string | null {
  if (!detail) return null;

  const parts: string[] = [];
  const description = nonEmptyString(detail.description);
  const requirements = nonEmptyString(detail.requirements);
  const benefits = nonEmptyString(detail.benefits);

  if (description) parts.push(description);
  if (requirements) {
    parts.push(
      `<h3>${DESCRIPTION_HEADINGS.requirements}</h3>\n${requirements}`
    );
  }
  if (benefits) {
    parts.push(`<h3>${DESCRIPTION_HEADINGS.benefits}</h3>\n${benefits}`);
  }

  return parts.length > 0 ? parts.join("\n") : null;
}

export const workableConnector: JobSourceConnector = {
  async validate(config: SourceConfig): Promise<ValidationResult> {
    try {
      const slug = resolveWorkableSlug(config);
      const accountUrl = buildAccountUrl(slug);
      assertAllowedWorkableUrl(accountUrl);

      const response = await workableRequest(accountUrl, config, {
        method: "GET",
      });
      throwIfHttpErrorStatus(response.status, "Workable account");

      const parsed = parseJsonResponse(response, "Workable account");
      if (!isRecord(parsed)) {
        throw new ConnectorError(
          "MALFORMED_RESPONSE",
          "Workable account response must be a JSON object.",
          { retryable: false, httpStatus: response.status }
        );
      }

      // A 200 for a different subdomain means the slug does not identify the
      // tenant we asked for; treat it as a dead/incorrect identifier.
      const subdomain = nonEmptyString(parsed.subdomain);
      if (subdomain && subdomain.toLowerCase() !== slug.toLowerCase()) {
        throw new ConnectorError(
          "NOT_FOUND",
          `Workable account "${slug}" resolved to subdomain "${subdomain}".`,
          { retryable: false, httpStatus: response.status }
        );
      }

      return {
        valid: true,
        normalizedIdentifier: slug,
        normalizedBaseUrl: `https://${WORKABLE_HOST}/${slug}/`,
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
            : "Workable validation request failed.",
      };
    }
  },

  async fetch(config: SourceConfig, cursor?: string): Promise<FetchBatch> {
    const slug = resolveWorkableSlug(config);
    const fetchedAt = new Date().toISOString();

    let token = cursor !== undefined && cursor !== "" ? cursor : null;
    const initialToken = token;
    const seenTokens = new Set<string>();
    if (token) seenTokens.add(token);

    const collected: unknown[] = [];
    let pageCount = 0;
    let complete = false;
    let sourceEtag: string | undefined;
    let sourceLastModified: string | undefined;

    while (pageCount < WORKABLE_MAX_PAGES) {
      const page = await fetchWorkableListPage(slug, config, token);
      pageCount += 1;

      if (pageCount === 1) {
        sourceEtag = page.etag;
        sourceLastModified = page.lastModified;
      }

      collected.push(...page.results);

      if (!page.nextPage) {
        complete = true;
        break;
      }

      // Guard against a cursor that points at itself: never loop forever.
      if (seenTokens.has(page.nextPage)) {
        token = page.nextPage;
        break;
      }

      token = page.nextPage;
      seenTokens.add(token);
    }

    await attachWorkableDetails(slug, collected, config);

    return {
      jobs: collected,
      nextCursor: complete ? undefined : token ?? undefined,
      isCompleteSnapshot: initialToken === null && complete,
      fetchedAt,
      sourceEtag,
      sourceLastModified,
    };
  },

  normalize(raw: unknown, config: SourceConfig): NormalizedJob[] {
    const items = extractRawItems(raw, "results");

    let fallbackSlug = "";
    try {
      fallbackSlug = resolveWorkableSlug(config);
    } catch {
      fallbackSlug = nonEmptyString(config.sourceIdentifier) ?? "";
    }

    const defaultCompany =
      nonEmptyString(config.companyName) ??
      nonEmptyString(config.displayName) ??
      (fallbackSlug || "Unknown Company");

    return items.map((item) => {
      if (!isRecord(item)) {
        throw new ConnectorError(
          "MALFORMED_RESPONSE",
          "Workable job item must be an object.",
          { retryable: false }
        );
      }

      const detail = isRecord(item.__workableDetail)
        ? item.__workableDetail
        : null;
      const base = detail ?? item;

      const shortcode =
        nonEmptyString(base.shortcode) ?? nonEmptyString(item.shortcode);
      const title =
        nonEmptyString(base.title) ?? nonEmptyString(item.title);
      if (!title) {
        throw new ConnectorError(
          "MALFORMED_RESPONSE",
          "Workable job item is missing required title.",
          { retryable: false }
        );
      }

      const canonicalUrl =
        fallbackSlug && shortcode
          ? safeCanonicalUrl(buildJobUrl(fallbackSlug, shortcode))
          : null;
      const externalId =
        shortcode ?? nonEmptyString(item.id);
      if (!externalId) {
        throw new ConnectorError(
          "MALFORMED_RESPONSE",
          "Workable job item is missing required shortcode/id.",
          { retryable: false }
        );
      }

      const locationInfo =
        readWorkableLocation(base) ?? readWorkableLocation(item);
      const locationText = locationInfo?.locationText ?? null;
      const explicitCountry = locationInfo?.explicitCountry ?? null;

      let workplaceType: WorkplaceType = normalizeWorkplaceType(
        base.workplace ?? item.workplace,
        locationText
      );
      if (workplaceType === "unspecified" && (base.remote ?? item.remote) === true) {
        workplaceType = "remote";
      }

      const descriptionHtml = buildWorkableDescription(detail);
      const { descriptionText, descriptionHtmlSanitized } =
        normalizeDescription(descriptionHtml, null);

      const published =
        nonEmptyString(base.published) ?? nonEmptyString(item.published);
      const employmentTypeRaw = base.type ?? item.type;
      const department = base.department ?? item.department;

      return {
        externalId,
        title,
        companyName: defaultCompany,
        descriptionText,
        descriptionHtmlSanitized,
        locationText,
        countryCode: inferCountryCode(locationText, explicitCountry),
        workplaceType,
        employmentType: normalizeWorkableEmploymentType(employmentTypeRaw),
        seniorityMin: null,
        seniorityMax: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        salaryPeriod: null,
        salarySourceType: null,
        employerPostedAt: parseIso8601Date(published),
        sourceUpdatedAt: parseIso8601Date(published),
        canonicalUrl,
        applyUrl: canonicalUrl,
        rawMetadata: {
          sourceType: "workable",
          slug: fallbackSlug || null,
          shortcode: shortcode ?? null,
          id: item.id ?? null,
          department: department ?? null,
          state: base.state ?? item.state ?? null,
          code: base.code ?? item.code ?? null,
          locations: base.locations ?? item.locations ?? null,
          workplace: base.workplace ?? item.workplace ?? null,
          remote: base.remote ?? item.remote ?? null,
          employmentTypeRaw: employmentTypeRaw ?? null,
          published: published ?? null,
          detailFetched: detail !== null,
          detailFetchError: item.detailFetchError ?? null,
          detailDeferred: item.detailDeferred === true,
        },
      };
    });
  },
};
