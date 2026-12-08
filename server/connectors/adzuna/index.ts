import { z } from "zod";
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
  DEFAULT_CONNECTOR_USER_AGENT,
  inferCountryCode,
  isRecord,
  mapSsrfErrorToConnectorError,
  nonEmptyString,
  normalizeDescription,
  normalizeWorkplaceType,
  parseEpochMsToIso,
  parseFeedDateToIso,
  safeCanonicalUrl,
  stableHashId,
  throwIfHttpErrorStatus,
} from "../utils";
import { safeFetchPublicUrl, type DnsLookupFn } from "../../security/ssrf";

export const ADZUNA_COUNTRIES = [
  "in",
  "us",
  "gb",
  "de",
  "fr",
  "nl",
  "au",
  "ca",
  "sg",
  "br",
] as const;
export type AdzunaCountry = (typeof ADZUNA_COUNTRIES)[number];

export const AdzunaCredentialsSchema = z
  .object({
    appId: z.string().trim().min(1, "Adzuna app ID is required.").max(200),
    appKey: z.string().trim().min(1, "Adzuna app key is required.").max(200),
    country: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z]{2}$/, "Country must be a two-letter code.")
      .optional()
      .default("in"),
  })
  .strict();

export type AdzunaCredentials = z.infer<typeof AdzunaCredentialsSchema>;

const COUNTRY_CURRENCY: Record<string, string> = {
  in: "INR",
  us: "USD",
  gb: "GBP",
  de: "EUR",
  fr: "EUR",
  nl: "EUR",
  au: "AUD",
  ca: "CAD",
  sg: "SGD",
  br: "BRL",
};

export function normalizeAdzunaCountry(value: unknown): string {
  const raw = nonEmptyString(value)?.toLowerCase();
  return raw && /^[a-z]{2}$/.test(raw) ? raw : "in";
}

export function buildAdzunaSearchUrl(
  credentials: AdzunaCredentials,
  options: {
    what?: string | null;
    where?: string | null;
    page?: number;
    resultsPerPage?: number;
  } = {}
): string {
  const country = normalizeAdzunaCountry(credentials.country);
  const page = Math.max(1, Math.floor(options.page ?? 1));
  const resultsPerPage = Math.max(1, Math.min(50, Math.floor(options.resultsPerPage ?? 50)));
  const url = new URL(
    `https://api.adzuna.com/v1/api/jobs/${encodeURIComponent(country)}/search/${page}`
  );
  url.searchParams.set("app_id", credentials.appId);
  url.searchParams.set("app_key", credentials.appKey);
  url.searchParams.set("results_per_page", String(resultsPerPage));
  url.searchParams.set("content-type", "application/json");
  const what = nonEmptyString(options.what);
  if (what) url.searchParams.set("what", what);
  const where = nonEmptyString(options.where);
  if (where) url.searchParams.set("where", where);
  return url.toString();
}

export interface AdzunaJobCandidate {
  externalId: string;
  title: string;
  companyName: string;
  companyUrl: string | null;
  descriptionText: string;
  descriptionHtmlSanitized: string | null;
  locationText: string | null;
  countryCode: string | null;
  workplaceType: ReturnType<typeof normalizeWorkplaceType>;
  employmentType: string | null;
  employerPostedAt: string | null;
  canonicalUrl: string | null;
  applyUrl: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: SalaryPeriod | null;
  salarySourceType: "employer_disclosed" | "unknown" | null;
  tags: string[];
  rawJson: unknown;
}

function pickNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}

/**
 * Normalizes Adzuna search results into the same candidate shape used by feed
 * discovery so downstream filtering and ingestion is provider-agnostic.
 */
export function parseAdzunaResults(
  raw: unknown,
  country: string
): AdzunaJobCandidate[] {
  const results =
    isRecord(raw) && Array.isArray(raw.results)
      ? raw.results
      : Array.isArray(raw)
        ? raw
        : [];

  const currency = COUNTRY_CURRENCY[normalizeAdzunaCountry(country)] ?? null;
  const candidates: AdzunaJobCandidate[] = [];

  for (const item of results) {
    if (!isRecord(item)) continue;
    const title = nonEmptyString(item.title);
    const company = isRecord(item.company)
      ? nonEmptyString(item.company.display_name)
      : nonEmptyString(item.company);
    if (!title || !company) continue;

    const description = nonEmptyString(item.description) ?? "";
    const { descriptionText, descriptionHtmlSanitized } = normalizeDescription(
      /<[^>]+>/.test(description) ? description : null,
      description
    );
    if (!descriptionText) continue;

    const locationText = isRecord(item.location)
      ? nonEmptyString(item.location.display_name)
      : nonEmptyString(item.location);
    const redirectUrl = safeCanonicalUrl(item.redirect_url);
    const id = item.id;
    const externalId =
      id !== undefined && id !== null
        ? `adzuna:${String(id)}`
        : stableHashId("adzuna", title, company, redirectUrl);

    const salaryMin = pickNumber(item.salary_min);
    const salaryMax = pickNumber(item.salary_max);
    const tags = Array.isArray(item.category)
      ? item.category.filter((c): c is string => typeof c === "string")
      : nonEmptyString(item.category)
        ? [item.category as string]
        : [];

    candidates.push({
      externalId: externalId.startsWith("adzuna:")
        ? externalId
        : `adzuna:${externalId}`,
      title,
      companyName: company,
      companyUrl: null,
      descriptionText,
      descriptionHtmlSanitized,
      locationText,
      countryCode:
        inferCountryCode(locationText) ?? normalizeAdzunaCountry(country).toUpperCase(),
      workplaceType: normalizeWorkplaceType(
        /remote/i.test(`${title} ${locationText ?? ""}`) ? "remote" : undefined,
        locationText
      ),
      employmentType: nonEmptyString(item.contract_time),
      employerPostedAt:
        parseFeedDateToIso(item.created) ?? parseEpochMsToIso(item.created),
      canonicalUrl: redirectUrl,
      applyUrl: redirectUrl,
      salaryMin,
      salaryMax,
      salaryCurrency: salaryMin !== null || salaryMax !== null ? currency : null,
      salaryPeriod: salaryMin !== null || salaryMax !== null ? "year" : null,
      salarySourceType:
        salaryMin !== null || salaryMax !== null ? "employer_disclosed" : null,
      tags,
      rawJson: item,
    });
  }

  return candidates;
}

export interface FetchAdzunaOptions {
  what?: string | null;
  where?: string | null;
  page?: number;
  resultsPerPage?: number;
  fetchImpl?: typeof fetch;
  lookup?: DnsLookupFn;
  timeoutMs?: number;
}

export interface AdzunaSearchResult {
  candidates: AdzunaJobCandidate[];
  url: string;
  count: number;
}

/**
 * Performs a single, SSRF-safe Adzuna search request and returns normalized
 * candidates. Credentials stay in the query string and are never logged.
 */
export async function fetchAdzunaSearch(
  credentials: AdzunaCredentials,
  options: FetchAdzunaOptions = {}
): Promise<AdzunaSearchResult> {
  const url = buildAdzunaSearchUrl(credentials, options);
  let response;
  try {
    response = await safeFetchPublicUrl(url, {
      method: "GET",
      fetchImpl: options.fetchImpl,
      lookup: options.lookup,
      timeoutMs: options.timeoutMs ?? 10_000,
      maxBytes: 4 * 1024 * 1024,
      headers: {
        "User-Agent": DEFAULT_CONNECTOR_USER_AGENT,
        Accept: "application/json",
      },
    });
  } catch (err) {
    throw mapSsrfErrorToConnectorError(err);
  }

  throwIfHttpErrorStatus(response.status, "Adzuna");
  let parsed: unknown;
  try {
    parsed = JSON.parse(response.text());
  } catch (err) {
    throw new ConnectorError("MALFORMED_RESPONSE", "Adzuna returned invalid JSON.", {
      retryable: false,
      cause: err,
    });
  }

  const candidates = parseAdzunaResults(parsed, credentials.country);
  return {
    candidates,
    url,
    count: candidates.length,
  };
}

function readCredentialsFromConfig(config: SourceConfig): AdzunaCredentials {
  const raw = isRecord(config.config) ? config.config : {};
  const parsed = AdzunaCredentialsSchema.safeParse({
    appId: raw.appId,
    appKey: raw.appKey,
    country: raw.country,
  });
  if (!parsed.success) {
    throw new ConnectorError(
      "INVALID_CONFIG",
      "Adzuna requires an appId, appKey, and country in the source config.",
      { retryable: false, cause: parsed.error }
    );
  }
  return parsed.data;
}

export const adzunaConnector: JobSourceConnector = {
  async validate(config: SourceConfig): Promise<ValidationResult> {
    let credentials: AdzunaCredentials;
    try {
      credentials = readCredentialsFromConfig(config);
    } catch (err) {
      return {
        valid: false,
        errorCode: "INVALID_CONFIG",
        errorMessage:
          err instanceof Error ? err.message : "Invalid Adzuna credentials.",
      };
    }

    try {
      const result = await fetchAdzunaSearch(credentials, {
        fetchImpl: config.fetchImpl,
        lookup: config.lookup,
        timeoutMs: config.timeoutMs,
        resultsPerPage: 1,
      });
      return {
        valid: true,
        normalizedIdentifier: `adzuna:${normalizeAdzunaCountry(credentials.country)}`,
        warnings:
          result.count === 0
            ? ["Adzuna credentials are valid but the probe returned no jobs."]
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
          err instanceof Error ? err.message : "Adzuna request failed.",
      };
    }
  },

  async fetch(config: SourceConfig): Promise<FetchBatch> {
    const credentials = readCredentialsFromConfig(config);
    const raw = isRecord(config.config) ? config.config : {};
    const result = await fetchAdzunaSearch(credentials, {
      what: nonEmptyString(raw.what),
      where: nonEmptyString(raw.where),
      fetchImpl: config.fetchImpl,
      lookup: config.lookup,
      timeoutMs: config.timeoutMs,
    });
    return {
      jobs: result.candidates,
      // Adzuna search results are a single page/window (results_per_page), not
      // a complete inventory of the company's jobs.
      isCompleteSnapshot: false,
      fetchedAt: new Date().toISOString(),
    };
  },

  normalize(raw: unknown, config: SourceConfig): NormalizedJob[] {
    const items = Array.isArray(raw) ? raw : [raw];
    const country = readCredentialsFromConfig(config).country;
    return items.map((item) => {
      if (!isRecord(item)) {
        throw new ConnectorError(
          "MALFORMED_RESPONSE",
          "An Adzuna job item must be an object.",
          { retryable: false }
        );
      }

      if (
        typeof item.externalId === "string" &&
        typeof item.title === "string" &&
        typeof item.descriptionText === "string"
      ) {
        const candidate = item as unknown as AdzunaJobCandidate;
        return {
          externalId: candidate.externalId,
          title: candidate.title,
          companyName: candidate.companyName,
          descriptionText: candidate.descriptionText,
          descriptionHtmlSanitized: candidate.descriptionHtmlSanitized,
          locationText: candidate.locationText,
          countryCode: candidate.countryCode,
          workplaceType: candidate.workplaceType,
          employmentType: candidate.employmentType,
          seniorityMin: null,
          seniorityMax: null,
          salaryMin: candidate.salaryMin,
          salaryMax: candidate.salaryMax,
          salaryCurrency: candidate.salaryCurrency,
          salaryPeriod: candidate.salaryPeriod,
          salarySourceType: candidate.salarySourceType,
          employerPostedAt: candidate.employerPostedAt,
          sourceUpdatedAt: null,
          canonicalUrl: candidate.canonicalUrl
            ? canonicalizeJobUrl(candidate.canonicalUrl)
            : null,
          applyUrl: candidate.applyUrl
            ? canonicalizeJobUrl(candidate.applyUrl)
            : null,
          rawMetadata: {
            sourceType: "adzuna",
            tags: candidate.tags,
          },
        };
      }

      const [candidate] = parseAdzunaResults({ results: [item] }, country);
      if (!candidate) {
        throw new ConnectorError(
          "MALFORMED_RESPONSE",
          "Adzuna job item is missing required title, company, or description fields.",
          { retryable: false }
        );
      }
      return {
        externalId: candidate.externalId,
        title: candidate.title,
        companyName: candidate.companyName,
        descriptionText: candidate.descriptionText,
        descriptionHtmlSanitized: candidate.descriptionHtmlSanitized,
        locationText: candidate.locationText,
        countryCode: candidate.countryCode,
        workplaceType: candidate.workplaceType,
        employmentType: candidate.employmentType,
        seniorityMin: null,
        seniorityMax: null,
        salaryMin: candidate.salaryMin,
        salaryMax: candidate.salaryMax,
        salaryCurrency: candidate.salaryCurrency,
        salaryPeriod: candidate.salaryPeriod,
        salarySourceType: candidate.salarySourceType,
        employerPostedAt: candidate.employerPostedAt,
        sourceUpdatedAt: null,
        canonicalUrl: candidate.canonicalUrl,
        applyUrl: candidate.applyUrl,
        rawMetadata: { sourceType: "adzuna", tags: candidate.tags },
      };
    });
  },
};
