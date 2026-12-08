import { describe, expect, it } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import { jobRequirements } from "@/server/db/schema/jobs";
import { ingestManualJob } from "@/server/services/jobs";
import {
  MATCH_RUN_RETENTION_LIMIT,
  computeJobMatch,
  parseLocationParts,
} from "@/server/services/matching";
import { scoreLexicalBm25 } from "@/server/services/ats/lexical-bm25";
import { buildMismatchDiagnosis } from "@/server/services/ats/evaluator";
import type { AtsRequirementInput } from "@/server/services/ats/types";
import {
  createExperience,
  createSkill,
  upsertProfile,
  type FullCareerProfile,
} from "@/server/services/profile";
import { createSearchProfile } from "@/server/services/search-profiles";
import {
  deriveRoleCoreTokens,
  matchesTargetRoleTitle,
} from "@/server/services/role-matching";
import { extractYearsExperienceRange } from "@/server/services/seniority";

describe("BUG-107/112/113/114 location parsing", () => {
  it("treats ambiguous trailing US state codes as states, not countries", () => {
    expect(parseLocationParts("San Francisco, CA")).toMatchObject({
      city: "san francisco",
      region: "ca",
      countryCode: "US",
    });
    expect(parseLocationParts("Indianapolis, IN")).toMatchObject({
      city: "indianapolis",
      region: "in",
      countryCode: "US",
    });
    expect(parseLocationParts("Austin, TX")).toMatchObject({
      city: "austin",
      region: "tx",
      countryCode: "US",
    });
  });

  it("honors an explicit fallback country when the trailing code matches it", () => {
    expect(parseLocationParts("Bengaluru, IN", "IN")).toMatchObject({
      city: "bengaluru",
      region: null,
      countryCode: "IN",
    });
    expect(parseLocationParts("Berlin, DE", "DE")).toMatchObject({
      city: "berlin",
      region: null,
      countryCode: "DE",
    });
  });

  it("keeps hyphenated city names intact and resolves New Hampshire", () => {
    expect(parseLocationParts("Winston-Salem, NC")).toMatchObject({
      city: "winston-salem",
      region: "nc",
      countryCode: "US",
    });
    expect(parseLocationParts("Baden-Württemberg, Germany")).toMatchObject({
      city: "baden-württemberg",
      countryCode: "DE",
    });
    expect(parseLocationParts("Concord, New Hampshire")).toMatchObject({
      city: "concord",
      region: "nh",
      countryCode: "US",
    });
  });

  it("treats worldwide/anywhere/global as unrestricted even with a country code", () => {
    expect(parseLocationParts("Remote - Worldwide", "IN")).toMatchObject({
      countryCode: null,
      isUnrestrictedRemote: true,
    });
    expect(parseLocationParts("Anywhere", "US").isUnrestrictedRemote).toBe(true);
    expect(parseLocationParts("Remote, US", "US").isUnrestrictedRemote).toBe(false);
  });
});

describe("BUG-108 years requirement uses only skill-specific tenure", () => {
  it("does not satisfy 5+ years of Rust from unrelated engineering tenure", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      upsertProfile(
        {
          fullName: "Jordan Blake",
          email: "jordan@example.com",
          headline: "Platform Engineer",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );
      createExperience(
        {
          employer: "Long Tenure Corp",
          title: "Engineering Lead",
          startDate: "2010-01",
          isCurrent: true,
          description: "Led platform programs across several product teams.",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );
      createSkill(
        {
          canonicalName: "Rust",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );

      const ingested = await ingestManualJob(
        {
          title: "Senior Systems Engineer",
          companyName: "Signal Labs",
          descriptionText: "Rust systems role",
        },
        db,
        sqlite
      );
      const nowIso = new Date().toISOString();
      db.insert(jobRequirements)
        .values({
          id: "req-rust-years",
          jobId: ingested.job!.id,
          requirementKey: "experience:rust",
          requirementText: "5+ years of Rust experience",
          normalizedSkill: "Rust",
          category: "experience",
          priority: "must_have",
          analysisVersion: "1.0.0",
          stableSignature: "req-rust-years",
          sortOrder: 0,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();

      const profile = createSearchProfile({ name: "Systems" }, db);
      const match = computeJobMatch({
        jobId: ingested.job!.id,
        searchProfileId: profile.id,
        db,
        sqlite,
      });
      const rustEvidence = match.evidence.find(
        (row) => row.jobRequirementId === "req-rust-years"
      );
      expect(rustEvidence?.supportState).not.toBe("supported");
      expect(rustEvidence?.supportState).toBe("partially_supported");
    } finally {
      sqlite.close();
    }
  });
});

describe("BUG-109 empty requirement groups do not score a perfect 100", () => {
  const preferredRequirement: AtsRequirementInput = {
    id: "req-pref",
    text: "Production experience with Kubernetes",
    requirementKey: "skill:kubernetes",
    normalizedSkill: "Kubernetes",
    priority: "preferred",
    category: "skill",
  };

  it("renormalizes when only the preferred group exists", () => {
    const result = scoreLexicalBm25("Built Kubernetes services", [
      preferredRequirement,
    ]);
    expect(result.requiredCount).toBe(0);
    expect(result.requiredScore).toBe(0);
    expect(result.preferredCount).toBe(1);
    expect(result.score).toBe(result.preferredScore);
  });

  it("returns zero, not a perfect score, when there are no requirements", () => {
    const result = scoreLexicalBm25("Built Kubernetes services", []);
    expect(result.score).toBe(0);
    expect(result.requiredScore).toBe(0);
    expect(result.preferredScore).toBe(0);
  });
});

describe("BUG-110 parse-gate failure keeps the parse diagnosis", () => {
  it("does not replace a structural failure with a skill-gap recommendation", () => {
    const emptyProfile = {
      profile: null,
      experiences: [],
      projects: [],
      achievements: [],
      skills: [],
      education: [],
      certifications: [],
      languages: [],
      sourceDocuments: [],
      evidenceLinks: [],
      needsReviewCount: 0,
    } as unknown as FullCareerProfile;

    const { diagnosis, status } = buildMismatchDiagnosis({
      overallScore: 32,
      thresholdTarget: 75,
      passedGate: false,
      parseGatePassed: false,
      stage1: {
        score: 42,
        pageCount: 1,
        charCount: 500,
        columnBleedDetected: true,
        missingSections: [],
        contactParsedOk: true,
        warnings: [],
      },
      stage2: {
        score: 0,
        requiredScore: 0,
        preferredScore: 0,
        requiredCount: 1,
        preferredCount: 0,
        bm25RawScore: 0,
        matchedKeywords: [],
        missingRequired: ["Rust"],
        missingPreferred: [],
        matchedRequirementIds: [],
        missingRequiredIds: ["req-rust"],
      },
      stage3: {
        score: 80,
        semanticScore: 80,
        tfidfCosine: 0.5,
        onnxCosine: null,
        embeddingBackend: "tfidf_bigram",
        seniorityFitScore: 100,
        seniorityPassed: true,
        seniorityReason: "",
        detectedJobSeniority: "sde2",
      },
      requirements: [
        {
          id: "req-rust",
          text: "Rust",
          requirementKey: "experience:rust",
          normalizedSkill: "Rust",
          priority: "must_have",
          category: "experience",
        },
      ],
      careerProfile: emptyProfile,
    });

    expect(status).toBe("mismatch");
    expect(diagnosis.primaryReason).toBe("structural_constraint");
    expect(diagnosis.recommendationAction).toBe("mismatch_skip");
    expect(diagnosis.recommendation).toContain("multi-column");
    expect(diagnosis.recommendation).not.toContain("Career Profile lacks");
  });
});

describe("BUG-111 founded-year mentions are not experience requirements", () => {
  it("ignores company-age ranges and keeps genuine experience ranges", () => {
    const companyAge = extractYearsExperienceRange(
      "Senior Engineer",
      "Our company was founded 5 to 10 years ago and is growing quickly."
    );
    expect(companyAge.minYears).toBeNull();
    expect(companyAge.maxYears).toBeNull();

    const genuine = extractYearsExperienceRange(
      "Senior Engineer",
      "We need 5-9 years of professional experience building distributed systems."
    );
    expect(genuine.minYears).toBe(5);
    expect(genuine.maxYears).toBe(9);
  });
});

describe("BUG-129 compound role variants match", () => {
  it("matches full stack/fullstack/full-stack across both sides", () => {
    const targetTitles = ["Full Stack Engineer"];
    const coreTokens = deriveRoleCoreTokens(targetTitles);
    for (const title of [
      "Full Stack Engineer",
      "Fullstack Engineer",
      "Full-Stack Engineer",
    ]) {
      expect(
        matchesTargetRoleTitle(title, { targetTitles, roleCoreTokens: coreTokens })
      ).toBe(true);
    }
  });

  it("matches frontend and backend variants", () => {
    for (const [target, candidate] of [
      ["Front End Engineer", "Frontend Engineer"],
      ["Backend Engineer", "Back End Engineer"],
      ["Backend Engineer", "Back-End Engineer"],
    ]) {
      expect(
        matchesTargetRoleTitle(candidate, {
          targetTitles: [target],
          roleCoreTokens: deriveRoleCoreTokens([target]),
        })
      ).toBe(true);
    }
  });
});

describe("BUG-166 match run retention", () => {
  it("bounds match_runs for a job/profile pair and keeps the latest run", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      upsertProfile(
        {
          fullName: "Jordan Blake",
          email: "jordan@example.com",
          headline: "Platform Engineer",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );
      const ingested = await ingestManualJob(
        {
          title: "Senior Platform Engineer",
          companyName: "Signal Labs",
          descriptionText: "TypeScript platform role",
        },
        db,
        sqlite
      );
      const profile = createSearchProfile({ name: "Platform" }, db);

      let latestRunId = "";
      for (let i = 0; i < MATCH_RUN_RETENTION_LIMIT + 4; i++) {
        const result = computeJobMatch({
          jobId: ingested.job!.id,
          searchProfileId: profile.id,
          db,
          sqlite,
          now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
        });
        latestRunId = result.matchRunId;
      }

      const count = sqlite
        .prepare(
          "SELECT COUNT(*) AS c FROM match_runs WHERE job_id = ? AND search_profile_id = ?"
        )
        .get(ingested.job!.id, profile.id) as { c: number };
      expect(count.c).toBe(MATCH_RUN_RETENTION_LIMIT);

      const latest = sqlite
        .prepare(
          "SELECT id FROM match_runs WHERE job_id = ? AND search_profile_id = ? ORDER BY created_at DESC LIMIT 1"
        )
        .get(ingested.job!.id, profile.id) as { id: string };
      expect(latest.id).toBe(latestRunId);
    } finally {
      sqlite.close();
    }
  });
});
