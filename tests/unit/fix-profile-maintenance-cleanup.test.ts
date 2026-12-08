import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import { applicationAnswers } from "@/server/db/schema/applications";
import { jobs } from "@/server/db/schema/jobs";
import {
  applyLegacyCleanup,
  previewLegacyCleanup,
} from "@/server/services/maintenance-cleanup";
import { createSearchProfile } from "@/server/services/search-profiles";

type TestDb = ReturnType<typeof createTestDatabase>;
const TS = "2026-01-01T00:00:00.000Z";

function insertJob(db: TestDb["db"], id: string): void {
  db.insert(jobs)
    .values({
      id,
      companyName: "Cascade Tools",
      title: "Backend Engineer",
      descriptionText: "Build software.",
      descriptionHash: `hash-${id}`,
      firstSeenAt: TS,
      lastSeenAt: TS,
      lastVerifiedAt: TS,
      createdAt: TS,
      updatedAt: TS,
      status: "open",
    })
    .run();
}

function insertAnswer(
  db: TestDb["db"],
  params: {
    id: string;
    jobId: string;
    searchProfileId: string;
    promptText: string;
    answerText: string;
    userEditedState: "generated" | "user_edited" | "user_verified";
    createdAt: string;
    updatedAt: string;
  }
): void {
  db.insert(applicationAnswers)
    .values({
      id: params.id,
      jobId: params.jobId,
      searchProfileId: params.searchProfileId,
      promptKey: "why_company",
      promptText: params.promptText,
      answerText: params.answerText,
      userEditedState: params.userEditedState,
      contentHash: `hash-${params.id}`,
      createdAt: params.createdAt,
      updatedAt: params.updatedAt,
    })
    .run();
}

describe("legacy cleanup dedupe verification state", () => {
  let testDb: TestDb;
  let profileId: string;

  beforeEach(() => {
    testDb = createTestDatabase();
    insertJob(testDb.db, "job-1");
    profileId = createSearchProfile({ name: "Cleanup" }, testDb.db).id;
  });

  afterEach(() => {
    testDb.cleanup();
  });

  it("keeps a user-verified answer over a newer generated duplicate", () => {
    const { db } = testDb;
    insertAnswer(db, {
      id: "verified",
      jobId: "job-1",
      searchProfileId: profileId,
      promptText: "Why do you want to work here?",
      answerText: "Verified answer.",
      userEditedState: "user_verified",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    insertAnswer(db, {
      id: "generated-newer",
      jobId: "job-1",
      searchProfileId: profileId,
      promptText: "Why do you want to work here?",
      answerText: "Generated answer.",
      userEditedState: "generated",
      createdAt: "2026-02-01T00:00:00.000Z",
      updatedAt: "2026-02-01T00:00:00.000Z",
    });

    const preview = previewLegacyCleanup({ searchProfileId: profileId, db });
    expect(preview.duplicateAnswerCount).toBe(1);

    const result = applyLegacyCleanup({ searchProfileId: profileId, db });
    expect(result.deletedAnswerCount).toBe(1);
    const remaining = db.select().from(applicationAnswers).all();
    expect(remaining.map((row) => row.id)).toEqual(["verified"]);
  });

  it("prefers user-edited over a newer generated duplicate", () => {
    const { db } = testDb;
    insertAnswer(db, {
      id: "edited",
      jobId: "job-1",
      searchProfileId: profileId,
      promptText: "Why do you want to work here?",
      answerText: "Edited answer.",
      userEditedState: "user_edited",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    insertAnswer(db, {
      id: "generated-newer",
      jobId: "job-1",
      searchProfileId: profileId,
      promptText: "Why do you want to work here?",
      answerText: "Generated answer.",
      userEditedState: "generated",
      createdAt: "2026-02-01T00:00:00.000Z",
      updatedAt: "2026-02-01T00:00:00.000Z",
    });

    applyLegacyCleanup({ searchProfileId: profileId, db });
    const remaining = db.select().from(applicationAnswers).all();
    expect(remaining.map((row) => row.id)).toEqual(["edited"]);
  });

  it("does not collapse distinct non-Latin questions into one duplicate group", () => {
    const { db } = testDb;
    insertAnswer(db, {
      id: "jp-1",
      jobId: "job-1",
      searchProfileId: profileId,
      promptText: "なぜ当社で働きたいですか？",
      answerText: "第一の回答。",
      userEditedState: "generated",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    insertAnswer(db, {
      id: "jp-2",
      jobId: "job-1",
      searchProfileId: profileId,
      promptText: "あなたの強みは何ですか？",
      answerText: "第二の回答。",
      userEditedState: "generated",
      createdAt: "2026-01-02T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    });

    const preview = previewLegacyCleanup({ searchProfileId: profileId, db });
    expect(preview.duplicateAnswerCount).toBe(0);

    const result = applyLegacyCleanup({ searchProfileId: profileId, db });
    expect(result.deletedAnswerCount).toBe(0);
    expect(db.select().from(applicationAnswers).all()).toHaveLength(2);
  });
});
