import crypto from "node:crypto";
import { and, asc, desc, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { getDb, type AppDatabase } from "../db/client";
import {
  detectSkillsInText,
  expandSkillAliases,
  textContainsSkillAlias,
} from "../ai/workflows/analyze-job";
import {
  BULLET_VARIANT_PARENT_TYPES,
  PERSONA_ITEM_TYPES,
  VERIFICATION_STATUSES,
  achievements,
  bulletVariants,
  careerPersonaItems,
  careerPersonas,
  certifications,
  education,
  evidenceLinks,
  experiences,
  languages,
  projects,
  skills,
  type BulletVariantParentType,
  type PersonaItemType,
  type VerificationStatus,
} from "../db/schema/career";
import { getFullCareerProfile, type FullCareerProfile } from "./profile";

export class PersonaServiceError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = "PersonaServiceError";
    this.code = code;
    this.status = status;
  }
}

export const BulletVariantParentTypeSchema = z.enum(BULLET_VARIANT_PARENT_TYPES);
export const PersonaItemTypeSchema = z.enum(PERSONA_ITEM_TYPES);
export const PersonaVerificationStatusSchema = z.enum(VERIFICATION_STATUSES);

function nullableTrimmedString(maxLength: number) {
  return z
    .union([z.string().trim().max(maxLength), z.null()])
    .optional()
    .transform((val) => {
      if (val === undefined) return undefined;
      if (val === null || val === "") return null;
      return val;
    });
}

const StringArraySchema = z
  .array(z.string().trim().min(1).max(120))
  .max(100)
  .transform((items) => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of items) {
      const key = item.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(item);
      }
    }
    return out;
  });

export const PersonaCreateSchema = z
  .object({
    name: z.string().trim().min(1, "Persona name is required.").max(120),
    slug: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/i, "Slug must be alphanumeric with hyphens.")
      .optional(),
    isDefault: z.boolean().optional().default(false),
    customHeadline: nullableTrimmedString(300),
    customSummary: nullableTrimmedString(4000),
    targetRoleFocus: nullableTrimmedString(200),
    preferredSectionOrder: StringArraySchema.optional().default([]),
    defaultTemplateSettings: z.record(z.string(), z.unknown()).optional().default({}),
    enabled: z.boolean().optional().default(true),
  })
  .strict();

export type PersonaCreateInput = z.input<typeof PersonaCreateSchema>;

export const PersonaUpdateSchema = z
  .object({
    name: z.string().trim().min(1, "Persona name cannot be empty.").max(120).optional(),
    slug: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/i, "Slug must be alphanumeric with hyphens.")
      .optional(),
    isDefault: z.boolean().optional(),
    customHeadline: nullableTrimmedString(300),
    customSummary: nullableTrimmedString(4000),
    targetRoleFocus: nullableTrimmedString(200),
    preferredSectionOrder: StringArraySchema.optional(),
    defaultTemplateSettings: z.record(z.string(), z.unknown()).optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

export type PersonaUpdateInput = z.input<typeof PersonaUpdateSchema>;

export const PersonaItemInputSchema = z
  .object({
    itemType: PersonaItemTypeSchema,
    itemId: z.string().trim().min(1, "Item ID is required.").max(128),
    included: z.boolean().optional().default(true),
    preferredVariantId: z
      .union([z.string().trim().min(1).max(128), z.null()])
      .optional()
      .default(null),
    sortOrder: z.number().int().min(0).max(100000).optional().default(0),
    priorityBoost: z.number().finite().min(-100).max(100).optional().default(0),
  })
  .strict();

export const PersonaItemsPutSchema = z
  .object({
    items: z.array(PersonaItemInputSchema).max(500),
  })
  .strict();

export type PersonaItemsPutInput = z.input<typeof PersonaItemsPutSchema>;

export const BulletVariantCreateSchema = z
  .object({
    parentType: BulletVariantParentTypeSchema,
    parentId: z.string().trim().min(1, "Parent ID is required.").max(128),
    variantLabel: z.string().trim().min(1, "Variant label is required.").max(120),
    text: z.string().trim().min(1, "Variant text is required.").max(4000),
    focusTags: StringArraySchema.optional().default([]),
    verificationStatus: PersonaVerificationStatusSchema.optional().default("verified"),
  })
  .strict();

export type BulletVariantCreateInput = z.input<typeof BulletVariantCreateSchema>;

export const BulletVariantUpdateSchema = z
  .object({
    variantLabel: z.string().trim().min(1, "Variant label cannot be empty.").max(120).optional(),
    text: z.string().trim().min(1, "Variant text cannot be empty.").max(4000).optional(),
    focusTags: StringArraySchema.optional(),
    verificationStatus: PersonaVerificationStatusSchema.optional(),
  })
  .strict();

export type BulletVariantUpdateInput = z.input<typeof BulletVariantUpdateSchema>;

export interface CareerPersonaRecord {
  id: string;
  slug: string;
  name: string;
  isDefault: boolean;
  customHeadline: string | null;
  customSummary: string | null;
  targetRoleFocus: string | null;
  preferredSectionOrder: string[];
  defaultTemplateSettings: Record<string, unknown>;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CareerPersonaItemRecord {
  id: string;
  personaId: string;
  itemType: PersonaItemType;
  itemId: string;
  included: boolean;
  preferredVariantId: string | null;
  sortOrder: number;
  priorityBoost: number;
}

export interface ResolvedPersonaItem {
  itemType: PersonaItemType;
  itemId: string;
  included: boolean;
  preferredVariantId: string | null;
  preferredVariantText: string | null;
  sortOrder: number;
  priorityBoost: number;
  inherited: boolean;
}

export interface PersonaDetailRecord extends CareerPersonaRecord {
  items: CareerPersonaItemRecord[];
  resolvedItems: ResolvedPersonaItem[];
  effectiveHeadline: string | null;
  effectiveSummary: string | null;
}

export interface BulletVariantRecord {
  id: string;
  parentType: BulletVariantParentType;
  parentId: string;
  variantLabel: string;
  text: string;
  focusTags: string[];
  verificationStatus: VerificationStatus;
  createdAt: string;
  updatedAt: string;
}

export type BulletAuditIssueKind =
  | "generic_verb"
  | "missing_quantification"
  | "near_duplicate";

export interface BulletAuditFinding {
  id: string;
  parentType: BulletVariantParentType;
  parentId: string;
  parentLabel: string;
  bulletText: string;
  issueKinds: BulletAuditIssueKind[];
  severity: "info" | "warning";
  message: string;
  suggestedFocus: string;
  duplicateOf?: {
    parentType: BulletVariantParentType;
    parentId: string;
    parentLabel: string;
    bulletText: string;
  };
}

export interface BulletStrengthAuditResult {
  totalBulletsAudited: number;
  findings: BulletAuditFinding[];
  summary: {
    genericVerbCount: number;
    missingQuantificationCount: number;
    nearDuplicateCount: number;
  };
}

function safeParseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function safeParseObject(raw: string | null | undefined): Record<string, unknown> {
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

function serializePersonaRow(
  row: typeof careerPersonas.$inferSelect
): CareerPersonaRecord {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    isDefault: Boolean(row.isDefault),
    customHeadline: row.customHeadline ?? null,
    customSummary: row.customSummary ?? null,
    targetRoleFocus: row.targetRoleFocus ?? null,
    preferredSectionOrder: safeParseStringArray(row.preferredSectionOrderJson),
    defaultTemplateSettings: safeParseObject(row.defaultTemplateSettingsJson),
    enabled: Boolean(row.enabled),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function serializePersonaItemRow(
  row: typeof careerPersonaItems.$inferSelect
): CareerPersonaItemRecord {
  return {
    id: row.id,
    personaId: row.personaId,
    itemType: row.itemType,
    itemId: row.itemId,
    included: Boolean(row.included),
    preferredVariantId: row.preferredVariantId ?? null,
    sortOrder: row.sortOrder,
    priorityBoost: row.priorityBoost,
  };
}

function serializeBulletVariantRow(
  row: typeof bulletVariants.$inferSelect
): BulletVariantRecord {
  return {
    id: row.id,
    parentType: row.parentType,
    parentId: row.parentId,
    variantLabel: row.variantLabel,
    text: row.text,
    focusTags: safeParseStringArray(row.focusTagsJson),
    verificationStatus: row.verificationStatus,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function slugifyName(name: string): string {
  const base = name
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || "persona";
}

function resolveUniqueSlug(
  db: AppDatabase,
  requestedSlug: string | undefined,
  name: string,
  excludeId?: string
): string {
  if (requestedSlug) {
    const normalized = slugifyName(requestedSlug);
    const conflict = db
      .select({ id: careerPersonas.id })
      .from(careerPersonas)
      .where(
        excludeId
          ? and(eq(careerPersonas.slug, normalized), ne(careerPersonas.id, excludeId))
          : eq(careerPersonas.slug, normalized)
      )
      .get();
    if (conflict) {
      throw new PersonaServiceError(
        "PERSONA_SLUG_EXISTS",
        409,
        `A persona with slug "${normalized}" already exists.`
      );
    }
    return normalized;
  }

  const base = slugifyName(name);
  let candidate = base;
  let suffix = 2;
  while (true) {
    const conflict = db
      .select({ id: careerPersonas.id })
      .from(careerPersonas)
      .where(
        excludeId
          ? and(eq(careerPersonas.slug, candidate), ne(careerPersonas.id, excludeId))
          : eq(careerPersonas.slug, candidate)
      )
      .get();
    if (!conflict) {
      return candidate;
    }
    candidate = `${base}-${suffix}`;
    suffix++;
  }
}

function assertPersonaItemTargetExists(
  db: AppDatabase,
  itemType: PersonaItemType,
  itemId: string
): void {
  let exists = false;
  switch (itemType) {
    case "experience":
      exists = Boolean(
        db.select({ id: experiences.id }).from(experiences).where(eq(experiences.id, itemId)).get()
      );
      break;
    case "project":
      exists = Boolean(
        db.select({ id: projects.id }).from(projects).where(eq(projects.id, itemId)).get()
      );
      break;
    case "achievement":
      exists = Boolean(
        db.select({ id: achievements.id }).from(achievements).where(eq(achievements.id, itemId)).get()
      );
      break;
    case "skill":
      exists = Boolean(
        db.select({ id: skills.id }).from(skills).where(eq(skills.id, itemId)).get()
      );
      break;
    case "education":
      exists = Boolean(
        db.select({ id: education.id }).from(education).where(eq(education.id, itemId)).get()
      );
      break;
    case "certification":
      exists = Boolean(
        db
          .select({ id: certifications.id })
          .from(certifications)
          .where(eq(certifications.id, itemId))
          .get()
      );
      break;
    case "language":
      exists = Boolean(
        db.select({ id: languages.id }).from(languages).where(eq(languages.id, itemId)).get()
      );
      break;
  }

  if (!exists) {
    throw new PersonaServiceError(
      "PERSONA_ITEM_TARGET_NOT_FOUND",
      404,
      `Referenced ${itemType} "${itemId}" was not found.`
    );
  }
}

/**
 * Lists all career personas ordered with default first, then creation timestamp.
 */
export function listPersonas(db: AppDatabase = getDb()): CareerPersonaRecord[] {
  const rows = db
    .select()
    .from(careerPersonas)
    .orderBy(desc(careerPersonas.isDefault), asc(careerPersonas.createdAt))
    .all();

  return rows.map(serializePersonaRow);
}

/**
 * Loads a persona with explicit item overrides and inherited effective items from the Master Profile.
 */
export function getPersonaDetail(
  id: string,
  db: AppDatabase = getDb()
): PersonaDetailRecord | null {
  const row = db
    .select()
    .from(careerPersonas)
    .where(eq(careerPersonas.id, id))
    .get();
  if (!row) {
    return null;
  }

  const itemRows = db
    .select()
    .from(careerPersonaItems)
    .where(eq(careerPersonaItems.personaId, id))
    .orderBy(asc(careerPersonaItems.sortOrder), asc(careerPersonaItems.id))
    .all();

  const items = itemRows.map(serializePersonaItemRow);
  const overrideMap = new Map<string, CareerPersonaItemRecord>();
  for (const item of items) {
    overrideMap.set(`${item.itemType}:${item.itemId}`, item);
  }

  const allVariants = db.select().from(bulletVariants).all();
  const variantById = new Map(allVariants.map((v) => [v.id, v]));

  const career = getFullCareerProfile(db);
  const resolvedItems: ResolvedPersonaItem[] = [];

  const appendCategory = (
    itemType: PersonaItemType,
    entries: Array<{ id: string; sortOrder: number }>
  ) => {
    for (const entry of entries) {
      const override = overrideMap.get(`${itemType}:${entry.id}`);
      const variant =
        override?.preferredVariantId
          ? variantById.get(override.preferredVariantId) ?? null
          : null;
      resolvedItems.push({
        itemType,
        itemId: entry.id,
        included: override ? override.included : true,
        preferredVariantId: override?.preferredVariantId ?? null,
        preferredVariantText: variant ? variant.text : null,
        sortOrder: override ? override.sortOrder : entry.sortOrder,
        priorityBoost: override ? override.priorityBoost : 0,
        inherited: !override,
      });
    }
  };

  appendCategory("experience", career.experiences);
  appendCategory("project", career.projects);
  appendCategory("achievement", career.achievements);
  appendCategory(
    "skill",
    career.skills.map((s, idx) => ({ id: s.id, sortOrder: idx }))
  );
  appendCategory("education", career.education);
  appendCategory("certification", career.certifications);
  appendCategory("language", career.languages);

  const persona = serializePersonaRow(row);
  return {
    ...persona,
    items,
    resolvedItems,
    effectiveHeadline: persona.customHeadline ?? career.profile?.headline ?? null,
    effectiveSummary: persona.customSummary ?? career.profile?.summary ?? null,
  };
}

/**
 * Resolves inherited Master Profile headline, summary, and curated items for a persona.
 */
export function resolvePersonaEffectiveProfile(
  personaId: string,
  db: AppDatabase = getDb()
): PersonaDetailRecord {
  const detail = getPersonaDetail(personaId, db);
  if (!detail) {
    throw new PersonaServiceError(
      "PERSONA_NOT_FOUND",
      404,
      `Persona not found: ${personaId}`
    );
  }
  return detail;
}

/**
 * Creates a new career persona, ensuring slug uniqueness and optional default reassignment.
 */
export function createPersona(
  input: PersonaCreateInput,
  db: AppDatabase = getDb()
): CareerPersonaRecord {
  const parsed = PersonaCreateSchema.parse(input);
  const slug = resolveUniqueSlug(db, parsed.slug, parsed.name);
  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  db.transaction((tx) => {
    if (parsed.isDefault) {
      tx.update(careerPersonas).set({ isDefault: false, updatedAt: nowIso }).run();
    }

    tx.insert(careerPersonas)
      .values({
        id,
        slug,
        name: parsed.name,
        isDefault: parsed.isDefault,
        customHeadline: parsed.customHeadline ?? null,
        customSummary: parsed.customSummary ?? null,
        targetRoleFocus: parsed.targetRoleFocus ?? null,
        preferredSectionOrderJson: JSON.stringify(parsed.preferredSectionOrder),
        defaultTemplateSettingsJson: JSON.stringify(parsed.defaultTemplateSettings),
        enabled: parsed.enabled,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();
  });

  const created = db
    .select()
    .from(careerPersonas)
    .where(eq(careerPersonas.id, id))
    .get();
  if (!created) {
    throw new PersonaServiceError(
      "PERSONA_CREATE_FAILED",
      500,
      "Failed to load newly created persona."
    );
  }
  return serializePersonaRow(created);
}

/**
 * Updates an existing career persona while preserving the invariant that at least one default exists.
 */
export function updatePersona(
  id: string,
  input: PersonaUpdateInput,
  db: AppDatabase = getDb()
): CareerPersonaRecord {
  const parsed = PersonaUpdateSchema.parse(input);
  const existing = db
    .select()
    .from(careerPersonas)
    .where(eq(careerPersonas.id, id))
    .get();
  if (!existing) {
    throw new PersonaServiceError("PERSONA_NOT_FOUND", 404, `Persona not found: ${id}`);
  }

  if (parsed.isDefault === false && existing.isDefault) {
    const otherDefault = db
      .select({ id: careerPersonas.id })
      .from(careerPersonas)
      .where(and(eq(careerPersonas.isDefault, true), ne(careerPersonas.id, id)))
      .get();
    if (!otherDefault) {
      throw new PersonaServiceError(
        "CANNOT_UNSET_SOLE_DEFAULT_PERSONA",
        409,
        "Cannot unset the sole default persona. Mark another persona as default first."
      );
    }
  }

  const nextSlug =
    parsed.slug !== undefined
      ? resolveUniqueSlug(db, parsed.slug, parsed.name ?? existing.name, id)
      : existing.slug;
  const nowIso = new Date().toISOString();

  db.transaction((tx) => {
    if (parsed.isDefault === true && !existing.isDefault) {
      tx.update(careerPersonas).set({ isDefault: false, updatedAt: nowIso }).run();
    }

    tx.update(careerPersonas)
      .set({
        name: parsed.name ?? existing.name,
        slug: nextSlug,
        isDefault:
          parsed.isDefault !== undefined ? parsed.isDefault : existing.isDefault,
        customHeadline:
          parsed.customHeadline !== undefined
            ? parsed.customHeadline
            : existing.customHeadline,
        customSummary:
          parsed.customSummary !== undefined
            ? parsed.customSummary
            : existing.customSummary,
        targetRoleFocus:
          parsed.targetRoleFocus !== undefined
            ? parsed.targetRoleFocus
            : existing.targetRoleFocus,
        preferredSectionOrderJson:
          parsed.preferredSectionOrder !== undefined
            ? JSON.stringify(parsed.preferredSectionOrder)
            : existing.preferredSectionOrderJson,
        defaultTemplateSettingsJson:
          parsed.defaultTemplateSettings !== undefined
            ? JSON.stringify(parsed.defaultTemplateSettings)
            : existing.defaultTemplateSettingsJson,
        enabled: parsed.enabled !== undefined ? parsed.enabled : existing.enabled,
        updatedAt: nowIso,
      })
      .where(eq(careerPersonas.id, id))
      .run();
  });

  const updated = db
    .select()
    .from(careerPersonas)
    .where(eq(careerPersonas.id, id))
    .get();
  if (!updated) {
    throw new PersonaServiceError("PERSONA_NOT_FOUND", 404, `Persona not found: ${id}`);
  }
  return serializePersonaRow(updated);
}

/**
 * Deletes a persona unless it is the sole default persona (or the last remaining persona).
 */
export function deletePersona(
  id: string,
  db: AppDatabase = getDb()
): { deleted: boolean; id: string } | null {
  const existing = db
    .select()
    .from(careerPersonas)
    .where(eq(careerPersonas.id, id))
    .get();
  if (!existing) {
    return null;
  }

  const allPersonas = db.select({ id: careerPersonas.id, isDefault: careerPersonas.isDefault }).from(careerPersonas).all();
  if (allPersonas.length <= 1) {
    throw new PersonaServiceError(
      "CANNOT_DELETE_DEFAULT_PERSONA",
      409,
      "Cannot delete the sole default persona."
    );
  }

  if (existing.isDefault) {
    const otherDefault = allPersonas.some((p) => p.id !== id && p.isDefault);
    if (!otherDefault) {
      throw new PersonaServiceError(
        "CANNOT_DELETE_DEFAULT_PERSONA",
        409,
        "Cannot delete the sole default persona. Set another persona as default first."
      );
    }
  }

  db.delete(careerPersonas).where(eq(careerPersonas.id, id)).run();
  return { deleted: true, id };
}

/**
 * Replaces the explicit item inclusion, preferred variant, sort order, and boost overrides for a persona.
 */
export function putPersonaItems(
  personaId: string,
  input: PersonaItemsPutInput,
  db: AppDatabase = getDb()
): PersonaDetailRecord {
  const parsed = PersonaItemsPutSchema.parse(input);
  const existingPersona = db
    .select({ id: careerPersonas.id })
    .from(careerPersonas)
    .where(eq(careerPersonas.id, personaId))
    .get();
  if (!existingPersona) {
    throw new PersonaServiceError(
      "PERSONA_NOT_FOUND",
      404,
      `Persona not found: ${personaId}`
    );
  }

  const seenKeys = new Set<string>();
  for (const item of parsed.items) {
    const key = `${item.itemType}:${item.itemId}`;
    if (seenKeys.has(key)) {
      throw new PersonaServiceError(
        "DUPLICATE_PERSONA_ITEM",
        400,
        `Duplicate persona item "${key}" in request.`
      );
    }
    seenKeys.add(key);
    assertPersonaItemTargetExists(db, item.itemType, item.itemId);

    if (item.preferredVariantId) {
      const variant = db
        .select()
        .from(bulletVariants)
        .where(eq(bulletVariants.id, item.preferredVariantId))
        .get();
      if (!variant) {
        throw new PersonaServiceError(
          "BULLET_VARIANT_NOT_FOUND",
          404,
          `Preferred bullet variant not found: ${item.preferredVariantId}`
        );
      }
      if (variant.parentType !== item.itemType || variant.parentId !== item.itemId) {
        throw new PersonaServiceError(
          "VARIANT_PARENT_MISMATCH",
          400,
          `Bullet variant "${item.preferredVariantId}" does not belong to ${item.itemType}:${item.itemId}.`
        );
      }
    }
  }

  const nowIso = new Date().toISOString();
  db.transaction((tx) => {
    tx.delete(careerPersonaItems)
      .where(eq(careerPersonaItems.personaId, personaId))
      .run();

    for (const item of parsed.items) {
      tx.insert(careerPersonaItems)
        .values({
          id: crypto.randomUUID(),
          personaId,
          itemType: item.itemType,
          itemId: item.itemId,
          included: item.included,
          preferredVariantId: item.preferredVariantId ?? null,
          sortOrder: item.sortOrder,
          priorityBoost: item.priorityBoost,
        })
        .run();
    }

    tx.update(careerPersonas)
      .set({ updatedAt: nowIso })
      .where(eq(careerPersonas.id, personaId))
      .run();
  });

  const detail = getPersonaDetail(personaId, db);
  if (!detail) {
    throw new PersonaServiceError(
      "PERSONA_NOT_FOUND",
      404,
      `Persona not found: ${personaId}`
    );
  }
  return detail;
}

// ============================================================================
// Bullet Variants + Strict Factuality Guardrails
// ============================================================================

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeVariantNumericCorpus(raw: string): string {
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/(\d),(\d)/g, "$1$2")
    .replace(/([$€£¥₹])\s+(?=\d)/g, "$1")
    .replace(/\bpercent(?:age)?\b/g, "%")
    .replace(/\bthousand\b/g, "k")
    .replace(/\bmillion\b/g, "m")
    .replace(/\bbillion\b/g, "b")
    .replace(/\btrillion\b/g, "t")
    .replace(
      /\s+(?=(%|ms|s|sec|secs|min|mins|hr|hrs|h|kb|mb|gb|tb|rps|qps|tps|k|m|b|t|x|lakh|lakhs|crore|crores)\b)/g,
      ""
    );
}

/**
 * Extracts numeric, percentage, currency, multiplier, and scale-unit metrics
 * from bullet variant text so fabricated metrics cannot be introduced.
 */
export function extractVariantMetricTokens(text: string): string[] {
  const normalized = text.normalize("NFKC").replace(/(\d),(\d)/g, "$1$2");

  const metricPattern =
    /(?<![A-Za-z])(?:[$€£¥₹]\s*\d+(?:\.\d+)?(?:[kKmMbBtT]\b\+?)?|\d+(?:\.\d+)?\s*(?:%|percent\b)|(?:\d+(?:\.\d+)?)\s*(?:ms|sec|secs|s|min|mins|hr|hrs|kb|mb|gb|tb|rps|qps|tps|k|m|b|t|x|lakh|lakhs|crore|crores|engineers|developers|teams|services|microservices|users|customers|clients|nodes|regions|countries|years|yrs|months|weeks|days)\b\+?|\d+\.\d+|\d{2,}|\d+\+)/gi;

  const matches = normalized.match(metricPattern) ?? [];
  const unique = new Set<string>();
  for (const m of matches) {
    const cleaned = m
      .toLowerCase()
      .replace(/\s+/g, " ")
      .replace(/\bpercent\b/g, "%")
      .trim();
    if (cleaned) {
      unique.add(cleaned);
    }
  }
  return Array.from(unique);
}

function isMetricTokenSupportedByCorpus(
  token: string,
  normalizedCorpus: string
): boolean {
  const normToken = token
    .toLowerCase()
    .replace(/(\d),(\d)/g, "$1$2")
    .replace(/\s+(?=(%|ms|s|sec|secs|min|mins|hr|hrs|kb|mb|gb|tb|rps|qps|tps|k|m|b|t|x|lakh|lakhs|crore|crores)\b)/g, "")
    .trim();

  const candidates = new Set<string>([normToken]);

  const compact = normToken.replace(/\s+/g, "");
  candidates.add(compact);

  const magnitudeMatch = compact.match(
    /^([$€£¥₹])?(\d+(?:\.\d+)?)([kmbt])(\+)?$/
  );
  if (magnitudeMatch) {
    const [, currency = "", numStr, suffix] = magnitudeMatch;
    const base = Number(numStr);
    const mult =
      suffix === "k"
        ? 1_000
        : suffix === "m"
          ? 1_000_000
          : suffix === "b"
            ? 1_000_000_000
            : 1_000_000_000_000;
    if (Number.isFinite(base)) {
      const expanded = String(Math.round(base * mult));
      if (currency) {
        // A currency magnitude must match the exact same magnitude adjacent to
        // the same currency symbol. Merely having "$" and "2" somewhere in the
        // corpus is not evidence for a "$2M" claim.
        candidates.add(`${currency}${numStr}${suffix}`);
        candidates.add(`${currency}${expanded}`);
      } else {
        candidates.add(expanded);
        candidates.add(`${numStr}${suffix}`);
      }
    }
  }

  for (const candidate of candidates) {
    const endsWithDigit = /\d$/.test(candidate);
    const trailingLookahead = endsWithDigit ? "(?!\\d|\\.\\d)" : "(?![A-Za-z0-9])";
    const regex = new RegExp(
      `(?<!\\d)(?<!\\d\\.)${escapeRegExp(candidate)}${trailingLookahead}`
    );
    if (regex.test(normalizedCorpus)) {
      return true;
    }
  }

  return false;
}

function collectVerifiedParentCorpus(
  db: AppDatabase,
  parentType: BulletVariantParentType,
  parentId: string
): { rawCorpus: string; normalizedCorpus: string } {
  const parts: string[] = [];
  const fullProfile = getFullCareerProfile(db);

  if (parentType === "experience") {
    const exp = db
      .select()
      .from(experiences)
      .where(eq(experiences.id, parentId))
      .get();
    if (!exp) {
      throw new PersonaServiceError(
        "BULLET_VARIANT_PARENT_NOT_FOUND",
        404,
        `Parent experience not found: ${parentId}`
      );
    }
    if (exp.verificationStatus === "rejected") {
      throw new PersonaServiceError(
        "BULLET_VARIANT_PARENT_REJECTED",
        400,
        "Cannot create or update a bullet variant for a rejected experience."
      );
    }
    if (exp.verificationStatus === "verified") {
      if (exp.title) parts.push(exp.title);
      if (exp.employer) parts.push(exp.employer);
      if (exp.location) parts.push(exp.location);
      if (exp.startDate) parts.push(exp.startDate);
      if (exp.endDate) parts.push(exp.endDate);
      if (exp.description) parts.push(exp.description);
      const profileExp = fullProfile.experiences.find((e) => e.id === parentId);
      for (const skill of profileExp?.skills ?? []) {
        if (skill.verificationStatus === "verified") {
          parts.push(skill.canonicalName);
        }
      }
    }
  } else if (parentType === "project") {
    const proj = db
      .select()
      .from(projects)
      .where(eq(projects.id, parentId))
      .get();
    if (!proj) {
      throw new PersonaServiceError(
        "BULLET_VARIANT_PARENT_NOT_FOUND",
        404,
        `Parent project not found: ${parentId}`
      );
    }
    if (proj.verificationStatus === "rejected") {
      throw new PersonaServiceError(
        "BULLET_VARIANT_PARENT_REJECTED",
        400,
        "Cannot create or update a bullet variant for a rejected project."
      );
    }
    if (proj.verificationStatus === "verified") {
      if (proj.name) parts.push(proj.name);
      if (proj.problem) parts.push(proj.problem);
      if (proj.description) parts.push(proj.description);
      if (proj.roleContribution) parts.push(proj.roleContribution);
      if (proj.architecture) parts.push(proj.architecture);
      if (proj.challengesSolved) parts.push(proj.challengesSolved);
      if (proj.outcomes) parts.push(proj.outcomes);
      if (proj.startDate) parts.push(proj.startDate);
      if (proj.endDate) parts.push(proj.endDate);
      const profileProj = fullProfile.projects.find((p) => p.id === parentId);
      for (const skill of profileProj?.skills ?? []) {
        if (skill.verificationStatus === "verified") {
          parts.push(skill.canonicalName);
        }
      }
      if (proj.metricsJson) {
        parts.push(proj.metricsJson);
        try {
          const parsed = JSON.parse(proj.metricsJson) as unknown;
          if (Array.isArray(parsed)) {
            for (const item of parsed) {
              if (item && typeof item === "object") {
                const rec = item as Record<string, unknown>;
                const value = rec.value ?? "";
                const unit = rec.unit ?? "";
                const label = rec.label ?? rec.name ?? "";
                const context = rec.context ?? "";
                parts.push(`${label} ${value}${unit} ${value} ${unit} ${context}`);
              }
            }
          }
        } catch {
          // Raw metricsJson already pushed above.
        }
      }
    }
  } else {
    const ach = db
      .select()
      .from(achievements)
      .where(eq(achievements.id, parentId))
      .get();
    if (!ach) {
      throw new PersonaServiceError(
        "BULLET_VARIANT_PARENT_NOT_FOUND",
        404,
        `Parent achievement not found: ${parentId}`
      );
    }
    if (ach.verificationStatus === "rejected") {
      throw new PersonaServiceError(
        "BULLET_VARIANT_PARENT_REJECTED",
        400,
        "Cannot create or update a bullet variant for a rejected achievement."
      );
    }
    if (ach.verificationStatus === "verified") {
      parts.push(ach.text);
      if (ach.metricValue !== null && ach.metricValue !== undefined) {
        parts.push(String(ach.metricValue));
        if (ach.metricUnit) {
          parts.push(`${ach.metricValue}${ach.metricUnit}`);
          parts.push(`${ach.metricValue} ${ach.metricUnit}`);
        }
      }
      if (ach.metricUnit) parts.push(ach.metricUnit);
      if (ach.metricContext) parts.push(ach.metricContext);
      const profileAch = fullProfile.achievements.find((a) => a.id === parentId);
      for (const skill of profileAch?.skills ?? []) {
        if (skill.verificationStatus === "verified") {
          parts.push(skill.canonicalName);
        }
      }
    }
  }

  const linkedEvidence = db
    .select()
    .from(evidenceLinks)
    .where(
      and(
        eq(evidenceLinks.targetType, parentType),
        eq(evidenceLinks.targetId, parentId),
        eq(evidenceLinks.verificationStatus, "verified")
      )
    )
    .all();

  for (const ev of linkedEvidence) {
    if (ev.excerpt) {
      parts.push(ev.excerpt);
    }
  }

  const rawCorpus = parts.join(" | ");
  return {
    rawCorpus,
    normalizedCorpus: normalizeVariantNumericCorpus(rawCorpus),
  };
}

function assertBulletVariantFactuality(
  db: AppDatabase,
  parentType: BulletVariantParentType,
  parentId: string,
  text: string
): void {
  const { rawCorpus, normalizedCorpus } = collectVerifiedParentCorpus(
    db,
    parentType,
    parentId
  );
  const metricTokens = extractVariantMetricTokens(text);

  const unsupported: string[] = [];
  for (const token of metricTokens) {
    if (!isMetricTokenSupportedByCorpus(token, normalizedCorpus)) {
      unsupported.push(token);
    }
  }

  if (unsupported.length > 0) {
    throw new PersonaServiceError(
      "BULLET_VARIANT_FACTUALITY_FAILED",
      400,
      `Bullet variant introduces unverified numeric/scale metric(s): ${unsupported.join(", ")}. Metrics must exist in the parent verified text, metrics, or verified evidence links.`
    );
  }

  const genericSkills = new Set(["ai", "ml", "llm"]);
  const unsupportedSkills = detectSkillsInText(text).filter((skill) => {
    if (genericSkills.has(skill)) return false;
    const aliases = expandSkillAliases(skill);
    if (aliases.length === 0) return false;
    return !textContainsSkillAlias(rawCorpus, aliases);
  });
  if (unsupportedSkills.length > 0) {
    throw new PersonaServiceError(
      "BULLET_VARIANT_FACTUALITY_FAILED",
      400,
      `Bullet variant introduces unverified skill claim(s): ${Array.from(
        new Set(unsupportedSkills)
      ).join(", ")}. Skills must exist in the parent verified text, linked verified skills, metrics, or verified evidence links.`
    );
  }
}

/**
 * Lists bullet variants, optionally filtered by parentType, parentId, or verificationStatus.
 */
export function listBulletVariants(
  filter?: {
    parentType?: BulletVariantParentType;
    parentId?: string;
    verificationStatus?: VerificationStatus;
  },
  db: AppDatabase = getDb()
): BulletVariantRecord[] {
  const conditions = [];
  if (filter?.parentType) {
    conditions.push(eq(bulletVariants.parentType, filter.parentType));
  }
  if (filter?.parentId) {
    conditions.push(eq(bulletVariants.parentId, filter.parentId));
  }
  if (filter?.verificationStatus) {
    conditions.push(eq(bulletVariants.verificationStatus, filter.verificationStatus));
  }

  const rows =
    conditions.length > 0
      ? db
          .select()
          .from(bulletVariants)
          .where(and(...conditions))
          .orderBy(asc(bulletVariants.createdAt))
          .all()
      : db
          .select()
          .from(bulletVariants)
          .orderBy(asc(bulletVariants.createdAt))
          .all();

  return rows.map(serializeBulletVariantRow);
}

/**
 * Loads a single bullet variant by ID.
 */
export function getBulletVariantById(
  id: string,
  db: AppDatabase = getDb()
): BulletVariantRecord | null {
  const row = db
    .select()
    .from(bulletVariants)
    .where(eq(bulletVariants.id, id))
    .get();
  return row ? serializeBulletVariantRow(row) : null;
}

/**
 * Creates a bullet variant after verifying parent existence and strict metric factuality.
 */
export function createBulletVariant(
  input: BulletVariantCreateInput,
  db: AppDatabase = getDb()
): BulletVariantRecord {
  const parsed = BulletVariantCreateSchema.parse(input);
  assertBulletVariantFactuality(
    db,
    parsed.parentType,
    parsed.parentId,
    parsed.text
  );

  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  db.insert(bulletVariants)
    .values({
      id,
      parentType: parsed.parentType,
      parentId: parsed.parentId,
      variantLabel: parsed.variantLabel,
      text: parsed.text,
      focusTagsJson: JSON.stringify(parsed.focusTags),
      verificationStatus: parsed.verificationStatus,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .run();

  const created = getBulletVariantById(id, db);
  if (!created) {
    throw new PersonaServiceError(
      "BULLET_VARIANT_CREATE_FAILED",
      500,
      "Failed to load newly created bullet variant."
    );
  }
  return created;
}

/**
 * Updates a bullet variant and re-validates factuality against its parent.
 */
export function updateBulletVariant(
  id: string,
  input: BulletVariantUpdateInput,
  db: AppDatabase = getDb()
): BulletVariantRecord {
  const parsed = BulletVariantUpdateSchema.parse(input);
  const existing = db
    .select()
    .from(bulletVariants)
    .where(eq(bulletVariants.id, id))
    .get();
  if (!existing) {
    throw new PersonaServiceError(
      "BULLET_VARIANT_NOT_FOUND",
      404,
      `Bullet variant not found: ${id}`
    );
  }

  const nextText = parsed.text ?? existing.text;
  assertBulletVariantFactuality(
    db,
    existing.parentType,
    existing.parentId,
    nextText
  );

  const nowIso = new Date().toISOString();
  db.update(bulletVariants)
    .set({
      variantLabel: parsed.variantLabel ?? existing.variantLabel,
      text: nextText,
      focusTagsJson:
        parsed.focusTags !== undefined
          ? JSON.stringify(parsed.focusTags)
          : existing.focusTagsJson,
      verificationStatus:
        parsed.verificationStatus ?? existing.verificationStatus,
      updatedAt: nowIso,
    })
    .where(eq(bulletVariants.id, id))
    .run();

  const updated = getBulletVariantById(id, db);
  if (!updated) {
    throw new PersonaServiceError(
      "BULLET_VARIANT_NOT_FOUND",
      404,
      `Bullet variant not found: ${id}`
    );
  }
  return updated;
}

/**
 * Deletes a bullet variant by ID.
 */
export function deleteBulletVariant(
  id: string,
  db: AppDatabase = getDb()
): { deleted: boolean; id: string } | null {
  const existing = db
    .select({ id: bulletVariants.id })
    .from(bulletVariants)
    .where(eq(bulletVariants.id, id))
    .get();
  if (!existing) {
    return null;
  }

  db.delete(bulletVariants).where(eq(bulletVariants.id, id)).run();
  return { deleted: true, id };
}

// ============================================================================
// Master Bullet Strength & Duplicate Audit
// ============================================================================

const GENERIC_VERB_PATTERNS: ReadonlyArray<RegExp> = [
  /^(?:worked\s+on|helped(?:\s+with|\s+to)?|assisted(?:\s+with|\s+in)?|responsible\s+for|tasked\s+with|involved\s+in|participated\s+in|handled|did|made|contributed\s+to|supported)\b/i,
];

const SCOPE_OR_QUANTIFICATION_PATTERN =
  /\b(?:\d+(?:\.\d+)?\s*(?:%|percent|x|k|m|b|ms|s|sec|secs|min|mins|hr|hrs|kb|mb|gb|tb|rps|qps|tps|users|customers|clients|engineers|teams|services|microservices|regions|requests|transactions|pipelines|deployments|years|yrs|months)|[$€£¥₹]\s*\d+|p9[059]|sla|slo|latency|throughput|uptime|availability|revenue|cost|scale|production|end[- ]to[- ]end)\b/i;

const AUDIT_STOPWORDS = new Set([
  "a", "an", "and", "as", "at", "by", "for", "from", "in", "into", "of",
  "on", "or", "the", "to", "with", "using", "across", "via",
]);

function splitIntoAuditBullets(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^(?:[-*•▪◦·—–]|\d+[.)])\s+/, "").trim())
    .filter((line) => line.length >= 12);
}

function tokenizeForSimilarity(text: string): Set<string> {
  const words = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !AUDIT_STOPWORDS.has(w));
  return new Set(words);
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) intersection++;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export interface AuditableCareerProfile {
  experiences: Array<{
    id: string;
    title: string;
    employer: string;
    description: string | null;
    verificationStatus: VerificationStatus;
  }>;
  projects: Array<{
    id: string;
    name: string;
    description: string | null;
    roleContribution: string | null;
    outcomes: string | null;
    metricsJson?: string | null;
    verificationStatus: VerificationStatus;
  }>;
  achievements: Array<{
    id: string;
    text: string;
    metricValue: number | null;
    verificationStatus: VerificationStatus;
  }>;
}

/**
 * Audits non-rejected Master Profile bullets for weak/generic opening verbs,
 * missing scope or quantification cues, and near-duplicate phrasing across entries.
 */
export function auditMasterBulletStrength(
  careerProfile: FullCareerProfile | AuditableCareerProfile
): BulletStrengthAuditResult {
  interface ExtractedBullet {
    parentType: BulletVariantParentType;
    parentId: string;
    parentLabel: string;
    bulletText: string;
    hasParentMetric: boolean;
    tokens: Set<string>;
  }

  const bullets: ExtractedBullet[] = [];

  for (const exp of careerProfile.experiences) {
    if (exp.verificationStatus === "rejected" || exp.verificationStatus === "archived") {
      continue;
    }
    const label = `${exp.title} @ ${exp.employer}`;
    for (const line of splitIntoAuditBullets(exp.description)) {
      bullets.push({
        parentType: "experience",
        parentId: exp.id,
        parentLabel: label,
        bulletText: line,
        hasParentMetric: false,
        tokens: tokenizeForSimilarity(line),
      });
    }
  }

  for (const proj of careerProfile.projects) {
    if (proj.verificationStatus === "rejected" || proj.verificationStatus === "archived") {
      continue;
    }
    const hasMetrics =
      Boolean(proj.metricsJson && proj.metricsJson !== "[]" && proj.metricsJson !== "null");
    const combinedLines = [
      ...splitIntoAuditBullets(proj.description),
      ...splitIntoAuditBullets(proj.roleContribution),
      ...splitIntoAuditBullets(proj.outcomes),
    ];
    const seenProjectLines = new Set<string>();
    for (const line of combinedLines) {
      const key = line.toLowerCase();
      if (seenProjectLines.has(key)) continue;
      seenProjectLines.add(key);
      bullets.push({
        parentType: "project",
        parentId: proj.id,
        parentLabel: proj.name,
        bulletText: line,
        hasParentMetric: hasMetrics,
        tokens: tokenizeForSimilarity(line),
      });
    }
  }

  for (const ach of careerProfile.achievements) {
    if (ach.verificationStatus === "rejected" || ach.verificationStatus === "archived") {
      continue;
    }
    const text = ach.text.trim();
    if (!text) continue;
    bullets.push({
      parentType: "achievement",
      parentId: ach.id,
      parentLabel: text.slice(0, 60),
      bulletText: text,
      hasParentMetric: ach.metricValue !== null,
      tokens: tokenizeForSimilarity(text),
    });
  }

  const duplicateMatches = new Map<number, number>();
  for (let i = 0; i < bullets.length; i++) {
    for (let j = i + 1; j < bullets.length; j++) {
      const a = bullets[i];
      const b = bullets[j];
      if (a.parentType === b.parentType && a.parentId === b.parentId) continue;
      if (a.tokens.size < 4 || b.tokens.size < 4) continue;
      const sim = jaccardSimilarity(a.tokens, b.tokens);
      if (sim >= 0.72) {
        if (!duplicateMatches.has(j)) {
          duplicateMatches.set(j, i);
        }
      }
    }
  }

  const findings: BulletAuditFinding[] = [];
  let genericVerbCount = 0;
  let missingQuantificationCount = 0;
  let nearDuplicateCount = 0;

  for (let idx = 0; idx < bullets.length; idx++) {
    const item = bullets[idx];
    const issueKinds: BulletAuditIssueKind[] = [];
    const notes: string[] = [];

    const hasGenericVerb = GENERIC_VERB_PATTERNS.some((re) =>
      re.test(item.bulletText)
    );
    if (hasGenericVerb) {
      issueKinds.push("generic_verb");
      genericVerbCount++;
      notes.push(
        'Starts with a generic phrase; rephrase with a concrete ownership verb (e.g., "Architected", "Implemented", "Optimized") in a role variant.'
      );
    }

    const hasQuantification =
      item.hasParentMetric ||
      extractVariantMetricTokens(item.bulletText).length > 0 ||
      SCOPE_OR_QUANTIFICATION_PATTERN.test(item.bulletText);
    if (!hasQuantification) {
      issueKinds.push("missing_quantification");
      missingQuantificationCount++;
      notes.push(
        "Missing scope or outcome cues; add verified scale, latency, reliability, or user-impact details from your work."
      );
    }

    const dupIdx = duplicateMatches.get(idx);
    let duplicateOf: BulletAuditFinding["duplicateOf"];
    if (dupIdx !== undefined) {
      const other = bullets[dupIdx];
      issueKinds.push("near_duplicate");
      nearDuplicateCount++;
      duplicateOf = {
        parentType: other.parentType,
        parentId: other.parentId,
        parentLabel: other.parentLabel,
        bulletText: other.bulletText,
      };
      notes.push(
        `Near-duplicate wording with "${other.parentLabel}"; create a role-focused persona variant to avoid repetition.`
      );
    }

    if (issueKinds.length > 0) {
      findings.push({
        id: `${item.parentType}:${item.parentId}:${idx}`,
        parentType: item.parentType,
        parentId: item.parentId,
        parentLabel: item.parentLabel,
        bulletText: item.bulletText,
        issueKinds,
        severity:
          issueKinds.includes("near_duplicate") || issueKinds.includes("generic_verb")
            ? "warning"
            : "info",
        message: notes.join(" "),
        suggestedFocus: issueKinds.includes("near_duplicate")
          ? "Differentiate Focus"
          : issueKinds.includes("generic_verb")
            ? "Strong Ownership"
            : "Scope & Impact",
        ...(duplicateOf ? { duplicateOf } : {}),
      });
    }
  }

  return {
    totalBulletsAudited: bullets.length,
    findings,
    summary: {
      genericVerbCount,
      missingQuantificationCount,
      nearDuplicateCount,
    },
  };
}
