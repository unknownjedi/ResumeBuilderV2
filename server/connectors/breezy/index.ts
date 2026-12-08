import type { SafeFetchResult } from "../../security/ssrf";
import { extractStructuredJobsFromDocument } from "../generic-careers/index";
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
  extractRawItems,
  fetchPublicWithConditional,
  inferCountryCode,
  isRecord,
  nonEmptyString,
  normalizeDescription,
  normalizeWorkplaceType,
  parseIso8601Date,
  safeCanonicalUrl,
  selectDetailEnrichmentWindow,
  stableHashId,
  throwIfHttpErrorStatus,
  validateStaticOrConfiguredUrl,
} from "../utils";

/**
 * Breezy HR public careers board.
 *
 * The tenant subdomain is the only attacker-influenced part of the URL. It is
 * validated as a single DNS label and every request is built from it, so a
 * poisoned `fetch_url` can never steer the fetcher to another host.
 */
const BREEZY_DOMAIN = "breezy.hr";
const BREEZY_HOST_RE = /^[a-z0-9-]+\.breezy\.hr$/;
const BREEZY_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const BREEZY_FRIENDLY_ID_RE = /^[A-Za-z0-9_-]+$/;

/** Breezy boards can be large; bound per-job detail page fetches. */
const BREEZY_MAX_DETAIL_FETCHES = 100;
const BREEZY_DETAIL_CONCURRENCY = 5;

/**
 * Extracts a Breezy subdomain from either a raw subdomain or a public board
 * URL (`https://{slug}.breezy.hr/`).
 */
export function parseBreezySubdomain(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new ConnectorError(
      "INVALID_CONFIG",
      "Breezy subdomain or board URL is required.",
      { retryable: false }
    );
  }

  if (!trimmed.includes("://") && !trimmed.includes("/")) {
    return validateBreezySubdomain(trimmed);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
  } catch (err) {
    throw new ConnectorError("INVALID_CONFIG", "Invalid Breezy board URL.", {
      retryable: false,
      cause: err,
    });
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new ConnectorError(
      "INVALID_CONFIG",
      "Breezy board URL must use http or https.",
      { retryable: false }
    );
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!BREEZY_HOST_RE.test(hostname)) {
    throw new ConnectorError(
      "ACCESS_DENIED",
      `Breezy boards must be hosted on <tenant>.${BREEZY_DOMAIN}.`,
      { retryable: false }
    );
  }

  return validateBreezySubdomain(hostname.slice(0, -(BREEZY_DOMAIN.length + 1)));
}

function validateBreezySubdomain(rawSubdomain: string): string {
  const subdomain = rawSubdomain.trim().toLowerCase();
  if (
    !BREEZY_LABEL_RE.test(subdomain) ||
    subdomain.length > 63 ||
    subdomain === "www"
  ) {
    throw new ConnectorError(
      "INVALID_CONFIG",
      `"${rawSubdomain}" is not a valid Breezy tenant subdomain.`,
      { retryable: false }
    );
  }
  return subdomain;
}

function resolveBreezySubdomain(config: SourceConfig): string {
  const candidate =
    nonEmptyString(config.sourceIdentifier) ?? nonEmptyString(config.baseUrl);
  if (!candidate) {
    throw new ConnectorError(
      "INVALID_CONFIG",
      "Breezy source requires sourceIdentifier or baseUrl.",
      { retryable: false }
    );
  }
  return parseBreezySubdomain(candidate);
}

function isTenantHost(urlString: string, subdomain: string): boolean {
  try {
    const parsed = new URL(urlString);
    return (
      parsed.protocol === "https:" &&
      parsed.hostname.toLowerCase() === `${subdomain}.${BREEZY_DOMAIN}`
    );
  } catch {
    return false;
  }
}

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

  if (host.endsWith(`.${BREEZY_DOMAIN}`) || host === BREEZY_DOMAIN) {
    throw new ConnectorError(
      "NOT_FOUND",
      `Breezy tenant "${subdomain}" redirected to ${host || "another host"}; the subdomain is probably not a live board.`,
      { retryable: false, httpStatus: response.status }
    );
  }

  throw new ConnectorError(
    "ACCESS_DENIED",
    `Breezy response host "${host}" is outside the *.${BREEZY_DOMAIN} allowlist.`,
    { retryable: false, httpStatus: response.status }
  );
}

function buildListUrl(subdomain: string): string {
  return `https://${subdomain}.${BREEZY_DOMAIN}/json`;
}

function buildDetailUrl(subdomain: string, friendlyId: string): string {
  return `https://${subdomain}.${BREEZY_DOMAIN}/p/${encodeURIComponent(
    friendlyId
  )}`;
}

function buildJobUrl(subdomain: string, friendlyId: string): string {
  return `https://${subdomain}.${BREEZY_DOMAIN}/p/${encodeURIComponent(
    friendlyId
  )}`;
}

interface BreezyBoard {
  items: unknown[];
  etag?: string;
  lastModified?: string;
}

function readBreezyBoard(
  response: SafeFetchResult,
  label: string,
  invalidJsonCode: "NOT_FOUND" | "MALFORMED_RESPONSE" = "MALFORMED_RESPONSE"
): BreezyBoard {
  let parsed: unknown;
  try {
    parsed = JSON.parse(response.text());
  } catch (err) {
    const contentType =
      response.headers.get("content-type")?.toLowerCase() ?? "";
    const looksHtml =
      contentType.includes("html") || response.text().trim().startsWith("<");
    throw new ConnectorError(
      looksHtml ? "NOT_FOUND" : invalidJsonCode,
      looksHtml
        ? `${label} returned an HTML page instead of a JSON board; the subdomain is probably not a live board.`
        : `${label} returned invalid JSON.`,
      { retryable: false, httpStatus: response.status, cause: err }
    );
  }

  if (!Array.isArray(parsed)) {
    throw new ConnectorError(
      "MALFORMED_RESPONSE",
      `${label} must be a JSON array of jobs.`,
      { retryable: false, httpStatus: response.status }
    );
  }

  return {
    items: parsed,
    etag: response.headers.get("etag") ?? undefined,
    lastModified: response.headers.get("last-modified") ?? undefined,
  };
}

function readFriendlyId(item: Record<string, unknown>): string | null {
  const direct = nonEmptyString(item.friendly_id);
  if (direct && BREEZY_FRIENDLY_ID_RE.test(direct)) return direct;

  const url = nonEmptyString(item.url);
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments[0] !== "p" || !segments[1]) return null;
    const candidate = decodeURIComponent(segments[1]);
    return BREEZY_FRIENDLY_ID_RE.test(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

/**
 * The list JSON has no descriptions. Descriptions live in the job page's
 * Schema.org `JobPosting` JSON-LD block, which is parsed with the existing
 * generic-careers extractor rather than a bespoke HTML parser.
 */
async function attachBreezyDetails(
  subdomain: string,
  items: unknown[],
  config: SourceConfig
): Promise<void> {
  const targets: Array<{ item: Record<string, unknown>; friendlyId: string }> =
    [];
  for (const rawItem of items) {
    if (!isRecord(rawItem)) continue;
    const friendlyId = readFriendlyId(rawItem);
    if (!friendlyId) continue;
    targets.push({ item: rawItem, friendlyId });
  }

  const selected = selectDetailEnrichmentWindow(
    targets,
    BREEZY_MAX_DETAIL_FETCHES,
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
      const { item, friendlyId } = selected[current];
      const detailUrl = buildDetailUrl(subdomain, friendlyId);
      try {
        const response = await fetchPublicWithConditional(detailUrl, config, {
          accept: "text/html,application/xhtml+xml",
          useConditionalHeaders: false,
        });
        throwIfHttpErrorStatus(response.status, `Breezy job ${friendlyId}`);
        assertTenantResponseUrl(response, subdomain);

        const extracted = extractStructuredJobsFromDocument(
          response.text(),
          detailUrl,
          response.headers.get("content-type")
        );
        const posting = extracted.find((entry) => entry.kind === "jsonld");
        if (posting && posting.kind === "jsonld") {
          item.__breezyDetail = posting.item;
        } else {
          item.detailFetchError = {
            code: "UNSUPPORTED_STRUCTURE",
            message: "Breezy job page has no Schema.org JobPosting JSON-LD.",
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
                    : "Breezy detail request failed.",
              };
      }
    }
  };

  await Promise.all(
    Array.from(
      { length: Math.min(BREEZY_DETAIL_CONCURRENCY, selected.length) },
      () => worker()
    )
  );
}

function readBreezyListLocation(value: Record<string, unknown>): {
  locationText: string | null;
  explicitCountry: unknown;
  remote: boolean;
} {
  const location = value.location;

  if (isRecord(location)) {
    const country = isRecord(location.country) ? location.country : null;
    const parts: string[] = [];
    for (const candidate of [
      nonEmptyString(location.city),
      nonEmptyString(location.state),
      nonEmptyString(country?.name) ?? nonEmptyString(location.country),
    ]) {
      if (!candidate) continue;
      if (!parts.some((part) => part.toLowerCase() === candidate.toLowerCase())) {
        parts.push(candidate);
      }
    }

    const name = nonEmptyString(location.name);
    return {
      locationText: name ?? (parts.length > 0 ? parts.join(", ") : null),
      explicitCountry:
        nonEmptyString(country?.id) ??
        nonEmptyString(country?.code) ??
        nonEmptyString(country?.name) ??
        null,
      remote: location.is_remote === true,
    };
  }

  return {
    locationText: nonEmptyString(location),
    explicitCountry: null,
    remote: value.is_remote === true,
  };
}

function extractJsonLdLocation(jobLocation: unknown): {
  locationText: string | null;
  explicitCountry: unknown;
} {
  const candidates = Array.isArray(jobLocation) ? jobLocation : [jobLocation];
  const formattedParts: string[] = [];
  let explicitCountry: unknown = null;

  for (const candidate of candidates) {
    if (typeof candidate === "string") {
      const clean = nonEmptyString(candidate);
      if (clean) formattedParts.push(clean);
      continue;
    }

    if (!isRecord(candidate)) continue;

    const address = candidate.address;
    if (typeof address === "string") {
      const clean = nonEmptyString(address);
      if (clean) formattedParts.push(clean);
      continue;
    }

    if (isRecord(address)) {
      const countryRaw = isRecord(address.addressCountry)
        ? nonEmptyString(address.addressCountry.name)
        : nonEmptyString(address.addressCountry);
      if (countryRaw && explicitCountry === null) {
        explicitCountry = countryRaw;
      }

      const pieces = [
        nonEmptyString(address.addressLocality),
        nonEmptyString(address.addressRegion),
        countryRaw,
      ].filter((piece): piece is string => piece !== null);

      if (pieces.length > 0) {
        formattedParts.push(pieces.join(", "));
        continue;
      }
    }

    const placeName = nonEmptyString(candidate.name);
    if (placeName) formattedParts.push(placeName);
  }

  const unique = Array.from(new Set(formattedParts));
  return {
    locationText: unique.length > 0 ? unique.join(" / ") : null,
    explicitCountry,
  };
}

function readJsonLdEmploymentType(value: unknown): string | null {
  let raw: string | null = null;
  if (typeof value === "string") {
    raw = nonEmptyString(value);
  } else if (Array.isArray(value)) {
    const parts = value
      .map((entry) => nonEmptyString(entry))
      .filter((entry): entry is string => entry !== null);
    if (parts.length > 0) raw = parts.join(", ");
  }
  if (!raw) return null;

  return raw
    .split(",")
    .map((part) => {
      switch (part.trim().toLowerCase().replace(/[_\s-]+/g, "")) {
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
          return part.trim();
      }
    })
    .join(", ");
}

/** Only keeps a board URL that points at the same Breezy tenant host. */
function safeTenantJobUrl(
  value: unknown,
  subdomain: string,
  friendlyId: string | null
): string | null {
  const canonical = safeCanonicalUrl(value);
  if (canonical && isTenantHost(canonical, subdomain)) return canonical;
  return friendlyId && subdomain
    ? safeCanonicalUrl(buildJobUrl(subdomain, friendlyId))
    : null;
}

export const breezyConnector: JobSourceConnector = {
  async validate(config: SourceConfig): Promise<ValidationResult> {
    try {
      const subdomain = resolveBreezySubdomain(config);
      const listUrl = buildListUrl(subdomain);
      await validateStaticOrConfiguredUrl(listUrl, config);

      const response = await fetchPublicWithConditional(listUrl, config, {
        accept: "application/json",
        useConditionalHeaders: false,
      });
      throwIfHttpErrorStatus(response.status, "Breezy board");
      assertTenantResponseUrl(response, subdomain);

      const board = readBreezyBoard(response, "Breezy board", "NOT_FOUND");

      return {
        valid: true,
        normalizedIdentifier: subdomain,
        normalizedBaseUrl: `https://${subdomain}.${BREEZY_DOMAIN}/`,
        warnings:
          board.items.length === 0
            ? ["Breezy board is valid but currently has no postings."]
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
            : "Breezy validation request failed.",
      };
    }
  },

  async fetch(config: SourceConfig): Promise<FetchBatch> {
    const subdomain = resolveBreezySubdomain(config);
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

    throwIfHttpErrorStatus(response.status, "Breezy board");
    assertTenantResponseUrl(response, subdomain);

    const board = readBreezyBoard(response, "Breezy board");
    await attachBreezyDetails(subdomain, board.items, config);

    return {
      jobs: board.items,
      isCompleteSnapshot: true,
      fetchedAt,
      sourceEtag: board.etag,
      sourceLastModified: board.lastModified,
    };
  },

  normalize(raw: unknown, config: SourceConfig): NormalizedJob[] {
    const items = extractRawItems(raw, "jobs");

    let fallbackSubdomain = "";
    try {
      fallbackSubdomain = resolveBreezySubdomain(config);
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
          "Breezy job item must be an object.",
          { retryable: false }
        );
      }

      const detail = isRecord(item.__breezyDetail)
        ? item.__breezyDetail
        : null;

      const friendlyId = readFriendlyId(item);
      const title =
        nonEmptyString(item.name) ?? nonEmptyString(detail?.title);
      if (!title) {
        throw new ConnectorError(
          "MALFORMED_RESPONSE",
          "Breezy job item is missing required name.",
          { retryable: false }
        );
      }

      const rawId = item.id;
      const id =
        typeof rawId === "number" && Number.isFinite(rawId)
          ? String(Math.trunc(rawId))
          : nonEmptyString(rawId);
      const canonicalUrl = safeTenantJobUrl(
        item.url,
        fallbackSubdomain,
        friendlyId
      );
      const externalId =
        id ??
        friendlyId ??
        (canonicalUrl ? stableHashId("breezy", canonicalUrl) : null);
      if (!externalId) {
        throw new ConnectorError(
          "MALFORMED_RESPONSE",
          "Breezy job item is missing required id/friendly_id.",
          { retryable: false }
        );
      }

      const listLocation = readBreezyListLocation(item);
      const jsonLdLocation = extractJsonLdLocation(detail?.jobLocation);
      // Prefer the board's human-readable location name, except when it only
      // says "Remote"; the JSON-LD address is then more specific.
      const listLocationText =
        listLocation.locationText && !/^remote$/i.test(listLocation.locationText)
          ? listLocation.locationText
          : null;
      const locationText =
        listLocationText ??
        jsonLdLocation.locationText ??
        listLocation.locationText;
      const explicitCountry =
        jsonLdLocation.explicitCountry ?? listLocation.explicitCountry;

      let workplaceType: WorkplaceType;
      if (listLocation.remote) {
        workplaceType = "remote";
      } else {
        workplaceType = normalizeWorkplaceType(
          detail?.jobLocationType,
          locationText
        );
      }

      const rawDescription =
        nonEmptyString(detail?.description) ??
        nonEmptyString(item.description);
      const { descriptionText, descriptionHtmlSanitized } =
        normalizeDescription(rawDescription, null);

      const employmentType =
        readJsonLdEmploymentType(detail?.employmentType) ??
        (isRecord(item.type) ? nonEmptyString(item.type.name) : null);

      const published =
        nonEmptyString(item.published_date) ??
        nonEmptyString(detail?.datePosted);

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
        employerPostedAt: parseIso8601Date(published),
        sourceUpdatedAt: parseIso8601Date(detail?.dateModified),
        canonicalUrl,
        applyUrl: canonicalUrl,
        rawMetadata: {
          sourceType: "breezy",
          subdomain: fallbackSubdomain || null,
          friendlyId: friendlyId ?? null,
          department: item.department ?? null,
          salary: item.salary ?? null,
          company: item.company ?? null,
          type: item.type ?? null,
          location: item.location ?? null,
          isRemote: listLocation.remote,
          publishedDate: item.published_date ?? null,
          datePosted: detail?.datePosted ?? null,
          jobLocationType: detail?.jobLocationType ?? null,
          detailFetched: detail !== null,
          detailFetchError: item.detailFetchError ?? null,
          detailDeferred: item.detailDeferred === true,
        },
      };
    });
  },
};
