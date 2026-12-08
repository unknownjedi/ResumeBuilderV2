import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import { jobRequirements, matchRuns } from "@/server/db/schema/jobs";
import {
  MATCH_RUN_RETENTION_LIMIT,
  computeJobMatch,
  parseLocationParts,
} from "@/server/services/matching";
import { ingestManualJob } from "@/server/services/jobs";
import { extractYearsExperienceRange } from "@/server/services/seniority";
import {
  createExperience,
  createSkill,
  upsertProfile,
} from "@/server/services/profile";
import {
  deriveRoleCoreTokens,
  matchesTargetRoleTitle,
} from "@/server/services/role-matching";
import { createSearchProfile } from "@/server/services/search-profiles";

function insertRequirement(
  db: ReturnType<typeof createTestDatabase>["db"],
  jobId: string,
  overrides: Partial<typeof jobRequirements.$inferInsert> = {}
): void {
  const now = new Date().toISOString();
  db.insert(jobRequirements)
    .values({
      id: `req-${Math.random().toString(36).slice(2)}`,
      jobId,
      requirementKey: "skill:kubernetes",
      requirementText: "5+ years of Kubernetes experience",
      normalizedSkill: "Kubernetes",
      category: "experience",
      priority: "must_have",
      analysisVersion: "1",
      stableSignature: `sig-${Math.random().toString(36).slice(2)}`,
      sortOrder: 0,
      createdAt: now,
      updatedAt: now,
      ...overrides,
    })
    .run();
}

describe("Fix matching and location bugs", () => {
  it("BUG-107: US state abbreviations are treated as regions, not countries", () => {
    const sf = parseLocationParts("San Francisco, CA");
    expect(sf.city).toBe("san francisco");
    expect(sf.region).toBe("ca");
    expect(sf.countryCode).toBe("US");

    const indy = parseLocationParts("Indianapolis, IN");
    expect(indy.city).toBe("indianapolis");
    expect(indy.region).toBe("in");
    expect(indy.countryCode).toBe("US");

    const austin = parseLocationParts("Austin, TX");
    expect(austin.city).toBe("austin");
    expect(austin.region).toBe("tx");
    expect(austin.countryCode).toBe("US");

    const canada = parseLocationParts("Toronto, Canada");
    expect(canada.city).toBe("toronto");
    expect(canada.countryCode).toBe("CA");
  });

  it("BUG-112: hyphenated city names stay in one segment", () => {
    const winston = parseLocationParts("Winston-Salem, NC");
    expect(winston.city).toBe("winston-salem");
    expect(winston.region).toBe("nc");
    expect(winston.countryCode).toBe("US");

    const baden = parseLocationParts("Baden-Württemberg, Germany");
    expect(baden.city).toBe("baden-württemberg");
    expect(baden.countryCode).toBe("DE");
  });

  it("BUG-113: New Hampshire normalizes to a US region", () => {
    const nh = parseLocationParts("New Hampshire");
    expect(nh.region).toBe("nh");
    expect(nh.countryCode).toBe("US");
    expect(nh.city).toBeNull();
  });

  it("BUG-114: worldwide remote phrasing wins over an explicit country code", () => {
    const worldwide = parseLocationParts("Remote - Worldwide", "US");
    expect(worldwide.isUnrestrictedRemote).toBe(true);
    expect(worldwide.countryCode).toBeNull();

    const explicitGlobal = parseLocationParts("Remote - Worldwide, US", "US");
    expect(explicitGlobal.isUnrestrictedRemote).toBe(true);

    const countryOnly = parseLocationParts("Remote - US only", "US");
    expect(countryOnly.isUnrestrictedRemote).toBe(false);
  });

  it("BUG-108: years of experience cannot be satisfied by unrelated tenure", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      upsertProfile(
        {
          fullName: "Aarav Sharma",
          email: "aarav@example.com",
          summary: "Backend engineer.",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );
      createExperience(
        {
          employer: "Unrelated Co",
          title: "Backend Engineer",
          startDate: "2014-01",
          isCurrent: true,
          description: "Built TypeScript APIs and reporting jobs.",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );
      createSkill(
        {
          canonicalName: "Kubernetes",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );

      const ingested = await ingestManualJob(
        {
          title: "Platform Engineer",
          companyName: "Target Co",
          descriptionText: "5+ years of Kubernetes experience required.",
        },
        db
      );
      insertRequirement(db, ingested.job!.id);
      const profile = createSearchProfile({ name: "Platform" }, db);

      const match = computeJobMatch({
        jobId: ingested.job!.id,
        searchProfileId: profile.id,
        db,
        sqlite,
      });
      const evidence = match.evidence.find(
        (item) => item.jobRequirementId === match.evidence[0]?.jobRequirementId
      );
      expect(evidence?.supportState).toBe("partially_supported");
      expect(evidence?.explanation.toLowerCase()).toContain("skill");
    } finally {
      sqlite.close();
    }
  });

  it("BUG-111: company founding/age context is not treated as candidate years", () => {
    const founded = extractYearsExperienceRange(
      "Backend Engineer",
      "Founded in 2010, we have 5 to 10 years of experience serving enterprise customers."
    );
    expect(founded.minYears).toBeNull();
    expect(founded.maxYears).toBeNull();
    expect(founded.signals).toEqual([]);

    const real = extractYearsExperienceRange(
      "Backend Engineer",
      "Candidates need 5 to 8 years of experience building distributed systems."
    );
    expect(real.minYears).toBe(5);
    expect(real.maxYears).toBe(8);
  });

  it("BUG-129: compound role variants match symmetrically", () => {
    for (const target of [
      "Full Stack Engineer",
      "Fullstack Engineer",
      "Full-Stack Engineer",
    ]) {
      const roleCoreTokens = deriveRoleCoreTokens([target]);
      for (const candidate of [
        "Full Stack Engineer",
        "Fullstack Engineer",
        "Full-Stack Engineer",
        "Senior Fullstack Developer",
      ]) {
        expect(matchesTargetRoleTitle(candidate, { targetTitles: [target], roleCoreTokens })).toBe(
          true
        );
      }
    }

    const frontendTokens = deriveRoleCoreTokens(["Front End Engineer"]);
    expect(
      matchesTargetRoleTitle("Frontend Engineer", {
        targetTitles: ["Front End Engineer"],
        roleCoreTokens: frontendTokens,
      })
    ).toBe(true);

    const backendTokens = deriveRoleCoreTokens(["Back End Engineer"]);
    expect(
      matchesTargetRoleTitle("Backend Engineer", {
        targetTitles: ["Back End Engineer"],
        roleCoreTokens: backendTokens,
      })
    ).toBe(true);
  });

  it("BUG-166: match runs and evidence are pruned to a bounded per-pair history", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      upsertProfile(
        {
          fullName: "Aarav Sharma",
          email: "aarav@example.com",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );
      createSkill(
        {
          canonicalName: "TypeScript",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );
      const ingested = await ingestManualJob(
        {
          title: "Software Engineer",
          companyName: "Retention Co",
          descriptionText: "Requirements: TypeScript.",
        },
        db
      );
      insertRequirement(db, ingested.job!.id, {
        requirementKey: "skill:typescript",
        requirementText: "TypeScript experience",
        normalizedSkill: "TypeScript",
        category: "skill",
      });
      const profile = createSearchProfile({ name: "Retention" }, db);

      let latestRunId = "";
      for (let i = 0; i < MATCH_RUN_RETENTION_LIMIT + 3; i++) {
        const result = computeJobMatch({
          jobId: ingested.job!.id,
          searchProfileId: profile.id,
          db,
          sqlite,
        });
        latestRunId = result.matchRunId;
      }

      const rows = db
        .select({ id: matchRuns.id, createdAt: matchRuns.createdAt })
        .from(matchRuns)
        .where(
          and(
            eq(matchRuns.jobId, ingested.job!.id),
            eq(matchRuns.searchProfileId, profile.id)
          )
        )
        .all();
      expect(rows).toHaveLength(MATCH_RUN_RETENTION_LIMIT);
      expect(rows.some((row) => row.id === latestRunId)).toBe(true);

      const latest = rows.reduce((max, row) =>
        row.createdAt > max.createdAt ? row : max
      );
      expect(latest.id).toBe(latestRunId);
      const evidenceCount = sqlite
        .prepare(`SELECT COUNT(*) AS count FROM match_evidence WHERE match_run_id = ?`)
        .get(latestRunId) as { count: number };
      expect(evidenceCount.count).toBeGreaterThan(0);
    } finally {
      sqlite.close();
    }
  });
});
