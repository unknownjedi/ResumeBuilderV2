import crypto from "node:crypto";
import { and, asc, eq, max } from "drizzle-orm";
import { z } from "zod";
import { getDb, type AppDatabase } from "../db/client";
import {
  applicationEvents,
  applications,
  type ApplicationStatus,
} from "../db/schema/applications";
import {
  INTERVIEW_OUTCOMES,
  INTERVIEW_ROUND_TYPES,
  interviewRounds,
  type InterviewOutcome,
  type InterviewRoundType,
} from "../db/schema/ops";
import { ApplicationServiceError } from "./applications";

export interface InterviewRoundRecord {
  id: string;
  applicationId: string;
  roundNumber: number;
  roundType: InterviewRoundType;
  scheduledAt: string | null;
  durationMinutes: number | null;
  interviewer: string | null;
  location: string | null;
  notes: string | null;
  outcome: InterviewOutcome;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const INTERVIEW_ROUND_TYPE_LABELS: Record<
  InterviewRoundType,
  string
> = {
  recruiter_screen: "Recruiter screen",
  phone_screen: "Phone screen",
  technical: "Technical interview",
  coding: "Coding interview",
  system_design: "System design",
  behavioral: "Behavioral interview",
  hiring_manager: "Hiring manager",
  onsite: "Onsite",
  final: "Final round",
  other: "Other",
};

export const INTERVIEW_OUTCOME_LABELS: Record<InterviewOutcome, string> = {
  scheduled: "Scheduled",
  completed: "Completed",
  passed: "Passed",
  failed: "Failed",
  cancelled: "Cancelled",
  no_show: "No show",
};

const COMPLETED_OUTCOMES: ReadonlySet<InterviewOutcome> = new Set([
  "completed",
  "passed",
  "failed",
]);

const STATUSES_THAT_ADVANCE_TO_INTERVIEWING: ReadonlySet<ApplicationStatus> =
  new Set(["applied", "response_received"]);

function nullableTrimmedString(maxLength: number) {
  return z
    .string()
    .trim()
    .max(maxLength)
    .nullable()
    .optional();
}

export const CreateInterviewRoundSchema = z
  .object({
    roundType: z.enum(INTERVIEW_ROUND_TYPES).optional().default("technical"),
    scheduledAt: z.string().trim().max(64).nullable().optional(),
    durationMinutes: z.number().int().min(1).max(480).nullable().optional(),
    interviewer: nullableTrimmedString(200),
    location: nullableTrimmedString(500),
    notes: z.string().max(10_000).nullable().optional(),
    outcome: z.enum(INTERVIEW_OUTCOMES).optional().default("scheduled"),
    completedAt: z.string().trim().max(64).nullable().optional(),
  })
  .strict();

export const UpdateInterviewRoundSchema = z
  .object({
    roundType: z.enum(INTERVIEW_ROUND_TYPES).optional(),
    roundNumber: z.number().int().min(1).max(999).optional(),
    scheduledAt: z.string().trim().max(64).nullable().optional(),
    durationMinutes: z.number().int().min(1).max(480).nullable().optional(),
    interviewer: nullableTrimmedString(200),
    location: nullableTrimmedString(500),
    notes: z.string().max(10_000).nullable().optional(),
    outcome: z.enum(INTERVIEW_OUTCOMES).optional(),
    completedAt: z.string().trim().max(64).nullable().optional(),
  })
  .strict();

/**
 * Accepts any ISO-8601 date or date/time string and normalizes it to a UTC
 * ISO timestamp. Rejects free-form text so calendar export stays reliable.
 */
export function normalizeInterviewDate(
  raw: string,
  fieldName = "scheduledAt"
): string {
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) {
    throw new ApplicationServiceError(
      "INVALID_DATE",
      400,
      `${fieldName} must be a valid ISO-8601 date/time string.`
    );
  }
  return new Date(parsed).toISOString();
}

function normalizeOptionalDate(
  raw: string | null | undefined,
  fieldName: string
): string | null {
  if (raw === undefined) return null;
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return normalizeInterviewDate(trimmed, fieldName);
}

function assertApplicationExists(db: AppDatabase, applicationId: string) {
  const row = db
    .select({
      id: applications.id,
      status: applications.status,
    })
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

export function listInterviewRounds(
  applicationId: string,
  db: AppDatabase = getDb()
): InterviewRoundRecord[] {
  assertApplicationExists(db, applicationId);
  return db
    .select()
    .from(interviewRounds)
    .where(eq(interviewRounds.applicationId, applicationId))
    .orderBy(asc(interviewRounds.roundNumber), asc(interviewRounds.createdAt))
    .all();
}

export function getInterviewRound(
  applicationId: string,
  roundId: string,
  db: AppDatabase = getDb()
): InterviewRoundRecord | null {
  const row = db
    .select()
    .from(interviewRounds)
    .where(
      and(
        eq(interviewRounds.id, roundId),
        eq(interviewRounds.applicationId, applicationId)
      )
    )
    .get();
  return row ?? null;
}

/**
 * Picks the soonest upcoming interview round that is still scheduled. Used by
 * the UI to surface "next interview" without any client-side date math drift.
 */
export function pickNextInterview(
  rounds: readonly InterviewRoundRecord[],
  now: Date = new Date()
): InterviewRoundRecord | null {
  const nowMs = now.getTime();
  const upcoming = rounds
    .filter(
      (round) =>
        round.outcome === "scheduled" &&
        round.scheduledAt !== null &&
        Number.isFinite(Date.parse(round.scheduledAt)) &&
        Date.parse(round.scheduledAt) >= nowMs
    )
    .sort(
      (a, b) => Date.parse(a.scheduledAt!) - Date.parse(b.scheduledAt!)
    );
  return upcoming[0] ?? null;
}

/**
 * Creates an interview round with the next sequential round number. When the
 * application is already in `applied` or `response_received`, the pipeline is
 * advanced to `interviewing` and an audit event is appended.
 */
export function createInterviewRound(
  applicationId: string,
  rawInput: unknown,
  db: AppDatabase = getDb(),
  now: () => Date = () => new Date()
): InterviewRoundRecord {
  const input = CreateInterviewRoundSchema.parse(rawInput);
  const app = assertApplicationExists(db, applicationId);

  const scheduledAt = normalizeOptionalDate(input.scheduledAt, "scheduledAt");
  let completedAt = normalizeOptionalDate(input.completedAt, "completedAt");
  const nowIso = now().toISOString();
  if (COMPLETED_OUTCOMES.has(input.outcome) && !completedAt) {
    completedAt = nowIso;
  }

  const maxRow = db
    .select({ value: max(interviewRounds.roundNumber) })
    .from(interviewRounds)
    .where(eq(interviewRounds.applicationId, applicationId))
    .get();
  const nextRoundNumber = (maxRow?.value ?? 0) + 1;

  const row: typeof interviewRounds.$inferInsert = {
    id: crypto.randomUUID(),
    applicationId,
    roundNumber: nextRoundNumber,
    roundType: input.roundType,
    scheduledAt,
    durationMinutes: input.durationMinutes ?? null,
    interviewer: input.interviewer?.trim() || null,
    location: input.location?.trim() || null,
    notes: input.notes ?? null,
    outcome: input.outcome,
    completedAt,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  db.transaction(
    (tx) => {
      tx.insert(interviewRounds).values(row).run();

      if (STATUSES_THAT_ADVANCE_TO_INTERVIEWING.has(app.status)) {
        tx.update(applications)
          .set({ status: "interviewing", updatedAt: nowIso })
          .where(eq(applications.id, applicationId))
          .run();
        tx.insert(applicationEvents)
          .values({
            id: crypto.randomUUID(),
            applicationId,
            priorStatus: app.status,
            newStatus: "interviewing",
            note: `Interview round ${nextRoundNumber} scheduled.`,
            occurredAt: nowIso,
          })
          .run();
      }
    },
    { behavior: "immediate" }
  );

  return row as InterviewRoundRecord;
}

export function updateInterviewRound(
  applicationId: string,
  roundId: string,
  rawInput: unknown,
  db: AppDatabase = getDb(),
  now: () => Date = () => new Date()
): InterviewRoundRecord {
  const input = UpdateInterviewRoundSchema.parse(rawInput);
  const existing = getInterviewRound(applicationId, roundId, db);
  if (!existing) {
    throw new ApplicationServiceError(
      "INTERVIEW_NOT_FOUND",
      404,
      `Interview round not found: ${roundId}`
    );
  }

  const nowIso = now().toISOString();
  const nextOutcome = input.outcome ?? existing.outcome;

  if (
    input.roundNumber !== undefined &&
    input.roundNumber !== existing.roundNumber
  ) {
    const clash = db
      .select({ id: interviewRounds.id })
      .from(interviewRounds)
      .where(
        and(
          eq(interviewRounds.applicationId, applicationId),
          eq(interviewRounds.roundNumber, input.roundNumber)
        )
      )
      .get();
    if (clash) {
      throw new ApplicationServiceError(
        "ROUND_NUMBER_TAKEN",
        409,
        `Interview round ${input.roundNumber} already exists for this application.`
      );
    }
  }

  let nextCompletedAt = existing.completedAt;
  if (input.completedAt !== undefined) {
    nextCompletedAt = input.completedAt
      ? normalizeInterviewDate(input.completedAt, "completedAt")
      : null;
  }
  if (COMPLETED_OUTCOMES.has(nextOutcome) && !nextCompletedAt) {
    nextCompletedAt = nowIso;
  }

  const updates = {
    roundType: input.roundType ?? existing.roundType,
    roundNumber: input.roundNumber ?? existing.roundNumber,
    scheduledAt:
      input.scheduledAt !== undefined
        ? normalizeOptionalDate(input.scheduledAt, "scheduledAt")
        : existing.scheduledAt,
    durationMinutes:
      input.durationMinutes !== undefined
        ? input.durationMinutes
        : existing.durationMinutes,
    interviewer:
      input.interviewer !== undefined
        ? input.interviewer?.trim() || null
        : existing.interviewer,
    location:
      input.location !== undefined
        ? input.location?.trim() || null
        : existing.location,
    notes: input.notes !== undefined ? input.notes : existing.notes,
    outcome: nextOutcome,
    completedAt: nextCompletedAt,
    updatedAt: nowIso,
  };

  db.update(interviewRounds)
    .set(updates)
    .where(eq(interviewRounds.id, existing.id))
    .run();

  return { ...existing, ...updates };
}

export function deleteInterviewRound(
  applicationId: string,
  roundId: string,
  db: AppDatabase = getDb()
): boolean {
  const existing = getInterviewRound(applicationId, roundId, db);
  if (!existing) return false;
  db.delete(interviewRounds)
    .where(eq(interviewRounds.id, existing.id))
    .run();
  return true;
}
