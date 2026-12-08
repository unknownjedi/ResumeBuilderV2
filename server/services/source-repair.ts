import * as cheerio from "cheerio";
import { and, eq, ne, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { parseAshbyBoardName } from "../connectors/ashby";
import { parseBambooHrSubdomain } from "../connectors/bamboohr";
import { parseBreezySubdomain } from "../connectors/breezy";
import { parseGreenhouseBoardToken } from "../connectors/greenhouse";
import { parseLeverSiteIdentifier } from "../connectors/lever";
import { PHENOM_ALLOWED_HOSTS, parsePhenomHost } from "../connectors/phenom";
import { parseRssFeed } from "../connectors/rss-feed";
import { extractJsonBlobs } from "../connectors/scrape-recipe";
import { extractStructuredJobsFromDocument } from "../connectors/generic-careers";
import { getConnectorForSourceType } from "../connectors/index";
import { parseSmartRecruitersCompanySlug } from "../connectors/smartrecruiters";
import { isRecord, isRestrictedAutomatedSourceUrl } from "../connectors/utils";
import type { SourceConfig, ValidationResult } from "../connectors/types";
import { parseWorkableSlug } from "../connectors/workable";
import { parseWorkdayReference } from "../connectors/workday";
import {
  getDb,
  type AppDatabase,
  type SqliteDatabase,
} from "../db/client";
import * as schema from "../db/schema/index";
import {
  companies,
  jobSources,
  type SourceType,
} from "../db/schema/jobs";
import {
  safeFetchPublicUrl,
  type DnsLookupFn,
} from "../security/ssrf";
import { normalizePortalHostPath, SourceServiceError } from "./sources";

/**
 * TypeScript "deep probe" repair service.
 *
 * When a branded careers page recipe (or a generic/RSS source) stops returning
 * jobs, this service re-runs the deterministic analysis from
 * `data/deep_scrape/deep_probe.py` against the company's current page and
 * persists a verified replacement configuration on the same `job_sources` row.
 *
 * It never creates a second source, never follows arbitrary job-detail links,
 * never sends cookies, and routes every request through `safeFetchPublicUrl`.
 */

export const SOURCE_REPAIR_COOLDOWN_MS = 6 * 60 * 60 * 1000;

const DEFAULT_TIMEOUT_MS = 12_000;
const SHORT_TIMEOUT_MS = 6_000;
const MAX_PAGE_BYTES = 8 * 1024 * 1024;
const MAX_API_BYTES = 4 * 1024 * 1024;
const MAX_JS_BYTES = 1_500_000;
const MAX_JS_FILES = 6;
const MAX_API_TRIES = 8;
const MAX_FOLLOWED_LINKS = 2;
const MAX_HTML_BYTES = 6 * 1024 * 1024;

const HTML_ACCEPT =
  "text/html, application/xhtml+xml;q=0.9, application/json;q=0.8, */*;q=0.5";
const JSON_ACCEPT = "application/json, text/plain;q=0.9, */*;q=0.5";
const JS_ACCEPT = "application/javascript, text/javascript;q=0.9, */*;q=0.5";
const FEED_ACCEPT =
  "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5";

const USER_AGENT = "PersonalJobCopilot/0.1 (local-first job discovery)";

/** Source types that are never company career pages. */
const NON_REPAIRABLE_SOURCE_TYPES = new Set<SourceType>([
  "manual",
  "gmail",
  "adzuna",
]);

export type SourceRepairMethod =
  | "ats_embed"
  | "embedded_json"
  | "internal_api"
  | "html_selector"
  | "json_ld"
  | "rss_feed";

export interface SourceRepairOptions {
  db?: AppDatabase;
  sqlite?: SqliteDatabase;
  fetchImpl?: typeof fetch;
  lookup?: DnsLookupFn;
  timeoutMs?: number;
  now?: Date;
  /**
   * Explicit user-initiated repair. Set by the "Repair parser" button; worker
   * calls omit it so the six-hour cooldown applies.
   */
  force?: boolean;
}

export interface SourceRepairResult {
  repaired: boolean;
  method: SourceRepairMethod | null;
  sourceType: SourceType;
  sourceId: string;
  itemCount: number;
  config: Record<string, unknown> | null;
  message: string;
}

type Confidence = "high" | "medium" | "low";

interface AtsTarget {
  sourceType: SourceType;
  sourceIdentifier: string;
  baseUrl: string;
  label: string;
}

interface RepairPlan {
  method: SourceRepairMethod;
  sourceType: SourceType;
  sourceIdentifier: string | null;
  baseUrl: string;
  resolvedUrl: string;
  confidence: Confidence;
  itemCount: number;
  scrapeConfig: Record<string, unknown>;
  sampleTitles: string[];
  detectedPlatform: string | null;
  fetchMethod: string | null;
}

interface FetchedPage {
  url: string;
  status: number;
  contentType: string | null;
  text: string;
}

interface Runtime {
  db: AppDatabase;
  row: typeof jobSources.$inferSelect;
  config: Record<string, unknown>;
  companyName: string;
  fetchImpl?: typeof fetch;
  lookup?: DnsLookupFn;
  timeoutMs: number;
  nowIso: string;
  robots: RobotsChecker;
  /**
   * A detected ATS board that failed its live validation. When no other repair
   * plan verifies, this is recorded as `needs_review` instead of reclassifying
   * the source to a dead board.
   */
  pendingAtsReview?: {
    sourceType: SourceType;
    sourceIdentifier: string;
    baseUrl: string;
    resolvedUrl: string;
    errorCode: string | null;
    errorMessage: string | null;
  };
}

interface ApiHit {
  url: string;
  jsonPath: string;
  fieldMap: Record<string, string>;
  count: number;
  sampleTitles: string[];
}

interface WalkedList {
  path: string;
  list: unknown[];
}

// ---------------------------------------------------------------- text helpers

function nonEmpty(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseConfigObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function parseMaybeJsonObject(raw: unknown): Record<string, unknown> | null {
  if (isRecord(raw)) return raw;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

function collapseText(value: string | null | undefined): string | null {
  const text = nonEmpty(value);
  return text ? text.replace(/\s+/g, " ").trim() : null;
}

function isHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- robots.txt

interface RobotsRule {
  type: "allow" | "disallow";
  pattern: string;
}

interface RobotsRules {
  rules: RobotsRule[];
}

const MAX_ROBOTS_PATTERN_LENGTH = 512;
const MAX_ROBOTS_PATH_LENGTH = 4_096;
const MAX_ROBOTS_RULES = 1_000;

/**
 * Linear-time glob matcher for robots.txt rules.
 *
 * Robots patterns only support `*` (any sequence) and a trailing `$` (end
 * anchor). Translating them to regular expressions lets a hostile robots.txt
 * trigger catastrophic backtracking, so matching is done with the classic
 * two-pointer wildcard algorithm and bounded input lengths instead.
 */
export function robotsPatternMatches(pattern: string, path: string): boolean {
  if (pattern.length > MAX_ROBOTS_PATTERN_LENGTH) return false;
  const anchorEnd = pattern.endsWith("$");
  const body = anchorEnd ? pattern.slice(0, -1) : pattern;
  const target =
    path.length > MAX_ROBOTS_PATH_LENGTH
      ? path.slice(0, MAX_ROBOTS_PATH_LENGTH)
      : path;

  // A non-anchored rule matches as a prefix, which is the same as matching the
  // pattern followed by an implicit `*`.
  const effective = anchorEnd ? body : `${body}*`;
  let patternIndex = 0;
  let pathIndex = 0;
  let starIndex = -1;
  let starMatchIndex = 0;

  while (pathIndex < target.length) {
    if (
      patternIndex < effective.length &&
      effective[patternIndex] === "*"
    ) {
      starIndex = patternIndex;
      starMatchIndex = pathIndex;
      patternIndex++;
    } else if (
      patternIndex < effective.length &&
      effective[patternIndex] === target[pathIndex]
    ) {
      patternIndex++;
      pathIndex++;
    } else if (starIndex >= 0) {
      patternIndex = starIndex + 1;
      pathIndex = ++starMatchIndex;
    } else {
      return false;
    }
  }

  while (patternIndex < effective.length && effective[patternIndex] === "*") {
    patternIndex++;
  }
  return patternIndex === effective.length;
}

function parseRobotsTxt(text: string): RobotsRules {
  const rules: RobotsRule[] = [];
  let pendingAgents: string[] = [];
  let groupMatches = false;
  let rulesStarted = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (key === "user-agent") {
      if (rulesStarted) {
        pendingAgents = [];
        groupMatches = false;
        rulesStarted = false;
      }
      pendingAgents.push(value.toLowerCase());
      continue;
    }

    if (key !== "allow" && key !== "disallow") continue;

    if (!rulesStarted) {
      groupMatches = pendingAgents.some(
        (agent) =>
          agent === "*" ||
          agent.includes("personaljobcopilot") ||
          agent.includes("personal-job-copilot")
      );
      rulesStarted = true;
    }

    if (!groupMatches || value === "") continue;
    if (value.length > MAX_ROBOTS_PATTERN_LENGTH) continue;
    if (rules.length >= MAX_ROBOTS_RULES) break;
    rules.push({
      type: key,
      pattern: value,
    });
  }

  return { rules };
}

function isRobotsPathAllowed(rules: RobotsRules, path: string): boolean {
  let best: RobotsRule | null = null;
  for (const rule of rules.rules) {
    if (!robotsPatternMatches(rule.pattern, path)) continue;
    if (
      !best ||
      rule.pattern.length > best.pattern.length ||
      (rule.pattern.length === best.pattern.length && rule.type === "allow")
    ) {
      best = rule;
    }
  }
  return !best || best.type === "allow";
}

class RobotsChecker {
  private readonly cache = new Map<string, RobotsRules | null>();

  constructor(
    private readonly fetchImpl?: typeof fetch,
    private readonly lookup?: DnsLookupFn,
    private readonly timeoutMs: number = 4_000
  ) {}

  async allowed(url: URL): Promise<boolean> {
    const rules = await this.rulesFor(url.origin);
    if (!rules) return true;
    return isRobotsPathAllowed(rules, `${url.pathname}${url.search}`);
  }

  private async rulesFor(origin: string): Promise<RobotsRules | null> {
    if (this.cache.has(origin)) {
      return this.cache.get(origin) ?? null;
    }

    try {
      const response = await safeFetchPublicUrl(`${origin}/robots.txt`, {
        method: "GET",
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "text/plain, */*;q=0.5",
        },
        fetchImpl: this.fetchImpl,
        lookup: this.lookup,
        timeoutMs: this.timeoutMs,
        maxBytes: 512 * 1024,
      });
      const parsed =
        response.status >= 200 && response.status < 300
          ? parseRobotsTxt(response.text())
          : null;
      this.cache.set(origin, parsed);
      return parsed;
    } catch {
      // Robots is best-effort: network/SSRF failures must not block a repair.
      this.cache.set(origin, null);
      return null;
    }
  }
}

// ---------------------------------------------------------------- fetch

async function fetchDocument(
  runtime: Runtime,
  rawUrl: string,
  accept: string,
  timeoutMs: number,
  maxBytes: number
): Promise<FetchedPage | null> {
  if (!isHttpUrl(rawUrl) || isRestrictedAutomatedSourceUrl(rawUrl)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  if (!(await runtime.robots.allowed(parsed))) {
    return null;
  }

  try {
    const response = await safeFetchPublicUrl(parsed.toString(), {
      method: "GET",
      headers: {
        "User-Agent": USER_AGENT,
        Accept: accept,
      },
      fetchImpl: runtime.fetchImpl,
      lookup: runtime.lookup,
      timeoutMs,
      maxBytes,
    });

    if (response.status < 200 || response.status >= 300) {
      return null;
    }

    // `safeFetchPublicUrl` follows redirects itself, so the configured URL
    // passing the restricted/robots checks says nothing about where the
    // response actually came from. Re-check the final URL before using it.
    const finalUrl = response.url;
    if (!isHttpUrl(finalUrl) || isRestrictedAutomatedSourceUrl(finalUrl)) {
      return null;
    }
    let finalParsed: URL;
    try {
      finalParsed = new URL(finalUrl);
    } catch {
      return null;
    }
    if (!(await runtime.robots.allowed(finalParsed))) {
      return null;
    }

    const text = response.text();
    if (!text.trim()) return null;

    return {
      url: finalUrl,
      status: response.status,
      contentType: response.headers.get("content-type"),
      text,
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- JSON walking

const TITLE_KEYS = [
  "title",
  "name",
  "jobTitle",
  "position",
  "job_title",
  "role",
] as const;
const URL_KEYS = [
  "url",
  "absolute_url",
  "applyUrl",
  "hostedUrl",
  "link",
  "apply_url",
  "jobUrl",
  "permalink",
  "path",
] as const;
const LOCATION_KEYS = [
  "location",
  "locations",
  "city",
  "locationName",
  "office",
  "workplace",
  "remote",
] as const;
const DESCRIPTION_KEYS = [
  "description",
  "content",
  "descriptionHtml",
  "description_html",
  "jobDescription",
  "summary",
] as const;
const ID_KEYS = ["id", "uuid", "externalId", "jobId", "slug"] as const;
const DATE_KEYS = [
  "createdAt",
  "publishedAt",
  "postedOn",
  "datePosted",
  "posted_at",
  "updated_at",
  "published_at",
] as const;

const GENERIC_TITLE_RE =
  /^(home|about|careers?|jobs?|contact|blog|login|sign in|apply|learn more|read more|see more|view all|explore|back)$/i;
const ROLE_WORD_RE =
  /(engineer|developer|manager|designer|analyst|scientist|intern|lead|director|architect|consultant|specialist|recruiter|sales|account|marketing|product|operations|support|success|finance|legal|security|devops|sre|data|ml|ai|qa|test|researcher|writer|coordinator|administrator|technician|associate|executive|officer|head|vp|president)/i;
const JOB_URLISH_RE = /(\/jobs?\/|\/job-|position|opening|apply|vacanc)/i;
const PERSON_NAME_RE = /^([A-Z][a-z]+\.? ){1,3}[A-Z][a-z]+$/;

function pushPathKey(path: string, key: string): string {
  if (/^[A-Za-z_$][A-Za-z0-9_$-]*$/.test(key)) {
    return `${path}.${key}`;
  }
  return `${path}["${key.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"]`;
}

/**
 * Port of `deep_probe.py::walk_lists`. Yields every array of objects with its
 * `$`-prefixed path, descending into objects and the first three list entries.
 */
function* walkLists(
  value: unknown,
  path = "$",
  depth = 0
): Generator<WalkedList> {
  if (depth > 8) return;

  if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      yield* walkLists(child, pushPathKey(path, key), depth + 1);
    }
    return;
  }

  if (!Array.isArray(value)) return;

  if (value.length > 0 && value.slice(0, 5).every((entry) => isRecord(entry))) {
    yield { path, list: value };
  }

  for (let index = 0; index < Math.min(3, value.length); index++) {
    yield* walkLists(value[index], `${path}[${index}]`, depth + 1);
  }
}

function pickKey(
  item: Record<string, unknown>,
  keys: readonly string[]
): string | null {
  for (const key of keys) {
    const value = item[key];
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value) && value.length === 0) continue;
    if (isRecord(value) && Object.keys(value).length === 0) continue;
    return key;
  }
  return null;
}

function fieldMapFor(item: Record<string, unknown>): Record<string, string> {
  const map: Record<string, string> = {};
  const title = pickKey(item, TITLE_KEYS);
  if (title) map.title = title;
  const url = pickKey(item, URL_KEYS);
  if (url) map.url = url;
  const location = pickKey(item, LOCATION_KEYS);
  if (location) map.location = location;
  const description = pickKey(item, DESCRIPTION_KEYS);
  if (description) map.description = description;
  const id = pickKey(item, ID_KEYS);
  if (id) map.id = id;
  const date = pickKey(item, DATE_KEYS);
  if (date) map.date = date;
  return map;
}

function hasJobPostingType(value: unknown): boolean {
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    return (
      normalized === "jobposting" ||
      normalized === "https://schema.org/jobposting" ||
      normalized === "http://schema.org/jobposting" ||
      normalized.endsWith("/jobposting")
    );
  }
  if (Array.isArray(value)) return value.some((entry) => hasJobPostingType(entry));
  return false;
}

function containsJobPosting(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some((entry) => containsJobPosting(entry));
  }
  if (!isRecord(value)) return false;
  if (hasJobPostingType(value["@type"])) return true;
  return Object.values(value).some((entry) => containsJobPosting(entry));
}

function isJobList(
  list: unknown[],
  source: string,
  companyName: string
): boolean {
  if (!Array.isArray(list) || list.length === 0 || list.length > 5_000) {
    return false;
  }

  let ok = 0;
  const titles: string[] = [];

  for (const item of list.slice(0, 20)) {
    if (!isRecord(item)) continue;

    const titleKey = pickKey(item, TITLE_KEYS);
    const title = titleKey ? item[titleKey] : null;
    if (
      typeof title !== "string" ||
      title.trim().length < 3 ||
      title.trim().length > 140 ||
      GENERIC_TITLE_RE.test(title.trim())
    ) {
      continue;
    }

    const fieldMap = fieldMapFor(item);
    if (!fieldMap.url && !fieldMap.location && !fieldMap.description) {
      continue;
    }

    const urlValue = fieldMap.url ? String(item[fieldMap.url] ?? "") : "";
    if (!ROLE_WORD_RE.test(title) && !JOB_URLISH_RE.test(urlValue)) {
      continue;
    }
    if (PERSON_NAME_RE.test(title.trim()) && !ROLE_WORD_RE.test(title)) {
      continue;
    }

    ok++;
    titles.push(title.trim());
  }

  if (ok < Math.max(1, Math.min(2, list.length))) return false;

  if (
    titles.length > 0 &&
    new Set(titles).size < Math.max(1, Math.floor(titles.length / 3))
  ) {
    return false;
  }

  if (
    titles.length > 0 &&
    titles.every((title) => title.toLowerCase() === companyName.toLowerCase())
  ) {
    return false;
  }

  if (source.startsWith("ld_json")) {
    return list.some((entry) => containsJobPosting(entry));
  }

  return true;
}

function sampleTitles(list: unknown[], titlePath: string): string[] {
  const titles: string[] = [];
  for (const item of list.slice(0, 5)) {
    if (!isRecord(item)) continue;
    const value = item[titlePath];
    if (typeof value === "string" && value.trim()) {
      titles.push(value.trim().slice(0, 80));
    }
  }
  return titles;
}

// ---------------------------------------------------------------- ATS detection

function parseAtsCandidateUrl(raw: string): AtsTarget | null {
  const cleaned = raw.replace(/&amp;/gi, "&").trim();
  if (!cleaned) return null;

  let url: URL;
  try {
    url = new URL(
      cleaned.includes("://")
        ? cleaned
        : cleaned.startsWith("//")
          ? `https:${cleaned}`
          : `https://${cleaned}`
    );
  } catch {
    return null;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return null;

  const host = url.hostname.replace(/\.+$/, "").toLowerCase();

  if (host === "greenhouse.io" && url.pathname.startsWith("/embed/job_board")) {
    const slug = nonEmpty(url.searchParams.get("for"));
    if (slug) {
      return {
        sourceType: "greenhouse",
        sourceIdentifier: slug,
        baseUrl: `https://job-boards.greenhouse.io/${encodeURIComponent(slug)}`,
        label: "Greenhouse",
      };
    }
  }

  try {
    if (
      host === "boards.greenhouse.io" ||
      host === "job-boards.greenhouse.io" ||
      host === "job-boards.eu.greenhouse.io" ||
      host === "boards-api.greenhouse.io"
    ) {
      const slug = parseGreenhouseBoardToken(url.toString());
      return {
        sourceType: "greenhouse",
        sourceIdentifier: slug,
        baseUrl: `https://job-boards.greenhouse.io/${encodeURIComponent(slug)}`,
        label: "Greenhouse",
      };
    }

    if (
      host === "jobs.lever.co" ||
      host === "jobs.eu.lever.co" ||
      host === "api.lever.co" ||
      host === "api.eu.lever.co"
    ) {
      const slug = parseLeverSiteIdentifier(url.toString());
      return {
        sourceType: "lever",
        sourceIdentifier: slug,
        baseUrl: `https://jobs.lever.co/${encodeURIComponent(slug)}`,
        label: "Lever",
      };
    }

    if (host === "jobs.ashbyhq.com" || host === "api.ashbyhq.com") {
      const slug = parseAshbyBoardName(url.toString());
      return {
        sourceType: "ashby",
        sourceIdentifier: slug,
        baseUrl: `https://jobs.ashbyhq.com/${encodeURIComponent(slug)}`,
        label: "Ashby",
      };
    }

    if (
      host === "jobs.smartrecruiters.com" ||
      host === "api.smartrecruiters.com"
    ) {
      const slug = parseSmartRecruitersCompanySlug(url.toString());
      return {
        sourceType: "smartrecruiters",
        sourceIdentifier: slug,
        baseUrl: `https://jobs.smartrecruiters.com/${encodeURIComponent(slug)}`,
        label: "SmartRecruiters",
      };
    }

    if (host === "apply.workable.com") {
      const slug = parseWorkableSlug(url.toString());
      return {
        sourceType: "workable",
        sourceIdentifier: slug,
        baseUrl: `https://apply.workable.com/${encodeURIComponent(slug)}/`,
        label: "Workable",
      };
    }

    if (/^[a-z0-9-]+\.bamboohr\.com$/.test(host)) {
      const slug = parseBambooHrSubdomain(url.toString());
      return {
        sourceType: "bamboohr",
        sourceIdentifier: slug,
        baseUrl: `https://${slug}.bamboohr.com/careers`,
        label: "BambooHR",
      };
    }

    if (/^[a-z0-9-]+\.breezy\.hr$/.test(host)) {
      const slug = parseBreezySubdomain(url.toString());
      return {
        sourceType: "breezy",
        sourceIdentifier: slug,
        baseUrl: `https://${slug}.breezy.hr/`,
        label: "Breezy HR",
      };
    }

    if (/^[a-z0-9-]+\.wd\d{1,3}\.myworkdayjobs\.com$/.test(host)) {
      const reference = parseWorkdayReference(url.toString());
      if (reference.kind === "board") {
        return {
          sourceType: "workday",
          sourceIdentifier: reference.board.boardUrl,
          baseUrl: reference.board.boardUrl,
          label: "Workday",
        };
      }
    }

    if (PHENOM_ALLOWED_HOSTS.has(host)) {
      const tenant = parsePhenomHost(url.toString());
      return {
        sourceType: "phenom",
        sourceIdentifier: tenant,
        baseUrl: `https://${tenant}`,
        label: "Phenom People",
      };
    }
  } catch {
    return null;
  }

  return null;
}

function extractHtmlUrls(html: string): string[] {
  const decoded = html.replace(/&amp;/gi, "&");
  const urls: string[] = [];
  const seen = new Set<string>();

  const absoluteOrProtocolRelative =
    /(?:https?:)?\/\/[^\s"'<>()\\]+/gi;
  let match: RegExpExecArray | null;
  while ((match = absoluteOrProtocolRelative.exec(decoded)) !== null) {
    let raw = match[0].replace(/[),.;\]}]+$/, "");
    if (raw.startsWith("//")) raw = `https:${raw}`;
    if (!seen.has(raw)) {
      seen.add(raw);
      urls.push(raw);
    }
    if (urls.length >= 2_000) return urls;
  }

  const embedded = /greenhouse\.io\/embed\/job_board\?[^"'\s>]*for=([A-Za-z0-9_-]+)/gi;
  while ((match = embedded.exec(decoded)) !== null) {
    const raw = `https://greenhouse.io/embed/job_board?for=${match[1]}`;
    if (!seen.has(raw)) {
      seen.add(raw);
      urls.push(raw);
    }
  }

  return urls;
}

function detectAts(html: string, finalUrl: string): AtsTarget | null {
  const direct = parseAtsCandidateUrl(finalUrl);
  if (direct) return direct;

  for (const url of extractHtmlUrls(html)) {
    const target = parseAtsCandidateUrl(url);
    if (target) return target;
  }

  return null;
}

/**
 * Confirms a detected ATS board is actually live before the source is
 * reclassified. `validate` performs a real fetch of the board's API/page.
 */
async function validateAtsTarget(
  runtime: Runtime,
  ats: AtsTarget
): Promise<ValidationResult> {
  try {
    const connector = getConnectorForSourceType(ats.sourceType);
    const config: SourceConfig = {
      id: runtime.row.id,
      sourceType: ats.sourceType,
      displayName: runtime.row.displayName,
      companyName: runtime.companyName,
      sourceIdentifier: ats.sourceIdentifier,
      baseUrl: ats.baseUrl,
      config: {},
      fetchImpl: runtime.fetchImpl,
      lookup: runtime.lookup,
      timeoutMs: runtime.timeoutMs,
    };

    const validation = await connector.validate(config);
    if (!validation.valid) return validation;

    // Connector validation for ATS types only checks URL shape/DNS, so perform
    // a real bounded fetch of the board before persisting the reclassification.
    await connector.fetch({
      ...config,
      lastEtag: null,
      lastModified: null,
    });
    return validation;
  } catch (err) {
    return {
      valid: false,
      errorCode:
        err && typeof err === "object" && "code" in err
          ? ((err as { code?: ValidationResult["errorCode"] }).code ??
            "MALFORMED_RESPONSE")
          : "MALFORMED_RESPONSE",
      errorMessage:
        err instanceof Error
          ? err.message
          : "The detected ATS board could not be fetched.",
    };
  }
}

// ---------------------------------------------------------------- embedded JSON

function findEmbeddedJsonPlan(
  runtime: Runtime,
  page: FetchedPage
): RepairPlan | null {
  const blobs = extractJsonBlobs(page.text.slice(0, MAX_HTML_BYTES));

  for (const blob of blobs) {
    // JSON-LD is handled as a structured generic source in the final stage.
    if (blob.name.startsWith("ld_json")) continue;

    for (const walked of walkLists(blob.value)) {
      if (!isJobList(walked.list, blob.name, runtime.companyName)) continue;

      const first = walked.list.find((entry) => isRecord(entry));
      if (!first || !isRecord(first)) continue;

      const fieldMap = fieldMapFor(first);
      if (!fieldMap.title) continue;

      return {
        method: "embedded_json",
        sourceType: "scrape_recipe",
        sourceIdentifier: null,
        baseUrl: page.url,
        resolvedUrl: page.url,
        confidence: "high",
        itemCount: walked.list.length,
        scrapeConfig: {
          method: "embedded_json",
          source: blob.name,
          url: page.url,
          json_path: walked.path,
          field_map: fieldMap,
          pagination: { type: "none" },
        },
        sampleTitles: sampleTitles(walked.list, fieldMap.title),
        detectedPlatform: null,
        fetchMethod: "embedded_json",
      };
    }
  }

  return null;
}

// ---------------------------------------------------------------- internal API

function apiCandidates(
  html: string,
  jsTexts: string[],
  baseUrl: string
): string[] {
  const haystack = [html, ...jsTexts].join("\n");
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return [];
  }

  const origin = `${base.protocol}//${base.host}`;
  const found: string[] = [];
  const seen = new Set<string>();

  const add = (full: string): void => {
    if (seen.has(full)) return;
    let parsed: URL;
    try {
      parsed = new URL(full);
    } catch {
      return;
    }
    if (parsed.host !== base.host) return;
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
    if (
      /\.(?:js|mjs|css|png|jpe?g|gif|svg|ico|webp|woff2?|ttf|map)$/i.test(
        parsed.pathname
      )
    ) {
      return;
    }
    if (/\/(?:login|signin|sign-in|logout|auth|oauth|account|register)\b/i.test(parsed.pathname)) {
      return;
    }
    seen.add(full);
    found.push(full);
  };

  const quoted =
    /["'`](https?:\/\/[^"'`\s<>]{6,180}|\/[A-Za-z0-9._~!$&()*+,;=:@%\-/]{3,180})["'`]/g;
  let match: RegExpExecArray | null;
  while ((match = quoted.exec(haystack)) !== null) {
    const raw = match[1];
    if (!raw || raw.includes("${") || raw.includes("}") || raw.includes("(")) {
      continue;
    }
    if (!/(api|graphql|job|career|position|opening|vacanc)/i.test(raw)) {
      continue;
    }
    add(raw.startsWith("http") ? raw : new URL(raw, origin).toString());
    if (found.length >= MAX_API_TRIES) return found.slice(0, MAX_API_TRIES);
  }

  for (const path of [
    "/api/jobs",
    "/api/careers",
    "/api/openings",
    "/api/positions",
    "/api/v1/jobs",
    "/careers.json",
    "/jobs.json",
    "/api/careers/jobs",
    "/api/company/jobs",
    "/api/job-postings",
  ]) {
    add(`${origin}${path}`);
    if (found.length >= MAX_API_TRIES) break;
  }

  return found.slice(0, MAX_API_TRIES);
}

async function collectJsTexts(
  runtime: Runtime,
  page: FetchedPage
): Promise<string[]> {
  const $ = cheerio.load(page.text.slice(0, MAX_HTML_BYTES));
  const sources = new Set<string>();
  $("script[src]").each((_index, element) => {
    const src = nonEmpty($(element).attr("src"));
    if (src) sources.add(src);
  });

  let base: URL;
  try {
    base = new URL(page.url);
  } catch {
    return [];
  }

  const texts: string[] = [];
  for (const src of sources) {
    if (texts.length >= MAX_JS_FILES) break;
    if (src.startsWith("data:") || src.startsWith("blob:")) continue;

    let url: URL;
    try {
      url = new URL(src, page.url);
    } catch {
      continue;
    }
    if (url.host !== base.host) continue;
    if (url.protocol !== "http:" && url.protocol !== "https:") continue;

    const js = await fetchDocument(
      runtime,
      url.toString(),
      JS_ACCEPT,
      SHORT_TIMEOUT_MS,
      MAX_JS_BYTES
    );
    if (js) texts.push(js.text);
  }

  return texts;
}

async function tryApi(
  runtime: Runtime,
  candidate: string
): Promise<ApiHit | null> {
  const page = await fetchDocument(
    runtime,
    candidate,
    JSON_ACCEPT,
    SHORT_TIMEOUT_MS,
    MAX_API_BYTES
  );
  if (!page) return null;

  const trimmed = page.text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed) as unknown;
  } catch {
    return null;
  }

  for (const walked of walkLists(parsed)) {
    if (!isJobList(walked.list, "api", runtime.companyName)) continue;

    const first = walked.list.find((entry) => isRecord(entry));
    if (!first || !isRecord(first)) continue;

    const fieldMap = fieldMapFor(first);
    if (!fieldMap.title) continue;

    return {
      url: page.url,
      jsonPath: walked.path,
      fieldMap,
      count: walked.list.length,
      sampleTitles: sampleTitles(walked.list, fieldMap.title),
    };
  }

  return null;
}

async function findInternalApiPlan(
  runtime: Runtime,
  page: FetchedPage
): Promise<RepairPlan | null> {
  const jsTexts = await collectJsTexts(runtime, page);
  const candidates = apiCandidates(page.text, jsTexts, page.url);

  for (const candidate of candidates) {
    const hit = await tryApi(runtime, candidate);
    if (!hit) continue;

    return {
      method: "internal_api",
      sourceType: "scrape_recipe",
      sourceIdentifier: null,
      baseUrl: hit.url,
      resolvedUrl: page.url,
      confidence: "high",
      itemCount: hit.count,
      scrapeConfig: {
        method: "internal_api",
        url: hit.url,
        json_path: hit.jsonPath,
        field_map: hit.fieldMap,
        pagination: { type: "none" },
      },
      sampleTitles: hit.sampleTitles,
      detectedPlatform: null,
      fetchMethod: "internal_api",
    };
  }

  return null;
}

// ---------------------------------------------------------------- HTML selectors

const JOB_HREF_RE =
  /(\/(?:jobs?|careers?|positions?|openings?|apply|vacanc(?:y|ies))\/[^"#?\s]+|[?&](?:job|jobId|gh_jid|jid)=)/i;
const NAV_HREF_RE = /^\/(?:careers?|jobs?)(?:\/)?(?:\?.*)?$/i;
const CTA_TEXT_RE =
  /^(?:see|view|explore|read|learn|show|all|more|open)\b.*\b(?:roles?|positions?|jobs?|openings?|stories?|more|description)\b$|^(?:apply now|join us|get started|contact us)$/i;

const SECTION_SLUGS = new Set([
  "engineering",
  "sales",
  "product",
  "design",
  "marketing",
  "operations",
  "finance",
  "people",
  "hr",
  "support",
  "legal",
  "security",
  "all",
  "remote",
  "locations",
  "teams",
  "departments",
  "open-roles",
  "openings",
  "jobs",
  "careers",
  "about",
  "life",
  "culture",
  "students",
  "internships",
  "benefits",
  "apply",
]);

const UTILITY_CLASS_RE =
  /^(?:mt|mb|mr|ml|mx|my|pt|pb|px|py|p|m|gap|text|font|w|h|flex|grid|items|justify|rounded|border|bg|shadow|opacity|transition|duration|ease|inline|block|hidden|relative|absolute|group|hover|md|lg|sm|xl)-/;

interface AnchorInfo {
  href: string;
  text: string;
  container: string;
}

function deriveSelectors(
  html: string,
  baseUrl: string
): {
  selectors: Record<string, string>;
  pagination: Record<string, unknown>;
  count: number;
  sampleTitles: string[];
} | null {
  const $ = cheerio.load(html.slice(0, MAX_HTML_BYTES));
  const anchors: AnchorInfo[] = [];

  $("a[href]").each((_index, element) => {
    const href = nonEmpty($(element).attr("href"));
    if (!href) return;
    if (!JOB_HREF_RE.test(href) || NAV_HREF_RE.test(href)) return;

    const last = (href.split("?")[0] ?? "")
      .replace(/\/+$/, "")
      .split("/")
      .pop()
      ?.toLowerCase();
    if (!last || SECTION_SLUGS.has(last)) return;

    const detailLike =
      /[?&](?:job|jobId|gh_jid|jid)=/i.test(href) ||
      (last.length >= 4 && (/[-_0-9]/.test(last) || /^\d+$/.test(last))) ||
      /\/\d{3,}/.test(href);
    if (!detailLike) return;

    const text = collapseText($(element).text());
    if (!text || text.length < 3 || text.length > 120) return;
    if (CTA_TEXT_RE.test(text)) return;

    const classAttr =
      nonEmpty($(element).attr("class")) ??
      nonEmpty($(element).parent().attr("class")) ??
      "";
    const tokens = classAttr
      .split(/\s+/)
      .filter((token) => token && !UTILITY_CLASS_RE.test(token));
    const container = tokens[0] ? `.${tokens[0]}` : "a";

    anchors.push({
      href: new URL(href, baseUrl).toString(),
      text,
      container,
    });
  });

  if (anchors.length === 0) return null;

  const groups = new Map<string, AnchorInfo[]>();
  for (const anchor of anchors) {
    const existing = groups.get(anchor.container);
    if (existing) {
      existing.push(anchor);
    } else {
      groups.set(anchor.container, [anchor]);
    }
  }

  let bestContainer = "a";
  let best: AnchorInfo[] = [];
  for (const [container, items] of groups) {
    if (items.length > best.length) {
      bestContainer = container;
      best = items;
    }
  }

  if (best.length === 0) return null;

  const selectors: Record<string, string> = {
    container: bestContainer,
    link: "a[href]",
    title: "a",
  };
  if (/class="[^"]*location[^"]*"/i.test(html)) {
    selectors.location = "[class*=location]";
  }

  let pagination: Record<string, unknown> = { type: "none" };
  if (/(?:rel="next"|aria-label="Next|>\s*Next\s*<|page=2)/i.test(html)) {
    pagination = {
      type: "query_param",
      param: "page",
      start: 1,
      step: 1,
      max_pages: 10,
    };
  }

  const validation = validateHtmlSelectors(html, selectors);
  if (validation.count === 0) return null;

  return {
    selectors,
    pagination,
    count: validation.count,
    sampleTitles: validation.titles.slice(0, 5),
  };
}

function validateHtmlSelectors(
  html: string,
  selectors: Record<string, string>
): { count: number; titles: string[] } {
  const $ = cheerio.load(html.slice(0, MAX_HTML_BYTES));
  let containers;
  try {
    containers = $(selectors.container ?? "a");
  } catch {
    return { count: 0, titles: [] };
  }

  const titles: string[] = [];
  containers.each((_index, element) => {
    if (titles.length >= 200) return;
    const scope = $(element);
    const titleElement = scope.is("a") ? scope : scope.find("a").first();
    const title = collapseText(titleElement.text()) ?? collapseText(scope.text());
    if (title && title.length >= 3) titles.push(title);
  });

  return { count: titles.length, titles };
}

function findHtmlSelectorPlan(
  runtime: Runtime,
  page: FetchedPage
): RepairPlan | null {
  const derived = deriveSelectors(page.text, page.url);
  if (!derived) return null;

  return {
    method: "html_selector",
    sourceType: "scrape_recipe",
    sourceIdentifier: null,
    baseUrl: page.url,
    resolvedUrl: page.url,
    confidence: derived.count >= 2 ? "medium" : "low",
    itemCount: derived.count,
    scrapeConfig: {
      method: "html_selector",
      url: page.url,
      selectors: derived.selectors,
      pagination: derived.pagination,
    },
    sampleTitles: derived.sampleTitles,
    detectedPlatform: null,
    fetchMethod: "html_selector",
  };
}

// ---------------------------------------------------------------- structured fallback

function collectFeedUrls(
  runtime: Runtime,
  page: FetchedPage
): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();

  const add = (raw: string | null): void => {
    if (!raw) return;
    try {
      const resolved = new URL(raw, page.url).toString();
      if (seen.has(resolved)) return;
      seen.add(resolved);
      candidates.push(resolved);
    } catch {
      // ignore malformed feed URLs
    }
  };

  add(nonEmpty(runtime.config.rssFeedUrl));
  add(nonEmpty(runtime.config.feedUrl));

  const $ = cheerio.load(page.text.slice(0, MAX_HTML_BYTES));
  $("link[href]").each((_index, element) => {
    const rel = ($(element).attr("rel") ?? "").toLowerCase();
    const type = ($(element).attr("type") ?? "").toLowerCase();
    if (!rel.includes("alternate")) return;
    if (
      !type.includes("rss") &&
      !type.includes("atom") &&
      !type.includes("xml")
    ) {
      return;
    }
    add(nonEmpty($(element).attr("href")));
  });

  return candidates.slice(0, 3);
}

async function findStructuredPlan(
  runtime: Runtime,
  page: FetchedPage
): Promise<RepairPlan | null> {
  // Schema.org JobPosting JSON-LD -> generic_career_page (preferred).
  // Count with the *same* extractor the generic-careers connector uses, so
  // "verified" here means the connector can actually extract these postings.
  let postings: Record<string, unknown>[] = [];
  try {
    postings = extractStructuredJobsFromDocument(
      page.text,
      page.url,
      page.contentType
    )
      .filter((job) => job.kind === "jsonld")
      .map((job) => job.item);
  } catch {
    postings = [];
  }
  const postingCount = postings.length;

  if (postingCount > 0) {
    return {
      method: "json_ld",
      sourceType: "generic_career_page",
      sourceIdentifier: null,
      baseUrl: page.url,
      resolvedUrl: page.url,
      confidence: "high",
      itemCount: postingCount,
      scrapeConfig: { method: "json_ld", url: page.url },
      sampleTitles: postings
        .map((item) => nonEmpty(item.title))
        .filter((title): title is string => Boolean(title))
        .slice(0, 5),
      detectedPlatform: null,
      fetchMethod: "json_ld",
    };
  }

  // RSS / Atom alternate feeds -> rss_feed.
  const feedUrls = collectFeedUrls(runtime, page);
  for (const feedUrl of feedUrls) {
    const feed = await fetchDocument(
      runtime,
      feedUrl,
      FEED_ACCEPT,
      SHORT_TIMEOUT_MS,
      MAX_API_BYTES
    );
    if (!feed) continue;

    try {
      const parsed = parseRssFeed(feed.text);
      if (parsed.items.length === 0) continue;

      return {
        method: "rss_feed",
        sourceType: "rss_feed",
        sourceIdentifier: null,
        baseUrl: feed.url,
        resolvedUrl: page.url,
        confidence: "high",
        itemCount: parsed.items.length,
        scrapeConfig: { method: "rss_feed", url: feed.url, format: parsed.format },
        sampleTitles: parsed.items
          .map((item) => nonEmpty(item.title))
          .filter((title): title is string => Boolean(title))
          .slice(0, 5),
        detectedPlatform: null,
        fetchMethod: parsed.format,
      };
    } catch {
      continue;
    }
  }

  return null;
}

// ---------------------------------------------------------------- follow links

function followLinks(html: string, baseUrl: string): string[] {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return [];
  }

  const $ = cheerio.load(html.slice(0, MAX_HTML_BYTES));
  const links: string[] = [];
  const seen = new Set<string>();

  $("a[href]").each((_index, element) => {
    if (links.length >= MAX_FOLLOWED_LINKS) return;
    const href = nonEmpty($(element).attr("href"));
    if (!href) return;
    const text = (collapseText($(element).text()) ?? "").toLowerCase();
    if (
      !/(all (?:jobs|roles|positions|openings)|open (?:roles|positions|jobs)|view all|see all|browse jobs|job board)/i.test(
        `${text} ${href}`
      )
    ) {
      return;
    }

    let full: URL;
    try {
      full = new URL(href, baseUrl);
    } catch {
      return;
    }
    if (full.host !== base.host) return;
    if (full.protocol !== "http:" && full.protocol !== "https:") return;

    const resolved = full.toString();
    if (seen.has(resolved) || resolved === baseUrl) return;
    seen.add(resolved);
    links.push(resolved);
  });

  return links;
}

// ---------------------------------------------------------------- analysis

async function analyzePage(
  runtime: Runtime,
  page: FetchedPage
): Promise<RepairPlan | null> {
  const ats = detectAts(page.text, page.url);
  if (ats) {
    const validation = await validateAtsTarget(runtime, ats);
    if (validation.valid) {
      return {
        method: "ats_embed",
        sourceType: ats.sourceType,
        sourceIdentifier: ats.sourceIdentifier,
        baseUrl: ats.baseUrl,
        resolvedUrl: page.url,
        confidence: "high",
        itemCount: 0,
        scrapeConfig: {
          method: "ats_embed",
          platform: ats.sourceType,
          slug: ats.sourceIdentifier,
          url: ats.baseUrl,
        },
        sampleTitles: [],
        detectedPlatform: ats.sourceType,
        fetchMethod: "ats_api",
      };
    }

    runtime.pendingAtsReview = {
      sourceType: ats.sourceType,
      sourceIdentifier: ats.sourceIdentifier,
      baseUrl: ats.baseUrl,
      resolvedUrl: page.url,
      errorCode: validation.errorCode ?? null,
      errorMessage: validation.errorMessage ?? null,
    };
  }

  const embedded = findEmbeddedJsonPlan(runtime, page);
  if (embedded) return embedded;

  const internalApi = await findInternalApiPlan(runtime, page);
  if (internalApi) return internalApi;

  const selectors = findHtmlSelectorPlan(runtime, page);
  if (selectors) return selectors;

  return findStructuredPlan(runtime, page);
}

// ---------------------------------------------------------------- persistence

function findConflictingSource(
  db: AppDatabase,
  sourceType: SourceType,
  sourceIdentifier: string,
  rowId: string
): { id: string; displayName: string } | null {
  const row = db
    .select({ id: jobSources.id, displayName: jobSources.displayName })
    .from(jobSources)
    .where(
      and(
        eq(jobSources.sourceType, sourceType),
        sql`lower(${jobSources.sourceIdentifier}) = lower(${sourceIdentifier})`,
        ne(jobSources.id, rowId)
      )
    )
    .get();
  return row ?? null;
}

function unchanged(runtime: Runtime, message: string): SourceRepairResult {
  return {
    repaired: false,
    method: null,
    sourceType: runtime.row.sourceType,
    sourceId: runtime.row.id,
    itemCount: 0,
    config: null,
    message,
  };
}

function isUniqueConstraintError(err: unknown): boolean {
  return (
    err instanceof Error &&
    /UNIQUE constraint failed|SQLITE_CONSTRAINT/i.test(err.message)
  );
}

/**
 * Records a detected-but-dead ATS board as `needs_review` without changing the
 * source type/URL. This keeps the user informed instead of silently persisting
 * a reclassification that the connector cannot fetch.
 */
function persistAtsNeedsReview(runtime: Runtime): void {
  const review = runtime.pendingAtsReview;
  if (!review) return;
  const nextConfig: Record<string, unknown> = {
    ...runtime.config,
    resolutionStatus: "needs_review",
    atsDetectionPendingReview: {
      ...review,
      detectedAt: runtime.nowIso,
    },
    lastRepairAttemptAt: runtime.nowIso,
  };
  runtime.db
    .update(jobSources)
    .set({ configJson: JSON.stringify(nextConfig), updatedAt: runtime.nowIso })
    .where(eq(jobSources.id, runtime.row.id))
    .run();
}

function persistPlan(runtime: Runtime, plan: RepairPlan): SourceRepairResult {
  const { db, row, config } = runtime;

  const fallbackIdentifier = row.sourceIdentifier ?? null;
  let sourceIdentifier = plan.sourceIdentifier;

  if (plan.sourceType === "scrape_recipe" || plan.sourceType === "rss_feed") {
    sourceIdentifier = fallbackIdentifier;
  } else if (plan.sourceType === "generic_career_page") {
    sourceIdentifier =
      plan.sourceIdentifier ??
      normalizePortalHostPath(plan.baseUrl) ??
      fallbackIdentifier;
  }

  if (sourceIdentifier) {
    const conflict = findConflictingSource(
      db,
      plan.sourceType,
      sourceIdentifier,
      row.id
    );
    if (conflict) {
      const identifierOptional =
        plan.sourceType === "generic_career_page" ||
        plan.sourceType === "scrape_recipe" ||
        plan.sourceType === "rss_feed";
      if (!identifierOptional) {
        return unchanged(
          runtime,
          `Detected ${plan.sourceType}/${sourceIdentifier}, but source "${conflict.displayName}" (${conflict.id}) already represents that board. No duplicate source was created.`
        );
      }

      // Reclassifying can collide with an existing row of the target type
      // (e.g. greenhouse/acme -> rss_feed/acme). These types do not require an
      // identifier, so drop it rather than throwing a UNIQUE constraint error.
      const fallback = row.sourceIdentifier ?? null;
      if (fallback && fallback.toLowerCase() !== sourceIdentifier.toLowerCase()) {
        const fallbackConflict = findConflictingSource(
          db,
          plan.sourceType,
          fallback,
          row.id
        );
        sourceIdentifier = fallbackConflict ? null : fallback;
      } else {
        sourceIdentifier = null;
      }
    }
  }

  const previousRepairCount =
    typeof config.repairCount === "number" && Number.isFinite(config.repairCount)
      ? Math.max(0, Math.floor(config.repairCount))
      : 0;

  const nextConfig: Record<string, unknown> = {
    ...config,
    scrapeConfig: plan.scrapeConfig,
    scrapeMethod: plan.method,
    scrapeUrl: plan.baseUrl,
    scrapeConfidence: plan.confidence,
    scrapeItemCount: plan.itemCount,
    resolvedCareersUrl: plan.resolvedUrl,
    resolutionStatus: "resolved",
    appSupported: true,
    lastRepairAt: runtime.nowIso,
    repairCount: previousRepairCount + 1,
    repairSource: "deep_probe_ts",
    fetchMethod: plan.fetchMethod,
    detectedPlatform:
      plan.detectedPlatform ?? config.detectedPlatform ?? null,
  };

  if (plan.sampleTitles.length > 0) {
    nextConfig.scrapeSampleTitles = plan.sampleTitles.join(" | ");
  }

  try {
    db.update(jobSources)
      .set({
        sourceType: plan.sourceType,
        sourceIdentifier,
        baseUrl: plan.baseUrl,
        configJson: JSON.stringify(nextConfig),
        enabled: true,
        healthState: "untested",
        consecutiveFailures: 0,
        lastErrorCode: null,
        lastErrorDetail: null,
        // The repaired URL/config is a different resource: cached conditional
        // validators must not suppress its first fetch with a 304.
        lastEtag: null,
        lastModified: null,
        updatedAt: runtime.nowIso,
      })
      .where(eq(jobSources.id, row.id))
      .run();
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return unchanged(
        runtime,
        `Detected ${plan.sourceType}, but another source already uses that identifier. No duplicate source was created.`
      );
    }
    throw err;
  }

  return {
    repaired: true,
    method: plan.method,
    sourceType: plan.sourceType,
    sourceId: row.id,
    itemCount: plan.itemCount,
    config: nextConfig,
    message: `Repaired source via ${plan.method} (${plan.itemCount} item${
      plan.itemCount === 1 ? "" : "s"
    }).`,
  };
}

// ---------------------------------------------------------------- candidates

function buildPageCandidates(
  config: Record<string, unknown>,
  row: typeof jobSources.$inferSelect
): string[] {
  const scrapeConfig = parseMaybeJsonObject(
    config.scrapeConfig ?? config.scrapeConfigJson
  );

  const rawCandidates = [
    scrapeConfig ? nonEmpty(scrapeConfig.url) : null,
    nonEmpty(config.scrapeUrl),
    nonEmpty(config.careersPageFinalUrl),
    nonEmpty(config.resolvedCareersUrl),
    nonEmpty(config.careersUrl),
    nonEmpty(row.baseUrl),
  ];

  const candidates: string[] = [];
  const seen = new Set<string>();

  for (const raw of rawCandidates) {
    if (!raw) continue;
    if (!isHttpUrl(raw) || isRestrictedAutomatedSourceUrl(raw)) continue;
    let normalized: string;
    try {
      normalized = new URL(raw).toString();
    } catch {
      continue;
    }
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    candidates.push(normalized);
  }

  return candidates;
}

function isWithinRepairCooldown(
  lastRepairAt: unknown,
  now: Date
): boolean {
  const raw = nonEmpty(lastRepairAt);
  if (!raw) return false;
  const lastMs = Date.parse(raw);
  if (!Number.isFinite(lastMs)) return false;
  const elapsedMs = now.getTime() - lastMs;
  return elapsedMs >= 0 && elapsedMs < SOURCE_REPAIR_COOLDOWN_MS;
}

function resolveCompanyName(
  db: AppDatabase,
  row: typeof jobSources.$inferSelect,
  config: Record<string, unknown>
): string {
  if (row.companyId) {
    const company = db
      .select({ canonicalName: companies.canonicalName })
      .from(companies)
      .where(eq(companies.id, row.companyId))
      .get();
    if (company?.canonicalName) return company.canonicalName;
  }
  return (
    nonEmpty(config.companyName) ??
    nonEmpty(config.company) ??
    row.displayName
  );
}

// ---------------------------------------------------------------- entry point

/**
 * Repairs one existing job source in place.
 *
 * Fetch order: `config.scrapeConfig.url`, `config.scrapeUrl`,
 * `config.careersPageFinalUrl`, `config.resolvedCareersUrl`,
 * `config.careersUrl`, then `job_sources.base_url`.
 *
 * Analysis order: supported ATS embed/link -> embedded JSON job array ->
 * same-host internal jobs API -> repeated job-anchor CSS selectors ->
 * Schema.org JobPosting JSON-LD / RSS.
 *
 * When nothing verifies, the row is left untouched. A successful repair
 * updates the same row (never creates a new source) and resets health/error
 * state so the scheduler retries with the new configuration.
 */
export async function repairSource(
  sourceId: string,
  options: SourceRepairOptions = {}
): Promise<SourceRepairResult> {
  const db =
    options.db ??
    (options.sqlite
      ? drizzle(options.sqlite, { schema })
      : getDb());

  const row = db
    .select()
    .from(jobSources)
    .where(eq(jobSources.id, sourceId))
    .get();

  if (!row) {
    throw new SourceServiceError(
      "SOURCE_NOT_FOUND",
      404,
      `Source not found: ${sourceId}`
    );
  }

  const config = parseConfigObject(row.configJson);
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const runtime: Runtime = {
    db,
    row,
    config,
    companyName: resolveCompanyName(db, row, config),
    fetchImpl: options.fetchImpl,
    lookup: options.lookup,
    timeoutMs:
      typeof options.timeoutMs === "number" && options.timeoutMs > 0
        ? options.timeoutMs
        : DEFAULT_TIMEOUT_MS,
    nowIso,
    robots: new RobotsChecker(
      options.fetchImpl,
      options.lookup,
      Math.min(4_000, options.timeoutMs ?? 4_000)
    ),
  };

  if (config.archived === true) {
    return unchanged(runtime, "Archived sources cannot be repaired.");
  }

  if (NON_REPAIRABLE_SOURCE_TYPES.has(row.sourceType)) {
    return unchanged(
      runtime,
      `Source type "${row.sourceType}" is not a company careers source and has nothing to repair.`
    );
  }

  if (!options.force && isWithinRepairCooldown(config.lastRepairAt, now)) {
    return unchanged(
      runtime,
      `Repair skipped: this source was repaired within the last 6 hours. Pass force:true to override the cooldown.`
    );
  }

  const candidates = buildPageCandidates(config, row);
  if (candidates.length === 0) {
    return unchanged(
      runtime,
      "No http(s) careers page URL is available to probe; add config.careersUrl or baseUrl first."
    );
  }

  const seenFinalUrls = new Set<string>();

  for (const candidate of candidates) {
    const page = await fetchDocument(
      runtime,
      candidate,
      HTML_ACCEPT,
      runtime.timeoutMs,
      MAX_PAGE_BYTES
    );
    if (!page || seenFinalUrls.has(page.url)) continue;
    seenFinalUrls.add(page.url);

    let plan = await analyzePage(runtime, page);

    if (!plan) {
      for (const link of followLinks(page.text, page.url)) {
        const followed = await fetchDocument(
          runtime,
          link,
          HTML_ACCEPT,
          runtime.timeoutMs,
          MAX_PAGE_BYTES
        );
        if (!followed || seenFinalUrls.has(followed.url)) continue;
        seenFinalUrls.add(followed.url);

        plan = await analyzePage(runtime, followed);
        if (plan) break;
      }
    }

    if (plan) {
      return persistPlan(runtime, plan);
    }
  }

  if (runtime.pendingAtsReview) {
    const review = runtime.pendingAtsReview;
    persistAtsNeedsReview(runtime);
    return unchanged(
      runtime,
      `Detected ${review.sourceType}/${review.sourceIdentifier}, but the board did not respond to a live check (${
        review.errorMessage ?? review.errorCode ?? "unknown error"
      }). Marked for review; the source was not reclassified.`
    );
  }

  return unchanged(
    runtime,
    "No supported ATS, embedded JSON job array, same-host jobs API, repeated job-anchor selector, Schema.org JobPosting JSON-LD, or RSS/Atom feed could be verified."
  );
}
