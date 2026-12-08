import {
  canonicalizeJobUrl,
  ConnectorError,
  type FetchBatch,
  type JobSourceConnector,
  type NormalizedJob,
  type SalaryPeriod,
  type SourceConfig,
  type ValidationResult,
} from "../types";
import {
  fetchPublicWithConditional,
  inferCountryCode,
  isRecord,
  mapSsrfErrorToConnectorError,
  nonEmptyString,
  normalizeDescription,
  normalizeSalaryPeriod,
  normalizeWorkplaceType,
  parseEpochMsToIso,
  parseFeedDateToIso,
  safeCanonicalUrl,
  stableHashId,
  throwIfHttpErrorStatus,
  validateStaticOrConfiguredUrl,
} from "../utils";

function extractItems(raw: unknown): Record<string, unknown>[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.jobs)
      ? raw.jobs
      : isRecord(raw) && Array.isArray(raw.data)
        ? raw.data
        : isRecord(raw) && Array.isArray(raw.results)
          ? raw.results
          : null;

  if (!list) {
    throw new ConnectorError(
      "UNSUPPORTED_STRUCTURE",
      'The URL did not return a JSON job feed. Expected a top-level array or an object with a "jobs" array.',
      { retryable: false }
    );
  }

  return list.filter((item): item is Record<string, unknown> => isRecord(item));
}

function pickString(
  item: Record<string, unknown>,
  keys: readonly string[]
): string | null {
  for (const key of keys) {
    const value = nonEmptyString(item[key]);
    if (value) return value;
  }
  return null;
}

function pickNumber(
  item: Record<string, unknown>,
  keys: readonly string[]
): number | null {
  for (const key of keys) {
    const value = item[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim()) {
      const parsed = Number(value.replace(/[, ]/g, ""));
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function pickCompany(item: Record<string, unknown>): string | null {
  const direct = pickString(item, [
    "company",
    "company_name",
    "companyName",
    "employer",
    "organization",
  ]);
  if (direct) return direct;
  const nested = isRecord(item.company) ? item.company : null;
  return nested
    ? pickString(nested, ["display_name", "displayName", "name"])
    : null;
}

function pickLocation(item: Record<string, unknown>): string | null {
  const direct = pickString(item, [
    "location",
    "location_text",
    "locationText",
    "candidate_required_location",
    "workplace",
  ]);
  if (direct) return direct;
  const nested = isRecord(item.location) ? item.location : null;
  return nested
    ? pickString(nested, ["display_name", "displayName", "name", "city"])
    : null;
}

function pickPostedAt(item: Record<string, unknown>): string | null {
  for (const key of [
    "posted_at",
    "postedAt",
    "date",
    "date_posted",
    "created_at",
    "createdAt",
    "published_at",
    "publishedAt",
    "pubDate",
  ]) {
    const value = item[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      const ms = value < 10_000_000_000 ? value * 1000 : value;
      const iso = parseEpochMsToIso(ms);
      if (iso) return iso;
    }
    const iso = parseFeedDateToIso(value);
    if (iso) return iso;
  }
  return null;
}

function pickSalaryPeriod(item: Record<string, unknown>): SalaryPeriod | null {
  const raw = pickString(item, ["salary_period", "salaryPeriod", "period"]);
  if (!raw) return null;
  return normalizeSalaryPeriod(raw);
}

export function parseJsonFeedDocument(text: string): Record<string, unknown>[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new ConnectorError(
      "MALFORMED_RESPONSE",
      "The JSON feed response is not valid JSON.",
      { retryable: false, cause: err }
    );
  }

  const items = extractItems(parsed);
  if (items.length === 0) {
    throw new ConnectorError(
      "UNSUPPORTED_STRUCTURE",
      "The JSON feed contained no job objects. Each item needs at least a title and a company, URL, or description.",
      { retryable: false }
    );
  }

  const usable = items.filter((item) => {
    const title = pickString(item, ["title", "position", "name", "role"]);
    const hasContext =
      Boolean(pickCompany(item)) ||
      Boolean(pickString(item, ["url", "apply_url", "applyUrl", "link"])) ||
      Boolean(pickString(item, ["description", "content", "description_html"]));
    return Boolean(title && hasContext);
  });

  if (usable.length === 0) {
    throw new ConnectorError(
      "UNSUPPORTED_STRUCTURE",
      "The JSON feed did not contain recognizable job entries. Expected keys such as title, company, url, description, location, and posted_at.",
      { retryable: false }
    );
  }

  return usable;
}

export function normalizeJsonFeedItem(
  item: Record<string, unknown>,
  config: SourceConfig
): NormalizedJob {
  const title = pickString(item, ["title", "position", "name", "role"]);
  if (!title) {
    throw new ConnectorError(
      "MALFORMED_RESPONSE",
      "A JSON feed job is missing a title.",
      { retryable: false }
    );
  }

  const companyName =
    pickCompany(item) ??
    nonEmptyString(config.companyName) ??
    nonEmptyString(config.displayName) ??
    "Unknown Company";

  const rawUrl = pickString(item, [
    "url",
    "apply_url",
    "applyUrl",
    "link",
    "canonical_url",
    "canonicalUrl",
  ]);
  const canonicalUrl = safeCanonicalUrl(rawUrl);
  const applyUrlRaw = pickString(item, ["apply_url", "applyUrl", "url"]);
  const applyUrl = safeCanonicalUrl(applyUrlRaw) ?? canonicalUrl;

  const description =
    pickString(item, ["description", "content", "description_html", "body", "summary"]) ??
    "";
  const { descriptionText, descriptionHtmlSanitized } = normalizeDescription(
    /<[^>]+>/.test(description) ? description : null,
    description
  );

  const locationText = pickLocation(item);
  const salaryMin = pickNumber(item, ["salary_min", "salaryMin", "min_salary"]);
  const salaryMax = pickNumber(item, ["salary_max", "salaryMax", "max_salary"]);
  const salaryCurrency =
    pickString(item, ["salary_currency", "salaryCurrency", "currency"])?.toUpperCase() ??
    null;
  const salaryPeriod = pickSalaryPeriod(item);

  const rawId = pickString(item, ["id", "job_id", "jobId", "external_id"]);
  const externalId = rawId
    ? `jsonfeed:${rawId}`
    : stableHashId("jsonfeed", title, companyName, canonicalUrl);

  return {
    externalId,
    title,
    companyName,
    descriptionText,
    descriptionHtmlSanitized,
    locationText,
    countryCode: inferCountryCode(locationText),
    workplaceType: normalizeWorkplaceType(
      pickString(item, ["workplace_type", "workplaceType", "remote"]),
      locationText
    ),
    employmentType: pickString(item, [
      "employment_type",
      "employmentType",
      "job_type",
      "type",
    ]),
    seniorityMin: null,
    seniorityMax: null,
    salaryMin,
    salaryMax: salaryMin !== null || salaryMax !== null ? salaryMax ?? salaryMin : null,
    salaryCurrency,
    salaryPeriod,
    salarySourceType:
      salaryMin !== null || salaryMax !== null ? "employer_disclosed" : null,
    employerPostedAt: pickPostedAt(item),
    sourceUpdatedAt: parseFeedDateToIso(
      pickString(item, ["updated_at", "updatedAt", "modified"])
    ),
    canonicalUrl,
    applyUrl,
    rawMetadata: {
      sourceType: "json_feed",
      rawKeys: Object.keys(item).slice(0, 40),
    },
  };
}

export const jsonFeedConnector: JobSourceConnector = {
  async validate(config: SourceConfig): Promise<ValidationResult> {
    const rawUrl = nonEmptyString(config.baseUrl);
    if (!rawUrl) {
      return {
        valid: false,
        errorCode: "INVALID_CONFIG",
        errorMessage: "A JSON feed URL is required.",
      };
    }

    try {
      await validateStaticOrConfiguredUrl(rawUrl, config);
      const response = await fetchPublicWithConditional(rawUrl, config, {
        accept: "application/json, */*;q=0.8",
        useConditionalHeaders: false,
      });
      throwIfHttpErrorStatus(response.status, "JSON feed");
      const items = parseJsonFeedDocument(response.text());
      return {
        valid: true,
        normalizedBaseUrl: canonicalizeJobUrl(rawUrl) ?? rawUrl,
        warnings:
          items.length === 0
            ? ["The feed is valid but currently has no jobs."]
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
      const mapped = mapSsrfErrorToConnectorError(err);
      return {
        valid: false,
        errorCode: mapped.code,
        errorMessage: mapped.message,
      };
    }
  },

  async fetch(config: SourceConfig): Promise<FetchBatch> {
    const rawUrl = nonEmptyString(config.baseUrl);
    if (!rawUrl) {
      throw new ConnectorError("INVALID_CONFIG", "A JSON feed URL is required.", {
        retryable: false,
      });
    }

    const fetchedAt = new Date().toISOString();
    const response = await fetchPublicWithConditional(rawUrl, config, {
      accept: "application/json, */*;q=0.8",
    });

    if (response.status === 304) {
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

    throwIfHttpErrorStatus(response.status, "JSON feed");
    const items = parseJsonFeedDocument(response.text());

    return {
      jobs: items,
      // JSON feed endpoints are typically latest-N windows, so a single
      // response cannot prove the source inventory is complete.
      isCompleteSnapshot: false,
      fetchedAt,
      sourceEtag: response.headers.get("etag") ?? undefined,
      sourceLastModified: response.headers.get("last-modified") ?? undefined,
    };
  },

  normalize(raw: unknown, config: SourceConfig): NormalizedJob[] {
    const items = Array.isArray(raw)
      ? raw
      : isRecord(raw) && Array.isArray(raw.jobs)
        ? raw.jobs
        : [raw];
    return items.map((item) => {
      if (!isRecord(item)) {
        throw new ConnectorError(
          "MALFORMED_RESPONSE",
          "A JSON feed job must be an object.",
          { retryable: false }
        );
      }
      return normalizeJsonFeedItem(item, config);
    });
  },
};
