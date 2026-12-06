import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  analyzeJobWithBudget,
  runDeterministicJobAnalysis,
} from "@/server/ai/workflows/analyze-job";
import { createTestDatabase } from "@/server/db/client";
import * as schema from "@/server/db/schema/index";
import { ingestManualJob } from "@/server/services/jobs";
import { computeJobMatch } from "@/server/services/matching";
import {
  auditMasterBulletStrength,
  createBulletVariant,
  createPersona,
  deleteBulletVariant,
  deletePersona,
  getPersonaDetail,
  listBulletVariants,
  listPersonas,
  PersonaServiceError,
  putPersonaItems,
  resolvePersonaEffectiveProfile,
  updateBulletVariant,
  updatePersona,
} from "@/server/services/personas";
import {
  createAchievement,
  createEvidenceLink,
  createExperience,
  createProject,
  createSkill,
  getFullCareerProfile,
  upsertProfile,
} from "@/server/services/profile";
import {
  createSearchProfile,
  getSearchProfileById,
  updateSearchProfile,
} from "@/server/services/search-profiles";
import {
  createOrTailorResumeDraft,
  refineDraftById,
} from "@/server/services/resumes";
import { updateSettings } from "@/server/services/settings";

describe("V2 Track A: Role Personas, Bullet Variants, Seniority & Search Profiles", () => {
  it("supports persona CRUD, Master Profile inheritance, item curation, and sole-default deletion guards", () => {
    const { db, sqlite } = createTestDatabase();
    try {
      upsertProfile(
        {
          fullName: "Ananya Rao",
          headline: "Software Engineer — Distributed Systems",
          summary: "Master summary across backend and AI infrastructure.",
          verificationStatus: "verified",
        },
        db
      );

      const exp1 = createExperience(
        {
          employer: "Nimbus Cloud",
          title: "SDE-2",
          description: "Reduced tail latency by 42% across Go microservices.",
          verificationStatus: "verified",
        },
        db
      );
      const exp2 = createExperience(
        {
          employer: "PixelForge",
          title: "Frontend Engineer",
          description: "Built accessible React design system for 120k users.",
          verificationStatus: "verified",
        },
        db
      );
      const skillGo = createSkill(
        { canonicalName: "Go", verificationStatus: "verified" },
        db
      );

      // Default Profile is seeded and protected from sole-default deletion
      const initialPersonas = listPersonas(db);
      expect(initialPersonas).toHaveLength(1);
      expect(initialPersonas[0].name).toBe("Default Profile");
      expect(initialPersonas[0].isDefault).toBe(true);

      expect(() => deletePersona(initialPersonas[0].id, db)).toThrowError(
        PersonaServiceError
      );

      // Create specialized personas
      const aiPersona = createPersona(
        {
          name: "AI Engineer",
          targetRoleFocus: "LLM Systems & Inference",
          customHeadline: "AI Systems Engineer",
        },
        db
      );
      const fullStackPersona = createPersona(
        {
          name: "Full-Stack",
          targetRoleFocus: "TypeScript & Distributed APIs",
        },
        db
      );

      expect(aiPersona.slug).toBe("ai-engineer");
      expect(aiPersona.isDefault).toBe(false);

      // Sole default still cannot be deleted while non-default personas exist
      expect(() => deletePersona(initialPersonas[0].id, db)).toThrowError(
        /sole default persona/i
      );
      expect(() =>
        updatePersona(initialPersonas[0].id, { isDefault: false }, db)
      ).toThrowError(/sole default persona/i);

      // Inheritance before explicit curation: inherits Master Profile summary & all items
      const inheritedDetail = resolvePersonaEffectiveProfile(aiPersona.id, db);
      expect(inheritedDetail.effectiveHeadline).toBe("AI Systems Engineer");
      expect(inheritedDetail.effectiveSummary).toBe(
        "Master summary across backend and AI infrastructure."
      );
      expect(inheritedDetail.resolvedItems.length).toBeGreaterThanOrEqual(3);
      expect(inheritedDetail.resolvedItems.every((i) => i.included && i.inherited)).toBe(
        true
      );

      // Add a valid bullet variant & curate persona items
      const variant = createBulletVariant(
        {
          parentType: "experience",
          parentId: exp1.id,
          variantLabel: "AI Inference Latency",
          text: "Optimized Go microservice inference routing, cutting tail latency by 42%.",
          focusTags: ["go", "latency"],
        },
        db
      );

      const curated = putPersonaItems(
        aiPersona.id,
        {
          items: [
            {
              itemType: "experience",
              itemId: exp1.id,
              included: true,
              preferredVariantId: variant.id,
              sortOrder: 0,
              priorityBoost: 2,
            },
            {
              itemType: "experience",
              itemId: exp2.id,
              included: false,
              preferredVariantId: null,
              sortOrder: 1,
            },
            {
              itemType: "skill",
              itemId: skillGo.id,
              included: true,
              preferredVariantId: null,
              sortOrder: 0,
            },
          ],
        },
        db
      );

      const curatedExp1 = curated.resolvedItems.find(
        (i) => i.itemType === "experience" && i.itemId === exp1.id
      );
      const curatedExp2 = curated.resolvedItems.find(
        (i) => i.itemType === "experience" && i.itemId === exp2.id
      );
      expect(curatedExp1?.included).toBe(true);
      expect(curatedExp1?.inherited).toBe(false);
      expect(curatedExp1?.preferredVariantId).toBe(variant.id);
      expect(curatedExp1?.preferredVariantText).toContain("42%");
      expect(curatedExp2?.included).toBe(false);

      // Deleting non-default persona succeeds without affecting Master Profile
      const deleted = deletePersona(fullStackPersona.id, db);
      expect(deleted).toEqual({ deleted: true, id: fullStackPersona.id });
      expect(getPersonaDetail(fullStackPersona.id, db)).toBeNull();
      expect(getFullCareerProfile(db).experiences).toHaveLength(2);
    } finally {
      sqlite.close();
    }
  });

  it("enforces strict metric factuality on bullet variants and audits master bullet strength", () => {
    const { db, sqlite } = createTestDatabase();
    try {
      // Missing parent -> 404
      expect(() =>
        createBulletVariant(
          {
            parentType: "experience",
            parentId: "non-existent",
            variantLabel: "Focus",
            text: "Built services.",
          },
          db
        )
      ).toThrowError(PersonaServiceError);

      const exp = createExperience(
        {
          employer: "VectorWorks",
          title: "Backend Engineer",
          description: [
            "- Worked on search indexing pipelines",
            "- Helped maintain internal developer portal",
            "- Improved query throughput by 3x across 12 shards",
          ].join("\n"),
          verificationStatus: "verified",
        },
        db
      );

      // Evidence link supplies verified metric "250k"
      createEvidenceLink(
        {
          targetType: "experience",
          targetId: exp.id,
          excerpt: "Served 250k daily active developers with 99.9% uptime.",
          verificationStatus: "verified",
        },
        db
      );

      const proj = createProject(
        {
          name: "DocIndex",
          description: "Responsible for document indexing service",
          outcomes: "Improved query throughput by 3x across 12 shards",
          metrics: [{ label: "P99 Latency", value: "85", unit: "ms" }],
          verificationStatus: "verified",
        },
        db
      );

      const ach = createAchievement(
        {
          text: "Cut cloud spend annually",
          metricValue: 18,
          metricUnit: "%",
          verificationStatus: "verified",
        },
        db
      );

      // Valid variants using parent text, evidence link, project metrics, and achievement metrics
      const validExpVariant = createBulletVariant(
        {
          parentType: "experience",
          parentId: exp.id,
          variantLabel: "Scale Focus",
          text: "Scaled search indexing to 250k daily active developers at 99.9% uptime and 3x throughput across 12 shards.",
        },
        db
      );
      expect(validExpVariant.id).toBeTruthy();

      const validProjVariant = createBulletVariant(
        {
          parentType: "project",
          parentId: proj.id,
          variantLabel: "Latency Focus",
          text: "Architected DocIndex achieving 85ms P99 latency and 3x throughput.",
        },
        db
      );
      expect(validProjVariant.id).toBeTruthy();

      const validAchVariant = createBulletVariant(
        {
          parentType: "achievement",
          parentId: ach.id,
          variantLabel: "Cost Focus",
          text: "Reduced annual cloud infrastructure spend by 18%.",
        },
        db
      );
      expect(validAchVariant.id).toBeTruthy();

      // Fabricated metrics MUST be rejected on create & update
      expect(() =>
        createBulletVariant(
          {
            parentType: "experience",
            parentId: exp.id,
            variantLabel: "Fabricated %",
            text: "Improved query throughput by 75% across 12 shards.",
          },
          db
        )
      ).toThrowError(/unverified numeric\/scale metric/i);

      expect(() =>
        createBulletVariant(
          {
            parentType: "project",
            parentId: proj.id,
            variantLabel: "Fabricated scale",
            text: "Served $2M ARR with 10x speedup.",
          },
          db
        )
      ).toThrowError(/unverified numeric\/scale metric/i);

      expect(() =>
        updateBulletVariant(
          validAchVariant.id,
          { text: "Reduced annual cloud infrastructure spend by 45%." },
          db
        )
      ).toThrowError(/unverified numeric\/scale metric/i);

      // Fabricated SKILL claims must also be rejected. The parent experience
      // has no Go/Kafka/Rust/Terraform evidence, so this is hallucinated work.
      expect(() =>
        createBulletVariant(
          {
            parentType: "experience",
            parentId: exp.id,
            variantLabel: "Fabricated stack",
            text: "Built Go and Rust microservices with Kafka and Terraform.",
          },
          db
        )
      ).toThrowError(/unverified skill claim/i);

      expect(() =>
        updateBulletVariant(
          validExpVariant.id,
          { text: "Rebuilt the developer portal in Go and deployed Kafka on Kubernetes." },
          db
        )
      ).toThrowError(/unverified skill claim/i);

      expect(listBulletVariants({ parentType: "experience", parentId: exp.id }, db)).toHaveLength(1);
      expect(deleteBulletVariant(validAchVariant.id, db)?.deleted).toBe(true);

      // Master bullet strength audit catches generic verbs, missing scope/quantification, and near-duplicates
      const fullProfile = getFullCareerProfile(db);
      const audit = auditMasterBulletStrength(fullProfile);
      expect(audit.summary.genericVerbCount).toBeGreaterThanOrEqual(2);
      expect(audit.summary.missingQuantificationCount).toBeGreaterThanOrEqual(2);
      expect(audit.summary.nearDuplicateCount).toBeGreaterThanOrEqual(1);
    } finally {
      sqlite.close();
    }
  });

  it("applies India+Remote & all-workplace defaults on Search Profiles and enforces SDE2/SDE3/Senior SDE seniority hard filtering in computeJobMatch", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      const persona = createPersona(
        {
          name: "Backend Systems",
          targetRoleFocus: "Distributed Go & TypeScript",
        },
        db
      );

      // Default Search Profile creation check
      const sp = createSearchProfile(
        {
          name: "India Backend SDE2-Senior",
          personaId: persona.id,
          targetTitles: ["Software Engineer", "Backend Engineer"],
        },
        db
      );

      expect(sp.personaId).toBe(persona.id);
      expect(sp.locations).toEqual(["India", "Remote"]);
      expect(sp.workplaceTypes).toEqual(["remote", "hybrid", "onsite"]);
      expect(sp.allowedSeniorities).toEqual(["sde2", "sde3", "senior_sde"]);
      expect(sp.seniorityHardFilter).toBe(true);
      expect(sp.treatUnspecifiedSeniorityAs).toBe("allow_soft_review");

      const reloaded = getSearchProfileById(sp.id, db);
      expect(reloaded?.locations).toEqual(["India", "Remote"]);
      expect(reloaded?.workplaceTypes).toEqual(["remote", "hybrid", "onsite"]);

      const jobSpecs = [
        {
          key: "sde2",
          title: "Software Engineer II (SDE-2)",
          desc: "3-5 years of experience building TypeScript backend services.",
          expectedAllowed: true,
          expectedTier: "sde2",
        },
        {
          key: "sde3",
          title: "SDE III - Distributed Systems",
          desc: "4-7 years of experience designing fault-tolerant queues.",
          expectedAllowed: true,
          expectedTier: "sde3",
        },
        {
          key: "senior",
          title: "Senior Software Engineer",
          desc: "5+ years of experience with Node.js and SQLite.",
          expectedAllowed: true,
          expectedTier: "senior_sde",
        },
        {
          key: "intern",
          title: "Software Engineering Intern",
          desc: "Summer internship for university students.",
          expectedAllowed: false,
          expectedTier: "intern",
        },
        {
          key: "staff",
          title: "Staff Software Engineer",
          desc: "8+ years experience leading platform architecture.",
          expectedAllowed: false,
          expectedTier: "staff",
        },
        {
          key: "principal",
          title: "Principal Engineer",
          desc: "Org-wide technical strategy and multi-year roadmap.",
          expectedAllowed: false,
          expectedTier: "principal",
        },
        {
          key: "unspecified",
          title: "Backend Product Engineer",
          desc: "Build reliable APIs and clean workflows with TypeScript.",
          expectedAllowed: true,
          expectedTier: "unspecified",
        },
      ];

      const jobIdsByKey = new Map<string, string>();
      for (const spec of jobSpecs) {
        const ingested = await ingestManualJob(
          {
            title: spec.title,
            companyName: "Acme Tech",
            locationText: "Bengaluru, India",
            workplaceType: "hybrid",
            descriptionText: spec.desc,
          },
          db,
          sqlite
        );
        const jobId = ingested.job!.id;
        jobIdsByKey.set(spec.key, jobId);

        runDeterministicJobAnalysis(jobId, db, sqlite);
        const analyzedRow = db
          .select()
          .from(schema.jobs)
          .where(eq(schema.jobs.id, jobId))
          .get();
        expect(analyzedRow?.detectedSeniority).toBe(spec.expectedTier);

        const match = computeJobMatch({
          jobId,
          searchProfileId: sp.id,
          db,
          sqlite,
        });

        if (spec.expectedAllowed) {
          expect(match.hardFilterPassed).toBe(true);
          expect(match.hardFilterStatus).toBe("eligible");
          expect(match.priorityScore).not.toBeNull();
        } else {
          expect(match.hardFilterPassed).toBe(false);
          expect(match.hardFilterStatus).toBe("excluded");
          expect(match.priorityScore).toBeNull();
          expect(match.hardFilterReasons.some((r) => /seniority/i.test(r))).toBe(true);
        }
      }

      // Switching unspecified policy to "exclude" rejects unspecified-seniority jobs
      const strictSp = updateSearchProfile(
        sp.id,
        { treatUnspecifiedSeniorityAs: "exclude" },
        db
      );
      expect(strictSp.treatUnspecifiedSeniorityAs).toBe("exclude");
      const unspecifiedMatch = computeJobMatch({
        jobId: jobIdsByKey.get("unspecified")!,
        searchProfileId: sp.id,
        db,
        sqlite,
      });
      expect(unspecifiedMatch.hardFilterPassed).toBe(false);
      expect(unspecifiedMatch.hardFilterStatus).toBe("excluded");
      expect(unspecifiedMatch.hardFilterReasons[0]).toMatch(/unspecified/i);

      // AI job analysis path also populates detectedSeniority / detectedMinYears / detectedMaxYears
      updateSettings(
        {
          ai: {
            provider: "custom",
            cliCommand: "node",
            cliArgsTemplate: "",
            model: "mock-model",
            dataSharingAccepted: true,
            actionAnalysisCap: 5,
            dailyAnalysisCap: 5,
          },
        },
        db
      );
      const aiJob = await ingestManualJob(
        {
          title: "SDE-2 Cloud Storage",
          companyName: "ScaleStore",
          locationText: "Remote, India",
          workplaceType: "remote",
          descriptionText: "Requires 2-4 years experience with distributed storage.",
        },
        db,
        sqlite
      );
      const aiRes = await analyzeJobWithBudget({
        jobIds: [aiJob.job!.id],
        mode: "ai_required",
        db,
        sqlite,
        generateStructured: async <T,>() => ({
          model: "mock-model",
          provider: "custom",
          latencyMs: 5,
          data: {
            roleTitle: "SDE-2 Cloud Storage",
            locations: ["Remote, India"],
            workplaceType: "remote",
            requirements: [
              {
                id: "req-1",
                text: "Distributed storage systems experience",
                normalizedSkill: "distributed systems",
                category: "skill",
                priority: "must_have",
                extractionConfidence: 0.9,
              },
            ],
            explicitConstraints: [],
            analysisVersion: "1.0.0",
          } as unknown as T,
        }),
      });
      expect(aiRes.aiAnalyzedJobIds).toEqual([aiJob.job!.id]);
      const aiAnalyzedRow = db
        .select()
        .from(schema.jobs)
        .where(eq(schema.jobs.id, aiJob.job!.id))
        .get();
      expect(aiAnalyzedRow?.detectedSeniority).toBe("sde2");
      expect(aiAnalyzedRow?.detectedMinYears).toBe(2);
      expect(aiAnalyzedRow?.detectedMaxYears).toBe(4);
    } finally {
      sqlite.close();
    }
  });

  it("does not re-add persona-excluded items during automatic ATS refinement", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      upsertProfile(
        {
          fullName: "Riya Shah",
          headline: "Senior Backend Engineer",
          summary: "Backend and frontend engineer.",
          verificationStatus: "verified",
        },
        db
      );

      const backendExp = createExperience(
        {
          employer: "Alpha Systems",
          title: "Senior Software Engineer",
          description:
            "Built TypeScript services and PostgreSQL APIs for high-volume payments.",
          verificationStatus: "verified",
        },
        db
      );
      const frontendExp = createExperience(
        {
          employer: "Beta Studio",
          title: "Frontend Engineer",
          description:
            "Built React dashboards and frontend performance tooling.",
          verificationStatus: "verified",
        },
        db
      );

      const persona = createPersona(
        {
          name: "Backend Only",
          isDefault: false,
          customHeadline: "Senior Backend Engineer",
        },
        db
      );
      putPersonaItems(
        persona.id,
        {
          items: [
            {
              itemType: "experience",
              itemId: frontendExp.id,
              included: false,
              sortOrder: 1,
            },
          ],
        },
        db
      );

      const searchProfile = createSearchProfile(
        {
          name: "Backend Roles",
          personaId: persona.id,
          targetTitles: ["Senior Software Engineer"],
          allowedSeniorities: ["senior_sde"],
          locations: ["Remote"],
        },
        db
      );

      const ingested = await ingestManualJob(
        {
          title: "Senior Software Engineer",
          companyName: "Acme Cloud",
          descriptionText: [
            "Requirements:",
            "- TypeScript and PostgreSQL",
            "- React and frontend dashboards",
            "- Kubernetes",
          ].join("\n"),
        },
        db
      );

      updateSettings(
        {
          ats: {
            autoRefineOnTailor: true,
            threshold: 95,
            maxRefinementPasses: 3,
          },
        },
        db
      );

      const draft = await createOrTailorResumeDraft({
        jobId: ingested.job!.id,
        searchProfileId: searchProfile.id,
        personaId: persona.id,
        mode: "deterministic",
        db,
      });
      const refined = await refineDraftById({
        resumeDraftId: draft.id,
        targetThreshold: 95,
        maxPasses: 3,
        mode: "deterministic",
        db,
      });

      const headings = refined.draft.structuredContent.sections.flatMap((s) =>
        s.entries.map((e) => e.heading)
      );
      expect(headings).toContain(backendExp.title);
      expect(headings).not.toContain(frontendExp.title);
    } finally {
      sqlite.close();
    }
  });
});
