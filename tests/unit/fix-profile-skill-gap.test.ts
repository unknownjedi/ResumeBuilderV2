import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import { skills as careerSkills } from "@/server/db/schema/career";
import { jobRequirements, jobs } from "@/server/db/schema/jobs";
import { createSearchProfile } from "@/server/services/search-profiles";
import { getSkillGapReport } from "@/server/services/skill-gap";

type TestDb = ReturnType<typeof createTestDatabase>;

const TS = "2026-01-01T00:00:00.000Z";

function insertJob(db: TestDb["db"], id: string, title: string): void {
  db.insert(jobs)
    .values({
      id,
      companyName: `Company ${id}`,
      title,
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

function insertSkill(
  db: TestDb["db"],
  id: string,
  canonicalName: string,
  verificationStatus: "needs_review" | "verified" | "rejected" | "archived"
): void {
  db.insert(careerSkills)
    .values({
      id,
      canonicalName,
      normalizedKey: canonicalName.toLowerCase(),
      aliasesJson: "[]",
      verificationStatus,
      origin: "manual",
      createdAt: TS,
      updatedAt: TS,
    })
    .run();
}

function insertRequirement(
  db: TestDb["db"],
  params: {
    id: string;
    jobId: string;
    normalizedSkill: string;
    priority?: "must_have" | "preferred" | "responsibility" | "unspecified";
    overrideState?: "active" | "orphaned";
    userPriorityOverride?: "must_have" | "preferred" | "responsibility" | "unspecified" | null;
    candidateResponse?:
      | "not_reviewed"
      | "candidate_confirms_has"
      | "candidate_confirms_does_not_have";
  }
): void {
  db.insert(jobRequirements)
    .values({
      id: params.id,
      jobId: params.jobId,
      requirementKey: params.normalizedSkill,
      requirementText: params.normalizedSkill,
      normalizedSkill: params.normalizedSkill,
      category: "skill",
      priority: params.priority ?? "must_have",
      overrideState: params.overrideState ?? "active",
      userPriorityOverride: params.userPriorityOverride ?? null,
      candidateResponse: params.candidateResponse ?? "not_reviewed",
      analysisVersion: "test",
      stableSignature: params.id,
      sortOrder: 0,
      createdAt: TS,
      updatedAt: TS,
    })
    .run();
}

describe("skill gap aggregation fixes", () => {
  let testDb: TestDb;
  let profileId: string;

  beforeEach(() => {
    testDb = createTestDatabase();
    const profile = createSearchProfile(
      { name: "Backend", targetTitles: ["Backend Engineer"] },
      testDb.db
    );
    profileId = profile.id;
  });

  afterEach(() => {
    testDb.cleanup();
  });

  it("counts each job once even when it repeats a requirement", () => {
    const { db } = testDb;
    insertJob(db, "job-1", "Backend Engineer");
    insertJob(db, "job-2", "Backend Engineer");

    insertRequirement(db, { id: "r-1", jobId: "job-1", normalizedSkill: "react" });
    insertRequirement(db, { id: "r-2", jobId: "job-1", normalizedSkill: "react" });
    insertRequirement(db, { id: "r-3", jobId: "job-2", normalizedSkill: "react" });
    insertRequirement(db, {
      id: "r-4",
      jobId: "job-1",
      normalizedSkill: "kubernetes",
    });
    insertRequirement(db, {
      id: "r-5",
      jobId: "job-1",
      normalizedSkill: "kubernetes",
    });

    const report = getSkillGapReport(profileId, db);
    expect(report.totalJobsConsidered).toBe(2);

    const react = report.gaps.find((gap) => gap.skill === "react");
    expect(react?.count).toBe(2);
    expect(react?.frequency).toBe(1);
    expect(react?.frequency).toBeLessThanOrEqual(1);

    const kubernetes = report.gaps.find((gap) => gap.skill === "kubernetes");
    expect(kubernetes?.count).toBe(1);
    expect(kubernetes?.frequency).toBe(0.5);
    expect(kubernetes?.weightedScore).toBe(3);

    expect(report.learnNext[0]?.reason).toContain("of 2 matching jobs");
  });

  it("only treats verified, non-archived career skills as covered", () => {
    const { db } = testDb;
    insertJob(db, "job-1", "Backend Engineer");

    insertSkill(db, "skill-react", "React", "verified");
    insertSkill(db, "skill-kubernetes", "Kubernetes", "rejected");
    insertSkill(db, "skill-graphql", "GraphQL", "archived");
    insertSkill(db, "skill-typescript", "TypeScript", "needs_review");

    for (const skill of ["react", "kubernetes", "graphql", "typescript"]) {
      insertRequirement(db, {
        id: `r-${skill}`,
        jobId: "job-1",
        normalizedSkill: skill,
      });
    }

    const report = getSkillGapReport(profileId, db);
    expect(report.coveredSkills.map((skill) => skill.skill)).toEqual(["react"]);
    expect(report.gaps.map((gap) => gap.skill).sort()).toEqual([
      "graphql",
      "kubernetes",
      "typescript",
    ]);
  });

  it("ignores orphaned requirements and honors priority overrides and candidate responses", () => {
    const { db } = testDb;
    insertJob(db, "job-1", "Backend Engineer");
    insertSkill(db, "skill-react", "React", "verified");

    insertRequirement(db, {
      id: "r-orphaned",
      jobId: "job-1",
      normalizedSkill: "go",
      overrideState: "orphaned",
      priority: "must_have",
    });
    insertRequirement(db, {
      id: "r-kubernetes",
      jobId: "job-1",
      normalizedSkill: "kubernetes",
      priority: "preferred",
      userPriorityOverride: "must_have",
    });
    insertRequirement(db, {
      id: "r-react",
      jobId: "job-1",
      normalizedSkill: "react",
      priority: "must_have",
      candidateResponse: "candidate_confirms_does_not_have",
    });

    const report = getSkillGapReport(profileId, db);
    expect(report.totalRequirementsAnalyzed).toBe(2);
    expect(report.gaps.some((gap) => gap.skill === "go")).toBe(false);
    expect(report.coveredSkills).toHaveLength(0);

    const kubernetes = report.gaps.find((gap) => gap.skill === "kubernetes");
    expect(kubernetes?.weightedScore).toBe(3);

    // The user explicitly said they do not have React, so it is reported as
    // a gap even though a verified React skill exists.
    const react = report.gaps.find((gap) => gap.skill === "react");
    expect(react?.count).toBe(1);
  });
});
