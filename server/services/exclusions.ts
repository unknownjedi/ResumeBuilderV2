import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, type AppDatabase } from "../db/client";
import {
  EXCLUSION_KINDS,
  searchProfileExclusions,
  type ExclusionKind,
} from "../db/schema/ops";

export class ExclusionServiceError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = "ExclusionServiceError";
    this.code = code;
    this.status = status;
  }
}

export interface ExclusionRecord {
  id: string;
  searchProfileId: string;
  kind: ExclusionKind;
  value: string;
  normalizedValue: string;
  enabled: boolean;
  createdAt: string;
}

export interface ExclusionJobShape {
  title?: string | null;
  companyName?: string | null;
  locationText?: string | null;
  descriptionText?: string | null;
  language?: string | null;
  sourceId?: string | null;
}

export interface ExclusionHit {
  kind: ExclusionKind;
  value: string;
  reason: string;
}

export const CreateExclusionSchema = z
  .object({
    kind: z.enum(EXCLUSION_KINDS),
    value: z.string().trim().min(1, "Exclusion value is required.").max(200),
    enabled: z.boolean().optional().default(true),
  })
  .strict();

export const UpdateExclusionSchema = z
  .object({
    kind: z.enum(EXCLUSION_KINDS).optional(),
    value: z.string().trim().min(1).max(200).optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

/**
 * Normalizes an exclusion value for stable comparisons.
 *
 * Uses Unicode-aware normalization (NFKC) and keeps letters/numbers from any
 * script, so non-Latin rules ("データ", "工程师", "мéнеджер") survive instead of
 * collapsing to an empty string.
 */
export function normalizeExclusionValue(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}+#. ]/gu, " ")
    .replace(/(^|\s)\./g, " ")
    .replace(/\.(?=\s|$)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function containsNormalized(haystack: string | null | undefined, needle: string): boolean {
  if (!haystack) return false;
  const normalized = normalizeExclusionValue(haystack);
  if (!normalized) return false;
  // Word-boundary-ish match: avoid "java" matching "javascript".
  const padded = ` ${normalized} `;
  const target = ` ${needle} `;
  if (padded.includes(target) || normalized === needle) {
    return true;
  }
  // Scripts that do not separate words with spaces (CJK, Thai, ...) cannot be
  // matched with whitespace padding; fall back to a direct substring match for
  // non-ASCII needles. ASCII rules keep the stricter token boundary above.
  return /[^\x00-\x7F]/.test(needle) && normalized.includes(needle);
}

export function listExclusions(
  searchProfileId: string,
  db: AppDatabase = getDb()
): ExclusionRecord[] {
  const rows = db
    .select()
    .from(searchProfileExclusions)
    .where(eq(searchProfileExclusions.searchProfileId, searchProfileId))
    .orderBy(asc(searchProfileExclusions.kind), asc(searchProfileExclusions.value))
    .all();
  return rows.map((row) => ({ ...row, enabled: Boolean(row.enabled) }));
}

export function listEnabledExclusions(
  searchProfileId: string,
  db: AppDatabase = getDb()
): ExclusionRecord[] {
  return listExclusions(searchProfileId, db).filter((row) => row.enabled);
}

export function createExclusion(
  searchProfileId: string,
  rawInput: unknown,
  db: AppDatabase = getDb(),
  now: () => Date = () => new Date()
): ExclusionRecord {
  const input = CreateExclusionSchema.parse(rawInput);
  const normalizedValue = normalizeExclusionValue(input.value);
  if (!normalizedValue) {
    throw new ExclusionServiceError(
      "INVALID_EXCLUSION",
      400,
      "Exclusion value must contain at least one letter or digit."
    );
  }
  const existing = db
    .select()
    .from(searchProfileExclusions)
    .where(
      and(
        eq(searchProfileExclusions.searchProfileId, searchProfileId),
        eq(searchProfileExclusions.kind, input.kind),
        eq(searchProfileExclusions.normalizedValue, normalizedValue)
      )
    )
    .get();
  if (existing) {
    // Creating a rule that already exists should be idempotent, but a disabled
    // duplicate must not silently stay inactive: re-enable it explicitly.
    if (input.enabled && !existing.enabled) {
      db.update(searchProfileExclusions)
        .set({ enabled: true, value: input.value })
        .where(eq(searchProfileExclusions.id, existing.id))
        .run();
      const reenabled = db
        .select()
        .from(searchProfileExclusions)
        .where(eq(searchProfileExclusions.id, existing.id))
        .get();
      return { ...reenabled!, enabled: Boolean(reenabled!.enabled) };
    }
    return { ...existing, enabled: Boolean(existing.enabled) };
  }
  const nowIso = now().toISOString();
  const row: typeof searchProfileExclusions.$inferInsert = {
    id: crypto.randomUUID(),
    searchProfileId,
    kind: input.kind,
    value: input.value,
    normalizedValue,
    enabled: input.enabled,
    createdAt: nowIso,
  };
  db.insert(searchProfileExclusions).values(row).run();
  return { ...row, enabled: Boolean(row.enabled) } as ExclusionRecord;
}

export function updateExclusion(
  searchProfileId: string,
  exclusionId: string,
  rawInput: unknown,
  db: AppDatabase = getDb()
): ExclusionRecord {
  const input = UpdateExclusionSchema.parse(rawInput);
  const existing = db
    .select()
    .from(searchProfileExclusions)
    .where(
      and(
        eq(searchProfileExclusions.id, exclusionId),
        eq(searchProfileExclusions.searchProfileId, searchProfileId)
      )
    )
    .get();
  if (!existing) {
    throw new ExclusionServiceError(
      "EXCLUSION_NOT_FOUND",
      404,
      `Exclusion rule not found: ${exclusionId}`
    );
  }
  const nextValue = input.value ?? existing.value;
  const nextKind = input.kind ?? existing.kind;
  const normalizedValue =
    input.value !== undefined
      ? normalizeExclusionValue(input.value)
      : existing.normalizedValue;
  if (!normalizedValue) {
    throw new ExclusionServiceError(
      "INVALID_EXCLUSION",
      400,
      "Exclusion value must contain at least one letter or digit."
    );
  }

  // Re-check uniqueness before writing so the unique index never surfaces as a
  // generic 500. Renaming a rule onto an existing rule is a clear conflict.
  const duplicate = db
    .select({ id: searchProfileExclusions.id })
    .from(searchProfileExclusions)
    .where(
      and(
        eq(searchProfileExclusions.searchProfileId, searchProfileId),
        eq(searchProfileExclusions.kind, nextKind),
        eq(searchProfileExclusions.normalizedValue, normalizedValue)
      )
    )
    .get();
  if (duplicate && duplicate.id !== exclusionId) {
    throw new ExclusionServiceError(
      "EXCLUSION_ALREADY_EXISTS",
      409,
      "An exclusion rule with this kind and value already exists."
    );
  }

  db.update(searchProfileExclusions)
    .set({
      kind: nextKind,
      value: nextValue,
      normalizedValue,
      enabled:
        input.enabled === undefined
          ? existing.enabled
          : input.enabled,
    })
    .where(eq(searchProfileExclusions.id, exclusionId))
    .run();
  const updated = db
    .select()
    .from(searchProfileExclusions)
    .where(eq(searchProfileExclusions.id, exclusionId))
    .get();
  return { ...updated!, enabled: Boolean(updated!.enabled) };
}

export function deleteExclusion(
  searchProfileId: string,
  exclusionId: string,
  db: AppDatabase = getDb()
): boolean {
  const existing = db
    .select({ id: searchProfileExclusions.id })
    .from(searchProfileExclusions)
    .where(
      and(
        eq(searchProfileExclusions.id, exclusionId),
        eq(searchProfileExclusions.searchProfileId, searchProfileId)
      )
    )
    .get();
  if (!existing) return false;
  db.delete(searchProfileExclusions)
    .where(eq(searchProfileExclusions.id, exclusionId))
    .run();
  return true;
}

export function findExclusionHit(
  exclusions: readonly ExclusionRecord[],
  job: ExclusionJobShape
): ExclusionHit | null {
  for (const rule of exclusions) {
    if (!rule.enabled) continue;
    const needle = rule.normalizedValue;
    switch (rule.kind) {
      case "title":
        if (containsNormalized(job.title, needle)) {
          return { kind: rule.kind, value: rule.value, reason: `Title matches “${rule.value}”` };
        }
        break;
      case "keyword":
        if (
          containsNormalized(job.title, needle) ||
          containsNormalized(job.descriptionText, needle)
        ) {
          return { kind: rule.kind, value: rule.value, reason: `Mentions “${rule.value}”` };
        }
        break;
      case "company":
        if (containsNormalized(job.companyName, needle)) {
          return { kind: rule.kind, value: rule.value, reason: `Company matches “${rule.value}”` };
        }
        break;
      case "location":
        if (containsNormalized(job.locationText, needle)) {
          return { kind: rule.kind, value: rule.value, reason: `Location matches “${rule.value}”` };
        }
        break;
      case "language":
        if (
          job.language &&
          normalizeExclusionValue(job.language) === needle
        ) {
          return { kind: rule.kind, value: rule.value, reason: `Language is “${rule.value}”` };
        }
        break;
      case "source":
        if (job.sourceId && job.sourceId === rule.value) {
          return { kind: rule.kind, value: rule.value, reason: "Source is excluded" };
        }
        break;
    }
  }
  return null;
}

/**
 * Loads the active rules once and returns a fast predicate. Callers that scan
 * many jobs should reuse the returned function.
 */
export function buildExclusionMatcher(
  searchProfileId: string | null | undefined,
  db: AppDatabase = getDb()
): (job: ExclusionJobShape) => ExclusionHit | null {
  if (!searchProfileId) return () => null;
  const rules = listEnabledExclusions(searchProfileId, db);
  if (rules.length === 0) return () => null;
  return (job) => findExclusionHit(rules, job);
}

/** Convenience for one-off checks (creates a matcher per call). */
export function jobIsExcluded(
  searchProfileId: string | null | undefined,
  job: ExclusionJobShape,
  db: AppDatabase = getDb()
): ExclusionHit | null {
  return buildExclusionMatcher(searchProfileId, db)(job);
}

export function exclusionKindLabel(kind: ExclusionKind): string {
  switch (kind) {
    case "title":
      return "Title";
    case "keyword":
      return "Keyword";
    case "company":
      return "Company";
    case "location":
      return "Location";
    case "source":
      return "Source";
    case "language":
      return "Language";
  }
}
