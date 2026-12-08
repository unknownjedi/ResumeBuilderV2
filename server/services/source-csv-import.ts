import crypto from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { getDb, type AppDatabase } from "../db/client";
import { jobSources } from "../db/schema/jobs";
import {
  parseAshbyBoardName,
} from "../connectors/ashby";
import { parseGreenhouseBoardToken } from "../connectors/greenhouse";
import { parseLeverSiteIdentifier } from "../connectors/lever";
import type { SourceType } from "../db/schema/jobs";

const MAX_CSV_BYTES = 10 * 1024 * 1024;
const MAX_ERRORS = 25;
const MAX_SAMPLE_ROWS = 20;

export interface SourceCsvImportRow {
  companyName: string;
  careersPage: string;
  sourceType: string;
  sourceId: string | null;
  status: "imported" | "updated" | "skipped" | "invalid";
  reason: string | null;
}

export interface SourceCsvImportSummary {
  importBatchId: string;
  totalRows: number;
  imported: number;
  updated: number;
  skipped: number;
  invalid: number;
  enabled: number;
  disabled: number;
  bySourceType: Record<string, number>;
  errors: SourceCsvImportRow[];
  sample: SourceCsvImportRow[];
}

interface ParsedCsv {
  headers: string[];
  rows: string[][];
}

function parseCsv(text: string): ParsedCsv {
  const normalized = text.replace(/^\uFEFF/, "");
  const records: string[][] = [];
  let field = "";
  let row: string[] = [];
  let inQuotes = false;
  let quoteStartLine = 1;
  let line = 1;

  for (let index = 0; index < normalized.length; index++) {
    const char = normalized[index];

    if (inQuotes) {
      if (char === '"') {
        if (normalized[index + 1] === '"') {
          field += '"';
          index++;
        } else {
          inQuotes = false;
        }
      } else if (char === "\r") {
        // Normalize CRLF and lone CR inside quoted cells to LF so values do not
        // keep a stray carriage return (which breaks URL parsing).
        if (normalized[index + 1] === "\n") index++;
        field += "\n";
        line++;
      } else if (char === "\n") {
        field += "\n";
        line++;
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
      quoteStartLine = line;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      // Treat CRLF and a lone CR (classic Mac line endings) as row separators.
      if (char === "\r" && normalized[index + 1] === "\n") index++;
      row.push(field);
      records.push(row);
      row = [];
      field = "";
      line++;
    } else {
      field += char;
    }
  }

  if (inQuotes) {
    throw new Error(
      `CSV parse error: unterminated quoted field starting near line ${quoteStartLine}. The import was aborted.`
    );
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    records.push(row);
  }

  const nonEmpty = records
    .map((record) => record.map((cell) => cell.replace(/\r+$/, "")))
    .filter((record) => record.some((cell) => cell.trim().length > 0));
  if (nonEmpty.length === 0) {
    return { headers: [], rows: [] };
  }

  const headers = nonEmpty[0].map((header) =>
    header.trim().toLowerCase().replace(/\s+/g, "_")
  );
  return { headers, rows: nonEmpty.slice(1) };
}

function readCell(row: string[], headers: string[], key: string): string {
  const index = headers.indexOf(key);
  return index >= 0 ? (row[index] ?? "").trim() : "";
}

function canonicalCareersUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    parsed.hash = "";
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

const FETCHABLE_CSV_SOURCE_TYPES = new Set<SourceType>([
  "greenhouse",
  "lever",
  "ashby",
  "smartrecruiters",
  "workday",
  "workable",
  "bamboohr",
  "breezy",
  "phenom",
  "scrape_recipe",
  "generic_career_page",
  "rss_feed",
  "json_feed",
]);

const PLATFORM_TO_SOURCE_TYPE: Record<string, SourceType> = {
  greenhouse: "greenhouse",
  lever: "lever",
  ashby: "ashby",
  smartrecruiters: "smartrecruiters",
  workday: "workday",
  workable: "workable",
  bamboohr: "bamboohr",
  breezy: "breezy",
  phenom: "phenom",
};

function parseFetchConfigJson(
  raw: string
): Record<string, unknown> | null {
  if (!raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Invalid JSON falls back to host derivation.
  }
  return null;
}

function readFetchConfigField(
  fetchConfig: Record<string, unknown> | null,
  key: string
): string | null {
  if (!fetchConfig) return null;
  const value = fetchConfig[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

const INVALID_PLATFORM_SLUGS = new Set([
  "www",
  "api",
  "j",
  "careers",
  "jobs",
  "apply",
  "external",
  "performancemanager4",
  "unknown",
  "none",
]);

function plausibleSlug(value: string | null): string | null {
  const slug = value?.trim() ?? "";
  if (!slug || INVALID_PLATFORM_SLUGS.has(slug.toLowerCase())) return null;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,80}$/.test(slug)) return null;
  return slug;
}

function slugFromUrl(
  rawUrl: string,
  matcher: (url: URL) => string | null
): string | null {
  try {
    return plausibleSlug(matcher(new URL(rawUrl)));
  } catch {
    return null;
  }
}

function resolveSourceType(
  careersPage: string,
  row: string[],
  headers: string[]
): {
  sourceType: SourceType;
  sourceIdentifier: string | null;
  baseUrl: string;
  appSupported: boolean;
  verificationStatus: string;
} {
  const get = (key: string) => readCell(row, headers, key);
  const fetchConfig = parseFetchConfigJson(get("fetch_config_json"));
  const datasetSourceType = get("app_source_type").toLowerCase() as SourceType;
  const datasetIdentifier = get("source_identifier") || null;
  const fetchConfigSourceType = (
    readFetchConfigField(fetchConfig, "sourceType") ?? ""
  ).toLowerCase() as SourceType;
  const fetchConfigIdentifier = readFetchConfigField(
    fetchConfig,
    "sourceIdentifier"
  );
  const baseUrl =
    get("ats_board_url") ||
    get("careers_page_final_url") ||
    readFetchConfigField(fetchConfig, "baseUrl") ||
    get("scrape_url") ||
    get("fetch_url") ||
    careersPage;
  const hasFetchMetadata = headers.includes("app_supported");
  const appSupported = hasFetchMetadata
    ? get("app_supported").toLowerCase() === "yes"
    : true;
  const verificationStatus = hasFetchMetadata
    ? get("verification_status").toLowerCase()
    : "verified";
  const fetchMethod = get("fetch_method").toLowerCase();
  const detectedPlatform = get("detected_platform").toLowerCase();
  const scrapeConfig = parseFetchConfigJson(get("scrape_config_json"));
  const scrapeMethod =
    get("scrape_method").toLowerCase() ||
    readFetchConfigField(scrapeConfig, "method")?.toLowerCase() ||
    "";
  const scrapeConfidence = get("scrape_confidence").toLowerCase();
  const scrapeItemCountRaw = get("scrape_item_count");
  const scrapeItemCount = scrapeItemCountRaw
    ? Number.parseInt(scrapeItemCountRaw, 10)
    : null;
  const scrapeUrl =
    get("scrape_url") || readFetchConfigField(scrapeConfig, "url") || "";

  // Dataset-verified mapping wins over URL re-derivation. ATS types require
  // their identifier; rss/json/generic configurations are valid without one.
  const identifierOptionalSourceType =
    datasetSourceType === "rss_feed" ||
    datasetSourceType === "json_feed" ||
    datasetSourceType === "scrape_recipe" ||
    datasetSourceType === "generic_career_page";
  if (
    FETCHABLE_CSV_SOURCE_TYPES.has(datasetSourceType) &&
    (datasetIdentifier || identifierOptionalSourceType)
  ) {
    return {
      sourceType: datasetSourceType,
      sourceIdentifier: datasetIdentifier,
      baseUrl,
      appSupported,
      verificationStatus,
    };
  }
  if (FETCHABLE_CSV_SOURCE_TYPES.has(fetchConfigSourceType)) {
    return {
      sourceType: fetchConfigSourceType,
      sourceIdentifier:
        fetchConfigIdentifier ?? datasetIdentifier ?? null,
      baseUrl,
      appSupported,
      verificationStatus,
    };
  }

  // Recipe-driven custom connectors (section 3b of the handoff).
  if (scrapeMethod === "ats_embed") {
    const platform = (
      readFetchConfigField(scrapeConfig, "platform") || detectedPlatform
    ).toLowerCase();
    const slug = readFetchConfigField(scrapeConfig, "slug");
    const embeddedSourceType = PLATFORM_TO_SOURCE_TYPE[platform];
    if (embeddedSourceType && slug) {
      return {
        sourceType: embeddedSourceType,
        sourceIdentifier: slug,
        baseUrl,
        appSupported: true,
        verificationStatus: "verified",
      };
    }
    // ats_embed points at a platform we cannot read yet (Keka, Darwinbox,
    // Zoho Recruit, iCIMS, etc.). Keep the verified board URL but do not
    // pretend the branded page is a generic structured source.
    return {
      sourceType: "manual",
      sourceIdentifier: null,
      baseUrl,
      appSupported: false,
      verificationStatus: "pattern_inferred",
    };
  }

  if (
    (scrapeMethod === "internal_api" ||
      scrapeMethod === "internal_api_rendered" ||
      scrapeMethod === "embedded_json" ||
      scrapeMethod === "html_selector" ||
      scrapeMethod === "rendered_dom") &&
    scrapeUrl &&
    scrapeConfig
  ) {
    const recipeVerified =
      (typeof scrapeItemCount === "number" &&
        Number.isFinite(scrapeItemCount) &&
        scrapeItemCount > 0) ||
      scrapeConfidence === "high" ||
      scrapeConfidence === "medium";
    return {
      sourceType: "scrape_recipe",
      sourceIdentifier: null,
      baseUrl: scrapeUrl,
      appSupported: recipeVerified,
      verificationStatus: recipeVerified ? "verified" : "pattern_inferred",
    };
  }

  // Reclassify rows the dataset probed as a platform that now has a native
  // connector, even though the original CSV said app_source_type=manual.
  if (
    detectedPlatform === "smartrecruiters" &&
    (datasetIdentifier || fetchConfigIdentifier)
  ) {
    return {
      sourceType: "smartrecruiters",
      sourceIdentifier: datasetIdentifier ?? fetchConfigIdentifier ?? null,
      baseUrl,
      appSupported: true,
      verificationStatus,
    };
  }

  if (detectedPlatform === "workday") {
    const workdayReference =
      datasetIdentifier || get("ats_board_url") || baseUrl;
    if (workdayReference) {
      return {
        sourceType: "workday",
        sourceIdentifier: workdayReference,
        baseUrl,
        appSupported: true,
        verificationStatus,
      };
    }
  }

  if (detectedPlatform === "workable") {
    const slug =
      plausibleSlug(datasetIdentifier) ||
      plausibleSlug(fetchConfigIdentifier) ||
      slugFromUrl(get("ats_board_url") || baseUrl, (url) => {
        if (
          url.hostname !== "apply.workable.com" &&
          url.hostname !== "jobs.workable.com" &&
          url.hostname !== "www.workable.com"
        ) {
          return null;
        }
        const parts = url.pathname.split("/").filter(Boolean);
        const accountsIndex = parts.indexOf("accounts");
        return (
          (accountsIndex >= 0 ? parts[accountsIndex + 1] : null) ??
          parts[parts.length - 1] ??
          null
        );
      });
    if (slug) {
      return {
        sourceType: "workable",
        sourceIdentifier: slug,
        baseUrl,
        appSupported: true,
        verificationStatus,
      };
    }
  }

  if (detectedPlatform === "bamboohr") {
    const slug =
      plausibleSlug(datasetIdentifier) ||
      plausibleSlug(fetchConfigIdentifier) ||
      slugFromUrl(get("ats_board_url") || baseUrl, (url) => {
        if (!url.hostname.endsWith(".bamboohr.com")) return null;
        return url.hostname.split(".")[0] ?? null;
      });
    if (slug) {
      return {
        sourceType: "bamboohr",
        sourceIdentifier: slug,
        baseUrl,
        appSupported: true,
        verificationStatus,
      };
    }
  }

  if (detectedPlatform === "breezy") {
    const slug =
      plausibleSlug(datasetIdentifier) ||
      plausibleSlug(fetchConfigIdentifier) ||
      slugFromUrl(get("ats_board_url") || baseUrl, (url) => {
        if (!url.hostname.endsWith(".breezy.hr")) return null;
        return url.hostname.split(".")[0] ?? null;
      });
    if (slug) {
      return {
        sourceType: "breezy",
        sourceIdentifier: slug,
        baseUrl,
        appSupported: true,
        verificationStatus,
      };
    }
  }

  if (detectedPlatform === "phenom") {
    const phenomHost =
      (() => {
        try {
          return new URL(get("ats_board_url") || baseUrl).hostname.toLowerCase();
        } catch {
          return "";
        }
      })();
    if (phenomHost) {
      return {
        sourceType: "phenom",
        sourceIdentifier: phenomHost,
        baseUrl,
        appSupported: true,
        verificationStatus,
      };
    }
  }

  if (
    datasetSourceType === "manual" &&
    (fetchMethod === "manual" || fetchMethod === "unsupported")
  ) {
    return {
      sourceType: "manual",
      sourceIdentifier: null,
      baseUrl,
      appSupported,
      verificationStatus,
    };
  }

  let host = "";
  try {
    host = new URL(careersPage).hostname.toLowerCase();
  } catch {
    // Fall through to generic.
  }

  try {
    if (
      host === "job-boards.greenhouse.io" ||
      host === "job-boards.eu.greenhouse.io" ||
      host === "boards.greenhouse.io" ||
      host === "boards-api.greenhouse.io"
    ) {
      return {
        sourceType: "greenhouse",
        sourceIdentifier: parseGreenhouseBoardToken(careersPage),
        baseUrl,
        appSupported,
        verificationStatus,
      };
    }
    if (
      host === "jobs.lever.co" ||
      host === "jobs.eu.lever.co" ||
      host === "api.lever.co" ||
      host === "api.eu.lever.co"
    ) {
      return {
        sourceType: "lever",
        sourceIdentifier: parseLeverSiteIdentifier(careersPage),
        baseUrl,
        appSupported,
        verificationStatus,
      };
    }
    if (host === "jobs.ashbyhq.com" || host === "api.ashbyhq.com") {
      return {
        sourceType: "ashby",
        sourceIdentifier: parseAshbyBoardName(careersPage),
        baseUrl,
        appSupported,
        verificationStatus,
      };
    }
  } catch {
    // Invalid ATS URL: keep as generic; validation will surface the issue.
  }

  return {
    sourceType: "generic_career_page",
    sourceIdentifier: null,
    baseUrl,
    appSupported,
    verificationStatus,
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Drops absent CSV values (null/undefined) and empty nested objects. Without
 * this, a CSV row that omits a column would overwrite previously detected
 * metadata (detected platform, verification status, scrape recipe, ...) with
 * explicit nulls on re-import.
 */
function compactCsvConfig(value: unknown): unknown {
  if (!isPlainRecord(value)) return value;
  const compacted: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry === null || entry === undefined) continue;
    const next = compactCsvConfig(entry);
    if (isPlainRecord(next) && Object.keys(next).length === 0) continue;
    compacted[key] = next;
  }
  return compacted;
}

function buildCsvConfig(
  row: string[],
  headers: string[],
  importBatchId: string,
  careersPage: string
): Record<string, unknown> {
  const get = (key: string) => readCell(row, headers, key);
  const fetchConfig = parseFetchConfigJson(get("fetch_config_json"));
  const scrapeConfig = parseFetchConfigJson(get("scrape_config_json"));
  const scrapeItemCountRaw = get("scrape_item_count");
  const scrapeItemCount = scrapeItemCountRaw
    ? Number.parseInt(scrapeItemCountRaw, 10)
    : null;
  const httpStatusRaw = get("http_status");
  const httpStatus = httpStatusRaw ? Number.parseInt(httpStatusRaw, 10) : null;
  const sampleListingRaw = get("sample_listing_count");
  const sampleListingCount = sampleListingRaw
    ? Number.parseInt(sampleListingRaw, 10)
    : null;
  const hasAppSupportedColumn = headers.includes("app_supported");
  const hasVerificationColumn = headers.includes("verification_status");
  return compactCsvConfig({
    importedFrom: "csv",
    importBatchId,
    careersUrl: careersPage,
    detectedPlatform: get("detected_platform") || null,
    appSourceType: get("app_source_type") || null,
    sourceIdentifier: get("source_identifier") || null,
    fetchMethod: get("fetch_method") || null,
    fetchUrl: get("fetch_url") || null,
    atsBoardUrl: get("ats_board_url") || null,
    careersPageFinalUrl: get("careers_page_final_url") || null,
    verificationStatus: get("verification_status") || null,
    httpStatus: Number.isFinite(httpStatus) ? httpStatus : null,
    jsonLdPresent: get("json_ld_present") || null,
    rssFeedUrl: get("rss_feed_url") || null,
    sampleListingCount: Number.isFinite(sampleListingCount)
      ? sampleListingCount
      : null,
    appSupported: hasAppSupportedColumn
      ? get("app_supported").toLowerCase() === "yes"
      : undefined,
    verifiedFromDataset: hasVerificationColumn
      ? get("verification_status").toLowerCase() === "verified"
      : undefined,
    fetchConfig,
    scrapeMethod: get("scrape_method") || null,
    scrapeUrl: get("scrape_url") || null,
    scrapeConfidence: get("scrape_confidence") || null,
    scrapeSampleTitles: get("scrape_sample_titles") || null,
    resolvedCareersUrl: get("resolved_careers_url") || null,
    resolutionStatus: get("resolution_status") || null,
    scrapeItemCount: Number.isFinite(scrapeItemCount)
      ? scrapeItemCount
      : null,
    scrapeConfig,
    category: get("category") || null,
    sizeTier: get("size_tier") || null,
    employeeCountApprox: get("employee_count_approx") || null,
    headquarters: get("headquarters") || null,
    indiaHiringLocations: get("india_hiring_locations") || null,
    companyHomepage: get("company_homepage") || null,
    productSummary: get("product_summary") || null,
    paySource: get("pay_source") || null,
    notes: get("notes") || null,
    locationPriority: get("location_priority") || null,
    remoteIst: get("remote_ist") || null,
    compensation: {
      sde1Lpa: get("sde1_pay_inr_lpa") || null,
      sde2Lpa: get("sde2_pay_inr_lpa") || null,
      sde3Lpa: get("sde3_pay_inr_lpa") || null,
      seniorLpa: get("senior_pay_inr_lpa") || null,
      fullstackLpa: get("fullstack_pay_inr_lpa") || null,
      frontendLpa: get("frontend_pay_inr_lpa") || null,
      backendLpa: get("backend_pay_inr_lpa") || null,
      aiEngineerLpa: get("ai_engineer_pay_inr_lpa") || null,
    },
  }) as Record<string, unknown>;
}

/**
 * Imports a company/source CSV into the job source registry.
 *
 * The expected minimum columns are `company_name` and `careers_page`. Extra
 * columns from the company research format are retained in the source config.
 * ATS-hosted URLs are normalized to their native connector; everything else
 * becomes a generic structured career-page source.
 */
export function importSourcesFromCsv(
  csvText: string,
  options?: { enabled?: boolean },
  db: AppDatabase = getDb()
): SourceCsvImportSummary {
  if (Buffer.byteLength(csvText, "utf8") > MAX_CSV_BYTES) {
    throw new Error("CSV is larger than the 10 MB import limit.");
  }

  const parsed = parseCsv(csvText);
  if (parsed.headers.length === 0) {
    throw new Error("CSV is empty.");
  }
  const hasCareerLocationColumn = [
    "careers_page",
    "careers_page_final_url",
    "fetch_url",
    "scrape_url",
  ].some((column) => parsed.headers.includes(column));
  if (!parsed.headers.includes("company_name") || !hasCareerLocationColumn) {
    throw new Error(
      "CSV must include company_name and one of careers_page, careers_page_final_url, fetch_url, or scrape_url."
    );
  }

  const importBatchId = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const seen = new Set<string>();
  let imported = 0;
  let updated = 0;
  let skipped = 0;
  let invalid = 0;
  let enabledCount = 0;
  let disabledCount = 0;
  const bySourceType: Record<string, number> = {};
  const errors: SourceCsvImportRow[] = [];
  const sample: SourceCsvImportRow[] = [];

  const pushResult = (result: SourceCsvImportRow) => {
    if (result.status === "invalid" || result.status === "skipped") {
      if (errors.length < MAX_ERRORS) errors.push(result);
      return;
    }
    if (sample.length < MAX_SAMPLE_ROWS) sample.push(result);
  };

  db.transaction((tx) => {
    for (const row of parsed.rows) {
      const companyName = readCell(row, parsed.headers, "company_name");
      const rawCareersPage =
        readCell(row, parsed.headers, "careers_page") ||
        readCell(row, parsed.headers, "careers_page_final_url") ||
        readCell(row, parsed.headers, "scrape_url") ||
        readCell(row, parsed.headers, "fetch_url");
      const careersPage = canonicalCareersUrl(rawCareersPage);

      if (!companyName) {
        invalid++;
        pushResult({
          companyName: "(missing)",
          careersPage: rawCareersPage,
          sourceType: "unknown",
          sourceId: null,
          status: "invalid",
          reason: "Missing company_name.",
        });
        continue;
      }
      if (!careersPage) {
        invalid++;
        pushResult({
          companyName,
          careersPage: rawCareersPage,
          sourceType: "unknown",
          sourceId: null,
          status: "invalid",
          reason: "Missing or invalid careers_page URL.",
        });
        continue;
      }

      const {
        sourceType,
        sourceIdentifier,
        baseUrl,
        appSupported,
        verificationStatus,
      } = resolveSourceType(careersPage, row, parsed.headers);
      const effectiveBaseUrl =
        sourceType === "rss_feed"
          ? readCell(row, parsed.headers, "rss_feed_url") ||
            readCell(row, parsed.headers, "fetch_url") ||
            baseUrl
          : baseUrl;
      const config = buildCsvConfig(
        row,
        parsed.headers,
        importBatchId,
        careersPage
      );
      const refreshIntervalMinutes =
        sourceType === "generic_career_page" || sourceType === "scrape_recipe"
          ? 720
          : 360;
      const shouldEnable =
        (options?.enabled ?? true) &&
        appSupported &&
        (verificationStatus === "verified" ||
          verificationStatus === "pattern_inferred");

      const dedupeKey = sourceIdentifier
        ? `${sourceType}:${sourceIdentifier.toLowerCase()}`
        : `${companyName.toLowerCase()}::${effectiveBaseUrl.toLowerCase()}`;
      if (seen.has(dedupeKey)) {
        skipped++;
        pushResult({
          companyName,
          careersPage,
          sourceType,
          sourceId: null,
          status: "skipped",
          reason: "Duplicate source in CSV.",
        });
        continue;
      }
      seen.add(dedupeKey);

      const exactExisting = sourceIdentifier
        ? tx
            .select({ id: jobSources.id, configJson: jobSources.configJson })
            .from(jobSources)
            .where(
              and(
                eq(jobSources.sourceType, sourceType),
                eq(jobSources.sourceIdentifier, sourceIdentifier)
              )
            )
            .get()
        : tx
            .select({ id: jobSources.id, configJson: jobSources.configJson })
            .from(jobSources)
            .where(eq(jobSources.baseUrl, effectiveBaseUrl))
            .all()
            .find((candidate) => {
              try {
                const parsedConfig = JSON.parse(candidate.configJson) as {
                  careersUrl?: unknown;
                };
                return parsedConfig.careersUrl === careersPage;
              } catch {
                return false;
              }
            });

      // Reclassify/update a previously imported source for the same company
      // instead of creating a second source when the verified platform or link
      // changed between CSV revisions.
      const existing =
        exactExisting ??
        tx
          .select({ id: jobSources.id, configJson: jobSources.configJson })
          .from(jobSources)
          .where(
            sql`lower(${jobSources.displayName}) = ${companyName.toLowerCase()}`
          )
          .all()
          .find((candidate) => {
            try {
              const parsedConfig = JSON.parse(candidate.configJson) as {
                importedFrom?: unknown;
              };
              return parsedConfig.importedFrom === "csv";
            } catch {
              return false;
            }
          });

      if (existing) {
        let existingConfig: Record<string, unknown> = {};
        try {
          const parsedConfig = JSON.parse(existing.configJson) as unknown;
          if (
            parsedConfig &&
            typeof parsedConfig === "object" &&
            !Array.isArray(parsedConfig)
          ) {
            existingConfig = parsedConfig as Record<string, unknown>;
          }
        } catch {
          // Replace malformed config with the imported metadata.
        }
        const wasArchived = existingConfig.archived === true;
        const mergedConfig: Record<string, unknown> = {
          ...existingConfig,
          ...config,
        };
        if (wasArchived && shouldEnable) {
          // Re-import explicitly re-enables an archived source: clear the
          // archive marker so it is visible/schedulable again.
          mergedConfig.archived = false;
          delete mergedConfig.archivedAt;
        }
        tx.update(jobSources)
          .set({
            sourceType,
            sourceIdentifier,
            displayName: companyName,
            baseUrl: effectiveBaseUrl,
            configJson: JSON.stringify(mergedConfig),
            enabled: shouldEnable,
            refreshIntervalMinutes,
            healthState: shouldEnable ? "untested" : "paused",
            // The CSV row is a fresh configuration: do not keep stale failure
            // counters/error text or conditional-request validators, and make
            // sure a previously rejected/pending source is schedulable again.
            consecutiveFailures: 0,
            lastErrorCode: null,
            lastErrorDetail: null,
            lastEtag: null,
            lastModified: null,
            approvalStatus: shouldEnable ? "approved" : "pending",
            updatedAt: nowIso,
          })
          .where(eq(jobSources.id, existing.id))
          .run();
        updated++;
        if (shouldEnable) enabledCount++;
        else disabledCount++;
        bySourceType[sourceType] = (bySourceType[sourceType] ?? 0) + 1;
        pushResult({
          companyName,
          careersPage,
          sourceType,
          sourceId: existing.id,
          status: "updated",
          reason: null,
        });
        continue;
      }

      const sourceId = crypto.randomUUID();
      tx.insert(jobSources)
        .values({
          id: sourceId,
          sourceType,
          displayName: companyName,
          companyId: null,
          sourceIdentifier,
          baseUrl: effectiveBaseUrl,
          configJson: JSON.stringify(config),
          enabled: shouldEnable,
          refreshIntervalMinutes,
          healthState: shouldEnable ? "untested" : "paused",
          consecutiveFailures: 0,
          origin: "manual",
          approvalStatus: "approved",
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();
      imported++;
      if (shouldEnable) enabledCount++;
      else disabledCount++;
      bySourceType[sourceType] = (bySourceType[sourceType] ?? 0) + 1;
      pushResult({
        companyName,
        careersPage,
        sourceType,
        sourceId,
        status: "imported",
        reason: null,
      });
    }
  });

  return {
    importBatchId,
    totalRows: parsed.rows.length,
    imported,
    updated,
    skipped,
    invalid,
    enabled: enabledCount,
    disabled: disabledCount,
    bySourceType,
    errors,
    sample,
  };
}
