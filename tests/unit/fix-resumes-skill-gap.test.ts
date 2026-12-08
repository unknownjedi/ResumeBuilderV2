import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import { skills as careerSkills } from "@/server/db/schema/career";
import {
  jobRequirements,
  jobs,
  searchProfiles,
  type RequirementPriority,
  type CandidateResponse,
} from "@/server/db/schema/jobs";
import { getSkillGapReport } from "@/server/services/skill-gap";

type TestDb = ReturnType<typeof createTestDatabase>;

const TS = "2026-01-01T00:00:00.000Z";
const PROFILE_ID = "profile-gap";

function insertProfile(
  db: TestDb["db"],
  targetTitles: string[] = ["Backend Engineer"]
): void {
  db.insert(searchProfiles)
    .values({
      id: PROFILE_ID,
      name: "Backend",
      targetTitlesJson: JSON.stringify(targetTitles),
      createdAt: TS,
      updatedAt: TS,
    })
    .run();
}

function insertJob(db: TestDb["db"], id: string, title = "Backend Engineer"): void {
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
    priority?: RequirementPriority;
    overrideState?: "active" | "orphaned";
    userPriorityOverride?: RequirementPriority | null;
    candidateResponse?: CandidateResponse;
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

describe("skill gap aggregation", () => {
  let testDb: TestDb;

  beforeEach(() => {
    testDb = createTestDatabase();
    insertProfile(testDb.db);
  });

  afterEach(() => {
    testDb.cleanup();
  });

  it("counts distinct jobs so share never exceeds 100%", () => {
    const { db } = testDb;
    insertJob(db, "job-1");
    insertJob(db, "job-2");

    // job-1 repeats React in two requirement rows.
    insertRequirement(db, {
      id: "r-1",
      jobId: "job-1",
      normalizedSkill: "react",
      priority: "must_have",
    });
    insertRequirement(db, {
      id: "r-2",
      jobId: "job-1",
      normalizedSkill: "react",
      priority: "preferred",
    });
    insertRequirement(db, {
      id: "r-3",
      jobId: "job-2",
      normalizedSkill: "react",
      priority: "preferred",
    });
    insertRequirement(db, {
      id: "r-4",
      jobId: "job-1",
      normalizedSkill: "kubernetes",
      priority: "must_have",
    });
    insertRequirement(db, {
      id: "r-5",
      jobId: "job-1",
      normalizedSkill: "kubernetes",
      priority: "must_have",
    });

    const report = getSkillGapReport(PROFILE_ID, db);
    expect(report.totalJobsConsidered).toBe(2);

    const react = report.gaps.find((gap) => gap.skill === "react");
    expect(react?.count).toBe(2);
    expect(react?.frequency).toBe(1);
    expect(react?.weightedScore).toBe(5);

    const kubernetes = report.gaps.find((gap) => gap.skill === "kubernetes");
    expect(kubernetes?.count).toBe(1);
    expect(kubernetes?.frequency).toBe(0.5);

    expect(report.learnNext[0]?.reason).toContain("of 2 matching jobs");
    expect(report.learnNext[0]?.reason).not.toContain("of 1 matching job");
  });

  it("excludes rejected, archived and unverified skills from coverage", () => {
    const { db } = testDb;
    insertJob(db, "job-1");

    insertSkill(db, "skill-react", "React", "verified");
    insertSkill(db, "skill-typescript", "TypeScript", "needs_review");
    insertSkill(db, "skill-kotlin", "Kotlin", "rejected");
    insertSkill(db, "skill-graphql", "GraphQL", "archived");

    for (const skill of ["react", "typescript", "kotlin", "graphql"]) {
      insertRequirement(db, {
        id: `r-${skill}`,
        jobId: "job-1",
        normalizedSkill: skill,
      });
    }

    const report = getSkillGapReport(PROFILE_ID, db);
    expect(report.coveredSkills.map((skill) => skill.skill)).toEqual(["react"]);
    expect(report.gaps.map((gap) => gap.skill).sort()).toEqual([
      "graphql",
      "kotlin",
      "typescript",
    ]);
  });

  it("ignores orphaned requirements, declined requirements, and honors priority overrides", () => {
    const { db } = testDb;
    insertJob(db, "job-1");
    insertSkill(db, "skill-react", "React", "verified");

    insertRequirement(db, {
      id: "r-orphaned",
      jobId: "job-1",
      normalizedSkill: "go",
      priority: "must_have",
      overrideState: "orphaned",
    });
    insertRequirement(db, {
      id: "r-kubernetes",
      jobId: "job-1",
      normalizedSkill: "kubernetes",
      priority: "responsibility",
      userPriorityOverride: "must_have",
    });
    insertRequirement(db, {
      id: "r-rust",
      jobId: "job-1",
      normalizedSkill: "rust",
      priority: "must_have",
      userPriorityOverride: "preferred",
    });
    insertRequirement(db, {
      id: "r-react-declined",
      jobId: "job-1",
      normalizedSkill: "react",
      priority: "preferred",
      candidateResponse: "candidate_confirms_does_not_have",
    });

    const report = getSkillGapReport(PROFILE_ID, db);
    expect(report.totalRequirementsAnalyzed).toBe(3);
    expect(report.gaps.some((gap) => gap.skill === "go")).toBe(false);
    expect(report.coveredSkills).toHaveLength(0);

    const kubernetes = report.gaps.find((gap) => gap.skill === "kubernetes");
    expect(kubernetes?.weightedScore).toBe(3);

    const rust = report.gaps.find((gap) => gap.skill === "rust");
    expect(rust?.weightedScore).toBe(2);

    // The user explicitly said they do not have React, so it stays a gap even
    // though a verified React skill exists.
    const react = report.gaps.find((gap) => gap.skill === "react");
    expect(react?.count).toBe(1);

    expect(report.learnNext[0]?.skill).toBe("kubernetes");
  });
});
