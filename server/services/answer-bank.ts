import crypto from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, type AppDatabase } from "../db/client";
import { applicationAnswers } from "../db/schema/applications";
import { answerBankEntries } from "../db/schema/ops";
import {
  ApplicationServiceError,
  updateApplicationAnswer,
  type HydratedApplicationAnswer,
} from "./applications";

export interface AnswerBankEntryRecord {
  id: string;
  question: string;
  normalizedQuestion: string;
  answerText: string;
  tags: string[];
  sourceApplicationId: string | null;
  timesUsed: number;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AnswerBankSearchOptions {
  query?: string;
  tag?: string;
  limit?: number;
}

const TagsSchema = z
  .array(z.string().trim().min(1).max(50))
  .max(20)
  .optional();

export const CreateAnswerBankEntrySchema = z
  .object({
    question: z.string().trim().min(1, "Question is required.").max(2000),
    answerText: z.string().trim().min(1, "Answer text is required.").max(40_000),
    tags: TagsSchema,
    sourceApplicationId: z.string().trim().min(1).max(128).nullable().optional(),
  })
  .strict();

export const UpdateAnswerBankEntrySchema = z
  .object({
    question: z.string().trim().min(1).max(2000).optional(),
    answerText: z.string().trim().min(1).max(40_000).optional(),
    tags: TagsSchema,
  })
  .strict();

export const SaveAnswerToBankSchema = z
  .object({
    applicationAnswerId: z.string().trim().min(1).max(128).optional(),
    question: z.string().trim().min(1).max(2000).optional(),
    answerText: z.string().trim().min(1).max(40_000).optional(),
    tags: TagsSchema,
    sourceApplicationId: z.string().trim().min(1).max(128).nullable().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.applicationAnswerId) return;
    if (!value.question) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["question"],
        message: "Provide applicationAnswerId or a question and answerText.",
      });
    }
    if (!value.answerText) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["answerText"],
        message: "Provide applicationAnswerId or a question and answerText.",
      });
    }
  });

export const ApplyBankEntrySchema = z
  .object({
    applicationAnswerId: z.string().trim().min(1).max(128),
  })
  .strict();

/**
 * Stable comparison key for questions: case/punctuation-insensitive so
 * "Why this company?" and "why  this company" dedupe to the same entry.
 * Unicode-aware: letters, numbers and combining marks from any script are
 * preserved instead of collapsing non-Latin questions to an empty key.
 */
export function normalizeBankQuestion(question: string): string {
  return question
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function parseTags(tagsJson: string | null | undefined): string[] {
  if (!tagsJson) return [];
  try {
    const parsed = JSON.parse(tagsJson);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (tag): tag is string => typeof tag === "string" && tag.trim().length > 0
    );
  } catch {
    return [];
  }
}

function dedupeTags(tags: readonly string[] | undefined): string[] {
  if (!tags) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of tags) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

function hydrateAnswerBankRow(
  row: typeof answerBankEntries.$inferSelect
): AnswerBankEntryRecord {
  return {
    id: row.id,
    question: row.question,
    normalizedQuestion: row.normalizedQuestion,
    answerText: row.answerText,
    tags: parseTags(row.tagsJson),
    sourceApplicationId: row.sourceApplicationId,
    timesUsed: row.timesUsed,
    lastUsedAt: row.lastUsedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function listAnswerBankEntries(
  db: AppDatabase = getDb(),
  options: AnswerBankSearchOptions = {}
): AnswerBankEntryRecord[] {
  const rows = db
    .select()
    .from(answerBankEntries)
    .orderBy(desc(answerBankEntries.updatedAt), desc(answerBankEntries.createdAt))
    .all()
    .map(hydrateAnswerBankRow);

  const normalizedQuery = options.query
    ? normalizeBankQuestion(options.query)
    : "";
  const normalizedTag = options.tag?.trim().toLowerCase() ?? "";
  const limit = Math.min(Math.max(options.limit ?? 200, 1), 500);

  const filtered = rows.filter((entry) => {
    if (normalizedTag) {
      const hasTag = entry.tags.some(
        (tag) => tag.toLowerCase() === normalizedTag
      );
      if (!hasTag) return false;
    }
    if (normalizedQuery) {
      const haystack = normalizeBankQuestion(
        `${entry.question} ${entry.answerText} ${entry.tags.join(" ")}`
      );
      if (!haystack.includes(normalizedQuery)) return false;
    }
    return true;
  });

  return filtered.slice(0, limit);
}

export function getAnswerBankEntry(
  id: string,
  db: AppDatabase = getDb()
): AnswerBankEntryRecord | null {
  const row = db
    .select()
    .from(answerBankEntries)
    .where(eq(answerBankEntries.id, id))
    .get();
  return row ? hydrateAnswerBankRow(row) : null;
}

/**
 * Inserts a bank entry, or updates the existing entry with the same normalized
 * question. Returns `created: false` when an existing entry was refreshed.
 */
export function saveAnswerToBank(
  input: {
    question: string;
    answerText: string;
    tags?: string[];
    sourceApplicationId?: string | null;
  },
  db: AppDatabase = getDb(),
  now: () => Date = () => new Date()
): { entry: AnswerBankEntryRecord; created: boolean } {
  const normalizedQuestion = normalizeBankQuestion(input.question);
  if (!normalizedQuestion) {
    throw new ApplicationServiceError(
      "INVALID_ANSWER_BANK_ENTRY",
      400,
      "Question must contain at least one letter or digit."
    );
  }
  const nowIso = now().toISOString();

  // The check-then-insert below must be atomic: two concurrent saves for the
  // same normalized question would otherwise both miss the existing row and
  // insert duplicates. `BEGIN IMMEDIATE` takes the write lock up front, so the
  // re-check inside the transaction sees the other writer's committed row.
  return db.transaction(
    (tx) => {
      const existing = tx
        .select()
        .from(answerBankEntries)
        .where(eq(answerBankEntries.normalizedQuestion, normalizedQuestion))
        .get();

      if (existing) {
        const tags =
          input.tags !== undefined
            ? dedupeTags(input.tags)
            : parseTags(existing.tagsJson);
        const updates = {
          question: input.question.trim(),
          answerText: input.answerText,
          tagsJson: JSON.stringify(tags),
          sourceApplicationId:
            input.sourceApplicationId !== undefined
              ? input.sourceApplicationId
              : existing.sourceApplicationId,
          updatedAt: nowIso,
        };
        tx.update(answerBankEntries)
          .set(updates)
          .where(eq(answerBankEntries.id, existing.id))
          .run();
        return {
          entry: hydrateAnswerBankRow({ ...existing, ...updates }),
          created: false,
        };
      }

      const row: typeof answerBankEntries.$inferInsert = {
        id: crypto.randomUUID(),
        question: input.question.trim(),
        normalizedQuestion,
        answerText: input.answerText,
        tagsJson: JSON.stringify(dedupeTags(input.tags)),
        sourceApplicationId: input.sourceApplicationId ?? null,
        timesUsed: 0,
        lastUsedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      tx.insert(answerBankEntries).values(row).run();
      return {
        entry: hydrateAnswerBankRow(
          row as typeof answerBankEntries.$inferSelect
        ),
        created: true,
      };
    },
    { behavior: "immediate" }
  );
}

export function createAnswerBankEntry(
  rawInput: unknown,
  db: AppDatabase = getDb(),
  now: () => Date = () => new Date()
): { entry: AnswerBankEntryRecord; created: boolean } {
  const input = CreateAnswerBankEntrySchema.parse(rawInput);
  return saveAnswerToBank(
    {
      question: input.question,
      answerText: input.answerText,
      tags: input.tags,
      sourceApplicationId: input.sourceApplicationId ?? null,
    },
    db,
    now
  );
}

/**
 * Copies an existing `application_answers` row into the answer bank. The bank
 * entry is keyed by the normalized question, so re-saving refreshes the answer
 * instead of creating duplicates.
 */
export function saveApplicationAnswerToBank(
  rawInput: unknown,
  db: AppDatabase = getDb(),
  now: () => Date = () => new Date()
): { entry: AnswerBankEntryRecord; created: boolean } {
  const input = SaveAnswerToBankSchema.parse(rawInput);

  let question = input.question;
  let answerText = input.answerText;
  let sourceApplicationId = input.sourceApplicationId ?? null;

  if (input.applicationAnswerId) {
    const answer = db
      .select()
      .from(applicationAnswers)
      .where(eq(applicationAnswers.id, input.applicationAnswerId))
      .get();
    if (!answer) {
      throw new ApplicationServiceError(
        "ANSWER_NOT_FOUND",
        404,
        `Application answer not found: ${input.applicationAnswerId}`
      );
    }
    question = answer.promptText;
    answerText = answer.answerText;
    sourceApplicationId = answer.applicationId ?? sourceApplicationId;
  }

  if (!question || !answerText || !answerText.trim()) {
    throw new ApplicationServiceError(
      "INVALID_ANSWER_BANK_ENTRY",
      400,
      "Only a non-empty answer can be saved to the answer bank."
    );
  }

  return saveAnswerToBank(
    {
      question,
      answerText,
      tags: input.tags,
      sourceApplicationId,
    },
    db,
    now
  );
}

export function updateAnswerBankEntry(
  id: string,
  rawInput: unknown,
  db: AppDatabase = getDb(),
  now: () => Date = () => new Date()
): AnswerBankEntryRecord {
  const input = UpdateAnswerBankEntrySchema.parse(rawInput);
  const existing = db
    .select()
    .from(answerBankEntries)
    .where(eq(answerBankEntries.id, id))
    .get();
  if (!existing) {
    throw new ApplicationServiceError(
      "ANSWER_BANK_ENTRY_NOT_FOUND",
      404,
      `Answer bank entry not found: ${id}`
    );
  }

  const nextQuestion = input.question ?? existing.question;
  const nextNormalized = normalizeBankQuestion(nextQuestion);
  if (!nextNormalized) {
    throw new ApplicationServiceError(
      "INVALID_ANSWER_BANK_ENTRY",
      400,
      "Question must contain at least one letter or digit."
    );
  }

  if (nextNormalized !== existing.normalizedQuestion) {
    const collision = db
      .select({ id: answerBankEntries.id })
      .from(answerBankEntries)
      .where(eq(answerBankEntries.normalizedQuestion, nextNormalized))
      .get();
    if (collision && collision.id !== existing.id) {
      throw new ApplicationServiceError(
        "ANSWER_BANK_DUPLICATE",
        409,
        "Another answer bank entry already uses that question."
      );
    }
  }

  const updates = {
    question: nextQuestion,
    normalizedQuestion: nextNormalized,
    answerText: input.answerText ?? existing.answerText,
    tagsJson:
      input.tags !== undefined
        ? JSON.stringify(dedupeTags(input.tags))
        : existing.tagsJson,
    updatedAt: now().toISOString(),
  };

  db.update(answerBankEntries)
    .set(updates)
    .where(eq(answerBankEntries.id, existing.id))
    .run();

  return hydrateAnswerBankRow({ ...existing, ...updates });
}

export function deleteAnswerBankEntry(
  id: string,
  db: AppDatabase = getDb()
): boolean {
  const existing = db
    .select({ id: answerBankEntries.id })
    .from(answerBankEntries)
    .where(eq(answerBankEntries.id, id))
    .get();
  if (!existing) return false;
  db.delete(answerBankEntries)
    .where(eq(answerBankEntries.id, id))
    .run();
  return true;
}

/**
 * Applies a bank entry to an existing application answer and records reuse.
 */
export function applyAnswerBankEntry(
  entryId: string,
  rawInput: unknown,
  db: AppDatabase = getDb(),
  now: () => Date = () => new Date()
): {
  entry: AnswerBankEntryRecord;
  answer: HydratedApplicationAnswer;
} {
  const input = ApplyBankEntrySchema.parse(rawInput);
  const entry = getAnswerBankEntry(entryId, db);
  if (!entry) {
    throw new ApplicationServiceError(
      "ANSWER_BANK_ENTRY_NOT_FOUND",
      404,
      `Answer bank entry not found: ${entryId}`
    );
  }

  const answer = updateApplicationAnswer(
    input.applicationAnswerId,
    {
      answerText: entry.answerText,
      userEditedState: "user_edited",
    },
    db,
    now
  );

  const nowIso = now().toISOString();
  const updates = {
    timesUsed: entry.timesUsed + 1,
    lastUsedAt: nowIso,
    updatedAt: nowIso,
  };
  db.update(answerBankEntries)
    .set(updates)
    .where(eq(answerBankEntries.id, entry.id))
    .run();

  return {
    entry: { ...entry, ...updates },
    answer,
  };
}
