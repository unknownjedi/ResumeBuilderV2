import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import { applicationAnswers } from "@/server/db/schema/applications";
import { jobs, searchProfiles } from "@/server/db/schema/jobs";
import {
  applyLegacyCleanup,
  previewLegacyCleanup,
} from "@/server/services/maintenance-cleanup";

type TestDb = ReturnType<typeof createTestDatabase>;
const TS = "2026-01-01T00:00:00.000Z";
const PROFILE_ID = "profile-cleanup";

function insertProfile(db: TestDb["db"]): void {
  db.insert(searchProfiles)
    .values({
      id: PROFILE_ID,
      name: "Cleanup",
      createdAt: TS,
      updatedAt: TS,
    })
    .run();
}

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
    userEditedState: "generated" | "user_edited" | "user_verified";
    createdAt: string;
    updatedAt: string;
    promptText?: string;
  }
): void {
  db.insert(applicationAnswers)
    .values({
      id: params.id,
      jobId: "job-1",
      searchProfileId: PROFILE_ID,
      promptKey: "why_company",
      promptText: params.promptText ?? "Why do you want to work here?",
      answerText: `Answer ${params.id}.`,
      userEditedState: params.userEditedState,
      contentHash: `hash-${params.id}`,
      createdAt: params.createdAt,
      updatedAt: params.updatedAt,
    })
    .run();
}

describe("legacy cleanup answer dedupe", () => {
  let testDb: TestDb;

  beforeEach(() => {
    testDb = createTestDatabase();
    insertProfile(testDb.db);
    insertJob(testDb.db, "job-1");
  });

  afterEach(() => {
    testDb.cleanup();
  });

  it("keeps a user-verified answer over a newer generated duplicate", () => {
    const { db } = testDb;
    insertAnswer(db, {
      id: "verified",
      userEditedState: "user_verified",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    insertAnswer(db, {
      id: "generated-newer",
      userEditedState: "generated",
      createdAt: "2026-02-01T00:00:00.000Z",
      updatedAt: "2026-02-01T00:00:00.000Z",
    });

    const preview = previewLegacyCleanup({ searchProfileId: PROFILE_ID, db });
    expect(preview.duplicateAnswerCount).toBe(1);

    const result = applyLegacyCleanup({ searchProfileId: PROFILE_ID, db });
    expect(result.deletedAnswerCount).toBe(1);
    expect(
      db.select().from(applicationAnswers).all().map((row) => row.id)
    ).toEqual(["verified"]);
  });

  it("keeps a user-edited answer over a newer generated duplicate", () => {
    const { db } = testDb;
    insertAnswer(db, {
      id: "edited",
      userEditedState: "user_edited",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    insertAnswer(db, {
      id: "generated-newer",
      userEditedState: "generated",
      createdAt: "2026-02-01T00:00:00.000Z",
      updatedAt: "2026-02-01T00:00:00.000Z",
    });

    applyLegacyCleanup({ searchProfileId: PROFILE_ID, db });
    expect(
      db.select().from(applicationAnswers).all().map((row) => row.id)
    ).toEqual(["edited"]);
  });

  it("does not delete a user answer when two user-owned duplicates differ in state", () => {
    const { db } = testDb;
    insertAnswer(db, {
      id: "verified",
      userEditedState: "user_verified",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    insertAnswer(db, {
      id: "edited",
      userEditedState: "user_edited",
      createdAt: "2026-02-01T00:00:00.000Z",
      updatedAt: "2026-02-01T00:00:00.000Z",
    });

    const preview = previewLegacyCleanup({ searchProfileId: PROFILE_ID, db });
    expect(preview.duplicateAnswerCount).toBe(0);

    const result = applyLegacyCleanup({ searchProfileId: PROFILE_ID, db });
    expect(result.deletedAnswerCount).toBe(0);
    expect(db.select().from(applicationAnswers).all()).toHaveLength(2);
  });

  it("still removes older generated duplicates", () => {
    const { db } = testDb;
    insertAnswer(db, {
      id: "generated-old",
      userEditedState: "generated",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    insertAnswer(db, {
      id: "generated-new",
      userEditedState: "generated",
      createdAt: "2026-02-01T00:00:00.000Z",
      updatedAt: "2026-02-01T00:00:00.000Z",
    });

    expect(previewLegacyCleanup({ searchProfileId: PROFILE_ID, db }).duplicateAnswerCount).toBe(1);

    const result = applyLegacyCleanup({ searchProfileId: PROFILE_ID, db });
    expect(result.deletedAnswerCount).toBe(1);
    expect(
      db.select().from(applicationAnswers).all().map((row) => row.id)
    ).toEqual(["generated-new"]);
  });
});
