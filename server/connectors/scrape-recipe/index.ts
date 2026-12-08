import * as cheerio from "cheerio";
import {
  RenderedHtmlBrowserMissingError,
  RenderedHtmlNavigationError,
  renderHtmlWithPlaywright,
} from "../../documents/rendered-html";
import {
  safeFetchPublicUrl,
  validatePublicHttpUrl,
  type SafeFetchResult,
} from "../../security/ssrf";
import {
  canonicalizeJobUrl,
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
  DEFAULT_CONNECTOR_USER_AGENT,
  inferCountryCode,
  isRecord,
  isRestrictedAutomatedSourceUrl,
  mapSsrfErrorToConnectorError,
  nonEmptyString,
  normalizeDescription,
  normalizeSalaryPeriod,
  normalizeWorkplaceType,
  parseEpochMsOrSecondsToIso,
  parseFeedDateToIso,
  parseIso8601Date,
  stableHashId,
  throwIfHttpErrorStatus,
  validateStaticOrConfiguredUrl,
} from "../utils";

/**
 * Recipe-driven connector for branded career pages. It executes the
 * deterministic `scrape_config_json` recipes produced by the deep probe:
 * `internal_api`, `embedded_json`, and `html_selector`.
 *
 * The probe's rendered variants are normalized here before execution:
 * `internal_api_rendered` behaves exactly like `internal_api`, while
 * `rendered_dom` becomes `html_selector` with an internal `render` flag that
 * fetches the page through headless Playwright Chromium first.
 *
 * `ats_embed` recipes are intentionally rejected: those must be reclassified
 * into a native ATS source by the CSV importer before they reach this connector.
 */
export type ScrapeRecipeMethod = "internal_api" | "embedded_json" | "html_selector";
export type ScrapeRecipePaginationType = "none" | "query_param" | "offset" | "cursor";

export interface ScrapeRecipeSelectors {
  container?: string;
  title?: string;
  link?: string;
  location?: string;
  description?: string;
  id?: string;
  date?: string;
}

export interface ScrapeRecipePagination {
  type: ScrapeRecipePaginationType;
  /** Query parameter name. Defaults to `page`, `offset`, or `cursor` per type. */
  param?: string;
  /** First page value / first offset. Defaults to 1 for query_param, 0 for offset. */
  start?: number;
  /** Page-number increment for query_param, or page size for offset. */
  step?: number;
  /** Hard page cap, clamped by the connector's own cap. */
  max_pages?: number;
  /** Dot path (resolved against the page JSON) that yields the next cursor. */
  json_field?: string;
}

export interface ScrapeRecipe {
  method: ScrapeRecipeMethod;
  url: string;
  json_path?: string;
  field_map?: Record<string, string>;
  source?: string;
  platform?: string;
  slug?: string;
  selectors?: ScrapeRecipeSelectors;
  pagination: ScrapeRecipePagination;
  /** HTTP verb for internal_api / internal_api_rendered recipes. */
  http_method?: "GET" | "POST";
  /** JSON body for POST internal_api recipes. */
  post_body?: string;
  /**
   * Internal flag set by `parseScrapeRecipe` for `rendered_dom` recipes: the
   * HTML page must be fetched through headless Chromium before selectors run.
   */
  render?: boolean;
}

export interface ScrapeRecipeRawItem {
  kind: "recipe_json" | "recipe_html";
  method: ScrapeRecipeMethod;
  recipeUrl: string;
  pageUrl: string;
  item?: unknown;
  fields?: {
    title?: string | null;
    url?: string | null;
    location?: string | null;
    description?: string | null;
    id?: string | null;
    date?: string | null;
  };
}

export interface ExtractedJsonBlob {
  name: string;
  value: unknown;
}

interface CollectedRecipeItems {
  items: unknown[];
  notModified: boolean;
  etag?: string;
  lastModified?: string;
  /** False when the page/item caps or a bad page truncated the scan. */
  complete: boolean;
}

interface JsonFieldDefinition {
  field: "title" | "url" | "location" | "description" | "id" | "date";
  alternatePaths: readonly string[];
}

const RECIPE_MAX_PAGES = 20;
const RECIPE_DEFAULT_MAX_PAGES = 10;
const RECIPE_MAX_ITEMS = 2_000;
const RECIPE_MAX_BYTES = 8 * 1024 * 1024;
const RECIPE_MAX_BLOB_CHARS = 2_000_000;
const RECIPE_MAX_RSC_BLOBS = 80;
const RECIPE_MAX_RSC_KEYWORD_HITS = 500;
const RECIPE_MAX_RSC_SCANS = 1_000;
const RECIPE_MAX_RSC_SCAN_CHARS = 4_000_000;
const RECIPE_TIMEOUT_MS = 15_000;
const RECIPE_RENDER_TIMEOUT_MS = 20_000;

const JSON_ACCEPT = "application/json, text/plain;q=0.9, */*;q=0.5";
const HTML_ACCEPT = "text/html, application/xhtml+xml;q=0.9, */*;q=0.5";

const JOB_LIST_KEYS = [
  "jobs",
  "positions",
  "openings",
  "jobPostings",
  "job_postings",
  "data",
  "items",
  "results",
  "content",
] as const;

const RSC_JOB_KEYWORDS = [
  '"jobs":[',
  '"positions":[',
  '"openings":[',
  '"jobPostings":[',
] as const;

/**
 * Field aliases ported from the deep probe. `field_map` always wins; these are
 * the fallbacks used when a recipe omits a field or maps it to an empty value.
 */
const FIELD_DEFINITIONS: Record<JsonFieldDefinition["field"], JsonFieldDefinition> = {
  title: {
    field: "title",
    alternatePaths: [
      "title",
      "name",
      "jobTitle",
      "job_title",
      "position",
      "role",
      "text",
    ],
  },
  url: {
    field: "url",
    alternatePaths: [
      "url",
      "absolute_url",
      "applyUrl",
      "apply_url",
      "hostedUrl",
      "jobUrl",
      "permalink",
      "link",
      "href",
      "path",
    ],
  },
  location: {
    field: "location",
    alternatePaths: [
      "location.name",
      "location.city",
      "locations[0].name",
      "locations[0].city",
      "location",
      "locations",
      "locationName",
      "city",
      "office",
      "workplace",
    ],
  },
  description: {
    field: "description",
    alternatePaths: [
      "description",
      "descriptionHtml",
      "description_html",
      "jobDescription",
      "content",
      "summary",
      "html",
      "text",
    ],
  },
  id: {
    field: "id",
    alternatePaths: [
      "id",
      "uuid",
      "externalId",
      "external_id",
      "jobId",
      "job_id",
      "slug",
      "reference",
      "ref",
    ],
  },
  date: {
    field: "date",
    alternatePaths: [
      "createdAt",
      "created_at",
      "publishedAt",
      "published_at",
      "postedOn",
      "posted_on",
      "posted_at",
      "datePosted",
      "date_posted",
      "updated_at",
      "updatedAt",
    ],
  },
};

const EXTRA_FIELD_PATHS = {
  workplace: [
    "workplace_type",
    "workplaceType",
    "work_mode",
    "workMode",
    "remote_type",
    "remoteType",
    "office_type",
  ],
  country: [
    "country",
    "country_code",
    "countryCode",
    "location.country",
    "location.countryCode",
  ],
  employment: [
    "employment_type",
    "employmentType",
    "employment",
    "type",
    "commitment",
  ],
} as const;

function invalidConfig(message: string): ConnectorError {
  return new ConnectorError("INVALID_CONFIG", message, { retryable: false });
}

function parseRecipeConfigObject(config: SourceConfig): Record<string, unknown> {
  const bag = isRecord(config.config) ? config.config : {};
  const candidates: unknown[] = [bag.scrapeConfig, bag.scrapeConfigJson];

  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null || candidate === "") continue;

    if (typeof candidate === "string") {
      let parsed: unknown;
      try {
        parsed = JSON.parse(candidate);
      } catch (err) {
        throw new ConnectorError(
          "INVALID_CONFIG",
          "scrape_config_json is not valid JSON.",
          { retryable: false, cause: err }
        );
      }
      if (!isRecord(parsed)) {
        throw invalidConfig("scrape_config_json must be a JSON object.");
      }
      return parsed;
    }

    if (isRecord(candidate)) {
      return candidate;
    }

    throw invalidConfig(
      "scrapeConfig/scrapeConfigJson must be an object or a JSON object string."
    );
  }

  throw invalidConfig(
    "scrape_recipe source requires config.scrapeConfig (the parsed scrape_config_json recipe)."
  );
}

function parseSelectors(raw: unknown): ScrapeRecipeSelectors | undefined {
  if (!isRecord(raw)) return undefined;
  const selectors: ScrapeRecipeSelectors = {};
  for (const key of [
    "container",
    "title",
    "link",
    "location",
    "description",
    "id",
    "date",
  ] as const) {
    const value = nonEmptyString(raw[key]);
    if (value) selectors[key] = value;
  }
  return Object.keys(selectors).length > 0 ? selectors : undefined;
}

function parseFieldMap(raw: unknown): Record<string, string> | undefined {
  if (!isRecord(raw)) return undefined;
  const fieldMap: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    const path = nonEmptyString(value);
    if (!path) continue;
    const normalizedKey = key.trim().toLowerCase();
    if (normalizedKey) fieldMap[normalizedKey] = path;
  }
  return Object.keys(fieldMap).length > 0 ? fieldMap : undefined;
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function parsePagination(raw: unknown): ScrapeRecipePagination {
  if (!isRecord(raw)) return { type: "none" };

  const typeRaw = nonEmptyString(raw.type)?.toLowerCase() ?? "none";
  if (
    typeRaw !== "none" &&
    typeRaw !== "query_param" &&
    typeRaw !== "offset" &&
    typeRaw !== "cursor"
  ) {
    throw invalidConfig(
      `Unsupported recipe pagination type "${typeRaw}"; expected none, query_param, offset, or cursor.`
    );
  }

  const pagination: ScrapeRecipePagination = { type: typeRaw };

  if (typeRaw === "query_param") {
    pagination.param = nonEmptyString(raw.param) ?? "page";
    pagination.start = finiteNumber(raw.start, 1);
    pagination.step = finiteNumber(raw.step, 1);
    pagination.max_pages = finiteNumber(raw.max_pages, RECIPE_DEFAULT_MAX_PAGES);
  } else if (typeRaw === "offset") {
    pagination.param = nonEmptyString(raw.param) ?? "offset";
    pagination.start = finiteNumber(raw.start, 0);
    pagination.step = finiteNumber(raw.step, 20);
    pagination.max_pages = finiteNumber(raw.max_pages, RECIPE_DEFAULT_MAX_PAGES);
  } else if (typeRaw === "cursor") {
    pagination.param = nonEmptyString(raw.param) ?? "cursor";
    pagination.json_field = nonEmptyString(raw.json_field) ?? undefined;
    pagination.max_pages = finiteNumber(raw.max_pages, RECIPE_DEFAULT_MAX_PAGES);
    if (!pagination.json_field) {
      throw invalidConfig(
        "Cursor pagination requires pagination.json_field naming the next-cursor path."
      );
    }
  }

  if (pagination.step !== undefined && pagination.step <= 0) {
    throw invalidConfig("Recipe pagination step must be greater than zero.");
  }

  return pagination;
}

/**
 * Parses and validates `config.scrapeConfig` (or a `scrapeConfigJson` string)
 * into the recipe shape used by the connector. Throws INVALID_CONFIG for
 * missing recipes, unsupported methods, and malformed pagination.
 */
export function parseScrapeRecipe(config: SourceConfig): ScrapeRecipe {
  const raw = parseRecipeConfigObject(config);

  const methodRaw = nonEmptyString(raw.method)?.toLowerCase();
  if (methodRaw === "ats_embed") {
    throw invalidConfig(
      "ats_embed recipes must be reclassified into a native ATS source (platform + slug) by the CSV importer and cannot be executed by the scrape recipe connector."
    );
  }

  let method: ScrapeRecipeMethod;
  let render = false;

  switch (methodRaw) {
    case "internal_api":
    case "internal_api_rendered":
      // The rendered variant exposes a direct JSON endpoint, so it runs
      // through the exact same JSON path/field_map logic as internal_api.
      method = "internal_api";
      break;
    case "embedded_json":
      method = "embedded_json";
      break;
    case "html_selector":
      method = "html_selector";
      break;
    case "rendered_dom":
      method = "html_selector";
      render = true;
      break;
    default:
      throw invalidConfig(
        `Unsupported scrape recipe method "${methodRaw ?? "(missing)"}"; expected internal_api, internal_api_rendered, embedded_json, html_selector, or rendered_dom.`
      );
  }

  const urlString = nonEmptyString(raw.url);
  if (!urlString) {
    throw invalidConfig("Scrape recipe requires a non-empty url.");
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(urlString);
  } catch (err) {
    throw new ConnectorError("INVALID_CONFIG", "Scrape recipe url is not a valid URL.", {
      retryable: false,
      cause: err,
    });
  }

  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw invalidConfig(
      `Scrape recipe url protocol ${parsedUrl.protocol} is not allowed; expected http or https.`
    );
  }
  if (parsedUrl.username || parsedUrl.password) {
    throw invalidConfig("Scrape recipe url must not contain embedded credentials.");
  }

  const httpMethodRaw = nonEmptyString(raw.http_method)?.toUpperCase();
  const http_method: "GET" | "POST" =
    httpMethodRaw === "POST" ? "POST" : "GET";
  let post_body: string | undefined;
  if (raw.post_body !== undefined && raw.post_body !== null) {
    post_body =
      typeof raw.post_body === "string"
        ? raw.post_body
        : JSON.stringify(raw.post_body);
  }

  return {
    method,
    render: render || undefined,
    url: urlString,
    json_path: nonEmptyString(raw.json_path) ?? undefined,
    field_map: parseFieldMap(raw.field_map),
    source: nonEmptyString(raw.source) ?? undefined,
    platform: nonEmptyString(raw.platform) ?? undefined,
    slug: nonEmptyString(raw.slug) ?? undefined,
    selectors: parseSelectors(raw.selectors),
    pagination: parsePagination(raw.pagination),
    http_method,
    post_body,
  };
}

function isMeaningfulValue(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.length > 0;
  if (isRecord(value)) return Object.keys(value).length > 0;
  return false;
}

/**
 * Resolves a dot path with optional `[n]` array indexes and quoted bracket keys.
 * A leading `$` is optional; `$` alone returns the root value.
 */
export function resolveJsonPath(
  root: unknown,
  path: string | null | undefined
): unknown {
  const rawPath = typeof path === "string" ? path.trim() : "";
  if (!rawPath || rawPath === "$") return root;

  const cursor = rawPath.startsWith("$") ? rawPath.slice(1) : rawPath;
  const tokens: Array<string | number> = [];
  let index = 0;

  while (index < cursor.length) {
    const char = cursor[index];
    if (char === ".") {
      index++;
      continue;
    }

    if (char === "[") {
      let end = -1;
      let quote: string | null = null;
      for (let scan = index + 1; scan < cursor.length; scan++) {
        const current = cursor[scan];
        if (quote) {
          if (current === quote) quote = null;
          continue;
        }
        if (current === '"' || current === "'") {
          quote = current;
          continue;
        }
        if (current === "]") {
          end = scan;
          break;
        }
      }
      if (end === -1) return undefined;

      const inside = cursor.slice(index + 1, end).trim();
      if (/^\d+$/.test(inside)) {
        tokens.push(Number(inside));
      } else if (
        (inside.startsWith('"') && inside.endsWith('"')) ||
        (inside.startsWith("'") && inside.endsWith("'"))
      ) {
        tokens.push(inside.slice(1, -1));
      } else if (inside) {
        tokens.push(inside);
      } else {
        return undefined;
      }

      index = end + 1;
      continue;
    }

    let end = index;
    while (end < cursor.length && cursor[end] !== "." && cursor[end] !== "[") {
      end++;
    }
    const token = cursor.slice(index, end).trim();
    if (token) tokens.push(token);
    index = end;
  }

  let current: unknown = root;
  for (const token of tokens) {
    if (typeof token === "number") {
      if (!Array.isArray(current)) return undefined;
      current = current[token];
    } else {
      if (!isRecord(current)) return undefined;
      current = current[token];
    }
    if (current === undefined) return undefined;
  }

  return current;
}

/**
 * Extracts a balanced JSON array starting at `start` (must point at `[`).
 * Ported from `data/deep_scrape/deep_probe.py::balanced_json`.
 */
export function balancedJsonArray(
  text: string,
  start: number,
  maxChars: number = RECIPE_MAX_BLOB_CHARS
): string | null {
  if (start < 0 || start >= text.length || text[start] !== "[") return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  const end = Math.min(text.length, start + Math.max(0, maxChars));

  for (let index = start; index < end; index++) {
    const char = text[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }

    if (char === '"') {
      inString = true;
    } else if (char === "[" || char === "{") {
      depth++;
    } else if (char === "]" || char === "}") {
      depth--;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }

  return null;
}

function parseJsonBlob(payload: string): unknown {
  const trimmed = payload.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
}

function extractNextFlightText(html: string): string {
  if (!html.includes("self.__next_f")) return "";

  const parts: string[] = [];
  const pushPattern =
    /self\.__next_f\.push\(\s*\[\s*1\s*,\s*("(?:[^"\\]|\\.)*")\s*\]\s*\)/g;
  let match: RegExpExecArray | null;
  while ((match = pushPattern.exec(html)) !== null) {
    const parsed = parseJsonBlob(match[1]);
    if (typeof parsed === "string") parts.push(parsed);
  }
  return parts.join("");
}

/**
 * Extracts the same embedded JSON blobs the deep probe looks at:
 * `ld_json[n]`, `next_data`, `json_script[n]`, and balanced job arrays inside
 * the Next.js RSC flight payload (`rsc_flight`).
 */
export function extractJsonBlobs(html: string): ExtractedJsonBlob[] {
  const blobs: ExtractedJsonBlob[] = [];
  if (!html.trim()) return blobs;

  const $ = cheerio.load(html);

  // `ld_json[n]` indexes only ld+json blocks (including malformed ones), the
  // same way deep_probe.py's `re.findall` index behaves.
  let ldJsonIndex = 0;
  $("script").each((_index, element) => {
    const type = ($(element).attr("type") ?? "").toLowerCase().split(";")[0].trim();
    if (type !== "application/ld+json") return;
    const blobIndex = ldJsonIndex++;
    const value = parseJsonBlob($(element).html() ?? $(element).text());
    if (value !== undefined) {
      blobs.push({ name: `ld_json[${blobIndex}]`, value });
    }
  });

  const nextDataEl = $("script#__NEXT_DATA__").first();
  if (nextDataEl.length > 0) {
    const value = parseJsonBlob(nextDataEl.html() ?? nextDataEl.text());
    if (value !== undefined) blobs.push({ name: "next_data", value });
  }

  let jsonScriptIndex = 0;
  $("script").each((_index, element) => {
    const type = ($(element).attr("type") ?? "").toLowerCase().split(";")[0].trim();
    if (type !== "application/json") return;
    const blobIndex = jsonScriptIndex++;
    const value = parseJsonBlob($(element).html() ?? $(element).text());
    if (value !== undefined) {
      blobs.push({ name: `json_script[${blobIndex}]`, value });
    }
  });

  const flightText = extractNextFlightText(html);
  if (flightText) {
    // Bound total scan work as well as the number of candidate windows: a
    // crafted/truncated RSC payload can contain thousands of `"jobs":[`
    // fragments, each forcing a multi-megabyte balanced-array scan.
    let scans = 0;
    let scanChars = 0;
    for (const keyword of RSC_JOB_KEYWORDS) {
      if (blobs.length >= RECIPE_MAX_RSC_BLOBS || scans >= RECIPE_MAX_RSC_SCANS) break;

      let searchFrom = 0;
      let keywordHits = 0;
      while (
        blobs.length < RECIPE_MAX_RSC_BLOBS &&
        scans < RECIPE_MAX_RSC_SCANS &&
        keywordHits < RECIPE_MAX_RSC_KEYWORD_HITS &&
        scanChars < RECIPE_MAX_RSC_SCAN_CHARS
      ) {
        const keywordIndex = flightText.indexOf(keyword, searchFrom);
        if (keywordIndex === -1) break;

        const start = flightText.indexOf("[", keywordIndex);
        if (start === -1) break;

        const allowedChars = Math.min(
          RECIPE_MAX_BLOB_CHARS,
          RECIPE_MAX_RSC_SCAN_CHARS - scanChars
        );
        scans++;
        keywordHits++;
        scanChars += Math.min(flightText.length - start, allowedChars);

        const fragment = balancedJsonArray(flightText, start, allowedChars);
        if (fragment) {
          const value = parseJsonBlob(fragment);
          if (value !== undefined) {
            blobs.push({ name: "rsc_flight", value });
          }
        }

        const nextSearchFrom = start + 1;
        if (nextSearchFrom <= searchFrom) break;
        searchFrom = nextSearchFrom;
      }
    }
  }

  return blobs;
}

function coerceItemsArray(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (isRecord(value)) {
    for (const key of JOB_LIST_KEYS) {
      const nested = value[key];
      if (Array.isArray(nested)) return nested;
    }
  }
  return null;
}

function selectEmbeddedItems(
  blobs: ExtractedJsonBlob[],
  source: string | undefined,
  jsonPath: string | undefined
): { items: unknown[]; root: unknown } | null {
  const candidates = source
    ? blobs.filter((blob) => blob.name === source)
    : blobs;

  if (source && candidates.length === 0) {
    const available = Array.from(new Set(blobs.map((blob) => blob.name)))
      .slice(0, 8)
      .join(", ");
    throw new ConnectorError(
      "UNSUPPORTED_STRUCTURE",
      `Embedded JSON source "${source}" was not found${
        available ? ` (available: ${available})` : ""
      }.`,
      { retryable: false }
    );
  }

  let firstArray: { items: unknown[]; root: unknown } | null = null;
  for (const blob of candidates) {
    const resolved = resolveJsonPath(blob.value, jsonPath);
    const items = coerceItemsArray(resolved);
    if (!items) continue;
    const candidate = { items, root: blob.value };
    if (!firstArray) firstArray = candidate;
    if (items.length > 0) return candidate;
  }

  if (source && firstArray === null) {
    throw new ConnectorError(
      "UNSUPPORTED_STRUCTURE",
      `Embedded JSON source "${source}" did not contain an array at json_path "${jsonPath ?? "$"}".`,
      { retryable: false }
    );
  }

  return firstArray;
}

function valueToText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return nonEmptyString(value);
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : null;
  }
  if (Array.isArray(value)) {
    const parts = value
      .map((entry) => valueToText(entry))
      .filter((entry): entry is string => entry !== null);
    return parts.length > 0 ? parts.join(", ") : null;
  }
  if (isRecord(value)) {
    for (const key of ["html", "content", "text", "value", "label", "title"]) {
      const text = valueToText(value[key]);
      if (text) return text;
    }
    const directName = valueToText(value.name);
    if (directName) return directName;

    const locationParts = ["city", "region", "state", "country"]
      .map((key) => valueToText(value[key]))
      .filter((entry): entry is string => entry !== null);
    if (locationParts.length > 0) return locationParts.join(", ");
  }
  return null;
}

function resolveHttpJobUrl(value: unknown, baseUrl: string): string | null {
  let raw: string | null = null;

  if (isRecord(value)) {
    for (const key of [
      "url",
      "href",
      "link",
      "applyUrl",
      "apply_url",
      "absolute_url",
      "path",
    ]) {
      raw = nonEmptyString(value[key]);
      if (raw) break;
    }
  } else {
    raw = valueToText(value);
  }

  if (!raw) return null;
  if (raw.startsWith("#") || raw.toLowerCase().startsWith("javascript:")) {
    return null;
  }

  try {
    const resolved = new URL(raw, baseUrl);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      return null;
    }
    return canonicalizeJobUrl(resolved.toString());
  } catch {
    return null;
  }
}

function readMappedField(
  item: Record<string, unknown>,
  field: JsonFieldDefinition["field"],
  fieldMap: Record<string, string> | undefined
): unknown {
  const mappedPath = fieldMap?.[field];
  if (mappedPath) {
    const mapped = resolveJsonPath(item, mappedPath);
    if (isMeaningfulValue(mapped)) return mapped;
  }

  const definition = FIELD_DEFINITIONS[field];
  for (const path of definition.alternatePaths) {
    const value = resolveJsonPath(item, path);
    if (isMeaningfulValue(value)) return value;
  }

  return undefined;
}

function readMappedOnly(
  item: Record<string, unknown>,
  fieldMap: Record<string, string> | undefined,
  keys: readonly string[]
): unknown {
  if (!fieldMap) return undefined;
  for (const key of keys) {
    const path = fieldMap[key.toLowerCase()];
    if (!path) continue;
    const value = resolveJsonPath(item, path);
    if (isMeaningfulValue(value)) return value;
  }
  return undefined;
}

function readExtraField(
  item: Record<string, unknown>,
  fieldMap: Record<string, string> | undefined,
  keys: readonly string[]
): unknown {
  const mapped = readMappedOnly(item, fieldMap, keys);
  if (mapped !== undefined) return mapped;

  for (const key of keys) {
    const value = resolveJsonPath(item, key);
    if (isMeaningfulValue(value)) return value;
  }
  return undefined;
}

function parseSalaryNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? value : null;
  }

  const text = nonEmptyString(value);
  if (!text) return null;

  const cleaned = text.replace(/[,$£€₹\s]/g, "");
  const match = /^(\d+(?:\.\d+)?)([kKmM])?$/.exec(cleaned);
  if (!match) return null;

  const base = Number(match[1]);
  if (!Number.isFinite(base)) return null;
  const suffix = match[2]?.toLowerCase();
  const multiplier = suffix === "k" ? 1_000 : suffix === "m" ? 1_000_000 : 1;
  return base * multiplier;
}

function parseRecipeDate(value: unknown): string | null {
  if (typeof value === "number") {
    return parseEpochMsOrSecondsToIso(value);
  }

  const text = nonEmptyString(value);
  if (!text) return null;

  if (/^\d{10,13}$/.test(text)) {
    const epoch = parseEpochMsOrSecondsToIso(Number(text));
    if (epoch) return epoch;
  }

  return parseIso8601Date(text) ?? parseFeedDateToIso(text);
}

function readRecipeSalary(
  item: Record<string, unknown>,
  fieldMap: Record<string, string> | undefined
): {
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: SalaryPeriod | null;
  salarySourceType: SalarySourceType | null;
} {
  const minValue = readMappedOnly(item, fieldMap, [
    "salary_min",
    "salarymin",
    "min_salary",
    "salary_minimum",
  ]);
  const maxValue = readMappedOnly(item, fieldMap, [
    "salary_max",
    "salarymax",
    "max_salary",
    "salary_maximum",
  ]);
  const currencyValue = readMappedOnly(item, fieldMap, [
    "salary_currency",
    "salarycurrency",
    "currency",
  ]);
  const periodValue = readMappedOnly(item, fieldMap, [
    "salary_period",
    "salaryperiod",
    "salary_interval",
    "salaryinterval",
  ]);

  const salaryMin = parseSalaryNumber(minValue);
  const salaryMax = parseSalaryNumber(maxValue);
  const currencyText = valueToText(currencyValue);
  const periodText = valueToText(periodValue);

  if (salaryMin === null && salaryMax === null) {
    return {
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      salaryPeriod: null,
      salarySourceType: null,
    };
  }

  return {
    salaryMin,
    salaryMax,
    salaryCurrency: currencyText ? currencyText.toUpperCase() : null,
    salaryPeriod: periodText ? normalizeSalaryPeriod(periodText) : null,
    salarySourceType: "employer_disclosed",
  };
}

function normalizeJsonRecipeItem(
  item: Record<string, unknown>,
  recipe: ScrapeRecipe,
  config: SourceConfig,
  pageUrl: string
): NormalizedJob | null {
  const title = valueToText(readMappedField(item, "title", recipe.field_map));
  if (!title) return null;

  const companyName =
    nonEmptyString(config.companyName) ??
    nonEmptyString(config.displayName) ??
    "Unknown Company";

  const canonicalUrl = resolveHttpJobUrl(
    readMappedField(item, "url", recipe.field_map),
    pageUrl
  );

  const locationText = valueToText(
    readMappedField(item, "location", recipe.field_map)
  );

  const descriptionSource = valueToText(
    readMappedField(item, "description", recipe.field_map)
  );
  const { descriptionText, descriptionHtmlSanitized } = normalizeDescription(
    descriptionSource,
    descriptionSource
  );

  const idText = valueToText(readMappedField(item, "id", recipe.field_map));
  const externalId =
    idText ??
    stableHashId(
      "scrape_recipe",
      canonicalUrl ?? `${recipe.url}\u0000${title}\u0000${locationText ?? ""}`
    );

  const employerPostedAt = parseRecipeDate(
    readMappedField(item, "date", recipe.field_map)
  );

  const workplaceRaw = readExtraField(item, recipe.field_map, EXTRA_FIELD_PATHS.workplace);
  let workplaceType: WorkplaceType = normalizeWorkplaceType(
    workplaceRaw,
    locationText
  );
  if (workplaceType === "unspecified") {
    const combined = [title, locationText, descriptionText.slice(0, 800)]
      .filter((part): part is string => Boolean(part))
      .join(" ");
    workplaceType = normalizeWorkplaceType(combined, null);
  }

  const countryRaw = readExtraField(item, recipe.field_map, EXTRA_FIELD_PATHS.country);
  const employmentType =
    valueToText(
      readExtraField(item, recipe.field_map, EXTRA_FIELD_PATHS.employment)
    ) ?? null;

  const salary = readRecipeSalary(item, recipe.field_map);

  return {
    externalId,
    title,
    companyName,
    descriptionText,
    descriptionHtmlSanitized,
    locationText,
    countryCode: inferCountryCode(locationText, countryRaw),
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
    sourceUpdatedAt: null,
    canonicalUrl,
    applyUrl: canonicalUrl,
    rawMetadata: {
      sourceType: "scrape_recipe",
      method: recipe.method,
      recipeUrl: recipe.url,
      recipeSource: recipe.source ?? null,
      recipeJsonPath: recipe.json_path ?? null,
      pageUrl,
    },
  };
}

function normalizeHtmlRecipeItem(
  raw: ScrapeRecipeRawItem,
  recipe: ScrapeRecipe,
  config: SourceConfig
): NormalizedJob | null {
  const fields = raw.fields ?? {};
  const title = nonEmptyString(fields.title);
  if (!title) return null;

  const companyName =
    nonEmptyString(config.companyName) ??
    nonEmptyString(config.displayName) ??
    "Unknown Company";

  const canonicalUrl = resolveHttpJobUrl(fields.url, raw.pageUrl);
  const locationText = nonEmptyString(fields.location);
  const descriptionSource = nonEmptyString(fields.description);

  const { descriptionText, descriptionHtmlSanitized } = normalizeDescription(
    descriptionSource,
    descriptionSource
  );

  const idText = nonEmptyString(fields.id);
  const externalId =
    idText ??
    stableHashId(
      "scrape_recipe",
      canonicalUrl ?? `${recipe.url}\u0000${title}\u0000${locationText ?? ""}`
    );

  const employerPostedAt = parseRecipeDate(fields.date);

  let workplaceType: WorkplaceType = normalizeWorkplaceType(
    undefined,
    locationText
  );
  if (workplaceType === "unspecified") {
    const combined = [title, locationText, descriptionText.slice(0, 800)]
      .filter((part): part is string => Boolean(part))
      .join(" ");
    workplaceType = normalizeWorkplaceType(combined, null);
  }

  return {
    externalId,
    title,
    companyName,
    descriptionText,
    descriptionHtmlSanitized,
    locationText,
    countryCode: inferCountryCode(locationText),
    workplaceType,
    employmentType: null,
    seniorityMin: null,
    seniorityMax: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    salaryPeriod: null,
    salarySourceType: null,
    employerPostedAt,
    sourceUpdatedAt: null,
    canonicalUrl,
    applyUrl: canonicalUrl,
    rawMetadata: {
      sourceType: "scrape_recipe",
      method: "html_selector",
      recipeUrl: recipe.url,
      recipeSource: null,
      recipeJsonPath: null,
      pageUrl: raw.pageUrl,
    },
  };
}

function isRecipeRawItem(value: unknown): value is ScrapeRecipeRawItem {
  return (
    isRecord(value) &&
    (value.kind === "recipe_json" || value.kind === "recipe_html") &&
    (value.method === "internal_api" ||
      value.method === "embedded_json" ||
      value.method === "html_selector")
  );
}

function rawItemTitle(
  raw: unknown,
  recipe: ScrapeRecipe
): string | null {
  if (isRecipeRawItem(raw)) {
    if (raw.kind === "recipe_html") {
      return nonEmptyString(raw.fields?.title);
    }
    if (!isRecord(raw.item)) return null;
    return valueToText(readMappedField(raw.item, "title", recipe.field_map));
  }
  if (isRecord(raw)) {
    return valueToText(readMappedField(raw, "title", recipe.field_map));
  }
  return null;
}

function rawItemDedupeKey(raw: unknown, recipe: ScrapeRecipe): string {
  if (isRecipeRawItem(raw)) {
    if (raw.kind === "recipe_html") {
      const id = nonEmptyString(raw.fields?.id);
      if (id) return `id:${id}`;
      const url = resolveHttpJobUrl(raw.fields?.url, raw.pageUrl);
      if (url) return `url:${url}`;
      return stableHashId(
        "raw",
        raw.fields?.title ?? "",
        raw.fields?.location ?? "",
        raw.pageUrl
      );
    }

    if (isRecord(raw.item)) {
      const id = valueToText(readMappedField(raw.item, "id", recipe.field_map));
      if (id) return `id:${id}`;
      const url = resolveHttpJobUrl(
        readMappedField(raw.item, "url", recipe.field_map),
        raw.pageUrl
      );
      if (url) return `url:${url}`;
    }

    return stableHashId("raw", JSON.stringify(raw.item ?? null));
  }

  if (isRecord(raw)) {
    const id = valueToText(readMappedField(raw, "id", recipe.field_map));
    if (id) return `id:${id}`;
    const url = resolveHttpJobUrl(
      readMappedField(raw, "url", recipe.field_map),
      recipe.url
    );
    if (url) return `url:${url}`;
  }

  return stableHashId("raw", JSON.stringify(raw ?? null));
}

function appendUniqueItems(
  target: unknown[],
  items: unknown[],
  seen: Set<string>,
  recipe: ScrapeRecipe
): number {
  let added = 0;
  for (const item of items) {
    if (target.length >= RECIPE_MAX_ITEMS) break;
    const key = rawItemDedupeKey(item, recipe);
    if (seen.has(key)) continue;
    seen.add(key);
    target.push(item);
    added++;
  }
  return added;
}

async function fetchRecipePage(
  url: URL,
  config: SourceConfig,
  accept: string,
  useConditionalHeaders: boolean,
  options?: { method?: "GET" | "POST"; body?: string }
): Promise<SafeFetchResult> {
  const headers: Record<string, string> = {
    "User-Agent": DEFAULT_CONNECTOR_USER_AGENT,
    Accept: accept,
  };
  const method = options?.method ?? "GET";

  if (method === "POST") {
    headers["Content-Type"] = "application/json";
  } else if (useConditionalHeaders) {
    if (config.lastEtag) headers["If-None-Match"] = config.lastEtag;
    if (config.lastModified) headers["If-Modified-Since"] = config.lastModified;
  }

  try {
    return await safeFetchPublicUrl(url.toString(), {
      method,
      headers,
      body: method === "POST" ? options?.body ?? "{}" : undefined,
      fetchImpl: config.fetchImpl,
      lookup: config.lookup,
      timeoutMs: config.timeoutMs ?? RECIPE_TIMEOUT_MS,
      maxBytes: RECIPE_MAX_BYTES,
    });
  } catch (err) {
    throw mapSsrfErrorToConnectorError(err);
  }
}

function buildPageUrl(
  recipe: ScrapeRecipe,
  pageIndex: number,
  cursor: string | null
): URL {
  const url = new URL(recipe.url);
  const pagination = recipe.pagination;

  if (pagination.type === "query_param" || pagination.type === "offset") {
    const param =
      pagination.param ?? (pagination.type === "query_param" ? "page" : "offset");
    const start =
      pagination.start ?? (pagination.type === "query_param" ? 1 : 0);
    const step =
      pagination.step ?? (pagination.type === "query_param" ? 1 : 20);
    url.searchParams.set(param, String(start + pageIndex * step));
  } else if (pagination.type === "cursor" && cursor !== null) {
    url.searchParams.set(pagination.param ?? "cursor", cursor);
  }

  return url;
}

function effectiveMaxPages(recipe: ScrapeRecipe): number {
  const requested = recipe.pagination.max_pages;
  if (typeof requested !== "number" || !Number.isFinite(requested)) {
    return RECIPE_DEFAULT_MAX_PAGES;
  }
  return Math.max(1, Math.min(RECIPE_MAX_PAGES, Math.floor(requested)));
}

function nextCursorValue(
  json: unknown,
  pagination: ScrapeRecipePagination
): string | null {
  if (!pagination.json_field) return null;
  const value = resolveJsonPath(json, pagination.json_field);
  if (typeof value === "string") return nonEmptyString(value);
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

async function collectJsonRecipeItems(
  recipe: ScrapeRecipe,
  config: SourceConfig,
  singlePage: boolean
): Promise<CollectedRecipeItems> {
  const items: unknown[] = [];
  const seen = new Set<string>();
  const seenCursors = new Set<string>();
  const maxPages = singlePage ? 1 : effectiveMaxPages(recipe);
  const pagination = recipe.pagination;
  let cursor: string | null = null;
  let etag: string | undefined;
  let lastModified: string | undefined;
  let notModified = false;
  let complete = true;
  let pageIndex = 0;

  for (; pageIndex < maxPages; pageIndex++) {
    const pageUrl = buildPageUrl(recipe, pageIndex, cursor);
    const validated = await validateStaticOrConfiguredUrl(
      pageUrl.toString(),
      config
    );
    const response = await fetchRecipePage(
      validated,
      config,
      JSON_ACCEPT,
      pageIndex === 0,
      recipe.method === "internal_api"
        ? { method: recipe.http_method, body: recipe.post_body }
        : undefined
    );

    etag = response.headers.get("etag") ?? etag;
    lastModified = response.headers.get("last-modified") ?? lastModified;

    if (response.status === 304) {
      if (pageIndex === 0) notModified = true;
      else complete = false;
      break;
    }

    throwIfHttpErrorStatus(response.status, "Scrape recipe");

    let parsed: unknown;

    let pageItems: unknown[] | null;

    if (recipe.method === "internal_api") {
      try {
        parsed = JSON.parse(response.text()) as unknown;
      } catch (err) {
        if (pageIndex > 0) {
          complete = false;
          break;
        }
        throw new ConnectorError(
          "MALFORMED_RESPONSE",
          `Scrape recipe endpoint ${validated.toString()} returned invalid JSON.`,
          { retryable: false, cause: err }
        );
      }

      pageItems = coerceItemsArray(resolveJsonPath(parsed, recipe.json_path));
      if (!pageItems && pageIndex > 0) {
        complete = false;
        break;
      }
      if (!pageItems) {
        throw new ConnectorError(
          "MALFORMED_RESPONSE",
          `Scrape recipe json_path "${recipe.json_path ?? "$"}" did not resolve to an array at ${validated.toString()}.`,
          { retryable: false }
        );
      }
    } else {
      const blobs = extractJsonBlobs(response.text());
      let selection: { items: unknown[]; root: unknown } | null;
      try {
        selection = selectEmbeddedItems(blobs, recipe.source, recipe.json_path);
      } catch (err) {
        if (pageIndex > 0) {
          complete = false;
          break;
        }
        throw err;
      }
      pageItems = selection?.items ?? null;
      // Cursor state for embedded_json lives in the parsed page payload, not
      // in local variables (previously this left `parsed` undefined so cursor
      // pagination stopped after page 1).
      parsed = selection?.root;
      if (!pageItems && pageIndex > 0) {
        complete = false;
        break;
      }
      if (!pageItems) {
        throw new ConnectorError(
          "UNSUPPORTED_STRUCTURE",
          `No embedded JSON job array was found at ${validated.toString()}.`,
          { retryable: false }
        );
      }
    }

    if (pageItems.length === 0) {
      // An empty first page can be a legitimately empty board, but an empty
      // later page means pagination stopped early and coverage is unproven.
      if (pageIndex > 0) complete = false;
      break;
    }

    const added = appendUniqueItems(
      items,
      pageItems.map(
        (item): ScrapeRecipeRawItem => ({
          kind: "recipe_json",
          method: recipe.method,
          recipeUrl: recipe.url,
          pageUrl: validated.toString(),
          item,
        })
      ),
      seen,
      recipe
    );

    if (items.length >= RECIPE_MAX_ITEMS) {
      // A truncated result set must never be treated as a complete inventory.
      complete = false;
      break;
    }

    if (added === 0) {
      // No new items on a paginated page means we cannot prove coverage.
      complete = false;
      break;
    }

    if (pagination.type === "none") break;

    if (pagination.type === "cursor") {
      const nextCursor = nextCursorValue(parsed, pagination);
      if (!nextCursor) break;
      if (seenCursors.has(nextCursor)) {
        complete = false;
        break;
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
      continue;
    }

    if (
      pagination.type === "offset" &&
      pageItems.length < (pagination.step ?? 20)
    ) {
      break;
    }
  }

  if (!singlePage && pagination.type !== "none" && pageIndex >= maxPages) {
    // The page cap ran out while the pagination still had more to yield.
    complete = false;
  }

  return { items, notModified, etag, lastModified, complete };
}

type CheerioNode = ReturnType<cheerio.CheerioAPI> extends cheerio.Cheerio<infer T>
  ? T
  : never;

function selectWithin(
  scope: cheerio.Cheerio<CheerioNode>,
  selector: string
): cheerio.Cheerio<CheerioNode> {
  const candidate = scope.is(selector) ? scope : scope.find(selector);
  return candidate.first() as cheerio.Cheerio<CheerioNode>;
}

function safeSelect(
  scope: cheerio.Cheerio<CheerioNode>,
  selector: string,
  label: string
): cheerio.Cheerio<CheerioNode> {
  try {
    return selectWithin(scope, selector);
  } catch (err) {
    throw new ConnectorError(
      "INVALID_CONFIG",
      `Invalid html_selector ${label} selector.`,
      { retryable: false, cause: err }
    );
  }
}

function collapseText(value: string | null | undefined): string | null {
  const text = nonEmptyString(value);
  if (!text) return null;
  return text.replace(/\s+/g, " ").trim();
}

function extractHtmlRecipeItems(
  html: string,
  pageUrl: string,
  recipe: ScrapeRecipe
): ScrapeRecipeRawItem[] {
  const selectors = recipe.selectors;
  if (!selectors?.container) {
    throw invalidConfig(
      "html_selector recipes require selectors.container."
    );
  }

  const $ = cheerio.load(html);
  const titleSelector = selectors.title ?? "a";
  const linkSelector = selectors.link ?? "a[href]";

  let containers;
  try {
    containers = $(selectors.container);
  } catch (err) {
    throw new ConnectorError(
      "INVALID_CONFIG",
      `Invalid html_selector container selector "${selectors.container}".`,
      { retryable: false, cause: err }
    );
  }

  if (containers.length === 0) return [];

  const results: ScrapeRecipeRawItem[] = [];

  containers.each((_index, element) => {
    const scope = $(element);

    const titleEl = safeSelect(scope, titleSelector, "title");
    const linkEl = safeSelect(scope, linkSelector, "link");

    const title = collapseText(titleEl.text());
    if (!title) return;

    const href = nonEmptyString(linkEl.attr("href"));
    const url =
      href && !href.startsWith("#")
        ? resolveHttpJobUrl(href, pageUrl)
        : null;

    const location = selectors.location
      ? collapseText(safeSelect(scope, selectors.location, "location").text())
      : null;

    const descriptionEl = selectors.description
      ? safeSelect(scope, selectors.description, "description")
      : null;
    const description = descriptionEl
      ? nonEmptyString(descriptionEl.html() ?? descriptionEl.text())
      : null;

    const idEl = selectors.id ? safeSelect(scope, selectors.id, "id") : null;
    const id = idEl
      ? collapseText(idEl.text()) ??
        nonEmptyString(idEl.attr("data-job-id")) ??
        nonEmptyString(idEl.attr("data-id")) ??
        nonEmptyString(idEl.attr("id"))
      : null;

    const dateEl = selectors.date
      ? safeSelect(scope, selectors.date, "date")
      : null;
    const date = dateEl
      ? nonEmptyString(dateEl.attr("datetime")) ?? collapseText(dateEl.text())
      : null;

    results.push({
      kind: "recipe_html",
      method: "html_selector",
      recipeUrl: recipe.url,
      pageUrl,
      fields: {
        title,
        url,
        location,
        description,
        id,
        date,
      },
    });
  });

  return results;
}

async function fetchRenderedHtmlPage(
  pageUrl: URL,
  recipe: ScrapeRecipe,
  config: SourceConfig
): Promise<string> {
  const methodLabel = recipe.render ? "rendered_dom" : "scrape recipe";

  try {
    // The browser resolves the hostname itself, so validate it here with real
    // DNS (the configured lookup in tests) before Chromium is allowed to load
    // anything. The Playwright route guard re-checks every request/redirect.
    try {
      await validatePublicHttpUrl(
        pageUrl.toString(),
        config.lookup ? { lookup: config.lookup } : undefined
      );
    } catch (err) {
      throw mapSsrfErrorToConnectorError(err);
    }

    const html = await renderHtmlWithPlaywright(pageUrl.toString(), {
      timeoutMs: RECIPE_RENDER_TIMEOUT_MS,
      label: `${methodLabel} scraping`,
    });

    if (!html.trim()) {
      throw new ConnectorError(
        "MALFORMED_RESPONSE",
        `Headless Chromium returned empty HTML for ${pageUrl.toString()}.`,
        { retryable: false }
      );
    }

    return html;
  } catch (err) {
    if (err instanceof ConnectorError) throw err;

    if (err instanceof RenderedHtmlBrowserMissingError) {
      throw new ConnectorError("UNSUPPORTED_STRUCTURE", err.message, {
        retryable: false,
        cause: err,
      });
    }

    if (err instanceof RenderedHtmlNavigationError) {
      throw new ConnectorError("INVALID_CONFIG", err.message, {
        retryable: false,
        cause: err,
      });
    }

    throw new ConnectorError(
      "NETWORK_TIMEOUT",
      `Failed to render ${pageUrl.toString()} with headless Chromium.`,
      { retryable: true, cause: err }
    );
  }
}

async function collectHtmlRecipeItems(
  recipe: ScrapeRecipe,
  config: SourceConfig,
  singlePage: boolean
): Promise<CollectedRecipeItems> {
  if (recipe.pagination.type === "cursor") {
    throw invalidConfig(
      "html_selector recipes cannot use cursor pagination; cursor recipes must target a JSON endpoint."
    );
  }

  const items: unknown[] = [];
  const seen = new Set<string>();
  const maxPages = singlePage ? 1 : effectiveMaxPages(recipe);
  let etag: string | undefined;
  let lastModified: string | undefined;
  let notModified = false;
  let complete = true;
  let pageIndex = 0;

  for (; pageIndex < maxPages; pageIndex++) {
    const pageUrl = buildPageUrl(recipe, pageIndex, null);
    const validated = await validateStaticOrConfiguredUrl(
      pageUrl.toString(),
      config
    );

    let html: string;

    if (recipe.render) {
      // rendered_dom pages must execute JavaScript before selectors run, so
      // they bypass the plain HTTP fetch (and with it conditional headers).
      html = await fetchRenderedHtmlPage(validated, recipe, config);
    } else {
      const response = await fetchRecipePage(
        validated,
        config,
        HTML_ACCEPT,
        pageIndex === 0
      );

      etag = response.headers.get("etag") ?? etag;
      lastModified = response.headers.get("last-modified") ?? lastModified;

      if (response.status === 304) {
        if (pageIndex === 0) {
          notModified = true;
        } else {
          complete = false;
        }
        break;
      }

      throwIfHttpErrorStatus(response.status, "Scrape recipe");
      html = response.text();
    }

    const pageItems = extractHtmlRecipeItems(
      html,
      validated.toString(),
      recipe
    );

    if (pageItems.length === 0) {
      // An empty first page can be a legitimately empty board, but an empty
      // later page means pagination stopped early and coverage is unproven.
      if (pageIndex > 0) complete = false;
      break;
    }

    const added = appendUniqueItems(items, pageItems, seen, recipe);
    if (items.length >= RECIPE_MAX_ITEMS) {
      complete = false;
      break;
    }
    if (added === 0) {
      complete = false;
      break;
    }

    if (recipe.pagination.type === "none") break;

    if (
      recipe.pagination.type === "offset" &&
      pageItems.length < (recipe.pagination.step ?? 20)
    ) {
      break;
    }
  }

  if (!singlePage && recipe.pagination.type !== "none" && pageIndex >= maxPages) {
    complete = false;
  }

  return { items, notModified, etag, lastModified, complete };
}

async function collectRecipeItems(
  recipe: ScrapeRecipe,
  config: SourceConfig,
  singlePage: boolean
): Promise<CollectedRecipeItems> {
  return recipe.method === "html_selector"
    ? collectHtmlRecipeItems(recipe, config, singlePage)
    : collectJsonRecipeItems(recipe, config, singlePage);
}

function assertRecipeUrlAllowed(recipe: ScrapeRecipe): void {
  if (isRestrictedAutomatedSourceUrl(recipe.url)) {
    throw new ConnectorError(
      "RESTRICTED_SOURCE",
      "Automated fetching of LinkedIn and Naukri is not permitted. Use manual import instead.",
      { retryable: false }
    );
  }
}

export const scrapeRecipeConnector: JobSourceConnector = {
  async validate(config: SourceConfig): Promise<ValidationResult> {
    try {
      const recipe = parseScrapeRecipe(config);
      assertRecipeUrlAllowed(recipe);
      await validateStaticOrConfiguredUrl(recipe.url, config);

      // Verify exactly one page: a broken selector or path must fail fast at
      // import time instead of paginating a nonexistent result set.
      const singlePageRecipe: ScrapeRecipe = {
        ...recipe,
        pagination: { type: "none" },
      };
      const collected = await collectRecipeItems(singlePageRecipe, config, true);
      const titledCount = collected.items.filter((item) =>
        Boolean(rawItemTitle(item, recipe))
      ).length;

      if (titledCount === 0) {
        return {
          valid: false,
          errorCode: "UNSUPPORTED_STRUCTURE",
          errorMessage: `Scrape recipe (${recipe.method}) extracted 0 items with non-empty titles from ${recipe.url}. Re-run the deep probe and update scrape_config_json.`,
        };
      }

      return {
        valid: true,
        normalizedIdentifier:
          nonEmptyString(recipe.slug) ??
          nonEmptyString(config.sourceIdentifier) ??
          undefined,
        normalizedBaseUrl: canonicalizeJobUrl(recipe.url) ?? recipe.url,
        warnings: [
          `Scrape recipe (${recipe.method}) extracted ${titledCount} item(s) from ${recipe.url}.`,
        ],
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

  async fetch(config: SourceConfig): Promise<FetchBatch> {
    const recipe = parseScrapeRecipe(config);
    assertRecipeUrlAllowed(recipe);
    await validateStaticOrConfiguredUrl(recipe.url, config);

    const fetchedAt = new Date().toISOString();
    const collected = await collectRecipeItems(recipe, config, false);

    return {
      jobs: collected.items,
      isCompleteSnapshot: collected.complete,
      fetchedAt,
      notModified: collected.notModified || undefined,
      sourceEtag: collected.etag,
      sourceLastModified: collected.lastModified,
    };
  },

  normalize(raw: unknown, config: SourceConfig): NormalizedJob[] {
    const recipe = parseScrapeRecipe(config);

    const entries = Array.isArray(raw)
      ? raw
      : isRecord(raw) && Array.isArray(raw.jobs)
        ? raw.jobs
        : [raw];

    const jobs: NormalizedJob[] = [];

    for (const entry of entries) {
      if (isRecipeRawItem(entry)) {
        const job =
          entry.kind === "recipe_html"
            ? normalizeHtmlRecipeItem(entry, recipe, config)
            : isRecord(entry.item)
              ? normalizeJsonRecipeItem(
                  entry.item,
                  recipe,
                  config,
                  entry.pageUrl
                )
              : null;
        if (job) jobs.push(job);
        continue;
      }

      if (isRecord(entry)) {
        const job = normalizeJsonRecipeItem(entry, recipe, config, recipe.url);
        if (job) jobs.push(job);
      }
    }

    return jobs;
  },
};
