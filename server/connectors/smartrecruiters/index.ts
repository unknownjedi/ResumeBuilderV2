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
  escapeHtml,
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
} from "../utils";

/**
 * SmartRecruiters public posting API.
 *
 * The host is hard-coded rather than taken from the source row: the dataset's
 * `fetch_url` must never be able to steer the fetcher to another host. The
 * company slug is the only attacker-influenced part of the URL and is strictly
 * validated below.
 */
const SMART_RECRUITERS_API_HOST = "api.smartrecruiters.com";
const SMART_RECRUITERS_WEB_HOST = "jobs.smartrecruiters.com";
const SMART_RECRUITERS_SLUG_RE = /^[A-Za-z0-9._-]+$/;

/** API page size (the public maximum). */
const SMART_RECRUITERS_PAGE_SIZE = 100;
/** Hard cap on list pages per fetch (50 * 100 = 5,000 postings). */
const SMART_RECRUITERS_MAX_PAGES = 50;
/**
 * Detail requests are one-per-posting on SmartRecruiters (the list payload has
 * no description). Cap the fan-out so a single refresh cannot hammer the API;
 * postings beyond the cap keep an empty description and are marked
 * `detailDeferred` in rawMetadata for a later pass.
 */
const SMART_RECRUITERS_MAX_DETAIL_FETCHES = 500;
const SMART_RECRUITERS_DETAIL_CONCURRENCY = 5;

const SECTION_ORDER = [
  "companyDescription",
  "jobDescription",
  "qualifications",
  "additionalInformation",
] as const;

/**
 * Extracts a SmartRecruiters company slug (board identifier) from either a raw
 * slug or a public SmartRecruiters URL (`jobs.smartrecruiters.com/<slug>` or
 * `api.smartrecruiters.com/v1/companies/<slug>/postings`).
 */
export function parseSmartRecruitersCompanySlug(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new ConnectorError(
      "INVALID_CONFIG",
      "SmartRecruiters company slug or URL is required.",
      { retryable: false }
    );
  }

  if (!trimmed.includes("://") && !trimmed.includes("/")) {
    if (!SMART_RECRUITERS_SLUG_RE.test(trimmed)) {
      throw new ConnectorError(
        "INVALID_CONFIG",
        "SmartRecruiters company slug contains invalid characters.",
        { retryable: false }
      );
    }
    return trimmed;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
  } catch (err) {
    throw new ConnectorError("INVALID_CONFIG", "Invalid SmartRecruiters URL.", {
      retryable: false,
      cause: err,
    });
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ConnectorError(
      "INVALID_CONFIG",
      "SmartRecruiters URL must use http or https.",
      { retryable: false }
    );
  }

  const hostname = parsed.hostname.toLowerCase();
  const segments = parsed.pathname
    .split("/")
    .filter(Boolean)
    .map((segment) => decodeURIComponent(segment));

  let slug: string | null = null;
  if (hostname === SMART_RECRUITERS_API_HOST) {
    if (segments[0] === "v1" && segments[1] === "companies" && segments[2]) {
      slug = segments[2];
    }
  } else if (hostname === SMART_RECRUITERS_WEB_HOST) {
    slug = segments[0] ?? null;
  } else {
    throw new ConnectorError(
      "INVALID_CONFIG",
      "URL must point to jobs.smartrecruiters.com or api.smartrecruiters.com.",
      { retryable: false }
    );
  }

  if (!slug || !SMART_RECRUITERS_SLUG_RE.test(slug)) {
    throw new ConnectorError(
      "INVALID_CONFIG",
      "Could not extract a valid SmartRecruiters company slug from URL.",
      { retryable: false }
    );
  }

  return slug;
}

function resolveCompanySlug(config: SourceConfig): string {
  const candidate =
    nonEmptyString(config.sourceIdentifier) ?? nonEmptyString(config.baseUrl);
  if (!candidate) {
    throw new ConnectorError(
      "INVALID_CONFIG",
      "SmartRecruiters source requires sourceIdentifier or baseUrl.",
      { retryable: false }
    );
  }
  return parseSmartRecruitersCompanySlug(candidate);
}

/** Rejects any URL that is not exactly the allowlisted SmartRecruiters API host. */
function assertAllowedApiUrl(urlString: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(urlString);
  } catch (err) {
    throw new ConnectorError("INVALID_CONFIG", "Invalid SmartRecruiters API URL.", {
      retryable: false,
      cause: err,
    });
  }

  if (
    parsed.protocol !== "https:" ||
    parsed.hostname.toLowerCase() !== SMART_RECRUITERS_API_HOST
  ) {
    throw new ConnectorError(
      "ACCESS_DENIED",
      `SmartRecruiters requests are restricted to https://${SMART_RECRUITERS_API_HOST}.`,
      { retryable: false }
    );
  }

  return parsed;
}

function buildPostingsListUrl(
  slug: string,
  offset: number,
  limit: number = SMART_RECRUITERS_PAGE_SIZE
): string {
  const url = new URL(
    `https://${SMART_RECRUITERS_API_HOST}/v1/companies/${encodeURIComponent(slug)}/postings`
  );
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("offset", String(offset));
  return url.toString();
}

function buildPostingDetailUrl(slug: string, postingId: string): string {
  return `https://${SMART_RECRUITERS_API_HOST}/v1/companies/${encodeURIComponent(
    slug
  )}/postings/${encodeURIComponent(postingId)}`;
}

function buildPublicPostingUrl(slug: string, postingId: string): string {
  return `https://${SMART_RECRUITERS_WEB_HOST}/${encodeURIComponent(
    slug
  )}/${encodeURIComponent(postingId)}`;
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

function readPostingsPayload(parsed: unknown): {
  items: unknown[];
  totalFound: number;
} {
  if (!isRecord(parsed) || !Array.isArray(parsed.content)) {
    throw new ConnectorError(
      "MALFORMED_RESPONSE",
      "SmartRecruiters postings response is missing a content array.",
      { retryable: false }
    );
  }

  const rawTotal = parsed.totalFound;
  if (
    typeof rawTotal !== "number" ||
    !Number.isFinite(rawTotal) ||
    rawTotal < 0
  ) {
    // Never substitute the page length: that would mark the first page as the
    // whole board and let ingestion close every unlisted posting.
    throw new ConnectorError(
      "MALFORMED_RESPONSE",
      "SmartRecruiters postings response is missing a valid numeric totalFound.",
      { retryable: false }
    );
  }

  return { items: parsed.content, totalFound: Math.trunc(rawTotal) };
}

function readPostingId(item: Record<string, unknown>): string | null {
  if (typeof item.id === "number" && Number.isFinite(item.id)) {
    return String(item.id);
  }
  return nonEmptyString(item.id) ?? nonEmptyString(item.uuid);
}

/** Reads `jobAd.sections` as a keyed record (object or array form). */
function readJobAdSections(
  item: Record<string, unknown>
): Record<string, unknown> | null {
  const jobAd = item.jobAd;
  if (!isRecord(jobAd)) return null;

  const sections = jobAd.sections;
  if (isRecord(sections)) return sections;

  if (Array.isArray(sections)) {
    const keyed: Record<string, unknown> = {};
    sections.forEach((section, index) => {
      if (!isRecord(section)) return;
      const key =
        nonEmptyString(section.id) ??
        nonEmptyString(section.name) ??
        nonEmptyString(section.title) ??
        `section${index}`;
      keyed[key] = section;
    });
    return keyed;
  }

  return null;
}

function sectionContent(section: unknown): string | null {
  if (!isRecord(section)) return null;
  return (
    nonEmptyString(section.text) ??
    nonEmptyString(section.html) ??
    nonEmptyString(section.content)
  );
}

function buildDescriptionFromSections(
  sections: Record<string, unknown>
): string | null {
  const orderedKeys: string[] = [...SECTION_ORDER];
  for (const key of Object.keys(sections)) {
    if (!orderedKeys.includes(key)) orderedKeys.push(key);
  }

  const parts: string[] = [];
  for (const key of orderedKeys) {
    const section = sections[key];
    const content = sectionContent(section);
    if (!content) continue;
    const title = isRecord(section) ? nonEmptyString(section.title) : null;
    parts.push(title ? `<h3>${escapeHtml(title)}</h3>\n${content}` : content);
  }

  return parts.length > 0 ? parts.join("\n") : null;
}

function postingHasDescription(item: Record<string, unknown>): boolean {
  if (nonEmptyString(item.description)) return true;
  if (nonEmptyString(item.descriptionPlain)) return true;
  if (nonEmptyString(item.jobDescription)) return true;

  const sections = readJobAdSections(item);
  if (!sections) return false;
  return Object.values(sections).some((section) => sectionContent(section) !== null);
}

const DETAIL_MERGE_KEYS = [
  "jobAd",
  "postingUrl",
  "applyUrl",
  "location",
  "typeOfEmployment",
  "releasedDate",
  "ref",
  "company",
  "department",
  "function",
  "experienceLevel",
  "industry",
  "customField",
  "visibility",
] as const;

function mergePostingDetail(
  item: Record<string, unknown>,
  detail: Record<string, unknown>
): void {
  for (const key of DETAIL_MERGE_KEYS) {
    if (item[key] === undefined && detail[key] !== undefined) {
      item[key] = detail[key];
    }
  }
}

async function fetchPostingDetail(
  slug: string,
  postingId: string,
  config: SourceConfig
): Promise<Record<string, unknown>> {
  const detailUrl = buildPostingDetailUrl(slug, postingId);
  assertAllowedApiUrl(detailUrl);

  const response = await fetchPublicWithConditional(detailUrl, config, {
    accept: "application/json",
    useConditionalHeaders: false,
  });

  throwIfHttpErrorStatus(response.status, `SmartRecruiters posting ${postingId}`);

  const parsed = parseJsonResponse(response, "SmartRecruiters posting detail");
  if (!isRecord(parsed)) {
    throw new ConnectorError(
      "MALFORMED_RESPONSE",
      "SmartRecruiters posting detail must be a JSON object.",
      { retryable: false, httpStatus: response.status }
    );
  }
  return parsed;
}

/**
 * Fetches details for postings whose list payload has no description. Failures
 * are recorded per posting (`detailFetchError`) so one broken detail response
 * does not discard a whole board refresh.
 */
async function attachPostingDetails(
  slug: string,
  items: unknown[],
  config: SourceConfig
): Promise<void> {
  const targets: Array<{ item: Record<string, unknown>; postingId: string }> = [];
  for (const rawItem of items) {
    if (!isRecord(rawItem)) continue;
    if (postingHasDescription(rawItem)) continue;
    const postingId = readPostingId(rawItem);
    if (!postingId) continue;
    targets.push({ item: rawItem, postingId });
  }

  const selected = selectDetailEnrichmentWindow(
    targets,
    SMART_RECRUITERS_MAX_DETAIL_FETCHES,
    config
  );
  const selectedItems = new Set(selected);
  for (const target of targets) {
    if (!selectedItems.has(target)) {
      target.item.detailDeferred = true;
    }
  }

  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (true) {
      const index = cursor++;
      if (index >= selected.length) return;
      const { item, postingId } = selected[index];
      try {
        const detail = await fetchPostingDetail(slug, postingId, config);
        mergePostingDetail(item, detail);
      } catch (err) {
        if (err instanceof ConnectorError) {
          item.detailFetchError = { code: err.code, message: err.message };
        } else {
          item.detailFetchError = {
            code: "MALFORMED_RESPONSE",
            message:
              err instanceof Error
                ? err.message
                : "SmartRecruiters detail request failed.",
          };
        }
      }
    }
  };

  const workerCount = Math.min(
    SMART_RECRUITERS_DETAIL_CONCURRENCY,
    selected.length
  );
  await Promise.all(
    Array.from({ length: workerCount }, () => worker())
  );
}

function readLocation(item: Record<string, unknown>): {
  locationText: string | null;
  explicitCountry: unknown;
  remote: boolean;
  hybrid: boolean;
} {
  const location = item.location;

  if (isRecord(location)) {
    let locationText = nonEmptyString(location.fullLocation);
    if (!locationText) {
      const parts = [
        nonEmptyString(location.city),
        nonEmptyString(location.region),
        nonEmptyString(location.countryName) ?? nonEmptyString(location.country),
      ].filter((part): part is string => part !== null);
      if (parts.length > 0) locationText = parts.join(", ");
    }

    return {
      locationText,
      explicitCountry:
        nonEmptyString(location.countryName) ??
        nonEmptyString(location.country) ??
        nonEmptyString(location.countryCode),
      remote: location.remote === true,
      hybrid: location.hybrid === true,
    };
  }

  return {
    locationText: nonEmptyString(location),
    explicitCountry: item.country,
    remote: item.remote === true,
    hybrid: false,
  };
}

function extractSmartRecruitersSalary(item: Record<string, unknown>): {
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

  const candidates = [item.compensation, item.salary];
  for (const candidate of candidates) {
    if (!isRecord(candidate)) continue;

    const min = candidate.min ?? candidate.minValue ?? candidate.salaryMin;
    const max = candidate.max ?? candidate.maxValue ?? candidate.salaryMax;
    const currency =
      nonEmptyString(candidate.currency) ??
      nonEmptyString(candidate.currencyCode) ??
      nonEmptyString(candidate.salaryCurrency);
    const interval =
      nonEmptyString(candidate.interval) ??
      nonEmptyString(candidate.period) ??
      nonEmptyString(candidate.salaryPeriod);

    if (typeof min !== "number" || !Number.isFinite(min) || min < 0) continue;
    if (typeof max !== "number" || !Number.isFinite(max) || max < min) continue;
    if (!currency || !interval) continue;

    const period = normalizeSalaryPeriod(interval);
    if (!period) continue;

    return {
      salaryMin: min,
      salaryMax: max,
      salaryCurrency: currency.toUpperCase(),
      salaryPeriod: period,
      salarySourceType: "employer_disclosed",
    };
  }

  return empty;
}

export const smartRecruitersConnector: JobSourceConnector = {
  async validate(config: SourceConfig): Promise<ValidationResult> {
    try {
      const slug = resolveCompanySlug(config);
      const listUrl = buildPostingsListUrl(slug, 0, 1);
      assertAllowedApiUrl(listUrl);

      const response = await fetchPublicWithConditional(listUrl, config, {
        accept: "application/json",
        useConditionalHeaders: false,
      });
      throwIfHttpErrorStatus(response.status, "SmartRecruiters postings");

      const parsed = parseJsonResponse(response, "SmartRecruiters postings");
      const { totalFound } = readPostingsPayload(parsed);

      // SmartRecruiters answers HTTP 200 + totalFound:0 for companies that do
      // not exist. Only a sheet-verified slug is allowed to be empty; resolver
      // / pattern-inferred slugs must prove they have live postings.
      const verifiedFromDataset = config.config?.verifiedFromDataset === true;

      if (totalFound > 0) {
        return {
          valid: true,
          normalizedIdentifier: slug,
          normalizedBaseUrl: `https://${SMART_RECRUITERS_WEB_HOST}/${slug}`,
        };
      }

      if (verifiedFromDataset) {
        return {
          valid: true,
          normalizedIdentifier: slug,
          normalizedBaseUrl: `https://${SMART_RECRUITERS_WEB_HOST}/${slug}`,
          warnings: [
            `SmartRecruiters company "${slug}" returned totalFound:0 but is marked verifiedFromDataset; continuing with a zero-posting board.`,
          ],
        };
      }

      return {
        valid: false,
        errorCode: "NOT_FOUND",
        errorMessage: `SmartRecruiters company "${slug}" returned totalFound:0 (HTTP 200); the company slug is probably not a valid SmartRecruiters board.`,
      };
    } catch (err) {
      if (err instanceof ConnectorError) {
        return {
          valid: false,
          errorCode: err.code,
          errorMessage: err.message,
        };
      }
      throw err;
    }
  },

  async fetch(config: SourceConfig, cursor?: string): Promise<FetchBatch> {
    const slug = resolveCompanySlug(config);
    const fetchedAt = new Date().toISOString();

    let initialOffset = 0;
    if (cursor !== undefined && cursor !== "") {
      const parsedCursor = Number.parseInt(cursor, 10);
      if (
        !Number.isFinite(parsedCursor) ||
        parsedCursor < 0 ||
        String(parsedCursor) !== cursor.trim()
      ) {
        throw new ConnectorError(
          "INVALID_CONFIG",
          "Invalid SmartRecruiters pagination cursor.",
          { retryable: false }
        );
      }
      initialOffset = parsedCursor;
    }

    const collectedItems: unknown[] = [];
    let offset = initialOffset;
    let totalFound = 0;
    let sourceEtag: string | undefined;
    let sourceLastModified: string | undefined;

    for (let pageIndex = 0; pageIndex < SMART_RECRUITERS_MAX_PAGES; pageIndex++) {
      const isFirstRequest = pageIndex === 0 && initialOffset === 0;
      const listUrl = buildPostingsListUrl(slug, offset);
      assertAllowedApiUrl(listUrl);

      const response = await fetchPublicWithConditional(listUrl, config, {
        accept: "application/json",
        useConditionalHeaders: isFirstRequest,
      });

      if (isFirstRequest && response.status === 304) {
        return {
          jobs: [],
          isCompleteSnapshot: false,
          notModified: true,
          fetchedAt,
          sourceEtag: response.headers.get("etag") ?? config.lastEtag ?? undefined,
          sourceLastModified:
            response.headers.get("last-modified") ?? config.lastModified ?? undefined,
        };
      }

      throwIfHttpErrorStatus(response.status, "SmartRecruiters postings");

      const parsed = parseJsonResponse(response, "SmartRecruiters postings");
      const payload = readPostingsPayload(parsed);
      totalFound = payload.totalFound;

      if (pageIndex === 0) {
        sourceEtag = response.headers.get("etag") ?? undefined;
        sourceLastModified = response.headers.get("last-modified") ?? undefined;
      }

      collectedItems.push(...payload.items);

      const previousOffset = offset;
      offset += payload.items.length;

      if (
        payload.items.length === 0 ||
        offset <= previousOffset ||
        offset >= totalFound
      ) {
        break;
      }
    }

    // The board is fully paged when the next offset reaches the reported total.
    // Reaching the page cap first leaves the batch partial.
    const coveredTotal = offset >= totalFound;

    await attachPostingDetails(slug, collectedItems, config);

    return {
      jobs: collectedItems,
      nextCursor: coveredTotal ? undefined : String(offset),
      isCompleteSnapshot: coveredTotal && initialOffset === 0,
      fetchedAt,
      sourceEtag,
      sourceLastModified,
    };
  },

  normalize(raw: unknown, config: SourceConfig): NormalizedJob[] {
    const items = extractRawItems(raw, "content");

    let fallbackSlug = "";
    try {
      fallbackSlug = resolveCompanySlug(config);
    } catch {
      fallbackSlug = nonEmptyString(config.sourceIdentifier) ?? "";
    }

    const defaultCompany =
      nonEmptyString(config.companyName) ??
      nonEmptyString(config.displayName) ??
      (fallbackSlug || "Unknown Company");

    const normalized: NormalizedJob[] = [];

    for (const item of items) {
      if (!isRecord(item)) {
        throw new ConnectorError(
          "MALFORMED_RESPONSE",
          "SmartRecruiters posting item must be an object.",
          { retryable: false }
        );
      }

      const title = nonEmptyString(item.name) ?? nonEmptyString(item.title);
      const refUrl = safeCanonicalUrl(item.ref);
      const postingId = readPostingId(item);
      const externalId =
        postingId ??
        (refUrl ? stableHashId("smartrecruiters", fallbackSlug, refUrl) : null);

      if (!title || !externalId) {
        throw new ConnectorError(
          "MALFORMED_RESPONSE",
          "SmartRecruiters posting is missing required id/name.",
          { retryable: false }
        );
      }

      const companyRecord = isRecord(item.company) ? item.company : null;
      const companyIdentifier =
        nonEmptyString(companyRecord?.identifier) ??
        (fallbackSlug || null);
      const companyName =
        nonEmptyString(config.companyName) ??
        nonEmptyString(config.displayName) ??
        nonEmptyString(companyRecord?.name) ??
        defaultCompany;

      const { locationText, explicitCountry, remote, hybrid } = readLocation(item);

      let workplaceExplicit: unknown = nonEmptyString(item.workplaceType);
      if (!workplaceExplicit) {
        if (remote) workplaceExplicit = "remote";
        else if (hybrid) workplaceExplicit = "hybrid";
      }
      const workplaceType: WorkplaceType = normalizeWorkplaceType(
        workplaceExplicit,
        locationText
      );

      const sections = readJobAdSections(item);
      const rawHtml =
        (sections ? buildDescriptionFromSections(sections) : null) ??
        nonEmptyString(item.description) ??
        nonEmptyString(item.jobDescription);
      const rawPlain = nonEmptyString(item.descriptionPlain);
      const { descriptionText, descriptionHtmlSanitized } = normalizeDescription(
        rawHtml,
        rawPlain
      );

      const employmentType =
        (isRecord(item.typeOfEmployment)
          ? nonEmptyString(item.typeOfEmployment.label)
          : null) ??
        nonEmptyString(item.employmentType);

      const salary = extractSmartRecruitersSalary(item);
      const employerPostedAt = parseIso8601Date(item.releasedDate);
      const sourceUpdatedAt =
        parseIso8601Date(item.updatedOn ?? item.updatedDate) ?? employerPostedAt;

      const publicPostingUrl = safeCanonicalUrl(item.postingUrl);
      const canonicalUrl =
        publicPostingUrl ??
        (companyIdentifier && postingId
          ? buildPublicPostingUrl(companyIdentifier, postingId)
          : null) ??
        refUrl;
      const applyUrl =
        safeCanonicalUrl(item.applyUrl) ?? canonicalUrl ?? refUrl;

      normalized.push({
        externalId,
        title,
        companyName,
        descriptionText,
        descriptionHtmlSanitized,
        locationText,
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
        employerPostedAt,
        sourceUpdatedAt,
        canonicalUrl,
        applyUrl,
        rawMetadata: {
          sourceType: "smartrecruiters",
          companyIdentifier,
          uuid: item.uuid ?? null,
          refNumber: item.refNumber ?? null,
          releasedDate: item.releasedDate ?? null,
          updatedOn: item.updatedOn ?? item.updatedDate ?? null,
          visibility: item.visibility ?? null,
          department: item.department ?? null,
          function: item.function ?? null,
          industry: item.industry ?? null,
          experienceLevel: item.experienceLevel ?? null,
          typeOfEmployment: item.typeOfEmployment ?? null,
          location: item.location ?? null,
          remote,
          hybrid,
          customField: Array.isArray(item.customField) ? item.customField : [],
          ref: item.ref ?? null,
          postingUrl: item.postingUrl ?? null,
          applyUrl: item.applyUrl ?? null,
          detailFetchError: item.detailFetchError ?? null,
          detailDeferred: item.detailDeferred === true,
        },
      });
    }

    return normalized;
  },
};
