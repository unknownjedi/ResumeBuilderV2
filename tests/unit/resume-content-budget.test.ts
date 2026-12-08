import { describe, expect, it } from "vitest";
import { estimateResumePages } from "@/shared/resume-pages";
import { createTestDatabase } from "@/server/db/client";
import { generateTailoredResume } from "@/server/ai/workflows/generate-materials";
import { buildVerifiedFactCatalog, validateStructuredResumeFactuality } from "@/server/ai/schemas/resume-generation";
import {
  createAchievement,
  createExperience,
  createProject,
  createSkill,
  getFullCareerProfile,
  upsertProfile,
} from "@/server/services/profile";
import { ingestManualJob } from "@/server/services/jobs";
import { createSearchProfile } from "@/server/services/search-profiles";

describe("Resume content budget", () => {
  it("selects job-relevant content and keeps a tailored resume within two pages", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      upsertProfile(
        {
          fullName: "Jordan Blake",
          email: "jordan@example.com",
          headline: "Senior Backend Engineer",
          summary:
            "Backend engineer focused on TypeScript services, PostgreSQL, and reliable distributed systems.",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );

      const coreSkills = [
        createSkill(
          {
            canonicalName: "TypeScript",
            category: "Languages",
            verificationStatus: "verified",
            origin: "manual",
          },
          db
        ),
        createSkill(
          {
            canonicalName: "PostgreSQL",
            category: "Databases",
            verificationStatus: "verified",
            origin: "manual",
          },
          db
        ),
        createSkill(
          {
            canonicalName: "Kubernetes",
            category: "Infrastructure",
            verificationStatus: "verified",
            origin: "manual",
          },
          db
        ),
      ];

      for (let i = 1; i <= 31; i++) {
        createSkill(
          {
            canonicalName: `Legacy Tool ${String(i).padStart(2, "0")}`,
            category: "Legacy",
            verificationStatus: "verified",
            origin: "manual",
          },
          db
        );
      }

      for (let i = 1; i <= 5; i++) {
        createExperience(
          {
            employer: `Company ${i}`,
            title: `Backend Engineer ${i}`,
            startDate: `20${16 + i}-01`,
            isCurrent: i === 5,
            description: [
              "Built and operated TypeScript backend services with PostgreSQL.",
              "Led migration of legacy reporting jobs to a queue-based worker pipeline.",
              "Partnered with product teams on roadmap planning and incident reviews.",
            ].join("\n"),
            skillIds: i === 5 ? coreSkills.map((s) => s.id) : [],
            verificationStatus: "verified",
            origin: "manual",
          },
          db
        );
      }

      for (let i = 1; i <= 6; i++) {
        createProject(
          {
            name: `Platform Project ${i}`,
            description: [
              "Implemented a TypeScript service with PostgreSQL persistence.",
              "Added observability dashboards and alerting for production traffic.",
              "Documented rollout and rollback procedures for the platform team.",
            ].join("\n"),
            verificationStatus: "verified",
            origin: "manual",
          },
          db
        );
      }

      for (let i = 1; i <= 5; i++) {
        createAchievement(
          {
            text: `Recognized for improving system reliability initiative ${i}.`,
            verificationStatus: "verified",
            origin: "manual",
          },
          db
        );
      }

      const ingested = await ingestManualJob(
        {
          title: "Senior Backend Engineer",
          companyName: "Target Cloud",
          locationText: "Remote",
          descriptionText: [
            "Requirements:",
            "- Deep TypeScript and PostgreSQL experience",
            "- Kubernetes and distributed systems",
          ].join("\n"),
          applyUrl: "https://target.example/jobs/senior-backend",
        },
        db
      );
      const job = ingested.job!;

      const searchProfile = createSearchProfile(
        {
          name: "Backend Focus",
          resumePreferences: { pagePreference: "2_pages" },
          skills: [
            { displayLabel: "TypeScript", preference: "must_have" },
            { displayLabel: "PostgreSQL", preference: "must_have" },
            { displayLabel: "Kubernetes", preference: "preferred" },
          ],
        },
        db
      );

      const result = await generateTailoredResume({
        jobId: job.id,
        searchProfileId: searchProfile.id,
        mode: "deterministic",
        db,
      });

      const sections = result.document.sections;
      const experience = sections.find((s) => s.type === "experience");
      const projects = sections.find((s) => s.type === "projects");
      const skills = sections.find((s) => s.type === "skills");
      const achievements = sections.find((s) => s.type === "achievements");

      expect(experience?.entries.length ?? 0).toBeLessThanOrEqual(4);
      expect(projects?.entries.length ?? 0).toBeLessThanOrEqual(3);
      expect(
        skills?.skillGroups.reduce((sum, group) => sum + group.items.length, 0) ?? 0
      ).toBeLessThanOrEqual(20);
      expect(
        achievements?.entries.reduce(
          (sum, entry) => sum + entry.bullets.length,
          0
        ) ?? 0
      ).toBeLessThanOrEqual(3);

      expect(estimateResumePages(result.document, result.templateSettings)).toBeLessThanOrEqual(2);

      const catalog = buildVerifiedFactCatalog(getFullCareerProfile(db));
      const factuality = validateStructuredResumeFactuality(
        result.document,
        catalog
      );
      expect(factuality.valid).toBe(true);
      expect(factuality.violations).toEqual([]);
    } finally {
      sqlite.close();
    }
  });
});
