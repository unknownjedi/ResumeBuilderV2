import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import {
  applicationAnswers,
  coverLetters,
  resumeDrafts,
} from "@/server/db/schema/applications";
import { jobs } from "@/server/db/schema/jobs";

const recomputeControl = vi.hoisted(() => ({ fail: false }));

vi.mock("@/server/services/matching", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/server/services/matching")>();
  return {
    ...actual,
    recomputeMatchesForSearchProfile: (
      ...args: Parameters<typeof actual.recomputeMatchesForSearchProfile>
    ) => {
      if (recomputeControl.fail) {
        throw new Error("forced recompute failure");
      }
      return actual.recomputeMatchesForSearchProfile(...args);
    },
  };
});

import {
  addSearchProfileSkill,
  createSearchProfile,
  deleteSearchProfile,
  deleteSearchProfileSkill,
  getSearchProfileById,
  listSearchProfileSkills,
  listSearchProfiles,
  updateSearchProfile,
  updateSearchProfileSkill,
} from "@/server/services/search-profiles";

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

describe("search profile write atomicity", () => {
  let testDb: TestDb;

  beforeEach(() => {
    recomputeControl.fail = false;
    testDb = createTestDatabase();
  });

  afterEach(() => {
    recomputeControl.fail = false;
    testDb.cleanup();
  });

  it("rolls back creation when match recomputation throws", () => {
    const { db } = testDb;
    recomputeControl.fail = true;

    expect(() => createSearchProfile({ name: "Rollback" }, db)).toThrow(
      "forced recompute failure"
    );
    expect(listSearchProfiles(db)).toHaveLength(0);
  });

  it("rolls back updates when match recomputation throws", () => {
    const { db } = testDb;
    const profile = createSearchProfile({ name: "Original" }, db);

    recomputeControl.fail = true;
    expect(() =>
      updateSearchProfile(profile.id, { name: "Renamed" }, db)
    ).toThrow("forced recompute failure");

    expect(getSearchProfileById(profile.id, db)?.name).toBe("Original");
  });

  it("rolls back skill writes when match recomputation throws", () => {
    const { db } = testDb;
    const profile = createSearchProfile({ name: "Skills" }, db);

    recomputeControl.fail = true;
    expect(() =>
      addSearchProfileSkill(
        profile.id,
        { displayLabel: "TypeScript", preference: "must_have" },
        db
      )
    ).toThrow("forced recompute failure");
    expect(listSearchProfileSkills(profile.id, db)).toHaveLength(0);

    recomputeControl.fail = false;
    const skill = addSearchProfileSkill(
      profile.id,
      { displayLabel: "TypeScript", preference: "must_have" },
      db
    );

    recomputeControl.fail = true;
    expect(() =>
      updateSearchProfileSkill(
        profile.id,
        skill.id,
        { preference: "preferred" },
        db
      )
    ).toThrow("forced recompute failure");
    expect(
      listSearchProfileSkills(profile.id, db).find((row) => row.id === skill.id)
        ?.preference
    ).toBe("must_have");

    expect(() => deleteSearchProfileSkill(profile.id, skill.id, db)).toThrow(
      "forced recompute failure"
    );
    expect(listSearchProfileSkills(profile.id, db)).toHaveLength(1);
  });
});

describe("search profile deletion protects tailored materials", () => {
  let testDb: TestDb;

  beforeEach(() => {
    testDb = createTestDatabase();
  });

  afterEach(() => {
    testDb.cleanup();
  });

  it("refuses to delete a profile that still owns drafts, cover letters or answers", () => {
    const { db } = testDb;
    insertJob(db, "job-1");
    const profile = createSearchProfile({ name: "Materials" }, db);

    db.insert(resumeDrafts)
      .values({
        id: "draft-1",
        jobId: "job-1",
        searchProfileId: profile.id,
        careerProfileSnapshotJson: "{}",
        careerProfileHash: "career-hash",
        jobSnapshotJson: "{}",
        jobDescriptionHash: "job-hash",
        structuredContentJson: "{}",
        createdAt: TS,
        updatedAt: TS,
      })
      .run();

    expect(() => deleteSearchProfile(profile.id, db)).toThrowError(
      expect.objectContaining({
        code: "SEARCH_PROFILE_HAS_MATERIALS",
        status: 409,
      })
    );

    db.delete(resumeDrafts).where(eq(resumeDrafts.id, "draft-1")).run();

    db.insert(coverLetters)
      .values({
        id: "letter-1",
        jobId: "job-1",
        searchProfileId: profile.id,
        structuredContentJson: "{}",
        contentHash: "cover-hash",
        createdAt: TS,
        updatedAt: TS,
      })
      .run();

    expect(() => deleteSearchProfile(profile.id, db)).toThrowError(
      expect.objectContaining({
        code: "SEARCH_PROFILE_HAS_MATERIALS",
        status: 409,
      })
    );

    db.delete(coverLetters).where(eq(coverLetters.id, "letter-1")).run();

    db.insert(applicationAnswers)
      .values({
        id: "answer-1",
        jobId: "job-1",
        searchProfileId: profile.id,
        promptKey: "why_company",
        promptText: "Why do you want to work here?",
        answerText: "Because of the mission.",
        contentHash: "answer-hash",
        createdAt: TS,
        updatedAt: TS,
      })
      .run();

    expect(() => deleteSearchProfile(profile.id, db)).toThrowError(
      expect.objectContaining({
        code: "SEARCH_PROFILE_HAS_MATERIALS",
        status: 409,
      })
    );

    db.delete(applicationAnswers)
      .where(eq(applicationAnswers.id, "answer-1"))
      .run();

    expect(deleteSearchProfile(profile.id, db)).toEqual({
      deleted: true,
      id: profile.id,
    });
    expect(getSearchProfileById(profile.id, db)).toBeNull();
  });

  it("allows material deletion only when the caller explicitly confirms it", () => {
    const { db } = testDb;
    insertJob(db, "job-1");
    const profile = createSearchProfile({ name: "Confirmed" }, db);

    db.insert(applicationAnswers)
      .values({
        id: "answer-1",
        jobId: "job-1",
        searchProfileId: profile.id,
        promptKey: "why_company",
        promptText: "Why do you want to work here?",
        answerText: "Because of the mission.",
        contentHash: "answer-hash",
        createdAt: TS,
        updatedAt: TS,
      })
      .run();

    expect(() => deleteSearchProfile(profile.id, db)).toThrowError(
      expect.objectContaining({ code: "SEARCH_PROFILE_HAS_MATERIALS" })
    );

    expect(
      deleteSearchProfile(profile.id, db, { confirmMaterialDeletion: true })
    ).toEqual({ deleted: true, id: profile.id });
    expect(db.select().from(applicationAnswers).all()).toHaveLength(0);
  });
});
