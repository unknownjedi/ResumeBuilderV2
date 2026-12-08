import crypto from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, type AppDatabase } from "../db/client";
import {
  applicationEvents,
  applications,
  type ApplicationStatus,
} from "../db/schema/applications";
import {
  SALARY_PERIODS,
  WORKPLACE_TYPES,
  type SalaryPeriod,
  type WorkplaceType,
} from "../db/schema/jobs";
import {
  OFFER_STATUSES,
  applicationOffers,
  type OfferStatus,
} from "../db/schema/ops";
import { ApplicationServiceError } from "./applications";

/**
 * Assumption documented in the UI: equity grants are treated as a 4-year
 * vesting schedule, so one year of equity value is `equityAmount / 4`.
 * Amounts are never converted between currencies; comparisons are only made
 * within a currency group.
 */
export const EQUITY_VESTING_YEARS = 4;

export const OFFER_STATUS_LABELS: Record<OfferStatus, string> = {
  received: "Received",
  negotiating: "Negotiating",
  accepted: "Accepted",
  declined: "Declined",
  expired: "Expired",
};

export const SALARY_PERIOD_LABELS: Record<SalaryPeriod, string> = {
  hour: "per hour",
  month: "per month",
  year: "per year",
  unknown: "period unknown",
};

export const WORKPLACE_TYPE_LABELS: Record<WorkplaceType, string> = {
  remote: "Remote",
  hybrid: "Hybrid",
  onsite: "Onsite",
  unspecified: "Unspecified",
};

export interface ApplicationOfferRecord {
  id: string;
  applicationId: string;
  status: OfferStatus;
  baseAmount: number | null;
  bonusAmount: number | null;
  equityAmount: number | null;
  equityVesting: string | null;
  currency: string | null;
  period: SalaryPeriod | null;
  location: string | null;
  workplaceType: WorkplaceType | null;
  startDate: string | null;
  decisionDeadline: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OfferComparisonEntry {
  offerId: string;
  annualizedTotal: number | null;
  isBest: boolean;
}

export interface OfferComparisonGroup {
  currency: string | null;
  bestOfferId: string | null;
  bestAnnualizedTotal: number | null;
  offers: OfferComparisonEntry[];
}

const STATUSES_THAT_ADVANCE_TO_OFFER: ReadonlySet<ApplicationStatus> = new Set([
  "applied",
  "response_received",
  "interviewing",
]);

function nullableTrimmedString(maxLength: number) {
  return z.string().trim().max(maxLength).nullable().optional();
}

const OptionalAmountSchema = z.number().min(0).max(1_000_000_000_000).nullable().optional();

export const CreateOfferSchema = z
  .object({
    status: z.enum(OFFER_STATUSES).optional().default("received"),
    baseAmount: OptionalAmountSchema,
    bonusAmount: OptionalAmountSchema,
    equityAmount: OptionalAmountSchema,
    equityVesting: nullableTrimmedString(200),
    currency: z
      .string()
      .trim()
      .regex(/^[A-Za-z]{3}$/, "Currency must be a 3-letter ISO code.")
      .transform((value) => value.toUpperCase())
      .nullable()
      .optional(),
    period: z.enum(SALARY_PERIODS).nullable().optional(),
    location: nullableTrimmedString(500),
    workplaceType: z.enum(WORKPLACE_TYPES).nullable().optional(),
    startDate: z.string().trim().max(64).nullable().optional(),
    decisionDeadline: z.string().trim().max(64).nullable().optional(),
    notes: z.string().max(10_000).nullable().optional(),
  })
  .strict();

export const UpdateOfferSchema = z
  .object({
    status: z.enum(OFFER_STATUSES).optional(),
    baseAmount: OptionalAmountSchema,
    bonusAmount: OptionalAmountSchema,
    equityAmount: OptionalAmountSchema,
    equityVesting: nullableTrimmedString(200),
    currency: z
      .string()
      .trim()
      .regex(/^[A-Za-z]{3}$/, "Currency must be a 3-letter ISO code.")
      .transform((value) => value.toUpperCase())
      .nullable()
      .optional(),
    period: z.enum(SALARY_PERIODS).nullable().optional(),
    location: nullableTrimmedString(500),
    workplaceType: z.enum(WORKPLACE_TYPES).nullable().optional(),
    startDate: z.string().trim().max(64).nullable().optional(),
    decisionDeadline: z.string().trim().max(64).nullable().optional(),
    notes: z.string().max(10_000).nullable().optional(),
  })
  .strict();

/**
 * Normalizes a date-only or ISO date/time value to `YYYY-MM-DD`. Offer dates
 * are calendar dates, so the UTC date portion is the source of truth.
 */
export function normalizeOfferDate(raw: string, fieldName: string): string {
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) {
    throw new ApplicationServiceError(
      "INVALID_DATE",
      400,
      `${fieldName} must be a valid ISO-8601 date.`
    );
  }
  return new Date(parsed).toISOString().slice(0, 10);
}

function normalizeOptionalOfferDate(
  raw: string | null | undefined,
  fieldName: string
): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return normalizeOfferDate(trimmed, fieldName);
}

function assertApplicationExists(db: AppDatabase, applicationId: string) {
  const row = db
    .select({ id: applications.id, status: applications.status })
    .from(applications)
    .where(eq(applications.id, applicationId))
    .get();
  if (!row) {
    throw new ApplicationServiceError(
      "APPLICATION_NOT_FOUND",
      404,
      `Application not found: ${applicationId}`
    );
  }
  return row;
}

export function listOffers(
  applicationId: string,
  db: AppDatabase = getDb()
): ApplicationOfferRecord[] {
  assertApplicationExists(db, applicationId);
  return db
    .select()
    .from(applicationOffers)
    .where(eq(applicationOffers.applicationId, applicationId))
    .orderBy(desc(applicationOffers.createdAt), desc(applicationOffers.id))
    .all();
}

export function getOffer(
  applicationId: string,
  offerId: string,
  db: AppDatabase = getDb()
): ApplicationOfferRecord | null {
  const row = db
    .select()
    .from(applicationOffers)
    .where(
      and(
        eq(applicationOffers.id, offerId),
        eq(applicationOffers.applicationId, applicationId)
      )
    )
    .get();
  return row ?? null;
}

function periodMultiplier(period: SalaryPeriod | null | undefined): number {
  switch (period) {
    case "hour":
      // 40 hours/week * 52 weeks.
      return 2_080;
    case "month":
      return 12;
    case "year":
    case "unknown":
    case null:
    case undefined:
      return 1;
  }
}

/**
 * Annualizes total compensation using the documented assumptions:
 * base + bonus are scaled from `period` to a year, and equity is spread over a
 * 4-year vest. Returns `null` when no amount was entered. Never converts
 * currency.
 */
export function annualizedOfferTotal(
  offer: Pick<
    ApplicationOfferRecord,
    "baseAmount" | "bonusAmount" | "equityAmount" | "period"
  >
): number | null {
  const hasAny =
    offer.baseAmount !== null ||
    offer.bonusAmount !== null ||
    offer.equityAmount !== null;
  if (!hasAny) return null;

  const factor = periodMultiplier(offer.period);
  const base = (offer.baseAmount ?? 0) * factor;
  const bonus = (offer.bonusAmount ?? 0) * factor;
  const equity = (offer.equityAmount ?? 0) / EQUITY_VESTING_YEARS;
  return base + bonus + equity;
}

/**
 * Groups offers by currency and marks the annualized best offer in each group.
 * Offers in different currencies are never compared against each other.
 */
export function compareOffers(
  offers: readonly ApplicationOfferRecord[]
): OfferComparisonGroup[] {
  const groups = new Map<string | null, ApplicationOfferRecord[]>();
  for (const offer of offers) {
    const key = offer.currency ?? null;
    const list = groups.get(key) ?? [];
    list.push(offer);
    groups.set(key, list);
  }

  const result: OfferComparisonGroup[] = [];
  for (const [currency, list] of groups) {
    let bestOfferId: string | null = null;
    let bestAnnualizedTotal: number | null = null;
    for (const offer of list) {
      const total = annualizedOfferTotal(offer);
      if (total === null) continue;
      if (bestAnnualizedTotal === null || total > bestAnnualizedTotal) {
        bestAnnualizedTotal = total;
        bestOfferId = offer.id;
      }
    }
    result.push({
      currency,
      bestOfferId,
      bestAnnualizedTotal,
      offers: list.map((offer) => {
        const total = annualizedOfferTotal(offer);
        return {
          offerId: offer.id,
          annualizedTotal: total,
          isBest: offer.id === bestOfferId,
        };
      }),
    });
  }

  return result.sort((a, b) =>
    (a.currency ?? "").localeCompare(b.currency ?? "")
  );
}

function formatOfferSummary(input: {
  currency?: string | null;
  total: number | null;
}): string {
  if (input.total === null) return "Offer recorded.";
  const suffix = input.currency ? ` ${input.currency}` : "";
  // `total` is annualized regardless of the offer's pay period, so the note
  // must not label it with the original period (e.g. "per month").
  return `Offer recorded: annualized ${Math.round(input.total).toLocaleString(
    "en-US"
  )}${suffix} per year.`;
}

/**
 * Creates an offer. Existing applications that are applied, responded or
 * interviewing advance to the `offer` stage with an audit event.
 */
export function createOffer(
  applicationId: string,
  rawInput: unknown,
  db: AppDatabase = getDb(),
  now: () => Date = () => new Date()
): ApplicationOfferRecord {
  const input = CreateOfferSchema.parse(rawInput);
  const app = assertApplicationExists(db, applicationId);
  const nowIso = now().toISOString();

  const startDate = normalizeOptionalOfferDate(input.startDate, "startDate");
  const decisionDeadline = normalizeOptionalOfferDate(
    input.decisionDeadline,
    "decisionDeadline"
  );

  const row: typeof applicationOffers.$inferInsert = {
    id: crypto.randomUUID(),
    applicationId,
    status: input.status,
    baseAmount: input.baseAmount ?? null,
    bonusAmount: input.bonusAmount ?? null,
    equityAmount: input.equityAmount ?? null,
    equityVesting: input.equityVesting?.trim() || null,
    currency: input.currency ?? null,
    period: input.period ?? null,
    location: input.location?.trim() || null,
    workplaceType: input.workplaceType ?? null,
    startDate,
    decisionDeadline,
    notes: input.notes ?? null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  db.transaction(
    (tx) => {
      tx.insert(applicationOffers).values(row).run();

      if (STATUSES_THAT_ADVANCE_TO_OFFER.has(app.status)) {
        tx.update(applications)
          .set({ status: "offer", updatedAt: nowIso })
          .where(eq(applications.id, applicationId))
          .run();
        tx.insert(applicationEvents)
          .values({
            id: crypto.randomUUID(),
            applicationId,
            priorStatus: app.status,
            newStatus: "offer",
            note: formatOfferSummary({
              currency: row.currency,
              total: annualizedOfferTotal(row as ApplicationOfferRecord),
            }),
            occurredAt: nowIso,
          })
          .run();
      }
    },
    { behavior: "immediate" }
  );

  return row as ApplicationOfferRecord;
}

export function updateOffer(
  applicationId: string,
  offerId: string,
  rawInput: unknown,
  db: AppDatabase = getDb(),
  now: () => Date = () => new Date()
): ApplicationOfferRecord {
  const input = UpdateOfferSchema.parse(rawInput);
  const existing = getOffer(applicationId, offerId, db);
  if (!existing) {
    throw new ApplicationServiceError(
      "OFFER_NOT_FOUND",
      404,
      `Offer not found: ${offerId}`
    );
  }

  const nowIso = now().toISOString();
  const updates = {
    status: input.status ?? existing.status,
    baseAmount:
      input.baseAmount !== undefined ? input.baseAmount : existing.baseAmount,
    bonusAmount:
      input.bonusAmount !== undefined ? input.bonusAmount : existing.bonusAmount,
    equityAmount:
      input.equityAmount !== undefined
        ? input.equityAmount
        : existing.equityAmount,
    equityVesting:
      input.equityVesting !== undefined
        ? input.equityVesting?.trim() || null
        : existing.equityVesting,
    currency:
      input.currency !== undefined ? input.currency : existing.currency,
    period: input.period !== undefined ? input.period : existing.period,
    location:
      input.location !== undefined
        ? input.location?.trim() || null
        : existing.location,
    workplaceType:
      input.workplaceType !== undefined
        ? input.workplaceType
        : existing.workplaceType,
    startDate:
      input.startDate !== undefined
        ? normalizeOptionalOfferDate(input.startDate, "startDate")
        : existing.startDate,
    decisionDeadline:
      input.decisionDeadline !== undefined
        ? normalizeOptionalOfferDate(input.decisionDeadline, "decisionDeadline")
        : existing.decisionDeadline,
    notes: input.notes !== undefined ? input.notes : existing.notes,
    updatedAt: nowIso,
  };

  db.update(applicationOffers)
    .set(updates)
    .where(eq(applicationOffers.id, existing.id))
    .run();

  return { ...existing, ...updates };
}

export function deleteOffer(
  applicationId: string,
  offerId: string,
  db: AppDatabase = getDb()
): boolean {
  const existing = getOffer(applicationId, offerId, db);
  if (!existing) return false;
  db.delete(applicationOffers)
    .where(eq(applicationOffers.id, existing.id))
    .run();
  return true;
}
