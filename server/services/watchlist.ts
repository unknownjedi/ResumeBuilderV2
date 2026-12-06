import crypto from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, type AppDatabase } from "../db/client";
import { jobSources } from "../db/schema/jobs";
import {
  companyWatchlist,
  type WatchlistStatus,
} from "../db/schema/ops";
import type { DnsLookupFn } from "../security/ssrf";
import { normalizeCompanyName } from "./jobs";
import { getSettings, type AppSettings } from "./settings";
import {
  getSourceById,
  resolveCompanyCareerPortal,
  upsertDiscoveredCompanySource,
  type SerializedSource,
} from "./sources";

export class WatchlistServiceError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = "WatchlistServiceError";
    this.code = code;
    this.status = status;
  }
}

function nullableTrimmedString(maxLength: number) {
  return z
    .union([z.string().trim().max(maxLength), z.null()])
    .optional()
    .transform((value) => {
      if (value === undefined) return undefined;
      if (value === null || value === "") return null;
      return value;
    });
}

function safeHttpUrl(value: string | null): string | null {
  if (!value) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new WatchlistServiceError(
      "VALIDATION_ERROR",
      400,
      "Website must be a valid HTTP or HTTPS URL."
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new WatchlistServiceError(
      "VALIDATION_ERROR",
      400,
      "Website must use http or https."
    );
  }
  if (parsed.username || parsed.password) {
    throw new WatchlistServiceError(
      "VALIDATION_ERROR",
      400,
      "Website must not include embedded credentials."
    );
  }
  return parsed.toString();
}

export const CreateWatchlistSchema = z
  .object({
    companyName: z
      .string()
      .trim()
      .min(1, "Company name is required.")
      .max(200),
    website: nullableTrimmedString(2048),
    autoScan: z.boolean().optional().default(true),
    notes: nullableTrimmedString(4000),
  })
  .strict();

export type CreateWatchlistInput = z.input<typeof CreateWatchlistSchema>;

export const UpdateWatchlistSchema = z
  .object({
    companyName: z.string().trim().min(1).max(200).optional(),
    website: nullableTrimmedString(2048),
    autoScan: z.boolean().optional(),
    notes: nullableTrimmedString(4000),
  })
  .strict();

export type UpdateWatchlistInput = z.input<typeof UpdateWatchlistSchema>;

export interface WatchlistRecord {
  id: string;
  companyName: string;
  normalizedCompanyName: string;
  website: string | null;
  scheduleId: string | null;
  sourceId: string | null;
  status: WatchlistStatus;
  autoScan: boolean;
  notes: string | null;
  lastResolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  source: SerializedSource | null;
}

/**
 * Normalizes a company name for deterministic watchlist deduplication.
 */
export function normalizeWatchlistCompanyName(name: string): string {
  const normalized = normalizeCompanyName(name);
  return normalized || name.trim().toLowerCase();
}

function serializeWatchlistRow(
  row: typeof companyWatchlist.$inferSelect,
  source: SerializedSource | null
): WatchlistRecord {
  return {
    id: row.id,
    companyName: row.companyName,
    normalizedCompanyName: row.normalizedCompanyName,
    website: row.website,
    scheduleId: row.scheduleId,
    sourceId: row.sourceId,
    status: row.status,
    autoScan: Boolean(row.autoScan),
    notes: row.notes,
    lastResolvedAt: row.lastResolvedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    source,
  };
}

export function listWatchlist(db: AppDatabase = getDb()): WatchlistRecord[] {
  const rows = db
    .select()
    .from(companyWatchlist)
    .orderBy(asc(companyWatchlist.companyName))
    .all();
  return rows.map((row) =>
    serializeWatchlistRow(row, row.sourceId ? getSourceById(row.sourceId, db) : null)
  );
}

export function getWatchlistEntry(
  id: string,
  db: AppDatabase = getDb()
): WatchlistRecord | null {
  const row = db
    .select()
    .from(companyWatchlist)
    .where(eq(companyWatchlist.id, id))
    .get();
  if (!row) return null;
  return serializeWatchlistRow(
    row,
    row.sourceId ? getSourceById(row.sourceId, db) : null
  );
}

export function createWatchlistEntry(
  rawInput: unknown,
  db: AppDatabase = getDb()
): WatchlistRecord {
  const input = CreateWatchlistSchema.parse(rawInput);
  const normalized = normalizeWatchlistCompanyName(input.companyName);
  if (!normalized) {
    throw new WatchlistServiceError(
      "INVALID_COMPANY",
      400,
      "Company name must contain at least one letter or digit."
    );
  }

  const existing = db
    .select()
    .from(companyWatchlist)
    .where(eq(companyWatchlist.normalizedCompanyName, normalized))
    .get();
  if (existing) {
    return serializeWatchlistRow(
      existing,
      existing.sourceId ? getSourceById(existing.sourceId, db) : null
    );
  }

  const nowIso = new Date().toISOString();
  const row: typeof companyWatchlist.$inferInsert = {
    id: crypto.randomUUID(),
    companyName: input.companyName,
    normalizedCompanyName: normalized,
    website: safeHttpUrl(input.website ?? null),
    scheduleId: null,
    sourceId: null,
    status: "pending",
    autoScan: input.autoScan ?? true,
    notes: input.notes ?? null,
    lastResolvedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  db.insert(companyWatchlist).values(row).run();

  return serializeWatchlistRow(row as typeof companyWatchlist.$inferSelect, null);
}

export function updateWatchlistEntry(
  id: string,
  rawInput: unknown,
  db: AppDatabase = getDb()
): WatchlistRecord {
  const input = UpdateWatchlistSchema.parse(rawInput);
  const existing = db
    .select()
    .from(companyWatchlist)
    .where(eq(companyWatchlist.id, id))
    .get();
  if (!existing) {
    throw new WatchlistServiceError(
      "WATCHLIST_NOT_FOUND",
      404,
      `Watchlist company not found: ${id}`
    );
  }

  const nextCompanyName = input.companyName ?? existing.companyName;
  const nextNormalized =
    input.companyName !== undefined
      ? normalizeWatchlistCompanyName(input.companyName)
      : existing.normalizedCompanyName;

  if (nextNormalized !== existing.normalizedCompanyName) {
    const duplicate = db
      .select({ id: companyWatchlist.id })
      .from(companyWatchlist)
      .where(eq(companyWatchlist.normalizedCompanyName, nextNormalized))
      .get();
    if (duplicate && duplicate.id !== id) {
      throw new WatchlistServiceError(
        "WATCHLIST_ALREADY_EXISTS",
        409,
        "Another watchlist entry already uses this company name."
      );
    }
  }

  const nowIso = new Date().toISOString();
  db.update(companyWatchlist)
    .set({
      companyName: nextCompanyName,
      normalizedCompanyName: nextNormalized,
      website:
        input.website !== undefined
          ? safeHttpUrl(input.website)
          : existing.website,
      autoScan:
        input.autoScan !== undefined ? input.autoScan : Boolean(existing.autoScan),
      notes: input.notes !== undefined ? input.notes : existing.notes,
      updatedAt: nowIso,
    })
    .where(eq(companyWatchlist.id, id))
    .run();

  return getWatchlistEntry(id, db)!;
}

/**
 * Removes the watchlist row. The resolved job source is intentionally preserved
 * (and not disabled) so the user keeps its job history and scheduling.
 */
export function deleteWatchlistEntry(
  id: string,
  db: AppDatabase = getDb()
): { deleted: boolean; id: string; sourceId: string | null } {
  const existing = db
    .select()
    .from(companyWatchlist)
    .where(eq(companyWatchlist.id, id))
    .get();
  if (!existing) {
    throw new WatchlistServiceError(
      "WATCHLIST_NOT_FOUND",
      404,
      `Watchlist company not found: ${id}`
    );
  }
  db.delete(companyWatchlist).where(eq(companyWatchlist.id, id)).run();
  return { deleted: true, id, sourceId: existing.sourceId ?? null };
}

export interface ResolveWatchlistOptions {
  fetchFn?: typeof fetch;
  lookup?: DnsLookupFn;
  timeoutMs?: number;
  db?: AppDatabase;
  now?: Date;
}

export interface ResolveWatchlistResult {
  entry: WatchlistRecord;
  resolved: boolean;
  message: string;
  source: SerializedSource | null;
}

function watchlistSettings(settings: AppSettings): AppSettings {
  return {
    ...settings,
    discovery: {
      ...settings.discovery,
      maxAutoSourcesTotal: Number.MAX_SAFE_INTEGER,
      maxNewSourcesPerScan: Number.MAX_SAFE_INTEGER,
      promotionMode: "auto_enable",
      defaultIntervalMinutes: Math.max(
        settings.discovery.defaultIntervalMinutes,
        1440
      ),
    },
  };
}

/**
 * Resolves a target company's original career portal and attaches/creates a
 * daily-refreshing job source. Retries are safe and idempotent.
 */
export async function resolveWatchlistEntry(
  id: string,
  options: ResolveWatchlistOptions = {}
): Promise<ResolveWatchlistResult> {
  const db = options.db ?? getDb();
  const existing = db
    .select()
    .from(companyWatchlist)
    .where(eq(companyWatchlist.id, id))
    .get();
  if (!existing) {
    throw new WatchlistServiceError(
      "WATCHLIST_NOT_FOUND",
      404,
      `Watchlist company not found: ${id}`
    );
  }

  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const settings = watchlistSettings(getSettings(db));

  let resolvedPortal = null;
  try {
    resolvedPortal = await resolveCompanyCareerPortal({
      companyName: existing.companyName,
      companyUrl: existing.website,
      fetchFn: options.fetchFn,
      lookup: options.lookup,
      timeoutMs: options.timeoutMs ?? 8_000,
    });
  } catch {
    resolvedPortal = null;
  }

  if (!resolvedPortal) {
    db.update(companyWatchlist)
      .set({
        status: "failed",
        lastResolvedAt: nowIso,
        updatedAt: nowIso,
      })
      .where(eq(companyWatchlist.id, id))
      .run();
    return {
      entry: getWatchlistEntry(id, db)!,
      resolved: false,
      message:
        "No public career portal could be resolved. Add the company's careers or ATS board URL and try again.",
      source: null,
    };
  }

  const upsert = upsertDiscoveredCompanySource({
    resolvedPortal,
    companyName: existing.companyName,
    scanId: null,
    settings,
    db,
  });

  if (!upsert.source) {
    db.update(companyWatchlist)
      .set({
        status: "failed",
        lastResolvedAt: nowIso,
        updatedAt: nowIso,
      })
      .where(eq(companyWatchlist.id, id))
      .run();
    return {
      entry: getWatchlistEntry(id, db)!,
      resolved: false,
      message: `Career portal found but could not be attached (${upsert.reason}).`,
      source: null,
    };
  }

  if (existing.autoScan) {
    const ruleMinutes = Math.max(upsert.source.minRefreshIntervalMinutes, 1440);
    db.update(jobSources)
      .set({
        enabled: true,
        approvalStatus: "approved",
        refreshIntervalMinutes: Math.max(
          upsert.source.refreshIntervalMinutes,
          ruleMinutes
        ),
        updatedAt: nowIso,
      })
      .where(eq(jobSources.id, upsert.source.id))
      .run();
  }

  db.update(companyWatchlist)
    .set({
      sourceId: upsert.source.id,
      status: "resolved",
      lastResolvedAt: nowIso,
      updatedAt: nowIso,
    })
    .where(eq(companyWatchlist.id, id))
    .run();

  const entry = getWatchlistEntry(id, db)!;
  return {
    entry,
    resolved: true,
    message: `Resolved ${resolvedPortal.displayName}.`,
    source: entry.source,
  };
}
