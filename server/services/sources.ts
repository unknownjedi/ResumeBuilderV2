import crypto from "node:crypto";
import net from "node:net";
import { and, desc, eq, ne, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { z } from "zod";
import { getConnectorForSourceType } from "../connectors/index";
import type { SourceConfig, ValidationResult } from "../connectors/types";
import {
  DEFAULT_CONNECTOR_USER_AGENT,
  isRecord,
  isRestrictedAutomatedSourceUrl,
} from "../connectors/utils";
import {
  getDb,
  type AppDatabase,
  type SqliteDatabase,
} from "../db/client";
import * as schema from "../db/schema/index";
import {
  companies,
  JOB_SOURCE_APPROVAL_STATUSES,
  jobSourceRecords,
  jobSources,
  jobs,
  SOURCE_TYPES,
  sourceRuns,
  type JobSourceApprovalStatus,
  type JobSourceOrigin,
  type SourceHealthState,
  type SourceType,
} from "../db/schema/jobs";
import { enqueueTask, type BackgroundTask } from "../queue/task-queue";
import { redactPaths, redactString } from "../security/redaction";
import {
  isPrivateOrReservedIp,
  safeFetchPublicUrl,
  validatePublicHttpUrl,
  type DnsLookupFn,
} from "../security/ssrf";
import { normalizeCompanyName } from "./jobs";
import { getSettings, type AppSettings } from "./settings";

export class SourceServiceError extends Error {
  readonly code: string;
  readonly status: number;
  readonly meta?: Record<string, unknown>;

  constructor(
    code: string,
    status: number,
    message: string,
    meta?: Record<string, unknown>
  ) {
    super(message);
    this.name = "SourceServiceError";
    this.code = code;
    this.status = status;
    this.meta = meta;
  }
}

export const DEFAULT_MIN_COOLDOWN_SECONDS = 60;

export const SOURCE_REFRESH_RULES: Record<
  SourceType,
  { minMinutes: number; defaultMinutes: number }
> = {
  greenhouse: { minMinutes: 60, defaultMinutes: 360 },
  lever: { minMinutes: 60, defaultMinutes: 360 },
  ashby: { minMinutes: 60, defaultMinutes: 360 },
  smartrecruiters: { minMinutes: 60, defaultMinutes: 360 },
  workday: { minMinutes: 60, defaultMinutes: 360 },
  workable: { minMinutes: 60, defaultMinutes: 360 },
  bamboohr: { minMinutes: 60, defaultMinutes: 360 },
  breezy: { minMinutes: 60, defaultMinutes: 360 },
  phenom: { minMinutes: 60, defaultMinutes: 360 },
  scrape_recipe: { minMinutes: 180, defaultMinutes: 720 },
  generic_career_page: { minMinutes: 180, defaultMinutes: 720 },
  rss_feed: { minMinutes: 60, defaultMinutes: 360 },
  json_feed: { minMinutes: 60, defaultMinutes: 360 },
  adzuna: { minMinutes: 180, defaultMinutes: 720 },
  gmail: { minMinutes: 60, defaultMinutes: 360 },
  manual: { minMinutes: 60, defaultMinutes: 360 },
};

const FETCHABLE_SOURCE_TYPES = new Set<SourceType>([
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
  "adzuna",
]);

function nullableTrimmedString(maxLength: number) {
  return z
    .union([z.string().trim().max(maxLength), z.null()])
    .optional()
    .transform((v) => {
      if (v === undefined) return undefined;
      if (v === null || v === "") return null;
      return v;
    });
}

export const CreateSourceSchema = z
  .object({
    sourceType: z.enum(SOURCE_TYPES),
    displayName: z
      .string()
      .trim()
      .min(1, "Display name is required.")
      .max(200),
    companyId: nullableTrimmedString(128),
    sourceIdentifier: nullableTrimmedString(256),
    baseUrl: nullableTrimmedString(2048),
    config: z.record(z.string(), z.unknown()).optional(),
    minCooldownSeconds: z.number().int().min(1).max(86_400).optional(),
    enabled: z.boolean().optional(),
    refreshIntervalMinutes: z.number().int().min(1).max(43_200).optional(),
  })
  .strict();

export type CreateSourceInput = z.input<typeof CreateSourceSchema>;

export const UpdateSourceSchema = z
  .object({
    displayName: z
      .string()
      .trim()
      .min(1, "Display name cannot be empty.")
      .max(200)
      .optional(),
    companyId: nullableTrimmedString(128),
    sourceIdentifier: nullableTrimmedString(256),
    baseUrl: nullableTrimmedString(2048),
    config: z.record(z.string(), z.unknown()).optional(),
    minCooldownSeconds: z.number().int().min(1).max(86_400).optional(),
    enabled: z.boolean().optional(),
    refreshIntervalMinutes: z.number().int().min(1).max(43_200).optional(),
  })
  .strict();

export type UpdateSourceInput = z.input<typeof UpdateSourceSchema>;

export const EnqueueSourceRunSchema = z
  .object({
    trigger: z.enum(["manual", "scheduled", "startup_catchup"]).optional(),
  })
  .strict();

export const UpdateSourceApprovalSchema = z
  .object({
    approvalStatus: z.enum(JOB_SOURCE_APPROVAL_STATUSES),
    enabled: z.boolean().optional(),
  })
  .strict();

export type UpdateSourceApprovalInput = z.input<typeof UpdateSourceApprovalSchema>;

export interface SerializedSource {
  id: string;
  sourceType: SourceType;
  displayName: string;
  companyId: string | null;
  sourceIdentifier: string | null;
  baseUrl: string | null;
  config: Record<string, unknown>;
  minCooldownSeconds: number;
  archived: boolean;
  enabled: boolean;
  refreshIntervalMinutes: number;
  minRefreshIntervalMinutes: number;
  healthState: SourceHealthState;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastSuccessfulFullScanAt: string | null;
  consecutiveFailures: number;
  lastErrorCode: string | null;
  lastErrorDetail: string | null;
  lastErrorMessage: string | null;
  lastEtag: string | null;
  lastModified: string | null;
  origin: JobSourceOrigin;
  discoveredViaScanId: string | null;
  approvalStatus: JobSourceApprovalStatus;
  createdAt: string;
  updatedAt: string;
}

export function sanitizeSourceErrorText(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = redactPaths(redactString(value)).replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.length <= 500 ? cleaned : `${cleaned.slice(0, 497)}...`;
}

function parseConfigJson(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function getMinCooldownSeconds(config: Record<string, unknown>): number {
  const raw = config.minCooldownSeconds;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.floor(raw);
  }
  return DEFAULT_MIN_COOLDOWN_SECONDS;
}

function isArchivedConfig(config: Record<string, unknown>): boolean {
  return config.archived === true;
}

function validateSafeUrlSyntax(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SourceServiceError(
      "VALIDATION_ERROR",
      400,
      "baseUrl must be a valid HTTP or HTTPS URL."
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SourceServiceError(
      "VALIDATION_ERROR",
      400,
      "baseUrl must use http or https protocol."
    );
  }
  if (parsed.username || parsed.password) {
    throw new SourceServiceError(
      "VALIDATION_ERROR",
      400,
      "baseUrl must not include embedded credentials."
    );
  }
  const host = parsed.hostname.toLowerCase();
  const hostNoBrackets =
    host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  const isIpLiteral = net.isIP(hostNoBrackets) !== 0;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host === "127.0.0.1" ||
    host === "::1" ||
    (isIpLiteral && isPrivateOrReservedIp(hostNoBrackets))
  ) {
    throw new SourceServiceError(
      "BLOCKED_HOST",
      400,
      "Localhost, loopback, or private/reserved network URLs are not permitted."
    );
  }
  return parsed.toString();
}

/**
 * Enforces the fields a source type needs before it can be fetched. The same
 * rules apply on create and update so a fetchable source can never be left in a
 * state that the scheduler would repeatedly fail on.
 */
function assertRequiredSourceFields(
  sourceType: SourceType,
  baseUrl: string | null,
  sourceIdentifier: string | null
): void {
  if (
    (sourceType === "generic_career_page" ||
      sourceType === "scrape_recipe" ||
      sourceType === "rss_feed" ||
      sourceType === "json_feed") &&
    !baseUrl
  ) {
    throw new SourceServiceError(
      "VALIDATION_ERROR",
      400,
      `baseUrl is required for ${sourceType} sources.`
    );
  }

  if (FETCHABLE_SOURCE_TYPES.has(sourceType) && !sourceIdentifier && !baseUrl) {
    throw new SourceServiceError(
      "VALIDATION_ERROR",
      400,
      `sourceIdentifier or baseUrl is required for ${sourceType} sources.`
    );
  }
}

function validateRefreshInterval(
  sourceType: SourceType,
  requestedMinutes?: number
): number {
  const rule = SOURCE_REFRESH_RULES[sourceType];
  if (requestedMinutes === undefined) {
    return rule.defaultMinutes;
  }
  if (requestedMinutes < rule.minMinutes) {
    throw new SourceServiceError(
      "REFRESH_INTERVAL_TOO_LOW",
      400,
      `Minimum refresh interval for ${sourceType} sources is ${rule.minMinutes} minutes.`
    );
  }
  return requestedMinutes;
}

function serializeSourceRow(
  row: typeof jobSources.$inferSelect
): SerializedSource {
  const config = parseConfigJson(row.configJson);
  const minCooldownSeconds = getMinCooldownSeconds(config);
  const archived = isArchivedConfig(config);
  const rule = SOURCE_REFRESH_RULES[row.sourceType];

  return {
    id: row.id,
    sourceType: row.sourceType,
    displayName: row.displayName,
    companyId: row.companyId,
    sourceIdentifier: row.sourceIdentifier,
    baseUrl: row.baseUrl,
    config,
    minCooldownSeconds,
    archived,
    enabled: Boolean(row.enabled),
    refreshIntervalMinutes: row.refreshIntervalMinutes,
    minRefreshIntervalMinutes: rule.minMinutes,
    healthState: row.healthState,
    lastAttemptAt: row.lastAttemptAt,
    lastSuccessAt: row.lastSuccessAt,
    lastSuccessfulFullScanAt: row.lastSuccessfulFullScanAt,
    consecutiveFailures: row.consecutiveFailures,
    lastErrorCode: row.lastErrorCode,
    lastErrorDetail: sanitizeSourceErrorText(row.lastErrorDetail),
    lastErrorMessage: sanitizeSourceErrorText(row.lastErrorDetail),
    lastEtag: row.lastEtag,
    lastModified: row.lastModified,
    origin: row.origin ?? "manual",
    discoveredViaScanId: row.discoveredViaScanId ?? null,
    approvalStatus: row.approvalStatus ?? "approved",
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function buildSourceConfigFromRow(
  row: typeof jobSources.$inferSelect,
  db: AppDatabase,
  options?: { fetchImpl?: typeof fetch; lookup?: DnsLookupFn; timeoutMs?: number }
): SourceConfig {
  const config = parseConfigJson(row.configJson);
  let companyName: string | undefined;
  if (row.companyId) {
    const comp = db
      .select({ canonicalName: companies.canonicalName })
      .from(companies)
      .where(eq(companies.id, row.companyId))
      .get();
    if (comp) {
      companyName = comp.canonicalName;
    }
  }

  return {
    id: row.id,
    sourceType: row.sourceType,
    displayName: row.displayName,
    companyName: companyName ?? row.displayName,
    sourceIdentifier: row.sourceIdentifier,
    baseUrl: row.baseUrl,
    lastEtag: row.lastEtag,
    lastModified: row.lastModified,
    config,
    fetchImpl: options?.fetchImpl,
    lookup: options?.lookup,
    timeoutMs: options?.timeoutMs,
  };
}

/**
 * Lists configured job sources. Soft-archived sources are excluded by default.
 */
export function listSources(
  db: AppDatabase = getDb(),
  options?: { includeArchived?: boolean }
): SerializedSource[] {
  const rows = db
    .select()
    .from(jobSources)
    .orderBy(desc(jobSources.createdAt))
    .all();

  const serialized = rows.map(serializeSourceRow);
  if (options?.includeArchived) {
    return serialized;
  }
  return serialized.filter((s) => !s.archived);
}

/**
 * Gets a single job source by ID.
 */
export function getSourceById(
  id: string,
  db: AppDatabase = getDb()
): SerializedSource | null {
  const row = db
    .select()
    .from(jobSources)
    .where(eq(jobSources.id, id))
    .get();
  return row ? serializeSourceRow(row) : null;
}

/**
 * Creates a new job source with refresh-interval minimum validation and uniqueness checks.
 */
export function createSource(
  rawInput: CreateSourceInput,
  db: AppDatabase = getDb()
): SerializedSource {
  const input = CreateSourceSchema.parse(rawInput);
  const refreshIntervalMinutes = validateRefreshInterval(
    input.sourceType,
    input.refreshIntervalMinutes
  );
  const baseUrl = validateSafeUrlSyntax(input.baseUrl);
  const sourceIdentifier = input.sourceIdentifier ?? null;

  if (input.companyId) {
    const comp = db
      .select({ id: companies.id })
      .from(companies)
      .where(eq(companies.id, input.companyId))
      .get();
    if (!comp) {
      throw new SourceServiceError(
        "COMPANY_NOT_FOUND",
        404,
        `Company not found: ${input.companyId}`
      );
    }
  }

  if (input.sourceType === "adzuna") {
    throw new SourceServiceError(
      "ADZUNA_NOT_A_JOB_SOURCE",
      400,
      "Adzuna is a discovery provider, not a job source. Save Adzuna credentials in Settings instead."
    );
  }

  assertRequiredSourceFields(input.sourceType, baseUrl, sourceIdentifier);

  const nowIso = new Date().toISOString();
  const nextConfig: Record<string, unknown> = {
    ...(input.config ?? {}),
    archived: false,
  };
  delete nextConfig.archivedAt;
  if (input.minCooldownSeconds !== undefined) {
    nextConfig.minCooldownSeconds = input.minCooldownSeconds;
  }

  if (sourceIdentifier !== null) {
    const existing = db
      .select()
      .from(jobSources)
      .where(
        and(
          eq(jobSources.sourceType, input.sourceType),
          eq(jobSources.sourceIdentifier, sourceIdentifier)
        )
      )
      .get();

    if (existing) {
      const existingConfig = parseConfigJson(existing.configJson);
      if (!isArchivedConfig(existingConfig)) {
        throw new SourceServiceError(
          "SOURCE_ALREADY_EXISTS",
          409,
          `A ${input.sourceType} source with identifier "${sourceIdentifier}" already exists.`
        );
      }

      // Reactivate the archived source but do not inherit its rejected/pending
      // approval or its stale failure history. This is an explicit create/update
      // action, so it must be schedulable immediately.
      const enabled = input.enabled ?? true;
      db.update(jobSources)
        .set({
          displayName: input.displayName,
          companyId: input.companyId ?? null,
          baseUrl,
          configJson: JSON.stringify(nextConfig),
          enabled,
          refreshIntervalMinutes,
          approvalStatus: "approved",
          healthState: enabled ? "untested" : "paused",
          consecutiveFailures: 0,
          lastErrorCode: null,
          lastErrorDetail: null,
          lastAttemptAt: null,
          lastEtag: null,
          lastModified: null,
          updatedAt: nowIso,
        })
        .where(eq(jobSources.id, existing.id))
        .run();

      const updated = db
        .select()
        .from(jobSources)
        .where(eq(jobSources.id, existing.id))
        .get()!;
      return serializeSourceRow(updated);
    }
  }

  const id = crypto.randomUUID();
  const enabled = input.enabled ?? (input.sourceType !== "manual");

  db.insert(jobSources)
    .values({
      id,
      sourceType: input.sourceType,
      displayName: input.displayName,
      companyId: input.companyId ?? null,
      sourceIdentifier,
      baseUrl,
      configJson: JSON.stringify(nextConfig),
      enabled,
      refreshIntervalMinutes,
      healthState: enabled ? "untested" : "paused",
      consecutiveFailures: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .run();

  const created = db
    .select()
    .from(jobSources)
    .where(eq(jobSources.id, id))
    .get()!;
  return serializeSourceRow(created);
}

/**
 * Updates a job source, enforcing source-type refresh interval minimums and identifier uniqueness.
 */
export function updateSource(
  id: string,
  rawInput: UpdateSourceInput,
  db: AppDatabase = getDb()
): SerializedSource {
  const existing = db
    .select()
    .from(jobSources)
    .where(eq(jobSources.id, id))
    .get();

  if (!existing) {
    throw new SourceServiceError(
      "SOURCE_NOT_FOUND",
      404,
      `Source not found: ${id}`
    );
  }

  const existingConfig = parseConfigJson(existing.configJson);
  if (isArchivedConfig(existingConfig)) {
    throw new SourceServiceError(
      "SOURCE_ARCHIVED",
      409,
      "Archived sources cannot be modified."
    );
  }

  const input = UpdateSourceSchema.parse(rawInput);

  const nextRefreshInterval =
    input.refreshIntervalMinutes !== undefined
      ? validateRefreshInterval(existing.sourceType, input.refreshIntervalMinutes)
      : existing.refreshIntervalMinutes;

  const nextBaseUrl =
    input.baseUrl !== undefined
      ? validateSafeUrlSyntax(input.baseUrl)
      : existing.baseUrl;

  if (input.companyId) {
    const comp = db
      .select({ id: companies.id })
      .from(companies)
      .where(eq(companies.id, input.companyId))
      .get();
    if (!comp) {
      throw new SourceServiceError(
        "COMPANY_NOT_FOUND",
        404,
        `Company not found: ${input.companyId}`
      );
    }
  }

  const nextIdentifier =
    input.sourceIdentifier !== undefined
      ? input.sourceIdentifier
      : existing.sourceIdentifier;

  // Validate the merged row, not just the patch: a fetchable source must keep
  // the location fields its connector needs even when the caller clears them.
  assertRequiredSourceFields(existing.sourceType, nextBaseUrl, nextIdentifier);

  if (nextIdentifier !== null && nextIdentifier !== existing.sourceIdentifier) {
    const dup = db
      .select({ id: jobSources.id })
      .from(jobSources)
      .where(
        and(
          eq(jobSources.sourceType, existing.sourceType),
          eq(jobSources.sourceIdentifier, nextIdentifier),
          ne(jobSources.id, id)
        )
      )
      .get();
    if (dup) {
      throw new SourceServiceError(
        "SOURCE_ALREADY_EXISTS",
        409,
        `Another ${existing.sourceType} source already uses identifier "${nextIdentifier}".`
      );
    }
  }

  const mergedConfig: Record<string, unknown> = {
    ...existingConfig,
    ...(input.config ?? {}),
  };
  if (input.minCooldownSeconds !== undefined) {
    mergedConfig.minCooldownSeconds = input.minCooldownSeconds;
  }

  const nextEnabled =
    input.enabled !== undefined ? input.enabled : Boolean(existing.enabled);

  let nextHealthState: SourceHealthState = existing.healthState;
  if (!nextEnabled) {
    nextHealthState = "paused";
  } else if (existing.healthState === "paused") {
    nextHealthState = existing.lastSuccessAt ? "healthy" : "untested";
  }

  const nowIso = new Date().toISOString();
  const contentChanged =
    nextBaseUrl !== existing.baseUrl ||
    nextIdentifier !== existing.sourceIdentifier ||
    input.config !== undefined;

  db.update(jobSources)
    .set({
      displayName: input.displayName ?? existing.displayName,
      companyId:
        input.companyId !== undefined ? input.companyId : existing.companyId,
      sourceIdentifier: nextIdentifier,
      baseUrl: nextBaseUrl,
      configJson: JSON.stringify(mergedConfig),
      enabled: nextEnabled,
      refreshIntervalMinutes: nextRefreshInterval,
      healthState: nextHealthState,
      // Conditional request validators refer to the previous resource: a new
      // URL/config must not receive a 304 for content we have never seen.
      ...(contentChanged ? { lastEtag: null, lastModified: null } : {}),
      updatedAt: nowIso,
    })
    .where(eq(jobSources.id, id))
    .run();

  const updated = db
    .select()
    .from(jobSources)
    .where(eq(jobSources.id, id))
    .get()!;
  return serializeSourceRow(updated);
}

/**
 * Deletes a source ONLY if it has zero historical records (`job_source_records`, `source_runs`, `jobs`).
 * If historical lineage exists, soft-archives and disables the source without cascade-deleting
 * jobs, job_source_records, source_runs, applications, or resume_versions.
 */
export function deleteSource(
  id: string,
  db: AppDatabase = getDb()
): {
  action: "deleted" | "archived";
  deleted: boolean;
  archived: boolean;
  id: string;
  source?: SerializedSource;
} | null {
  const existing = db
    .select()
    .from(jobSources)
    .where(eq(jobSources.id, id))
    .get();

  if (!existing) {
    return null;
  }

  const hasSourceRecords = db
    .select({ count: sql<number>`COUNT(*)` })
    .from(jobSourceRecords)
    .where(eq(jobSourceRecords.sourceId, id))
    .get();
  const hasSourceRuns = db
    .select({ count: sql<number>`COUNT(*)` })
    .from(sourceRuns)
    .where(eq(sourceRuns.sourceId, id))
    .get();
  const hasPrimaryJobs = db
    .select({ count: sql<number>`COUNT(*)` })
    .from(jobs)
    .where(eq(jobs.primarySourceId, id))
    .get();

  const hasHistory =
    (hasSourceRecords?.count ?? 0) > 0 ||
    (hasSourceRuns?.count ?? 0) > 0 ||
    (hasPrimaryJobs?.count ?? 0) > 0;

  if (hasHistory) {
    const nowIso = new Date().toISOString();
    const existingConfig = parseConfigJson(existing.configJson);
    const archivedConfig: Record<string, unknown> = {
      ...existingConfig,
      archived: true,
      archivedAt: nowIso,
    };

    db.update(jobSources)
      .set({
        enabled: false,
        healthState: "paused",
        configJson: JSON.stringify(archivedConfig),
        updatedAt: nowIso,
      })
      .where(eq(jobSources.id, id))
      .run();

    const updated = db
      .select()
      .from(jobSources)
      .where(eq(jobSources.id, id))
      .get()!;

    return {
      action: "archived",
      deleted: false,
      archived: true,
      id,
      source: serializeSourceRow(updated),
    };
  }

  db.delete(jobSources).where(eq(jobSources.id, id)).run();

  return {
    action: "deleted",
    deleted: true,
    archived: false,
    id,
  };
}

/**
 * Best-effort human-readable format label for the source test UI. Prefers the
 * recipe/fetch metadata persisted on the source over the raw source type.
 */
function detectSourceFormat(
  row: typeof jobSources.$inferSelect,
  config: Record<string, unknown>
): string | null {
  const scrapeConfig = isRecord(config.scrapeConfig) ? config.scrapeConfig : null;
  const candidates = [
    scrapeConfig?.method,
    config.fetchMethod,
    config.scrapeMethod,
    config.format,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
  }
  return row.sourceType;
}

/**
 * Validates a configured source via its connector without holding any SQLite transaction open
 * across network calls, then persists updated health state.
 */
export async function testSource(
  sourceId: string,
  db: AppDatabase = getDb(),
  options?: {
    fetchImpl?: typeof fetch;
    lookup?: DnsLookupFn;
    timeoutMs?: number;
  }
): Promise<{
  valid: boolean;
  message: string;
  errorCode: string | null;
  sampleCount: number | null;
  jobCount: number | null;
  fetchedCount: number | null;
  detectedFormat: string | null;
  format: string | null;
  validation: ValidationResult;
  source: SerializedSource;
}> {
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

  const config = parseConfigJson(row.configJson);
  if (isArchivedConfig(config)) {
    throw new SourceServiceError(
      "SOURCE_ARCHIVED",
      409,
      "Archived sources cannot be tested."
    );
  }

  let connector;
  try {
    connector = getConnectorForSourceType(row.sourceType);
  } catch (err) {
    throw new SourceServiceError(
      "UNSUPPORTED_SOURCE_TYPE",
      400,
      err instanceof Error
        ? err.message
        : `No connector is registered for source type: ${row.sourceType}`
    );
  }

  const sourceConfig = buildSourceConfigFromRow(row, db, options);

  let validation: ValidationResult;
  try {
    validation = await connector.validate(sourceConfig);
  } catch (err) {
    validation = {
      valid: false,
      errorCode: "MALFORMED_RESPONSE",
      errorMessage:
        err instanceof Error ? err.message : "Source validation threw an error.",
    };
  }

  const nowIso = new Date().toISOString();
  const safeErrorDetail = sanitizeSourceErrorText(validation.errorMessage);
  const settings = getSettings(db);

  // A validation probe only proves the endpoint answers. Pull a real sample so
  // the UI can show the actual listing count and format, and surface the
  // connector's fetch error when the source cannot be ingested.
  const detectedFormat = detectSourceFormat(row, sourceConfig.config ?? {});
  let sampleCount: number | null = null;
  let fetchErrorCode: string | null = null;
  let fetchErrorMessage: string | null = null;

  if (validation.valid) {
    try {
      const batch = await connector.fetch({
        ...sourceConfig,
        // A test must exercise the current content, not a stale 304.
        lastEtag: null,
        lastModified: null,
      });
      sampleCount = batch.jobs.length;
    } catch (err) {
      fetchErrorCode =
        err && typeof err === "object" && "code" in err
          ? String((err as { code?: unknown }).code ?? "") || null
          : null;
      fetchErrorMessage =
        err instanceof Error
          ? err.message
          : "Source validation could not fetch any listings.";
    }
  }

  const valid = validation.valid && fetchErrorMessage === null;
  const errorCode = fetchErrorCode ?? validation.errorCode ?? null;
  const errorDetail = sanitizeSourceErrorText(
    fetchErrorMessage ?? safeErrorDetail ?? undefined
  );
  const message = valid
    ? `Source responded with ${sampleCount ?? 0} public job listing${
        (sampleCount ?? 0) === 1 ? "" : "s"
      }${detectedFormat ? ` (${detectedFormat})` : ""}.`
    : (errorDetail ??
      "Source validation did not return supported job listings.");

  const updated = db.transaction((tx) => {
    const latest =
      tx
        .select()
        .from(jobSources)
        .where(eq(jobSources.id, sourceId))
        .get() ?? row;

    let nextEnabled = Boolean(latest.enabled);
    const nextFailures = valid ? 0 : latest.consecutiveFailures + 1;
    let nextHealth: SourceHealthState;

    if (valid) {
      nextHealth = nextEnabled ? "healthy" : "paused";
    } else {
      const transition = computeSourceFailureTransition(
        nextEnabled,
        nextFailures,
        settings.discovery.autoDisableAfterFailures,
        false
      );
      nextEnabled = transition.enabled;
      nextHealth = transition.healthState;
    }

    tx.update(jobSources)
      .set({
        enabled: nextEnabled,
        lastAttemptAt: nowIso,
        lastSuccessAt: valid ? nowIso : latest.lastSuccessAt,
        consecutiveFailures: nextFailures,
        healthState: nextHealth,
        lastErrorCode: valid ? null : errorCode ?? "VALIDATION_FAILED",
        lastErrorDetail: valid ? null : errorDetail,
        updatedAt: nowIso,
      })
      .where(eq(jobSources.id, sourceId))
      .run();

    return tx
      .select()
      .from(jobSources)
      .where(eq(jobSources.id, sourceId))
      .get()!;
  });

  return {
    valid,
    message,
    errorCode,
    sampleCount,
    jobCount: sampleCount,
    fetchedCount: sampleCount,
    detectedFormat,
    format: detectedFormat,
    validation: {
      ...validation,
      valid,
      errorCode: (errorCode ?? undefined) as ValidationResult["errorCode"],
      errorMessage: errorDetail ?? undefined,
    },
    source: serializeSourceRow(updated),
  };
}

/**
 * Enqueues a `source.fetch` background task with idempotency key `source.fetch:<sourceId>`
 * and enforces the per-source minimum cooldown (`minCooldownSeconds`, default 60s).
 */
export function enqueueSourceRun(
  sqlite: SqliteDatabase,
  sourceId: string,
  options?: {
    trigger?: "manual" | "scheduled" | "startup_catchup";
    now?: Date;
    bypassCooldown?: boolean;
  }
): {
  task: BackgroundTask;
  taskId: string;
  deduplicated: boolean;
} {
  const now = options?.now ?? new Date();
  const nowMs = now.getTime();
  const db = drizzle(sqlite, { schema });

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

  const config = parseConfigJson(row.configJson);
  if (isArchivedConfig(config)) {
    throw new SourceServiceError(
      "SOURCE_ARCHIVED",
      409,
      "Archived sources cannot be scanned."
    );
  }

  if (!FETCHABLE_SOURCE_TYPES.has(row.sourceType)) {
    throw new SourceServiceError(
      "SOURCE_NOT_FETCHABLE",
      400,
      `Source type "${row.sourceType}" does not support remote fetching.`
    );
  }

  const idempotencyKey = `source.fetch:${sourceId}`;

  // If a task is already queued/running for this source, deduplicate cleanly without cooldown error.
  const activeTask = sqlite
    .prepare(
      `SELECT id FROM background_tasks
       WHERE task_type = 'source.fetch'
         AND idempotency_key = ?
         AND status IN ('queued', 'running')
       LIMIT 1`
    )
    .get(idempotencyKey) as { id: string } | undefined;

  if (!activeTask && !options?.bypassCooldown) {
    const minCooldownSeconds = getMinCooldownSeconds(config);
    const minCooldownMs = minCooldownSeconds * 1000;

    const latestRun = sqlite
      .prepare(
        `SELECT started_at FROM source_runs
         WHERE source_id = ?
         ORDER BY started_at DESC
         LIMIT 1`
      )
      .get(sourceId) as { started_at: string } | undefined;

    const candidateTimestamps = [row.lastAttemptAt, latestRun?.started_at]
      .filter((t): t is string => Boolean(t))
      .map((t) => Date.parse(t))
      .filter((ms) => !Number.isNaN(ms));

    if (candidateTimestamps.length > 0) {
      const latestAttemptMs = Math.max(...candidateTimestamps);
      const elapsedMs = nowMs - latestAttemptMs;
      if (elapsedMs >= 0 && elapsedMs < minCooldownMs) {
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((minCooldownMs - elapsedMs) / 1000)
        );
        throw new SourceServiceError(
          "SOURCE_COOLDOWN_ACTIVE",
          429,
          `Source cooldown is active. Please wait ${retryAfterSeconds} second(s) before running again.`,
          { retryAfterSeconds, minCooldownSeconds }
        );
      }
    }
  }

  const result = enqueueTask(sqlite, {
    taskType: "source.fetch",
    payload: {
      sourceId,
      trigger: options?.trigger ?? "manual",
    },
    idempotencyKey,
    resourceType: "source",
    resourceId: sourceId,
    now,
  });

  return {
    task: result.task,
    taskId: result.task.id,
    deduplicated: result.deduplicated,
  };
}

export interface BulkSourceScanResult {
  enqueued: number;
  deduplicated: number;
  skipped: number;
  failed: Array<{ sourceId: string; error: string }>;
}

/**
 * Enqueues scans for every enabled, approved, fetchable source.
 *
 * `onlyDue` is used on app open to catch up stale sources without re-scanning
 * everything on every visit. `onlyDue: false` backs the explicit "Scan all"
 * action and bypasses the per-source cooldown.
 */
export function enqueueAllSourceRuns(
  sqlite: SqliteDatabase,
  options?: { onlyDue?: boolean; now?: Date }
): BulkSourceScanResult {
  const db = drizzle(sqlite, { schema });
  const now = options?.now ?? new Date();
  const nowMs = now.getTime();
  const rows = db
    .select({
      id: jobSources.id,
      sourceType: jobSources.sourceType,
      refreshIntervalMinutes: jobSources.refreshIntervalMinutes,
      lastAttemptAt: jobSources.lastAttemptAt,
    })
    .from(jobSources)
    .where(
      and(
        eq(jobSources.enabled, true),
        eq(jobSources.approvalStatus, "approved")
      )
    )
    .all();

  let enqueued = 0;
  let deduplicated = 0;
  let skipped = 0;
  const failed: Array<{ sourceId: string; error: string }> = [];

  for (const row of rows) {
    if (!FETCHABLE_SOURCE_TYPES.has(row.sourceType)) {
      skipped++;
      continue;
    }

    if (options?.onlyDue) {
      if (!row.lastAttemptAt) {
        // Due.
      } else {
        const lastAttemptMs = Date.parse(row.lastAttemptAt);
        const intervalMs =
          Math.max(1, row.refreshIntervalMinutes) * 60_000;
        if (
          Number.isFinite(lastAttemptMs) &&
          lastAttemptMs + intervalMs > nowMs
        ) {
          skipped++;
          continue;
        }
      }
    }

    try {
      const result = enqueueSourceRun(sqlite, row.id, {
        trigger: options?.onlyDue ? "startup_catchup" : "manual",
        now,
        bypassCooldown: !options?.onlyDue,
      });
      if (result.deduplicated) {
        deduplicated++;
      } else {
        enqueued++;
      }
    } catch (err) {
      failed.push({
        sourceId: row.id,
        error: err instanceof Error ? err.message : "Could not enqueue scan.",
      });
    }
  }

  return { enqueued, deduplicated, skipped, failed };
}

/**
 * Lists run history for a source ordered most-recent first.
 */
export function listSourceRuns(
  sourceId: string,
  options?: { limit?: number; offset?: number },
  db: AppDatabase = getDb()
) {
  const sourceExists = db
    .select({ id: jobSources.id })
    .from(jobSources)
    .where(eq(jobSources.id, sourceId))
    .get();

  if (!sourceExists) {
    throw new SourceServiceError(
      "SOURCE_NOT_FOUND",
      404,
      `Source not found: ${sourceId}`
    );
  }

  const limit = Math.max(1, Math.min(200, Math.floor(options?.limit ?? 50)));
  const offset = Math.max(0, Math.floor(options?.offset ?? 0));

  const runs = db
    .select()
    .from(sourceRuns)
    .where(eq(sourceRuns.sourceId, sourceId))
    .orderBy(desc(sourceRuns.startedAt), desc(sourceRuns.createdAt))
    .limit(limit)
    .offset(offset)
    .all();

  return runs.map((run) => ({
    ...run,
    isCompleteSnapshot: Boolean(run.isCompleteSnapshot),
    errorDetail: sanitizeSourceErrorText(run.errorDetail),
  }));
}

/**
 * Computes the next `enabled` and `healthState` transition after a source failure.
 * Automatically disables the source when `consecutiveFailures` reaches `autoDisableAfterFailures`.
 */
export function computeSourceFailureTransition(
  currentEnabled: boolean,
  nextFailures: number,
  autoDisableAfterFailures: number,
  retryable: boolean
): { enabled: boolean; healthState: SourceHealthState; autoDisabled: boolean } {
  const threshold = Math.max(1, Math.floor(autoDisableAfterFailures));
  if (nextFailures >= threshold) {
    return {
      enabled: false,
      healthState: "failing",
      autoDisabled: currentEnabled,
    };
  }
  if (!currentEnabled) {
    return {
      enabled: false,
      healthState: "paused",
      autoDisabled: false,
    };
  }
  return {
    enabled: true,
    healthState: !retryable || nextFailures >= 3 ? "failing" : "degraded",
    autoDisabled: false,
  };
}

/**
 * Records a source failure, incrementing `consecutiveFailures` and auto-disabling
 * the source when it hits `settings.discovery.autoDisableAfterFailures`.
 */
export function recordSourceFailure(
  sourceId: string,
  error: {
    errorCode?: string | null;
    errorMessage?: string | null;
    retryable?: boolean;
  },
  db: AppDatabase = getDb()
): SerializedSource {
  const existing = db
    .select()
    .from(jobSources)
    .where(eq(jobSources.id, sourceId))
    .get();

  if (!existing) {
    throw new SourceServiceError(
      "SOURCE_NOT_FOUND",
      404,
      `Source not found: ${sourceId}`
    );
  }

  const settings = getSettings(db);
  const nextFailures = existing.consecutiveFailures + 1;
  const transition = computeSourceFailureTransition(
    Boolean(existing.enabled),
    nextFailures,
    settings.discovery.autoDisableAfterFailures,
    error.retryable ?? true
  );
  const nowIso = new Date().toISOString();
  const safeDetail = sanitizeSourceErrorText(error.errorMessage ?? null);

  db.update(jobSources)
    .set({
      enabled: transition.enabled,
      consecutiveFailures: nextFailures,
      healthState: transition.healthState,
      lastAttemptAt: nowIso,
      lastErrorCode: error.errorCode ?? "FETCH_FAILED",
      lastErrorDetail: safeDetail,
      updatedAt: nowIso,
    })
    .where(eq(jobSources.id, sourceId))
    .run();

  const updated = db
    .select()
    .from(jobSources)
    .where(eq(jobSources.id, sourceId))
    .get()!;
  return serializeSourceRow(updated);
}

/**
 * Updates the approval status (and optional enabled toggle) for a discovered or manual job source.
 */
export function updateSourceApproval(
  sourceId: string,
  rawInput: UpdateSourceApprovalInput,
  db: AppDatabase = getDb()
): SerializedSource {
  const input = UpdateSourceApprovalSchema.parse(rawInput);

  const existing = db
    .select()
    .from(jobSources)
    .where(eq(jobSources.id, sourceId))
    .get();

  if (!existing) {
    throw new SourceServiceError(
      "SOURCE_NOT_FOUND",
      404,
      `Source not found: ${sourceId}`
    );
  }

  const existingConfig = parseConfigJson(existing.configJson);
  if (isArchivedConfig(existingConfig)) {
    throw new SourceServiceError(
      "SOURCE_ARCHIVED",
      409,
      "Archived sources cannot be modified."
    );
  }

  const nextEnabled =
    input.approvalStatus === "rejected"
      ? false
      : input.approvalStatus === "pending"
        ? input.enabled ?? false
        : input.enabled ?? true;

  let nextHealthState: SourceHealthState = existing.healthState;
  if (!nextEnabled) {
    nextHealthState = "paused";
  } else if (existing.healthState === "paused") {
    nextHealthState = existing.lastSuccessAt ? "healthy" : "untested";
  }

  const nowIso = new Date().toISOString();

  db.update(jobSources)
    .set({
      approvalStatus: input.approvalStatus,
      enabled: nextEnabled,
      healthState: nextHealthState,
      updatedAt: nowIso,
    })
    .where(eq(jobSources.id, sourceId))
    .run();

  const updated = db
    .select()
    .from(jobSources)
    .where(eq(jobSources.id, sourceId))
    .get()!;
  return serializeSourceRow(updated);
}

const AGGREGATOR_AND_RESTRICTED_DOMAINS = [
  "linkedin.com",
  "naukri.com",
  "indeed.com",
  "glassdoor.com",
  "remoteok.com",
  "remotive.com",
  "arbeitnow.com",
  "arbeitnow.nl",
  "arbeitnow.ch",
  "wellfound.com",
  "angel.co",
  "monster.com",
  "ziprecruiter.com",
  "simplyhired.com",
  "dice.com",
  "instahyre.com",
  "hirist.com",
  "cutshort.io",
] as const;

const TRACKING_PARAMS_SET = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
  "ref",
  "referrer",
  "source",
  "src",
  "gh_src",
  "fbclid",
  "gclid",
]);

const RESERVED_ATS_SLUGS = new Set([
  "embed",
  "v1",
  "v0",
  "assets",
  "static",
  "api",
  "jobs",
  "job_boards",
  "posting-api",
]);

/**
 * Returns true if the URL belongs to an aggregator or restricted job board domain
 * that must never be promoted as a company's original career portal.
 */
export function isNonOriginalCareerPortalUrl(url: string): boolean {
  if (isRestrictedAutomatedSourceUrl(url)) return true;
  const trimmed = url.trim();
  if (!trimmed) return false;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  const hostname = parsed.hostname.replace(/\.+$/, "").toLowerCase();
  if (!hostname) return false;

  return AGGREGATOR_AND_RESTRICTED_DOMAINS.some(
    (domain) => hostname === domain || hostname.endsWith(`.${domain}`)
  );
}

/**
 * Normalizes a portal URL into a stable `hostname + path` key for strict deduplication.
 */
export function normalizePortalHostPath(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  const host = parsed.hostname.replace(/^www\./i, "").replace(/\.+$/, "").toLowerCase();
  if (!host) return null;
  const cleanPath = parsed.pathname.replace(/\/+$/, "").toLowerCase();
  return cleanPath ? `${host}${cleanPath}` : host;
}

export interface ResolveCompanyCareerPortalInput {
  companyName: string;
  companyUrl?: string | null;
  applyUrl?: string | null;
  hintUrl?: string | null;
  fetchFn?: typeof fetch;
  lookup?: DnsLookupFn;
  timeoutMs?: number;
}

export interface ResolvedCareerPortal {
  sourceType: "greenhouse" | "lever" | "ashby" | "generic_career_page";
  sourceIdentifier: string | null;
  baseUrl: string;
  displayName: string;
  resolutionMethod:
    | "ats_url"
    | "ats_html_link"
    | "career_page_html"
    | "company_careers_guess";
}

interface AtsBoardCandidate {
  sourceType: "greenhouse" | "lever" | "ashby";
  slug: string;
  canonicalBaseUrl: string;
  probeUrl: string;
  label: string;
}

function extractAtsCandidateFromUrl(rawUrl: string): AtsBoardCandidate | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean);

  if (
    host === "boards.greenhouse.io" ||
    host === "job-boards.greenhouse.io"
  ) {
    const slug = segments[0]?.toLowerCase();
    if (slug && /^[a-z0-9_-]+$/i.test(slug) && !RESERVED_ATS_SLUGS.has(slug)) {
      return {
        sourceType: "greenhouse",
        slug,
        canonicalBaseUrl: `https://boards.greenhouse.io/${slug}`,
        probeUrl: `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs`,
        label: "Greenhouse",
      };
    }
  }

  if (
    host === "boards-api.greenhouse.io" &&
    segments[0] === "v1" &&
    segments[1] === "boards" &&
    segments[2]
  ) {
    const slug = segments[2].toLowerCase();
    if (/^[a-z0-9_-]+$/i.test(slug) && !RESERVED_ATS_SLUGS.has(slug)) {
      return {
        sourceType: "greenhouse",
        slug,
        canonicalBaseUrl: `https://boards.greenhouse.io/${slug}`,
        probeUrl: `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs`,
        label: "Greenhouse",
      };
    }
  }

  if (host === "jobs.lever.co") {
    const slug = segments[0]?.toLowerCase();
    if (slug && /^[a-z0-9_-]+$/i.test(slug) && !RESERVED_ATS_SLUGS.has(slug)) {
      return {
        sourceType: "lever",
        slug,
        canonicalBaseUrl: `https://jobs.lever.co/${slug}`,
        probeUrl: `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json&limit=1`,
        label: "Lever",
      };
    }
  }

  if (
    host === "api.lever.co" &&
    segments[0] === "v0" &&
    segments[1] === "postings" &&
    segments[2]
  ) {
    const slug = segments[2].toLowerCase();
    if (/^[a-z0-9_-]+$/i.test(slug) && !RESERVED_ATS_SLUGS.has(slug)) {
      return {
        sourceType: "lever",
        slug,
        canonicalBaseUrl: `https://jobs.lever.co/${slug}`,
        probeUrl: `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json&limit=1`,
        label: "Lever",
      };
    }
  }

  if (host === "jobs.ashbyhq.com") {
    const slug = segments[0]?.toLowerCase();
    if (slug && /^[a-z0-9_.-]+$/i.test(slug) && !RESERVED_ATS_SLUGS.has(slug)) {
      return {
        sourceType: "ashby",
        slug,
        canonicalBaseUrl: `https://jobs.ashbyhq.com/${slug}`,
        probeUrl: `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}`,
        label: "Ashby",
      };
    }
  }

  if (
    host === "api.ashbyhq.com" &&
    segments[0] === "posting-api" &&
    segments[1] === "job-board" &&
    segments[2]
  ) {
    const slug = segments[2].toLowerCase();
    if (/^[a-z0-9_.-]+$/i.test(slug) && !RESERVED_ATS_SLUGS.has(slug)) {
      return {
        sourceType: "ashby",
        slug,
        canonicalBaseUrl: `https://jobs.ashbyhq.com/${slug}`,
        probeUrl: `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}`,
        label: "Ashby",
      };
    }
  }

  return null;
}

async function probeAtsBoardLive(
  candidate: AtsBoardCandidate,
  options: {
    fetchFn?: typeof fetch;
    lookup?: DnsLookupFn;
    timeoutMs: number;
  }
): Promise<boolean> {
  try {
    const res = await safeFetchPublicUrl(candidate.probeUrl, {
      method: "GET",
      fetchImpl: options.fetchFn,
      lookup: options.lookup,
      timeoutMs: options.timeoutMs,
      maxBytes: 2 * 1024 * 1024,
      headers: {
        "User-Agent": DEFAULT_CONNECTOR_USER_AGENT,
        Accept: "application/json",
      },
    });
    if (res.status < 200 || res.status >= 300) {
      return false;
    }
    const parsed = JSON.parse(res.text()) as unknown;
    if (candidate.sourceType === "lever") {
      return Array.isArray(parsed);
    }
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      Array.isArray((parsed as { jobs?: unknown }).jobs)
    );
  } catch {
    return false;
  }
}

function cleanTrackingFromUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  for (const key of Array.from(parsed.searchParams.keys())) {
    if (TRACKING_PARAMS_SET.has(key.toLowerCase())) {
      parsed.searchParams.delete(key);
    }
  }
  parsed.hash = "";
  return parsed.toString().replace(/\/+$/, parsed.pathname === "/" ? "/" : "");
}

function canonicalizeCareerRootUrl(rawUrl: string): string {
  const cleaned = cleanTrackingFromUrl(rawUrl);
  const parsed = new URL(cleaned);
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.length >= 2) {
    const first = segments[0].toLowerCase();
    if (
      first === "careers" ||
      first === "career" ||
      first === "jobs" ||
      first === "openings" ||
      first === "positions"
    ) {
      // Normalize any nested job-detail or category path to the career root.
      // Individual job pages must never be promoted as a company portal.
      parsed.pathname = `/${first}`;
      parsed.search = "";
      return parsed.toString();
    }
  }
  return cleaned;
}

function isLikelyCareerPageUrl(
  rawUrl: string,
  companySlug: string,
  companyHost: string | null
): boolean {
  if (isNonOriginalCareerPortalUrl(rawUrl)) return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();
  const path = parsed.pathname.toLowerCase();

  if (host.startsWith("careers.") || host.startsWith("jobs.")) {
    return true;
  }
  if (
    /\/(careers?|jobs|openings|positions|work-with-us|join-us|join|opportunities)(\/|$)/i.test(
      path
    )
  ) {
    return true;
  }
  if (
    companyHost &&
    (host === companyHost || host.endsWith(`.${companyHost}`)) &&
    path.includes("career")
  ) {
    return true;
  }
  if (
    companySlug.length >= 3 &&
    host.includes(companySlug) &&
    (path.includes("career") || path.includes("job"))
  ) {
    return true;
  }
  return false;
}

function extractLinksFromHtml(html: string, baseUrl: string): string[] {
  const found = new Set<string>();
  const addCandidate = (raw: string | undefined) => {
    if (!raw) return;
    const trimmed = raw.trim();
    if (
      !trimmed ||
      trimmed.startsWith("#") ||
      trimmed.startsWith("mailto:") ||
      trimmed.startsWith("tel:") ||
      trimmed.startsWith("javascript:")
    ) {
      return;
    }
    try {
      const resolved = new URL(trimmed, baseUrl);
      if (resolved.protocol === "http:" || resolved.protocol === "https:") {
        found.add(resolved.toString());
      }
    } catch {
      // Ignore malformed hrefs
    }
  };

  for (const m of html.matchAll(/(?:href|content|src)\s*=\s*["']([^"']+)["']/gi)) {
    addCandidate(m[1]);
  }
  for (const m of html.matchAll(
    /https?:\/\/(?:boards\.greenhouse\.io|job-boards\.greenhouse\.io|jobs\.lever\.co|jobs\.ashbyhq\.com)\/[a-z0-9_.-]+(?:\/[a-z0-9_.-]*)*/gi
  )) {
    addCandidate(m[0]);
  }

  return Array.from(found);
}

/**
 * Resolves a company's original career portal (public Greenhouse/Lever/Ashby board
 * or the company's own `/careers` page) from an aggregator URL, apply URL, or company website.
 * Rejects localhost/private IPs via `validatePublicHttpUrl` and never fetches or promotes
 * restricted/aggregator domains (`linkedin.com`, `naukri.com`, `indeed.com`, `remotive.com`, etc.).
 */
export async function resolveCompanyCareerPortal(
  input: ResolveCompanyCareerPortalInput
): Promise<ResolvedCareerPortal | null> {
  const companyName = input.companyName.trim();
  if (!companyName) return null;

  const timeoutMs = input.timeoutMs ?? 8_000;
  const companySlug = normalizeCompanyName(companyName).replace(/\s+/g, "");
  const rawCandidates = [input.applyUrl, input.hintUrl, input.companyUrl]
    .map((v) => (typeof v === "string" ? v.trim() : ""))
    .filter(Boolean);

  const uniqueCandidates = Array.from(new Set(rawCandidates));
  const companyHost = (() => {
    if (!input.companyUrl) return null;
    try {
      return new URL(input.companyUrl.trim()).hostname
        .replace(/^www\./i, "")
        .toLowerCase();
    } catch {
      return null;
    }
  })();

  const safeFetchableUrls: string[] = [];

  for (const candidateUrl of uniqueCandidates) {
    if (isRestrictedAutomatedSourceUrl(candidateUrl)) {
      continue;
    }
    try {
      await validatePublicHttpUrl(candidateUrl, { lookup: input.lookup });
    } catch {
      continue;
    }

    const directAts = extractAtsCandidateFromUrl(candidateUrl);
    if (directAts) {
      const live = await probeAtsBoardLive(directAts, {
        fetchFn: input.fetchFn,
        lookup: input.lookup,
        timeoutMs,
      });
      if (live) {
        return {
          sourceType: directAts.sourceType,
          sourceIdentifier: directAts.slug,
          baseUrl: directAts.canonicalBaseUrl,
          displayName: `${companyName} (${directAts.label})`,
          resolutionMethod: "ats_url",
        };
      }
    }

    safeFetchableUrls.push(candidateUrl);
  }

  const probedAtsKeys = new Set<string>();
  const careerPageCandidates: string[] = [];

  for (const urlToInspect of safeFetchableUrls) {
    if (isRestrictedAutomatedSourceUrl(urlToInspect)) continue;
    let res;
    try {
      res = await safeFetchPublicUrl(urlToInspect, {
        method: "GET",
        fetchImpl: input.fetchFn,
        lookup: input.lookup,
        timeoutMs,
        maxBytes: 1024 * 1024,
        headers: {
          "User-Agent": DEFAULT_CONNECTOR_USER_AGENT,
          Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
        },
      });
    } catch {
      continue;
    }

    if (res.status < 200 || res.status >= 300) {
      continue;
    }

    const finalAts = extractAtsCandidateFromUrl(res.url);
    if (finalAts) {
      const key = `${finalAts.sourceType}:${finalAts.slug}`;
      if (!probedAtsKeys.has(key)) {
        probedAtsKeys.add(key);
        const live = await probeAtsBoardLive(finalAts, {
          fetchFn: input.fetchFn,
          lookup: input.lookup,
          timeoutMs,
        });
        if (live) {
          return {
            sourceType: finalAts.sourceType,
            sourceIdentifier: finalAts.slug,
            baseUrl: finalAts.canonicalBaseUrl,
            displayName: `${companyName} (${finalAts.label})`,
            resolutionMethod: "ats_url",
          };
        }
      }
    }

    const html = res.text();
    const links = extractLinksFromHtml(html, res.url);

    for (const link of links) {
      if (isRestrictedAutomatedSourceUrl(link)) continue;
      const ats = extractAtsCandidateFromUrl(link);
      if (ats) {
        const key = `${ats.sourceType}:${ats.slug}`;
        if (probedAtsKeys.has(key)) continue;
        probedAtsKeys.add(key);
        try {
          await validatePublicHttpUrl(ats.probeUrl, { lookup: input.lookup });
        } catch {
          continue;
        }
        const live = await probeAtsBoardLive(ats, {
          fetchFn: input.fetchFn,
          lookup: input.lookup,
          timeoutMs,
        });
        if (live) {
          return {
            sourceType: ats.sourceType,
            sourceIdentifier: ats.slug,
            baseUrl: ats.canonicalBaseUrl,
            displayName: `${companyName} (${ats.label})`,
            resolutionMethod: "ats_html_link",
          };
        }
      } else if (isLikelyCareerPageUrl(link, companySlug, companyHost)) {
        careerPageCandidates.push(link);
      }
    }

    if (isLikelyCareerPageUrl(res.url, companySlug, companyHost)) {
      const cleanRoot = canonicalizeCareerRootUrl(res.url);
      if (!isNonOriginalCareerPortalUrl(cleanRoot)) {
        return {
          sourceType: "generic_career_page",
          sourceIdentifier: normalizePortalHostPath(cleanRoot),
          baseUrl: cleanRoot,
          displayName: `${companyName} Careers`,
          resolutionMethod: "career_page_html",
        };
      }
    }
  }

  for (const cand of Array.from(new Set(careerPageCandidates))) {
    if (isNonOriginalCareerPortalUrl(cand)) continue;
    try {
      const res = await safeFetchPublicUrl(cand, {
        method: "GET",
        fetchImpl: input.fetchFn,
        lookup: input.lookup,
        timeoutMs,
        maxBytes: 512 * 1024,
        headers: {
          "User-Agent": DEFAULT_CONNECTOR_USER_AGENT,
          Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
        },
      });
      if (res.status >= 200 && res.status < 300 && !isNonOriginalCareerPortalUrl(res.url)) {
        const atsRedirect = extractAtsCandidateFromUrl(res.url);
        if (atsRedirect) {
          const live = await probeAtsBoardLive(atsRedirect, {
            fetchFn: input.fetchFn,
            lookup: input.lookup,
            timeoutMs,
          });
          if (live) {
            return {
              sourceType: atsRedirect.sourceType,
              sourceIdentifier: atsRedirect.slug,
              baseUrl: atsRedirect.canonicalBaseUrl,
              displayName: `${companyName} (${atsRedirect.label})`,
              resolutionMethod: "ats_html_link",
            };
          }
        }
        const cleanRoot = canonicalizeCareerRootUrl(res.url);
        return {
          sourceType: "generic_career_page",
          sourceIdentifier: normalizePortalHostPath(cleanRoot),
          baseUrl: cleanRoot,
          displayName: `${companyName} Careers`,
          resolutionMethod: "career_page_html",
        };
      }
    } catch {
      continue;
    }
  }

  if (input.companyUrl && !isNonOriginalCareerPortalUrl(input.companyUrl)) {
    try {
      const { url } = await validatePublicHttpUrl(input.companyUrl.trim(), {
        lookup: input.lookup,
      });
      for (const suffix of ["/careers", "/jobs"]) {
        const probeUrl = `${url.origin}${suffix}`;
        try {
          const res = await safeFetchPublicUrl(probeUrl, {
            method: "GET",
            fetchImpl: input.fetchFn,
            lookup: input.lookup,
            timeoutMs,
            maxBytes: 512 * 1024,
            headers: {
              "User-Agent": DEFAULT_CONNECTOR_USER_AGENT,
              Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
            },
          });
          if (
            res.status >= 200 &&
            res.status < 300 &&
            !isNonOriginalCareerPortalUrl(res.url)
          ) {
            const cleanRoot = canonicalizeCareerRootUrl(res.url);
            return {
              sourceType: "generic_career_page",
              sourceIdentifier: normalizePortalHostPath(cleanRoot),
              baseUrl: cleanRoot,
              displayName: `${companyName} Careers`,
              resolutionMethod: "company_careers_guess",
            };
          }
        } catch {
          continue;
        }
      }
    } catch {
      // Invalid or blocked companyUrl
    }
  }

  return null;
}

export interface UpsertDiscoveredCompanySourceResult {
  created: boolean;
  promoted: boolean;
  reason:
    | "created"
    | "already_exists"
    | "rejected"
    | "blocked_domain"
    | "scan_cap_reached"
    | "total_cap_reached";
  source: SerializedSource | null;
}

function resolveOrCreateCompanyRecord(
  companyName: string,
  portalBaseUrl: string,
  sourceType: ResolvedCareerPortal["sourceType"],
  db: AppDatabase
): string {
  const normalized = normalizeCompanyName(companyName) || companyName.trim().toLowerCase();
  const existing = db
    .select({ id: companies.id })
    .from(companies)
    .where(eq(companies.normalizedName, normalized))
    .get();
  if (existing) {
    return existing.id;
  }

  const nowIso = new Date().toISOString();
  const id = crypto.randomUUID();
  const website =
    sourceType === "generic_career_page"
      ? (() => {
          try {
            return new URL(portalBaseUrl).origin;
          } catch {
            return null;
          }
        })()
      : null;

  db.insert(companies)
    .values({
      id,
      canonicalName: companyName.trim(),
      normalizedName: normalized,
      website,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .run();

  return id;
}

function isUniqueConstraintError(err: unknown): boolean {
  return (
    err instanceof Error &&
    /UNIQUE constraint failed|SQLITE_CONSTRAINT/i.test(err.message)
  );
}

function findSourceByTypeAndIdentifier(
  db: AppDatabase,
  sourceType: SourceType,
  sourceIdentifier: string
): typeof jobSources.$inferSelect | null {
  return (
    db
      .select()
      .from(jobSources)
      .where(
        and(
          eq(jobSources.sourceType, sourceType),
          sql`lower(${jobSources.sourceIdentifier}) = ${sourceIdentifier.toLowerCase()}`
        )
      )
      .get() ?? null
  );
}

/**
 * When no explicit preference is supplied, reuse the matching watchlist entry's
 * `autoScan` setting so discovery never enables a source the user asked to keep
 * manual.
 */
function resolveWatchlistAutoScan(
  db: AppDatabase,
  companyName: string
): boolean {
  const normalized =
    normalizeCompanyName(companyName) || companyName.trim().toLowerCase();
  if (!normalized) return true;
  const watch = db
    .select({ autoScan: schema.companyWatchlist.autoScan })
    .from(schema.companyWatchlist)
    .where(eq(schema.companyWatchlist.normalizedCompanyName, normalized))
    .get();
  return watch ? Boolean(watch.autoScan) : true;
}

/**
 * Reuses an archived source instead of returning `source: null`, which would
 * leave the watchlist permanently unresolved because archived rows are hidden
 * from the default source list. Approval/failure/validator state is reset.
 */
function reactivateArchivedDiscoveredSource(params: {
  db: AppDatabase;
  row: typeof jobSources.$inferSelect;
  config: Record<string, unknown>;
  resolvedPortal: ResolvedCareerPortal;
  sourceIdentifier: string | null;
  normalizedUrl: string;
  autoScan: boolean;
  settings: AppSettings;
  nowIso: string;
}): UpsertDiscoveredCompanySourceResult {
  const {
    db,
    row,
    config,
    resolvedPortal,
    sourceIdentifier,
    normalizedUrl,
    autoScan,
    settings,
    nowIso,
  } = params;
  const autoEnable =
    autoScan && settings.discovery.promotionMode === "auto_enable";
  const minRule = SOURCE_REFRESH_RULES[resolvedPortal.sourceType].minMinutes;
  const refreshIntervalMinutes = Math.max(
    minRule,
    settings.discovery.defaultIntervalMinutes
  );
  const nextConfig: Record<string, unknown> = { ...config, archived: false };
  delete nextConfig.archivedAt;

  try {
    db.update(jobSources)
      .set({
        sourceType: resolvedPortal.sourceType,
        displayName: resolvedPortal.displayName,
        sourceIdentifier,
        baseUrl: normalizedUrl,
        configJson: JSON.stringify(nextConfig),
        enabled: autoEnable,
        refreshIntervalMinutes,
        approvalStatus: autoEnable ? "approved" : "pending",
        healthState: autoEnable ? "untested" : "paused",
        consecutiveFailures: 0,
        lastErrorCode: null,
        lastErrorDetail: null,
        lastAttemptAt: null,
        lastEtag: null,
        lastModified: null,
        updatedAt: nowIso,
      })
      .where(eq(jobSources.id, row.id))
      .run();
  } catch (err) {
    if (!isUniqueConstraintError(err)) throw err;
    const conflict = sourceIdentifier
      ? findSourceByTypeAndIdentifier(
          db,
          resolvedPortal.sourceType,
          sourceIdentifier
        )
      : null;
    return {
      created: false,
      promoted: false,
      reason: "already_exists",
      source: conflict ? serializeSourceRow(conflict) : null,
    };
  }

  const reactivated = db
    .select()
    .from(jobSources)
    .where(eq(jobSources.id, row.id))
    .get()!;
  return {
    created: false,
    promoted: false,
    reason: "already_exists",
    source: serializeSourceRow(reactivated),
  };
}

/**
 * Deduplicates and upserts a discovered company career portal into `job_sources`
 * with `origin = 'discovery_scan'`, promotion mode (`auto_enable` vs `pending`
 * review queue), and scan/total caps.
 *
 * `autoScan` reflects the watchlist preference for the company. When it is
 * false the discovered source is created disabled/pending (and an existing
 * discovered source is paused) instead of being enabled on a daily schedule.
 */
export function upsertDiscoveredCompanySource(params: {
  resolvedPortal: ResolvedCareerPortal;
  companyName: string;
  scanId?: string | null;
  settings?: AppSettings;
  db?: AppDatabase;
  autoScan?: boolean;
}): UpsertDiscoveredCompanySourceResult {
  const db = params.db ?? getDb();
  const settings = params.settings ?? getSettings(db);
  const { resolvedPortal, companyName } = params;
  const scanId = params.scanId ?? null;
  const autoScan =
    params.autoScan ?? resolveWatchlistAutoScan(db, companyName);
  const nowIso = new Date().toISOString();

  if (isNonOriginalCareerPortalUrl(resolvedPortal.baseUrl)) {
    return {
      created: false,
      promoted: false,
      reason: "blocked_domain",
      source: null,
    };
  }

  const normalizedUrl = validateSafeUrlSyntax(resolvedPortal.baseUrl)!;
  const sourceIdentifier =
    resolvedPortal.sourceIdentifier?.trim() ||
    normalizePortalHostPath(normalizedUrl);
  const incomingHostPath = normalizePortalHostPath(normalizedUrl);

  return db.transaction((tx) => {
    const allSources = tx.select().from(jobSources).all();
    for (const row of allSources) {
      const cfg = parseConfigJson(row.configJson);

      const sameTypeAndId =
        sourceIdentifier !== null &&
        row.sourceType === resolvedPortal.sourceType &&
        row.sourceIdentifier?.toLowerCase() === sourceIdentifier.toLowerCase();

      const rowHostPath = normalizePortalHostPath(row.baseUrl);
      const sameHostPath =
        incomingHostPath !== null &&
        rowHostPath !== null &&
        rowHostPath === incomingHostPath;

      if (sameTypeAndId || sameHostPath) {
        if (isArchivedConfig(cfg)) {
          return reactivateArchivedDiscoveredSource({
            db: tx as unknown as AppDatabase,
            row,
            config: cfg,
            resolvedPortal,
            sourceIdentifier,
            normalizedUrl,
            autoScan,
            settings,
            nowIso,
          });
        }

        if (!autoScan && row.origin === "discovery_scan") {
          tx.update(jobSources)
            .set({
              enabled: false,
              healthState: "paused",
              updatedAt: nowIso,
            })
            .where(eq(jobSources.id, row.id))
            .run();
          const paused = tx
            .select()
            .from(jobSources)
            .where(eq(jobSources.id, row.id))
            .get()!;
          return {
            created: false,
            promoted: false,
            reason:
              row.approvalStatus === "rejected" ? "rejected" : "already_exists",
            source: serializeSourceRow(paused),
          };
        }

        return {
          created: false,
          promoted: false,
          reason:
            row.approvalStatus === "rejected" ? "rejected" : "already_exists",
          source: serializeSourceRow(row),
        };
      }
    }

    if (scanId) {
      const scanCount = allSources.filter((s) => {
        const cfg = parseConfigJson(s.configJson);
        return !isArchivedConfig(cfg) && s.discoveredViaScanId === scanId;
      }).length;
      if (scanCount >= settings.discovery.maxNewSourcesPerScan) {
        return {
          created: false,
          promoted: false,
          reason: "scan_cap_reached",
          source: null,
        };
      }
    }

    const autoTotalCount = allSources.filter((s) => {
      const cfg = parseConfigJson(s.configJson);
      return (
        !isArchivedConfig(cfg) &&
        s.origin === "discovery_scan" &&
        s.approvalStatus !== "rejected"
      );
    }).length;
    if (autoTotalCount >= settings.discovery.maxAutoSourcesTotal) {
      return {
        created: false,
        promoted: false,
        reason: "total_cap_reached",
        source: null,
      };
    }

    const autoEnable =
      autoScan && settings.discovery.promotionMode === "auto_enable";
    const minRule = SOURCE_REFRESH_RULES[resolvedPortal.sourceType].minMinutes;
    const refreshIntervalMinutes = Math.max(
      minRule,
      settings.discovery.defaultIntervalMinutes
    );
    const companyId = resolveOrCreateCompanyRecord(
      companyName,
      normalizedUrl,
      resolvedPortal.sourceType,
      tx as unknown as AppDatabase
    );
    const id = crypto.randomUUID();

    try {
      tx.insert(jobSources)
        .values({
          id,
          sourceType: resolvedPortal.sourceType,
          displayName: resolvedPortal.displayName,
          companyId,
          sourceIdentifier,
          baseUrl: normalizedUrl,
          configJson: JSON.stringify({
            archived: false,
            resolutionMethod: resolvedPortal.resolutionMethod,
          }),
          enabled: autoEnable,
          refreshIntervalMinutes,
          healthState: autoEnable ? "untested" : "paused",
          consecutiveFailures: 0,
          origin: "discovery_scan",
          discoveredViaScanId: scanId,
          approvalStatus: autoEnable ? "approved" : "pending",
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();
    } catch (err) {
      // Another discovery/watchlist run may have inserted the same
      // (type, identifier) between our in-transaction scan and this insert.
      if (!isUniqueConstraintError(err) || !sourceIdentifier) throw err;
      const raced = findSourceByTypeAndIdentifier(
        tx as unknown as AppDatabase,
        resolvedPortal.sourceType,
        sourceIdentifier
      );
      if (!raced) throw err;
      return {
        created: false,
        promoted: false,
        reason:
          raced.approvalStatus === "rejected" ? "rejected" : "already_exists",
        source: serializeSourceRow(raced),
      };
    }

    const createdRow = tx
      .select()
      .from(jobSources)
      .where(eq(jobSources.id, id))
      .get()!;

    return {
      created: true,
      promoted: true,
      reason: "created",
      source: serializeSourceRow(createdRow),
    };
  });
}
