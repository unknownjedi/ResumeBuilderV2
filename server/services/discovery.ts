import crypto from "node:crypto";
import { desc, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { z } from "zod";
import {
  DEFAULT_CONNECTOR_USER_AGENT,
  inferCountryCode,
  isRecord,
  nonEmptyString,
  normalizeDescription,
  normalizeWorkplaceType,
  parseEpochMsToIso,
  parseFeedDateToIso,
  safeCanonicalUrl,
  stableHashId,
} from "../connectors/utils";
import {
  getDb,
  getSqlite,
  type AppDatabase,
  type SqliteDatabase,
} from "../db/client";
import * as schema from "../db/schema/index";
import {
  careerPersonas,
  careerPersonaItems,
  skills,
} from "../db/schema/career";
import {
  discoveryScans,
  jobSources,
  jobs,
  searchProfiles,
  searchProfileSkills,
  WORKPLACE_TYPES,
  type DiscoveryScanStatus,
  type SalaryPeriod,
  type WorkplaceType,
} from "../db/schema/jobs";
import { enqueueTask, type BackgroundTask } from "../queue/task-queue";
import { redactPaths, redactString } from "../security/redaction";
import { safeFetchPublicUrl, type DnsLookupFn } from "../security/ssrf";
import {
  fetchAdzunaSearch,
  type AdzunaJobCandidate,
} from "../connectors/adzuna";
import { buildExclusionMatcher } from "./exclusions";
import { detectLanguage } from "./language";
import { getAdzunaCredentials } from "./integration-credentials";
import {
  ingestSourceBatch,
  normalizeCompanyName,
  type NormalizedJobInput,
  type SourceRecordForIngestion,
} from "./jobs";
import { recomputeMatchesForJob } from "./matching";
import {
  classifyJobSeniority,
  DEFAULT_ALLOWED_SENIORITIES,
  evaluateSeniorityMatch,
  mapTreatUnspecifiedSeniorityPolicy,
  type CanonicalSeniority,
  type UnspecifiedSeniorityPolicy,
} from "./seniority";
import { getSettings } from "./settings";
import {
  isNonOriginalCareerPortalUrl,
  resolveCompanyCareerPortal,
  upsertDiscoveredCompanySource,
  type SerializedSource,
} from "./sources";

export class DiscoveryServiceError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = "DiscoveryServiceError";
    this.code = code;
    this.status = status;
  }
}

export const StartDiscoveryScanSchema = z
  .object({
    searchProfileId: z.string().trim().min(1).max(128).optional(),
    personaId: z.string().trim().min(1).max(128).optional(),
    regionFilter: z.string().trim().min(1).max(120).optional(),
    workplaceTypes: z.array(z.enum(WORKPLACE_TYPES)).min(1).optional(),
    queries: z.array(z.string().trim().min(1).max(120)).max(10).optional(),
  })
  .strict();

export type StartDiscoveryScanInput = z.input<typeof StartDiscoveryScanSchema>;

export interface AggregatorFeedResult {
  provider: "remotive" | "arbeitnow" | "remoteok" | "adzuna";
  url: string;
  status: "succeeded" | "failed";
  fetchedCount: number;
  matchedCount: number;
  error: string | null;
}

export interface DiscoveryScanRecord {
  id: string;
  taskId: string | null;
  searchProfileId: string | null;
  personaId: string | null;
  status: DiscoveryScanStatus;
  regionFilter: string | null;
  queriesRun: AggregatorFeedResult[];
  jobsDiscoveredCount: number;
  sourcesDiscoveredCount: number;
  sourcesPromotedCount: number;
  summary: Record<string, unknown>;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface RunActiveDiscoveryScanOptions {
  scanId?: string;
  taskId?: string;
  searchProfileId?: string;
  personaId?: string;
  regionFilter?: string;
  workplaceTypes?: WorkplaceType[];
  queries?: string[];
  seedJobIds?: string[];
  maxNewSources?: number;
  fetchFn?: typeof fetch;
  lookup?: DnsLookupFn;
  timeoutMs?: number;
  onProgress?: (progress: { stage: string; percent: number; message?: string }) => void;
  isCancelled?: () => boolean;
  db?: AppDatabase;
  sqlite?: SqliteDatabase;
}

export interface ActiveDiscoveryScanResult {
  scan: DiscoveryScanRecord;
  summary: {
    scanId: string;
    feedsQueried: number;
    feedsSucceeded: number;
    totalFetched: number;
    matchedAfterFilters: number;
    jobsDiscoveredCount: number;
    sourcesDiscoveredCount: number;
    sourcesPromotedCount: number;
    promotedSourceIds: string[];
    touchedJobIds: string[];
  };
}

interface AggregatorCandidateJob {
  provider: "remotive" | "arbeitnow" | "remoteok" | "adzuna";
  externalId: string;
  title: string;
  companyName: string;
  companyUrl: string | null;
  descriptionText: string;
  descriptionHtmlSanitized: string | null;
  locationText: string | null;
  countryCode: string | null;
  workplaceType: WorkplaceType;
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

const DEFAULT_AGGREGATOR_TIMEOUT_MS = 10_000;

const INDIA_LOCATION_PATTERNS = [
  /\bindia\b/i,
  /\bbengaluru\b/i,
  /\bbangalore\b/i,
  /\bhyderabad\b/i,
  /\bpune\b/i,
  /\bmumbai\b/i,
  /\bchennai\b/i,
  /\bdelhi\b/i,
  /\bnoida\b/i,
  /\bgurugram\b/i,
  /\bgurgaon\b/i,
  /\bkolkata\b/i,
  /\bahmedabad\b/i,
  /\bkochi\b/i,
  /\bchandigarh\b/i,
  /\bjaipur\b/i,
  /\bindore\b/i,
];

const BROAD_REMOTE_PATTERNS = [
  /\bworldwide\b/i,
  /\banywhere\b/i,
  /\bglobal\b/i,
  /\bapac\b/i,
  /\basia\b/i,
  /\bremote\b/i,
];

const PREFERRED_US_PATTERNS = [
  /\bunited states\b/i,
  /\busa\b/i,
  /\bu\.s\.\b/i,
  /\bsan francisco\b/i,
  /\bcalifornia\b/i,
  /\bnew york\b/i,
  /\bseattle\b/i,
  /\baustin\b/i,
  /\bboston\b/i,
  /\bchicago\b/i,
  /\blos angeles\b/i,
  /\bdenver\b/i,
  /\batlanta\b/i,
  /\bmiami\b/i,
  /\bdallas\b/i,
  /\bhouston\b/i,
  /\bphoenix\b/i,
  /\bsan diego\b/i,
  /\bsan jose\b/i,
  /\bwashington\b/i,
  /\bny\b/i,
  /\bca\b/i,
  /\bwa\b/i,
  /\btx\b/i,
  /\bma\b/i,
  /\bil\b/i,
  /\bco\b/i,
  /\bga\b/i,
  /\bfl\b/i,
];

const PREFERRED_INDIA_PATTERNS = [
  /\bindia\b/i,
  /\bbengaluru\b/i,
  /\bbangalore\b/i,
  /\bhyderabad\b/i,
  /\bpune\b/i,
  /\bmumbai\b/i,
  /\bchennai\b/i,
  /\bdelhi\b/i,
  /\bnoida\b/i,
  /\bgurugram\b/i,
  /\bgurgaon\b/i,
];

const PREFERRED_UK_PATTERNS = [
  /\bunited kingdom\b/i,
  /\buk\b/i,
  /\blondon\b/i,
  /\bengland\b/i,
];

const PREFERRED_GERMANY_PATTERNS = [
  /\bgermany\b/i,
  /\bberlin\b/i,
  /\bmunich\b/i,
  /\bfrankfurt\b/i,
];

const PREFERRED_CANADA_PATTERNS = [
  /\bcanada\b/i,
  /\btoronto\b/i,
  /\bvancouver\b/i,
  /\bmontreal\b/i,
];

const FOREIGN_ONLY_RESTRICTIONS = [
  /\bus\s+only\b/i,
  /\busa\s+only\b/i,
  /\bunited\s+states\b/i,
  /\bnorth\s+america\b/i,
  /\beu\s+only\b/i,
  /\beurope\s+only\b/i,
  /\beuropean\s+union\b/i,
  /\buk\s+only\b/i,
  /\bunited\s+kingdom\b/i,
  /\bcanada\s+only\b/i,
  /\blatam\b/i,
  /\bemea\b/i,
  /\baustralia\s+only\b/i,
  /\bgermany\s+only\b/i,
];

const DEFAULT_ENGINEERING_KEYWORDS = [
  "software",
  "engineer",
  "developer",
  "backend",
  "frontend",
  "fullstack",
  "full-stack",
  "sde",
  "platform",
  "systems",
  "devops",
  "infrastructure",
  "cloud",
];

const ENGINEERING_ROLE_SIGNAL_RE =
  /\b(engineer|engineering|developer|programmer|architect|sde|swe|devops|sre|site reliability|member of technical staff|technical staff)\b/i;

const NON_ENGINEERING_TITLE_RE =
  /\b(sales|sale|account executive|account manager|business development|business manager|new business|marketing|marketer|growth|customer success|customer support|customer service|technical support|service desk|help desk|desktop support|tier\s+(?:i|ii|iii|1|2|3)|recruiter|talent acquisition|talent partner|finance|accounting|legal|compliance|human resources|people operations|office manager|office assistant|executive assistant|product manager|program manager|project manager|program management|project management|scrum master|designer|ux|ui designer|content|copywriter|editor|social media|community manager|physician|medical|clinical|nurse|assistant|consultant|sap|business central|erp|data entry|call center|unsolicited|initiativbewerbung|civil|structural|forensic|mechanical|electrical|chemical|industrial|transmission|substation|geotechnical|environmental|construction|manufacturing|process engineer)\b/i;

const NON_TARGET_ENGINEERING_TITLE_RE =
  /\b(test engineer|qa engineer|quality assurance|automation qa|solutions engineer|sales engineer|developer relations|developer advocate|support engineer|technical writer|engineering manager|engineering director|vp engineering|head of engineering)\b/i;

const GENERIC_ROLE_TOKENS = new Set([
  "senior",
  "sr",
  "staff",
  "principal",
  "lead",
  "junior",
  "jr",
  "mid",
  "entry",
  "level",
  "engineer",
  "engineering",
  "developer",
  "software",
  "sde",
  "swe",
  "ii",
  "iii",
  "iv",
  "i",
  "the",
  "and",
  "for",
  "with",
  "role",
  "roles",
  "position",
  "remote",
]);

const AI_ROLE_TOKEN_ALIASES = [
  "ai",
  "ml",
  "machine",
  "learning",
  "llm",
  "genai",
  "deep",
];

export function deriveRoleCoreTokens(titles: readonly string[]): string[] {
  const tokens = new Set<string>();
  for (const rawTitle of titles) {
    const title = rawTitle.toLowerCase();
    if (
      /\bai\b|\bml\b|machine learning|\bllm\b|genai|deep learning/.test(title)
    ) {
      for (const alias of AI_ROLE_TOKEN_ALIASES) tokens.add(alias);
    }
    const matches =
      title.match(/[a-z0-9]+(?:[+#./-][a-z0-9]+)*/g) ?? [];
    for (const token of matches) {
      if (token.length < 2) continue;
      if (GENERIC_ROLE_TOKENS.has(token)) continue;
      tokens.add(token);
      if (token === "full-stack" || token === "fullstack") {
        tokens.add("full-stack");
        tokens.add("fullstack");
        tokens.add("full stack");
      }
    }
  }
  return Array.from(tokens);
}

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function resolveDbPair(
  dbArg?: AppDatabase,
  sqliteArg?: SqliteDatabase
): { db: AppDatabase; sqlite: SqliteDatabase } {
  if (sqliteArg && dbArg) {
    return { db: dbArg, sqlite: sqliteArg };
  }
  if (sqliteArg) {
    return { db: drizzle(sqliteArg, { schema }), sqlite: sqliteArg };
  }
  if (dbArg) {
    const internal = (dbArg as unknown as { $client?: SqliteDatabase }).$client;
    return { db: dbArg, sqlite: internal ?? getSqlite() };
  }
  return { db: getDb(), sqlite: getSqlite() };
}

function sanitizeScanError(message: string | null | undefined): string | null {
  if (!message) return null;
  const cleaned = redactPaths(redactString(message)).replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.length <= 500 ? cleaned : `${cleaned.slice(0, 497)}...`;
}

function parseJsonArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function parseJsonObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

const DISCOVERY_FEED_LABELS: Record<
  "remotive" | "arbeitnow" | "remoteok" | "adzuna",
  string
> = {
  remotive: "Remotive",
  arbeitnow: "Arbeitnow",
  remoteok: "RemoteOK",
  adzuna: "Adzuna",
};

const LANGUAGE_LABEL_FOR_EXCLUSION: Record<string, string> = {
  de: "German",
  fr: "French",
  es: "Spanish",
  pt: "Portuguese",
  nl: "Dutch",
  it: "Italian",
  ja: "Japanese",
  ko: "Korean",
  zh: "Chinese",
  hi: "Hindi",
  ar: "Arabic",
  ru: "Russian",
  he: "Hebrew",
  th: "Thai",
};

function candidateExclusionHit(
  matcher: ReturnType<typeof buildExclusionMatcher>,
  candidate: AggregatorCandidateJob,
  language: string
) {
  const jobShape = {
    title: candidate.title,
    companyName: candidate.companyName,
    locationText: candidate.locationText,
    descriptionText: candidate.descriptionText,
    language,
  };
  const direct = matcher(jobShape);
  if (direct) return direct;
  const label = LANGUAGE_LABEL_FOR_EXCLUSION[language];
  return label ? matcher({ ...jobShape, language: label }) : null;
}

function toAggregatorCandidate(candidate: AdzunaJobCandidate): AggregatorCandidateJob {
  return {
    provider: "adzuna",
    externalId: candidate.externalId,
    title: candidate.title,
    companyName: candidate.companyName,
    companyUrl: candidate.companyUrl,
    descriptionText: candidate.descriptionText,
    descriptionHtmlSanitized: candidate.descriptionHtmlSanitized,
    locationText: candidate.locationText,
    countryCode: candidate.countryCode,
    workplaceType: candidate.workplaceType,
    employmentType: candidate.employmentType,
    employerPostedAt: candidate.employerPostedAt,
    canonicalUrl: candidate.canonicalUrl,
    applyUrl: candidate.applyUrl,
    salaryMin: candidate.salaryMin,
    salaryMax: candidate.salaryMax,
    salaryCurrency: candidate.salaryCurrency,
    salaryPeriod: candidate.salaryPeriod,
    salarySourceType: candidate.salarySourceType,
    tags: candidate.tags,
    rawJson: candidate.rawJson,
  };
}

function sanitizeAdzunaError(err: unknown): string {
  const message =
    err instanceof Error ? err.message : "Adzuna discovery request failed.";
  return message
    .replace(/(app_key|app_id)=[^&\s]+/gi, "$1=***")
    .slice(0, 300);
}

/**
 * Returns a stable, non-scannable provenance source for jobs ingested directly
 * from an aggregator feed. These jobs are not "manual imports"; the feed source
 * keeps provenance honest while staying disabled for scheduler scans.
 */
function ensureDiscoveryFeedSource(
  db: AppDatabase,
  provider: "remotive" | "arbeitnow" | "remoteok" | "adzuna",
  nowIso: string
): SourceRecordForIngestion {
  const id = `discovery-feed-${provider}`;
  const existing = db
    .select()
    .from(jobSources)
    .where(eq(jobSources.id, id))
    .get();
  if (existing) {
    return {
      id: existing.id,
      sourceType: existing.sourceType,
      displayName: existing.displayName,
      companyId: existing.companyId,
      refreshIntervalMinutes: existing.refreshIntervalMinutes,
      lastSuccessfulFullScanAt: existing.lastSuccessfulFullScanAt,
    };
  }

  const displayName = `Discovery Feed (${DISCOVERY_FEED_LABELS[provider]})`;
  db.insert(jobSources)
    .values({
      id,
      sourceType: "manual",
      displayName,
      companyId: null,
      sourceIdentifier: id,
      baseUrl: null,
      configJson: JSON.stringify({
        archived: false,
        feedOnly: true,
        feedProvider: provider,
      }),
      enabled: false,
      refreshIntervalMinutes: 43_200,
      healthState: "paused",
      consecutiveFailures: 0,
      origin: "manual",
      approvalStatus: "approved",
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .run();

  return {
    id,
    sourceType: "manual",
    displayName,
    companyId: null,
    refreshIntervalMinutes: 43_200,
    lastSuccessfulFullScanAt: null,
  };
}

function serializeDiscoveryScanRow(
  row: typeof discoveryScans.$inferSelect
): DiscoveryScanRecord {
  return {
    id: row.id,
    taskId: row.taskId,
    searchProfileId: row.searchProfileId,
    personaId: row.personaId,
    status: row.status,
    regionFilter: row.regionFilter,
    queriesRun: parseJsonArray<AggregatorFeedResult>(row.queriesRunJson),
    jobsDiscoveredCount: row.jobsDiscoveredCount,
    sourcesDiscoveredCount: row.sourcesDiscoveredCount,
    sourcesPromotedCount: row.sourcesPromotedCount,
    summary: parseJsonObject(row.summaryJson),
    errorMessage: sanitizeScanError(row.errorMessage),
    startedAt: row.startedAt,
    completedAt: row.completedAt,
    createdAt: row.createdAt,
  };
}

/**
 * Fetches a single discovery scan record by ID.
 */
export function getDiscoveryScan(
  scanId: string,
  db: AppDatabase = getDb()
): DiscoveryScanRecord | null {
  const row = db
    .select()
    .from(discoveryScans)
    .where(eq(discoveryScans.id, scanId))
    .get();
  return row ? serializeDiscoveryScanRow(row) : null;
}

/**
 * Lists recent discovery scans ordered newest first.
 */
export function listDiscoveryScans(
  limit = 10,
  db: AppDatabase = getDb()
): DiscoveryScanRecord[] {
  const boundedLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  const rows = db
    .select()
    .from(discoveryScans)
    .orderBy(desc(discoveryScans.createdAt))
    .limit(boundedLimit)
    .all();
  return rows.map(serializeDiscoveryScanRow);
}

function resolveProfileAndPersonaContext(
  db: AppDatabase,
  options: {
    searchProfileId?: string;
    personaId?: string;
    explicitQueries?: string[];
  }
) {
  const allProfiles = db.select().from(searchProfiles).all();
  const profile = options.searchProfileId
    ? allProfiles.find((p) => p.id === options.searchProfileId) ?? null
    : allProfiles.find((p) => p.enabled) ?? allProfiles[0] ?? null;

  if (options.searchProfileId && !profile) {
    throw new DiscoveryServiceError(
      "SEARCH_PROFILE_NOT_FOUND",
      404,
      `Search profile not found: ${options.searchProfileId}`
    );
  }

  const allPersonas = db.select().from(careerPersonas).all();
  const targetPersonaId = options.personaId ?? profile?.personaId ?? null;
  const persona = targetPersonaId
    ? allPersonas.find((p) => p.id === targetPersonaId) ?? null
    : allPersonas.find((p) => p.isDefault && p.enabled) ??
      allPersonas.find((p) => p.enabled) ??
      null;

  if (options.personaId && !persona) {
    throw new DiscoveryServiceError(
      "PERSONA_NOT_FOUND",
      404,
      `Persona not found: ${options.personaId}`
    );
  }

  const keywordSet = new Set<string>();
  for (const q of options.explicitQueries ?? []) {
    const clean = q.trim().toLowerCase();
    if (clean) keywordSet.add(clean);
  }

  let profileLocations: string[] = [];
  let profileWorkplaceTypes: WorkplaceType[] = [];
  let allowedSeniorities: CanonicalSeniority[] = [...DEFAULT_ALLOWED_SENIORITIES];
  let seniorityHardFilter = true;
  let treatUnspecifiedAs: UnspecifiedSeniorityPolicy = "pass";
  let experienceMinYears: number | null = null;
  let experienceMaxYears: number | null = null;
  let experienceHardFilter = false;
  const targetTitles: string[] = [];
  const excludedLocations: string[] = [];
  const excludedCompanies: string[] = [];
  const excludedIndustries: string[] = [];
  const excludedKeywords: string[] = [];

  if (profile) {
    for (const t of parseJsonArray<string>(profile.targetTitlesJson)) {
      const clean = typeof t === "string" ? t.trim().toLowerCase() : "";
      if (clean) {
        keywordSet.add(clean);
        targetTitles.push(clean);
      }
    }

    const hardFilters = parseJsonObject(profile.hardFiltersJson);
    const readStringArray = (value: unknown): string[] =>
      Array.isArray(value)
        ? value
            .map((v) => (typeof v === "string" ? v.trim().toLowerCase() : ""))
            .filter(Boolean)
        : [];
    excludedLocations.push(...readStringArray(hardFilters.excludedLocations));
    excludedCompanies.push(...readStringArray(hardFilters.excludedCompanies));
    excludedIndustries.push(...readStringArray(hardFilters.excludedIndustries));
    excludedKeywords.push(...readStringArray(hardFilters.excludedKeywords));
    if (Array.isArray(hardFilters.titleAliases)) {
      for (const alias of hardFilters.titleAliases) {
        if (typeof alias === "string" && alias.trim()) {
          const clean = alias.trim().toLowerCase();
          keywordSet.add(clean);
          targetTitles.push(clean);
        }
      }
    }

    const profileSkills = db
      .select()
      .from(searchProfileSkills)
      .where(eq(searchProfileSkills.searchProfileId, profile.id))
      .all();
    for (const sk of profileSkills) {
      if (sk.preference !== "excluded" && sk.displayLabel.trim()) {
        keywordSet.add(sk.displayLabel.trim().toLowerCase());
      }
    }

    profileLocations = parseJsonArray<string>(profile.locationsJson).filter(
      (x): x is string => typeof x === "string" && x.trim().length > 0
    );
    profileWorkplaceTypes = parseJsonArray<string>(
      profile.workplaceTypesJson
    ).filter((x): x is WorkplaceType =>
      (WORKPLACE_TYPES as readonly string[]).includes(x)
    );

    const parsedSeniorities = parseJsonArray<string>(
      profile.allowedSenioritiesJson
    ).filter((s): s is CanonicalSeniority => typeof s === "string" && s.length > 0);
    if (parsedSeniorities.length > 0) {
      allowedSeniorities = parsedSeniorities;
    }
    seniorityHardFilter = Boolean(profile.seniorityHardFilter);
    treatUnspecifiedAs = mapTreatUnspecifiedSeniorityPolicy(
      profile.treatUnspecifiedSeniorityAs
    );
    experienceMinYears =
      profile.experienceMinYears ?? profile.minYearsExperience ?? null;
    experienceMaxYears =
      profile.experienceMaxYears ?? profile.maxYearsExperience ?? null;
    experienceHardFilter = Boolean(profile.experienceHardFilter);
  }

  if (persona) {
    if (persona.targetRoleFocus?.trim()) {
      const clean = persona.targetRoleFocus.trim().toLowerCase();
      keywordSet.add(clean);
      targetTitles.push(clean);
    }
    if (persona.customHeadline?.trim()) {
      const clean = persona.customHeadline.trim().toLowerCase();
      keywordSet.add(clean);
      targetTitles.push(clean);
    }
    const personaItems = db
      .select({
        itemType: careerPersonaItems.itemType,
        itemId: careerPersonaItems.itemId,
        included: careerPersonaItems.included,
      })
      .from(careerPersonaItems)
      .where(eq(careerPersonaItems.personaId, persona.id))
      .all();

    const skillIds = personaItems
      .filter((i) => i.included && i.itemType === "skill")
      .map((i) => i.itemId);
    if (skillIds.length > 0) {
      const allSkills = db.select().from(skills).all();
      const skillSet = new Set(skillIds);
      for (const sk of allSkills) {
        if (skillSet.has(sk.id)) {
          keywordSet.add(sk.canonicalName.trim().toLowerCase());
        }
      }
    }
  }

  return {
    profile,
    persona,
    keywords: Array.from(keywordSet),
    targetTitles,
    roleCoreTokens: deriveRoleCoreTokens(targetTitles),
    profileLocations,
    profileWorkplaceTypes,
    excludedLocations,
    excludedCompanies,
    excludedIndustries,
    excludedKeywords,
    seniorityConfig: {
      allowedSeniorities,
      seniorityHardFilter,
      treatUnspecifiedAs,
      minYearsExp: experienceMinYears,
      maxYearsExp: experienceMaxYears,
      experienceHardFilter,
    },
  };
}

/**
 * Checks whether a candidate job aligns with configured region and workplace filters.
 */
export function matchesRegionAndWorkplaceFilter(
  candidate: {
    locationText: string | null;
    countryCode: string | null;
    workplaceType: WorkplaceType;
  },
  regionFilter: string,
  allowedWorkplaceTypes: readonly WorkplaceType[]
): boolean {
  if (
    candidate.workplaceType !== "unspecified" &&
    allowedWorkplaceTypes.length > 0 &&
    !allowedWorkplaceTypes.includes(candidate.workplaceType)
  ) {
    return false;
  }

  const regionLower = regionFilter.toLowerCase();
  const loc = (candidate.locationText ?? "").trim();
  const locLower = loc.toLowerCase();
  const country = (candidate.countryCode ?? "").trim().toUpperCase();

  const wantsIndia = regionLower.includes("india");
  const wantsRemote = regionLower.includes("remote");

  const isIndiaLocation =
    country === "IN" ||
    INDIA_LOCATION_PATTERNS.some((re) => re.test(loc));

  if (wantsIndia && isIndiaLocation) {
    return true;
  }

  if (wantsRemote && candidate.workplaceType === "remote") {
    if (!locLower) return true;
    const isRestrictedForeign = FOREIGN_ONLY_RESTRICTIONS.some((re) =>
      re.test(locLower)
    );
    if (isRestrictedForeign && !isIndiaLocation && !/\b(worldwide|anywhere|global)\b/i.test(locLower)) {
      return false;
    }
    if (BROAD_REMOTE_PATTERNS.some((re) => re.test(locLower))) {
      return true;
    }
    if (country && country !== "IN") {
      return false;
    }
    if (/\b(usa|u\.s\.|germany|france|uk|london|berlin|toronto|canada|brazil)\b/i.test(locLower)) {
      return false;
    }
    return true;
  }

  if (!wantsIndia && !wantsRemote) {
    const tokens = regionLower
      .split(/[,+/|]+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2);
    if (tokens.length === 0) return true;
    return tokens.some(
      (tok) => locLower.includes(tok) || country.toLowerCase() === tok
    );
  }

  return false;
}

/**
 * Evaluates preferred/excluded locations and workplace types for discovery.
 * Unlike the legacy region string, this understands a real list of preferred
 * locations and respects excluded locations from the search profile.
 */
export function matchesDiscoveryLocation(
  candidate: {
    locationText: string | null;
    countryCode: string | null;
    workplaceType: WorkplaceType;
  },
  preferences: {
    locations: readonly string[];
    excludedLocations?: readonly string[];
    regionFilter?: string | null;
  },
  allowedWorkplaceTypes: readonly WorkplaceType[]
): boolean {
  if (
    candidate.workplaceType !== "unspecified" &&
    allowedWorkplaceTypes.length > 0 &&
    !allowedWorkplaceTypes.includes(candidate.workplaceType)
  ) {
    return false;
  }

  const locLower = (candidate.locationText ?? "").toLowerCase();
  const country = (candidate.countryCode ?? "").trim().toUpperCase();
  const remoteCandidate =
    candidate.workplaceType === "remote" || /\bremote\b/.test(locLower);

  const tokenMatches = (token: string): boolean => {
    const clean = token.trim().toLowerCase();
    if (!clean) return false;
    if (clean === "remote") return remoteCandidate;
    if (clean === "worldwide" || clean === "anywhere" || clean === "global") {
      return /\b(worldwide|anywhere|global)\b/.test(locLower);
    }
    if (
      clean === "united states" ||
      clean === "usa" ||
      clean === "us" ||
      clean === "u.s."
    ) {
      return country === "US" || /\b(usa|u\.s\.|united states)\b/.test(locLower);
    }
    if (clean === "uk" || clean === "united kingdom") {
      return (
        country === "GB" ||
        /\b(uk|u\.k\.|united kingdom|england|london)\b/.test(locLower)
      );
    }
    if (clean === "canada") {
      return country === "CA" || /\bcanada\b/.test(locLower);
    }
    if (clean === "india") {
      return (
        country === "IN" ||
        INDIA_LOCATION_PATTERNS.some((re) => re.test(locLower))
      );
    }
    if (clean === "europe" || clean === "eu") {
      return (
        /\b(europe|european union|emea)\b/.test(locLower) ||
        [
          "DE",
          "FR",
          "NL",
          "ES",
          "IT",
          "IE",
          "PT",
          "PL",
          "SE",
          "CH",
          "AT",
          "BE",
          "DK",
          "FI",
          "NO",
        ].includes(country)
      );
    }
    return locLower.includes(clean) || country.toLowerCase() === clean;
  };

  for (const excluded of preferences.excludedLocations ?? []) {
    if (tokenMatches(excluded)) return false;
  }

  const preferred = (preferences.locations ?? [])
    .map((l) => l.trim())
    .filter(Boolean);

  const preferredImpliesCountry = (countryCode: string): boolean => {
    const patterns =
      countryCode === "US"
        ? PREFERRED_US_PATTERNS
        : countryCode === "IN"
          ? PREFERRED_INDIA_PATTERNS
          : countryCode === "GB"
            ? PREFERRED_UK_PATTERNS
            : countryCode === "DE"
              ? PREFERRED_GERMANY_PATTERNS
              : countryCode === "CA"
                ? PREFERRED_CANADA_PATTERNS
                : [];
    if (patterns.length === 0) return false;
    return preferred.some((p) => patterns.some((re) => re.test(p)));
  };

  if (preferred.length === 0) {
    const region = (preferences.regionFilter ?? "").trim();
    if (!region) return true;
    const parsed = region
      .split(/\s*\+\s*|\s*,\s*/)
      .map((t) => t.trim())
      .filter(Boolean);
    if (parsed.length === 0) return true;
    if (remoteCandidate && parsed.some((p) => /remote|anywhere/i.test(p))) {
      return true;
    }
    return parsed.some(tokenMatches);
  }

  const restrictedForeign = FOREIGN_ONLY_RESTRICTIONS.some((re) =>
    re.test(locLower)
  );
  if (remoteCandidate && restrictedForeign) {
    const inferredCountry =
      country ||
      (/\b(usa|u\.s\.|united states|us only)\b/i.test(locLower) ? "US" : "");
    const countryMatched = preferredImpliesCountry(inferredCountry);
    const specificPreferences = preferred.filter(
      (p) => !/remote|anywhere|worldwide|global/i.test(p)
    );
    if (
      !countryMatched &&
      specificPreferences.length > 0 &&
      !specificPreferences.some(tokenMatches) &&
      !/\b(worldwide|anywhere|global)\b/.test(locLower)
    ) {
      return false;
    }
  }

  if (preferred.some((p) => tokenMatches(p))) return true;

  const wantsRemote = preferred.some((p) =>
    /remote|anywhere|worldwide/i.test(p)
  );
  if (remoteCandidate && wantsRemote) {
    // "Remote" in the profile is a broad remote preference. Only reject clearly
    // excluded regions; the profile can add a specific country to narrow it.
    return true;
  }

  // If a remote candidate is restricted to a preferred region, accept broad
  // remote/worldwide listings.
  if (
    remoteCandidate &&
    /\b(worldwide|anywhere|global)\b/.test(locLower) &&
    preferred.length > 0
  ) {
    return true;
  }

  return false;
}

/**
 * Checks whether a candidate job is a relevant engineering role for the active
 * persona/search profile. Title/tag relevance only: aggregator descriptions are
 * noisy and often contain every technology keyword, so they must not be used to
 * decide whether a Sales/Account Executive posting is an engineering role.
 */
export function matchesRoleKeywords(
  candidate: {
    title: string;
    descriptionText: string;
    tags: string[];
  },
  options: {
    keywords: readonly string[];
    targetTitles?: readonly string[];
    roleCoreTokens?: readonly string[];
    excludedKeywords?: readonly string[];
  }
): boolean {
  const titleLower = candidate.title.toLowerCase().trim();
  const tagsLower = candidate.tags.map((t) => t.toLowerCase());
  const titleAndTags = `${titleLower}\n${tagsLower.join(" ")}`;
  const targetTitles = (options.targetTitles ?? []).map((t) =>
    t.toLowerCase().trim()
  );
  const targetText = targetTitles.join(" ");

  if (!titleLower) return false;
  if (NON_ENGINEERING_TITLE_RE.test(titleLower)) return false;
  if (
    NON_TARGET_ENGINEERING_TITLE_RE.test(titleLower) &&
    !NON_TARGET_ENGINEERING_TITLE_RE.test(targetText)
  ) {
    return false;
  }

  const engineeringSignal = ENGINEERING_ROLE_SIGNAL_RE.test(titleLower);
  if (!engineeringSignal) return false;

  const excludedKeywords = options.excludedKeywords ?? [];
  if (
    excludedKeywords.some(
      (kw) => kw.length >= 3 && titleAndTags.includes(kw.toLowerCase())
    )
  ) {
    return false;
  }

  for (const title of targetTitles) {
    if (title.length >= 3 && titleLower.includes(title)) return true;
  }

  const coreTokens = options.roleCoreTokens ?? [];
  if (coreTokens.length > 0) {
    if (
      coreTokens.some((token) => {
        const re = new RegExp(
          `(?<![a-z0-9])${escapeRegExpLiteral(token)}(?![a-z0-9])`
        );
        return re.test(titleAndTags);
      })
    ) {
      return true;
    }
    // A generic target title (e.g. "Senior Software Engineer") makes the
    // search broad. A profile that only has specialised targets (e.g. "AI
    // Engineer") stays narrow unless another generic target is present.
    const hasBroadTarget = targetTitles.some(
      (title) =>
        ENGINEERING_ROLE_SIGNAL_RE.test(title) &&
        deriveRoleCoreTokens([title]).length === 0
    );
    return hasBroadTarget;
  }

  // No explicit target titles: keep the historical engineering fallback.
  return DEFAULT_ENGINEERING_KEYWORDS.some((kw) => titleLower.includes(kw));
}

function parseRemotiveJobs(raw: unknown): AggregatorCandidateJob[] {
  if (!isRecord(raw) || !Array.isArray(raw.jobs)) return [];
  const results: AggregatorCandidateJob[] = [];

  for (const item of raw.jobs) {
    if (!isRecord(item)) continue;
    const title = nonEmptyString(item.title);
    const companyName = nonEmptyString(item.company_name ?? item.company);
    if (!title || !companyName) continue;

    const rawDesc = nonEmptyString(item.description) ?? "";
    const { descriptionText, descriptionHtmlSanitized } = normalizeDescription(
      rawDesc,
      rawDesc
    );
    if (!descriptionText) continue;

    const locationText = nonEmptyString(item.candidate_required_location ?? item.location);
    const canonicalUrl = safeCanonicalUrl(item.url);
    const applyUrl = safeCanonicalUrl(item.apply_url ?? item.url) ?? canonicalUrl;
    const companyUrl = safeCanonicalUrl(item.company_url ?? item.companyUrl);
    const externalId =
      item.id !== undefined && item.id !== null
        ? `remotive:${String(item.id)}`
        : stableHashId("remotive", title, companyName, canonicalUrl);

    const tags = Array.isArray(item.tags)
      ? item.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
      : [];

    results.push({
      provider: "remotive",
      externalId,
      title,
      companyName,
      companyUrl,
      descriptionText,
      descriptionHtmlSanitized,
      locationText: locationText ?? "Remote",
      countryCode: inferCountryCode(locationText),
      workplaceType: normalizeWorkplaceType("remote", locationText),
      employmentType: nonEmptyString(item.job_type),
      employerPostedAt: parseFeedDateToIso(item.publication_date),
      canonicalUrl,
      applyUrl,
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      salaryPeriod: null,
      salarySourceType: null,
      tags,
      rawJson: item,
    });
  }

  return results;
}

function parseArbeitnowJobs(raw: unknown): AggregatorCandidateJob[] {
  if (!isRecord(raw) || !Array.isArray(raw.data)) return [];
  const results: AggregatorCandidateJob[] = [];

  for (const item of raw.data) {
    if (!isRecord(item)) continue;
    const title = nonEmptyString(item.title);
    const companyName = nonEmptyString(item.company_name ?? item.company);
    if (!title || !companyName) continue;

    const rawDesc = nonEmptyString(item.description) ?? "";
    const { descriptionText, descriptionHtmlSanitized } = normalizeDescription(
      rawDesc,
      rawDesc
    );
    if (!descriptionText) continue;

    const locationText = nonEmptyString(item.location);
    const workplaceType: WorkplaceType =
      item.remote === true
        ? "remote"
        : normalizeWorkplaceType(undefined, locationText);

    const canonicalUrl = safeCanonicalUrl(item.url);
    const applyUrl = safeCanonicalUrl(item.apply_url ?? item.url) ?? canonicalUrl;
    const companyUrl = safeCanonicalUrl(item.company_url ?? item.companyUrl);
    const slug = nonEmptyString(item.slug);
    const externalId = slug
      ? `arbeitnow:${slug}`
      : stableHashId("arbeitnow", title, companyName, canonicalUrl);

    let employerPostedAt: string | null = null;
    if (typeof item.created_at === "number" && Number.isFinite(item.created_at)) {
      const ms = item.created_at < 10_000_000_000 ? item.created_at * 1000 : item.created_at;
      employerPostedAt = parseEpochMsToIso(ms);
    } else if (typeof item.created_at === "string") {
      employerPostedAt = parseFeedDateToIso(item.created_at);
    }

    const tags = Array.isArray(item.tags)
      ? item.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
      : [];
    const jobTypes = Array.isArray(item.job_types)
      ? item.job_types.filter((t): t is string => typeof t === "string")
      : [];

    results.push({
      provider: "arbeitnow",
      externalId,
      title,
      companyName,
      companyUrl,
      descriptionText,
      descriptionHtmlSanitized,
      locationText: locationText ?? (workplaceType === "remote" ? "Remote" : null),
      countryCode: inferCountryCode(locationText),
      workplaceType,
      employmentType: jobTypes[0] ?? null,
      employerPostedAt,
      canonicalUrl,
      applyUrl,
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      salaryPeriod: null,
      salarySourceType: null,
      tags,
      rawJson: item,
    });
  }

  return results;
}

function parseRemoteOkJobs(raw: unknown): AggregatorCandidateJob[] {
  const arr = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.jobs)
      ? raw.jobs
      : [];
  const results: AggregatorCandidateJob[] = [];

  for (const item of arr) {
    if (!isRecord(item)) continue;
    // Element 0 in RemoteOK API is a legal disclaimer object without position/company
    const title = nonEmptyString(item.position ?? item.title);
    const companyName = nonEmptyString(item.company ?? item.company_name);
    if (!title || !companyName) continue;

    const rawDesc = nonEmptyString(item.description) ?? "";
    const { descriptionText, descriptionHtmlSanitized } = normalizeDescription(
      rawDesc,
      rawDesc
    );
    if (!descriptionText) continue;

    const locationText = nonEmptyString(item.location);
    const canonicalUrl = safeCanonicalUrl(item.url);
    const applyUrl = safeCanonicalUrl(item.apply_url ?? item.url) ?? canonicalUrl;
    const companyUrl = safeCanonicalUrl(item.company_url ?? item.companyUrl);
    const externalId =
      item.id !== undefined && item.id !== null
        ? `remoteok:${String(item.id)}`
        : stableHashId("remoteok", title, companyName, canonicalUrl);

    let employerPostedAt = parseFeedDateToIso(item.date);
    if (!employerPostedAt && typeof item.epoch === "number") {
      const ms = item.epoch < 10_000_000_000 ? item.epoch * 1000 : item.epoch;
      employerPostedAt = parseEpochMsToIso(ms);
    }

    const salaryMin =
      typeof item.salary_min === "number" && item.salary_min > 0
        ? item.salary_min
        : null;
    const salaryMax =
      typeof item.salary_max === "number" && item.salary_max > 0
        ? item.salary_max
        : null;

    const tags = Array.isArray(item.tags)
      ? item.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
      : [];

    results.push({
      provider: "remoteok",
      externalId,
      title,
      companyName,
      companyUrl,
      descriptionText,
      descriptionHtmlSanitized,
      locationText: locationText ?? "Remote",
      countryCode: inferCountryCode(locationText),
      workplaceType: normalizeWorkplaceType("remote", locationText),
      employmentType: null,
      employerPostedAt,
      canonicalUrl,
      applyUrl,
      salaryMin,
      salaryMax,
      salaryCurrency: salaryMin || salaryMax ? "USD" : null,
      salaryPeriod: salaryMin || salaryMax ? "year" : null,
      salarySourceType: salaryMin || salaryMax ? "employer_disclosed" : null,
      tags,
      rawJson: item,
    });
  }

  return results;
}

/**
 * Enqueues a `discovery.scan` background task with a corresponding `discovery_scans` row.
 */
export function enqueueDiscoveryScan(
  sqlite: SqliteDatabase,
  rawInput: StartDiscoveryScanInput = {},
  options?: { now?: Date }
): {
  scan: DiscoveryScanRecord;
  task: BackgroundTask;
  taskId: string;
  deduplicated: boolean;
} {
  const input = StartDiscoveryScanSchema.parse(rawInput);
  const now = options?.now ?? new Date();
  const nowIso = now.toISOString();
  const db = drizzle(sqlite, { schema });
  const settings = getSettings(db);

  const context = resolveProfileAndPersonaContext(db, {
    searchProfileId: input.searchProfileId,
    personaId: input.personaId,
    explicitQueries: input.queries,
  });

  const regionFilter = input.regionFilter ?? settings.discovery.defaultRegion;
  const idempotencyKey = "discovery.scan:active";

  const activeTask = sqlite
    .prepare(
      `SELECT id, resource_id
       FROM background_tasks
       WHERE task_type = 'discovery.scan'
         AND idempotency_key = ?
         AND status IN ('queued', 'running')
       LIMIT 1`
    )
    .get(idempotencyKey) as { id: string; resource_id: string | null } | undefined;

  if (activeTask && activeTask.resource_id) {
    const existingScan = getDiscoveryScan(activeTask.resource_id, db);
    const result = enqueueTask(sqlite, {
      taskType: "discovery.scan",
      payload: {
        scanId: activeTask.resource_id,
      },
      idempotencyKey,
      resourceType: "discovery",
      resourceId: activeTask.resource_id,
      now,
    });
    if (existingScan) {
      return {
        scan: existingScan,
        task: result.task,
        taskId: result.task.id,
        deduplicated: true,
      };
    }
  }

  const scanId = crypto.randomUUID();
  db.insert(discoveryScans)
    .values({
      id: scanId,
      taskId: null,
      searchProfileId: context.profile?.id ?? null,
      personaId: context.persona?.id ?? null,
      status: "queued",
      regionFilter,
      queriesRunJson: "[]",
      jobsDiscoveredCount: 0,
      sourcesDiscoveredCount: 0,
      sourcesPromotedCount: 0,
      summaryJson: "{}",
      createdAt: nowIso,
    })
    .run();

  const enqueued = enqueueTask(sqlite, {
    taskType: "discovery.scan",
    payload: {
      scanId,
      searchProfileId: context.profile?.id ?? undefined,
      personaId: context.persona?.id ?? undefined,
      regionFilter,
      workplaceTypes: input.workplaceTypes,
      queries: input.queries,
    },
    idempotencyKey,
    resourceType: "discovery",
    resourceId: scanId,
    now,
  });

  db.update(discoveryScans)
    .set({ taskId: enqueued.task.id })
    .where(eq(discoveryScans.id, scanId))
    .run();

  const scan = getDiscoveryScan(scanId, db)!;
  return {
    scan,
    task: enqueued.task,
    taskId: enqueued.task.id,
    deduplicated: enqueued.deduplicated,
  };
}

/**
 * Runs an active job discovery scan across safe non-login public JSON aggregators
 * (Remotive, Arbeitnow, RemoteOK), filters roles by India+Remote, keywords, and seniority,
 * resolves companies to their original career pages / public ATS boards, promotes them to
 * `job_sources` for daily `1440m` scanning, and ingests deduplicated jobs into `jobs`.
 */
export async function runActiveJobDiscoveryScan(
  options: RunActiveDiscoveryScanOptions = {}
): Promise<ActiveDiscoveryScanResult> {
  const { db, sqlite } = resolveDbPair(options.db, options.sqlite);
  const settings = getSettings(db);
  const startedAt = new Date().toISOString();
  const timeoutMs = options.timeoutMs ?? DEFAULT_AGGREGATOR_TIMEOUT_MS;

  const seedQueries: string[] = [...(options.queries ?? [])];
  if (options.seedJobIds && options.seedJobIds.length > 0) {
    const seedRows = db
      .select({ title: jobs.title })
      .from(jobs)
      .where(inArray(jobs.id, options.seedJobIds))
      .all();
    for (const r of seedRows) {
      if (r.title.trim()) seedQueries.push(r.title.trim());
    }
  }

  const context = resolveProfileAndPersonaContext(db, {
    searchProfileId: options.searchProfileId,
    personaId: options.personaId,
    explicitQueries: seedQueries,
  });

  const effectiveSettings =
    typeof options.maxNewSources === "number" && options.maxNewSources > 0
      ? {
          ...settings,
          discovery: {
            ...settings.discovery,
            maxNewSourcesPerScan: Math.min(
              settings.discovery.maxNewSourcesPerScan,
              Math.floor(options.maxNewSources)
            ),
          },
        }
      : settings;

  const regionFilter =
    options.regionFilter ??
    (context.profileLocations.length > 0
      ? context.profileLocations.join(" + ")
      : settings.discovery.defaultRegion);
  const allowedWorkplaceTypes =
    options.workplaceTypes && options.workplaceTypes.length > 0
      ? options.workplaceTypes
      : context.profileWorkplaceTypes.length > 0
        ? context.profileWorkplaceTypes
        : settings.discovery.defaultWorkplaceTypes;
  const effectivePreferredLocations =
    context.profileLocations.length > 0
      ? context.profileLocations
      : regionFilter
          .split(/\s*\+\s*|\s*,\s*/)
          .map((t) => t.trim())
          .filter(Boolean);

  const scanId = options.scanId ?? crypto.randomUUID();
  const existingScan = db
    .select()
    .from(discoveryScans)
    .where(eq(discoveryScans.id, scanId))
    .get();

  if (existingScan) {
    db.update(discoveryScans)
      .set({
        status: "running",
        taskId: options.taskId ?? existingScan.taskId,
        searchProfileId: context.profile?.id ?? existingScan.searchProfileId,
        personaId: context.persona?.id ?? existingScan.personaId,
        regionFilter,
        startedAt,
        errorMessage: null,
      })
      .where(eq(discoveryScans.id, scanId))
      .run();
  } else {
    db.insert(discoveryScans)
      .values({
        id: scanId,
        taskId: options.taskId ?? null,
        searchProfileId: context.profile?.id ?? null,
        personaId: context.persona?.id ?? null,
        status: "running",
        regionFilter,
        queriesRunJson: "[]",
        jobsDiscoveredCount: 0,
        sourcesDiscoveredCount: 0,
        sourcesPromotedCount: 0,
        summaryJson: "{}",
        startedAt,
        createdAt: startedAt,
      })
      .run();
  }

  // Self-heal legacy auto-promoted sources that point directly at aggregator
  // job-detail pages. These were created by older discovery builds and must
  // never be scanned on a daily cadence.
  const legacyAutoSources = db
    .select()
    .from(jobSources)
    .where(eq(jobSources.origin, "discovery_scan"))
    .all();
  for (const source of legacyAutoSources) {
    if (source.baseUrl && isNonOriginalCareerPortalUrl(source.baseUrl)) {
      db.update(jobSources)
        .set({
          enabled: false,
          approvalStatus: "rejected",
          healthState: "paused",
          updatedAt: startedAt,
        })
        .where(eq(jobSources.id, source.id))
        .run();
    }
  }

  options.onProgress?.({
    stage: "fetching_aggregators",
    percent: 15,
    message: "Querying public job aggregators...",
  });

  const feedConfigs: Array<{
    provider: "remotive" | "arbeitnow" | "remoteok";
    url: string;
    parse: (raw: unknown) => AggregatorCandidateJob[];
  }> = [
    {
      provider: "remotive",
      url: "https://remotive.com/api/remote-jobs?category=software-dev&limit=50",
      parse: parseRemotiveJobs,
    },
    {
      provider: "arbeitnow",
      url: "https://www.arbeitnow.com/api/job-board-api",
      parse: parseArbeitnowJobs,
    },
    {
      provider: "remoteok",
      url: "https://remoteok.com/api",
      parse: parseRemoteOkJobs,
    },
  ];

  const feedResults: AggregatorFeedResult[] = [];
  const allRawCandidates: AggregatorCandidateJob[] = [];

  try {
    const settled = await Promise.allSettled(
      feedConfigs.map(async (feed) => {
        const res = await safeFetchPublicUrl(feed.url, {
          method: "GET",
          fetchImpl: options.fetchFn,
          lookup: options.lookup,
          timeoutMs,
          maxBytes: 4 * 1024 * 1024,
          headers: {
            "User-Agent": DEFAULT_CONNECTOR_USER_AGENT,
            Accept: "application/json",
          },
        });
        if (res.status < 200 || res.status >= 300) {
          throw new Error(`HTTP ${res.status} from ${feed.provider}`);
        }
        const parsedJson = JSON.parse(res.text()) as unknown;
        const parsedJobs = feed.parse(parsedJson);
        return { feed, parsedJobs };
      })
    );

    for (let i = 0; i < settled.length; i++) {
      const feed = feedConfigs[i];
      const outcome = settled[i];
      if (outcome.status === "fulfilled") {
        allRawCandidates.push(...outcome.value.parsedJobs);
        feedResults.push({
          provider: feed.provider,
          url: feed.url,
          status: "succeeded",
          fetchedCount: outcome.value.parsedJobs.length,
          matchedCount: 0,
          error: null,
        });
      } else {
        const errMsg =
          outcome.reason instanceof Error
            ? outcome.reason.message
            : "Aggregator request failed.";
        feedResults.push({
          provider: feed.provider,
          url: feed.url,
          status: "failed",
          fetchedCount: 0,
          matchedCount: 0,
          error: sanitizeScanError(errMsg),
        });
      }
    }

    const adzunaCredentials = getAdzunaCredentials(db);
    if (adzunaCredentials) {
      const what =
        context.targetTitles.slice(0, 3).join(" ") ||
        context.keywords.slice(0, 3).join(" ");
      const where =
        context.profileLocations[0] ??
        (regionFilter.toLowerCase().includes("india") ? "India" : undefined);
      const adzunaUrl = `https://api.adzuna.com/v1/api/jobs/${adzunaCredentials.country}/search/1`;
      try {
        const adzunaResult = await fetchAdzunaSearch(adzunaCredentials, {
          what,
          where,
          resultsPerPage: 50,
          fetchImpl: options.fetchFn,
          lookup: options.lookup,
          timeoutMs,
        });
        const adzunaCandidates = adzunaResult.candidates.map(toAggregatorCandidate);
        allRawCandidates.push(...adzunaCandidates);
        feedResults.push({
          provider: "adzuna",
          url: adzunaUrl,
          status: "succeeded",
          fetchedCount: adzunaCandidates.length,
          matchedCount: 0,
          error: null,
        });
      } catch (err) {
        feedResults.push({
          provider: "adzuna",
          url: adzunaUrl,
          status: "failed",
          fetchedCount: 0,
          matchedCount: 0,
          error: sanitizeScanError(sanitizeAdzunaError(err)),
        });
      }
    }

    if (options.isCancelled?.()) {
      throw new Error("SCAN_CANCELLED");
    }

    const exclusionMatcher = buildExclusionMatcher(context.profile?.id ?? null, db);

    options.onProgress?.({
      stage: "filtering_candidates",
      percent: 40,
      message: `Filtering ${allRawCandidates.length} aggregator postings...`,
    });

    interface MatchedCandidate {
      job: AggregatorCandidateJob;
      language: string;
      detectedSeniority: CanonicalSeniority;
      detectedMinYears: number | null;
      detectedMaxYears: number | null;
    }

    const matched: MatchedCandidate[] = [];
    const seenDedupeKeys = new Set<string>();
    const skippedReasons = {
      keywordMismatch: 0,
      regionMismatch: 0,
      seniorityMismatch: 0,
      duplicateInScan: 0,
      excludedCompany: 0,
      excludedIndustry: 0,
      excludedRule: 0,
    };

    for (const candidate of allRawCandidates) {
      const candidateCompanyKey = normalizeCompanyName(candidate.companyName);
      if (
        context.excludedCompanies.some((excluded) => {
          const key = normalizeCompanyName(excluded);
          return (
            key.length > 0 &&
            (candidateCompanyKey.includes(key) ||
              key.includes(candidateCompanyKey))
          );
        })
      ) {
        skippedReasons.excludedCompany++;
        continue;
      }

      const industryHaystack = `${candidate.title} ${candidate.tags.join(" ")} ${candidate.descriptionText.slice(0, 1200)}`.toLowerCase();
      if (
        context.excludedIndustries.some(
          (industry) => industry.length >= 3 && industryHaystack.includes(industry)
        )
      ) {
        skippedReasons.excludedIndustry++;
        continue;
      }

      if (
        !matchesRoleKeywords(candidate, {
          keywords: context.keywords,
          targetTitles: context.targetTitles,
          roleCoreTokens: context.roleCoreTokens,
          excludedKeywords: context.excludedKeywords,
        })
      ) {
        skippedReasons.keywordMismatch++;
        continue;
      }

      if (
        !matchesDiscoveryLocation(
          candidate,
          {
            locations: effectivePreferredLocations,
            excludedLocations: context.excludedLocations,
            regionFilter,
          },
          allowedWorkplaceTypes
        )
      ) {
        skippedReasons.regionMismatch++;
        continue;
      }

      const seniority = classifyJobSeniority(
        candidate.title,
        candidate.descriptionText
      );
      const seniorityEval = evaluateSeniorityMatch(
        seniority.detectedSeniority,
        seniority.minYears,
        seniority.maxYears,
        context.seniorityConfig
      );
      if (!seniorityEval.passed) {
        skippedReasons.seniorityMismatch++;
        continue;
      }

      const detectedLanguage = detectLanguage(
        `${candidate.title}\n${candidate.descriptionText}`
      );
      if (
        candidateExclusionHit(exclusionMatcher, candidate, detectedLanguage)
      ) {
        skippedReasons.excludedRule++;
        continue;
      }

      const dedupeKey = `${normalizeCompanyName(candidate.companyName)}|${candidate.title.trim().toLowerCase()}|${(candidate.locationText ?? "").trim().toLowerCase()}`;
      if (seenDedupeKeys.has(dedupeKey)) {
        skippedReasons.duplicateInScan++;
        continue;
      }
      seenDedupeKeys.add(dedupeKey);

      matched.push({
        job: candidate,
        language: detectedLanguage,
        detectedSeniority: seniority.detectedSeniority,
        detectedMinYears: seniority.minYears,
        detectedMaxYears: seniority.maxYears,
      });

      const feedEntry = feedResults.find((f) => f.provider === candidate.provider);
      if (feedEntry) {
        feedEntry.matchedCount++;
      }
    }

    if (options.isCancelled?.()) {
      throw new Error("SCAN_CANCELLED");
    }

    options.onProgress?.({
      stage: "resolving_company_portals",
      percent: 60,
      message: `Resolving original career portals for ${matched.length} matching roles...`,
    });

    // Resolve each matched company once per scan and optionally promote its original career portal
    const companyPortalCache = new Map<string, SerializedSource | null>();
    let sourcesDiscoveredCount = 0;
    let sourcesPromotedCount = 0;
    const promotedSourceIds: string[] = [];

    const existingSources = db.select().from(jobSources).all();
    const existingAutoTotalCount = existingSources.filter((s) => {
      try {
        const cfg = JSON.parse(s.configJson || "{}") as Record<string, unknown>;
        if (cfg.archived === true) return false;
      } catch {
        // Keep counting if malformed config
      }
      return s.origin === "discovery_scan" && s.approvalStatus !== "rejected";
    }).length;
    const maxNewPerScan = effectiveSettings.discovery.maxNewSourcesPerScan;
    const remainingTotalCap = Math.max(
      0,
      effectiveSettings.discovery.maxAutoSourcesTotal - existingAutoTotalCount
    );
    const effectivePromotionCap = Math.min(maxNewPerScan, remainingTotalCap);

    for (const item of matched) {
      if (options.isCancelled?.()) {
        throw new Error("SCAN_CANCELLED");
      }

      if (sourcesPromotedCount >= effectivePromotionCap) {
        break;
      }

      const companyKey =
        normalizeCompanyName(item.job.companyName) ||
        item.job.companyName.trim().toLowerCase();

      if (companyPortalCache.has(companyKey)) {
        continue;
      }

      let resolvedSource: SerializedSource | null = null;
      if (settings.discovery.resolveOriginalCareerPage) {
        const portal = await resolveCompanyCareerPortal({
          companyName: item.job.companyName,
          companyUrl: item.job.companyUrl,
          applyUrl: item.job.applyUrl,
          hintUrl: item.job.canonicalUrl,
          fetchFn: options.fetchFn,
          lookup: options.lookup,
          timeoutMs: Math.min(timeoutMs, 8_000),
        });

        if (portal) {
          sourcesDiscoveredCount++;
          const upsert = upsertDiscoveredCompanySource({
            resolvedPortal: portal,
            companyName: item.job.companyName,
            scanId,
            settings: effectiveSettings,
            db,
          });
          if (upsert.created && upsert.source) {
            sourcesPromotedCount++;
            promotedSourceIds.push(upsert.source.id);
          }
          if (upsert.source && upsert.reason !== "rejected") {
            resolvedSource = upsert.source;
          }
        }
      }

      companyPortalCache.set(companyKey, resolvedSource);
    }

    if (options.isCancelled?.()) {
      throw new Error("SCAN_CANCELLED");
    }

    options.onProgress?.({
      stage: "ingesting_jobs",
      percent: 82,
      message: `Persisting ${matched.length} discovered job(s)...`,
    });

    const nowIso = new Date().toISOString();
    const jobsBySourceId = new Map<
      string,
      { source: SourceRecordForIngestion; jobs: NormalizedJobInput[] }
    >();
    const feedSourceCache = new Map<
      "remotive" | "arbeitnow" | "remoteok" | "adzuna",
      SourceRecordForIngestion
    >();

    for (const item of matched) {
      const companyKey =
        normalizeCompanyName(item.job.companyName) ||
        item.job.companyName.trim().toLowerCase();
      const companySource = companyPortalCache.get(companyKey) ?? null;

      const getFeedSource = (): SourceRecordForIngestion => {
        const cached = feedSourceCache.get(item.job.provider);
        if (cached) return cached;
        const created = ensureDiscoveryFeedSource(db, item.job.provider, nowIso);
        feedSourceCache.set(item.job.provider, created);
        return created;
      };

      const targetSource: SourceRecordForIngestion = companySource
        ? {
            id: companySource.id,
            sourceType: companySource.sourceType,
            displayName: companySource.displayName,
            companyId: companySource.companyId,
            refreshIntervalMinutes: companySource.refreshIntervalMinutes,
            lastSuccessfulFullScanAt: companySource.lastSuccessfulFullScanAt,
          }
        : getFeedSource();

      const normalizedInput: NormalizedJobInput = {
        externalId: item.job.externalId,
        title: item.job.title,
        companyName: item.job.companyName,
        descriptionText: item.job.descriptionText,
        descriptionHtmlSanitized: item.job.descriptionHtmlSanitized,
        language: item.language === "unknown" ? null : item.language,
        locationText: item.job.locationText,
        countryCode: item.job.countryCode,
        workplaceType: item.job.workplaceType,
        employmentType: item.job.employmentType,
        seniorityLevel: item.detectedSeniority,
        seniorityMinYears: item.detectedMinYears,
        seniorityMaxYears: item.detectedMaxYears,
        detectedSeniority: item.detectedSeniority,
        detectedMinYears: item.detectedMinYears,
        detectedMaxYears: item.detectedMaxYears,
        discoveryScanId: scanId,
        salaryMin: item.job.salaryMin,
        salaryMax: item.job.salaryMax,
        salaryCurrency: item.job.salaryCurrency,
        salaryPeriod: item.job.salaryPeriod,
        salarySourceType: item.job.salarySourceType,
        employerPostedAt: item.job.employerPostedAt,
        canonicalUrl: item.job.canonicalUrl,
        applyUrl: item.job.applyUrl,
        sourceUrl: item.job.canonicalUrl,
        rawJson: item.job.rawJson,
      };

      const bucket = jobsBySourceId.get(targetSource.id);
      if (bucket) {
        bucket.jobs.push(normalizedInput);
      } else {
        jobsBySourceId.set(targetSource.id, {
          source: targetSource,
          jobs: [normalizedInput],
        });
      }
    }

    const touchedJobIds = new Set<string>();
    let jobsDiscoveredCount = 0;

    for (const group of jobsBySourceId.values()) {
      const ingestResult = ingestSourceBatch({
        db,
        sqlite,
        source: group.source,
        batch: {
          jobs: group.jobs,
          isCompleteSnapshot: false,
          fetchedAt: nowIso,
        },
        now: new Date(nowIso),
      });
      jobsDiscoveredCount += ingestResult.newCount;
      for (const id of ingestResult.touchedJobIds) {
        touchedJobIds.add(id);
      }
    }

    for (const jobId of touchedJobIds) {
      if (options.isCancelled?.()) break;
      try {
        recomputeMatchesForJob(jobId, db, sqlite);
      } catch {
        // Non-fatal baseline match recompute error
      }
    }

    const completedAt = new Date().toISOString();
    const summaryObj = {
      scanId,
      feedsQueried: feedResults.length,
      feedsSucceeded: feedResults.filter((f) => f.status === "succeeded").length,
      totalFetched: allRawCandidates.length,
      matchedAfterFilters: matched.length,
      jobsDiscoveredCount,
      sourcesDiscoveredCount,
      sourcesPromotedCount,
      promotedSourceIds,
      touchedJobIds: Array.from(touchedJobIds),
      skippedReasons,
    };

    db.update(discoveryScans)
      .set({
        status: "succeeded",
        queriesRunJson: JSON.stringify(feedResults),
        jobsDiscoveredCount,
        sourcesDiscoveredCount,
        sourcesPromotedCount,
        summaryJson: JSON.stringify(summaryObj),
        completedAt,
      })
      .where(eq(discoveryScans.id, scanId))
      .run();

    options.onProgress?.({
      stage: "completed",
      percent: 100,
      message: `Discovered ${jobsDiscoveredCount} new jobs and promoted ${sourcesPromotedCount} career portals.`,
    });

    const scan = getDiscoveryScan(scanId, db)!;
    return {
      scan,
      summary: {
        scanId,
        feedsQueried: summaryObj.feedsQueried,
        feedsSucceeded: summaryObj.feedsSucceeded,
        totalFetched: summaryObj.totalFetched,
        matchedAfterFilters: summaryObj.matchedAfterFilters,
        jobsDiscoveredCount,
        sourcesDiscoveredCount,
        sourcesPromotedCount,
        promotedSourceIds,
        touchedJobIds: summaryObj.touchedJobIds,
      },
    };
  } catch (err) {
    const failedAt = new Date().toISOString();
    const isCancelled = err instanceof Error && err.message === "SCAN_CANCELLED";
    const errMsg = isCancelled
      ? "Discovery scan was cancelled."
      : sanitizeScanError(err instanceof Error ? err.message : "Discovery scan failed.");

    db.update(discoveryScans)
      .set({
        status: isCancelled ? "cancelled" : "failed",
        queriesRunJson: JSON.stringify(feedResults),
        errorMessage: errMsg,
        completedAt: failedAt,
      })
      .where(eq(discoveryScans.id, scanId))
      .run();

    throw err;
  }
}
