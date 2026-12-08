import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  ResumeTemplateSettingsSchema,
  StructuredResumeDocumentSchema,
  type ResumeBullet,
  type ResumeSection,
  type StructuredResumeDocument,
} from "@/server/ai/schemas/resume-generation";
import { fitResumeToPageBudget } from "@/server/ai/resume-content-budget";
import { createTestDatabase } from "@/server/db/client";
import { resumeDrafts } from "@/server/db/schema/applications";
import {
  careerPersonaItems,
  careerPersonas,
} from "@/server/db/schema/career";
import { proposeAiResumeUpdate } from "@/server/services/ats";
import { ingestManualJob } from "@/server/services/jobs";
import {
  createExperience,
  createSkill,
  upsertProfile,
} from "@/server/services/profile";
import { createOrTailorResumeDraft } from "@/server/services/resumes";
import { createSearchProfile } from "@/server/services/search-profiles";
import { updateSettings } from "@/server/services/settings";

function makeBullet(
  id: string,
  entryId: string,
  text: string,
  sortOrder: number,
  locked = false
): ResumeBullet {
  return {
    id,
    sectionId: "sec-exp",
    stableEntryId: entryId,
    text,
    sortOrder,
    userEditedState: locked ? "user_edited" : "generated",
    verificationStatus: "verified",
    evidenceRefs: [{ factType: "experience", factId: entryId }],
  };
}

function makeExperienceEntry(
  id: string,
  heading: string,
  bulletCount: number,
  lockedBulletIndexes: number[] = []
): ResumeSection["entries"][number] {
  return {
    id,
    heading,
    location: "Seattle, WA",
    dateRange: "2020 - Present",
    sortOrder: 0,
    bullets: Array.from({ length: bulletCount }, (_, index) =>
      makeBullet(
        `${id}-b${index}`,
        id,
        `Delivered measurable platform improvement number ${index + 1} for the team.`,
        index,
        lockedBulletIndexes.includes(index)
      )
    ),
  };
}

function makeLockedContentDoc(): StructuredResumeDocument {
  const entries = Array.from({ length: 6 }, (_, index) =>
    makeExperienceEntry(
      `exp-${index + 1}`,
      `Company ${index + 1} - Software Engineer`,
      8,
      index === 0 ? [7] : index === 5 ? [0, 1] : []
    )
  );

  return {
    version: 1,
    header: {
      fullName: "Jordan Blake",
      email: "jordan@example.com",
      links: [],
    },
    sections: [
      {
        id: "sec-exp",
        type: "experience",
        title: "Experience",
        sortOrder: 0,
        summaryEvidenceRefs: [],
        entries,
        skillGroups: [],
      },
      {
        id: "sec-skills",
        type: "skills",
        title: "Skills",
        sortOrder: 1,
        summaryEvidenceRefs: [],
        entries: [],
        skillGroups: [
          {
            id: "sg-1",
            label: "Languages",
            items: Array.from({ length: 25 }, (_, index) => ({
              factId: `sk-${index + 1}`,
              name: `Skill ${index + 1}`,
              evidenceRefs: [
                { factType: "skill" as const, factId: `sk-${index + 1}` },
              ],
            })),
          },
        ],
      },
    ],
  };
}

describe("BUG-106 page-budget fitting preserves user-locked content", () => {
  it("keeps locked entries and locked bullets even when the budget is exceeded", () => {
    const doc = makeLockedContentDoc();
    const fitted = fitResumeToPageBudget({
      document: doc,
      job: null,
      requirements: [],
      searchProfile: null,
      templateSettings: ResumeTemplateSettingsSchema.parse({}),
      pagePreference: "1_page",
    });

    const experience = fitted.sections.find((s) => s.type === "experience");
    expect(experience).toBeTruthy();
    const bulletIds = new Set(
      experience!.entries.flatMap((entry) => entry.bullets.map((b) => b.id))
    );
    expect(bulletIds.has("exp-1-b7")).toBe(true);
    expect(bulletIds.has("exp-6-b0")).toBe(true);
    expect(bulletIds.has("exp-6-b1")).toBe(true);
    expect(
      experience!.entries.some((entry) => entry.heading.startsWith("Company 6"))
    ).toBe(true);

    for (const entry of experience!.entries) {
      const sortOrders = entry.bullets.map((bullet) => bullet.sortOrder);
      expect(sortOrders).toEqual(sortOrders.map((_, index) => index));
    }
  });
});

interface DraftFixture {
  db: ReturnType<typeof createTestDatabase>["db"];
  sqlite: ReturnType<typeof createTestDatabase>["sqlite"];
  draftId: string;
  entryId: string;
  includedExpId: string;
  excludedExpId: string;
  excludedSkillId: string;
}

async function seedDraftFixture(): Promise<DraftFixture> {
  const { db, sqlite } = createTestDatabase();
  updateSettings({ ats: { autoRefineOnTailor: false, threshold: 75 } }, db);

  upsertProfile(
    {
      fullName: "Jordan Blake",
      email: "jordan@example.com",
      location: "Seattle, WA",
      headline: "Senior Full Stack Engineer",
      summary: "TypeScript engineer building reliable payment services.",
      verificationStatus: "verified",
      origin: "manual",
    },
    db
  );

  const includedExp = createExperience(
    {
      employer: "Acme Payments",
      title: "Senior Software Engineer",
      startDate: "2021-01",
      isCurrent: true,
      description:
        "Built TypeScript services handling payments.\nReduced p99 latency by 40%.",
      verificationStatus: "verified",
      origin: "manual",
    },
    db
  );
  const excludedExp = createExperience(
    {
      employer: "Secret Labs",
      title: "Rust Engineer",
      startDate: "2018-01",
      endDate: "2020-12",
      description: "Built Rust systems processing payments.",
      verificationStatus: "verified",
      origin: "manual",
    },
    db
  );
  const includedSkill = createSkill(
    {
      canonicalName: "TypeScript",
      verificationStatus: "verified",
      origin: "manual",
    },
    db
  );
  const excludedSkill = createSkill(
    {
      canonicalName: "Rust",
      verificationStatus: "verified",
      origin: "manual",
    },
    db
  );

  const personaId = "persona-exclusions";
  const nowIso = new Date().toISOString();
  db.insert(careerPersonas)
    .values({
      id: personaId,
      slug: "exclusions",
      name: "Exclusions",
      isDefault: false,
      customHeadline: "Senior Full Stack Engineer",
      customSummary: "TypeScript payments engineer.",
      preferredSectionOrderJson: "[]",
      defaultTemplateSettingsJson: "{}",
      enabled: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .run();
  db.insert(careerPersonaItems)
    .values([
      {
        id: "pi-included-exp",
        personaId,
        itemType: "experience",
        itemId: includedExp.id,
        included: true,
        sortOrder: 0,
        priorityBoost: 0,
      },
      {
        id: "pi-included-skill",
        personaId,
        itemType: "skill",
        itemId: includedSkill.id,
        included: true,
        sortOrder: 1,
        priorityBoost: 0,
      },
      {
        id: "pi-excluded-exp",
        personaId,
        itemType: "experience",
        itemId: excludedExp.id,
        included: false,
        sortOrder: 2,
        priorityBoost: 0,
      },
      {
        id: "pi-excluded-skill",
        personaId,
        itemType: "skill",
        itemId: excludedSkill.id,
        included: false,
        sortOrder: 3,
        priorityBoost: 0,
      },
    ])
    .run();

  const searchProfile = createSearchProfile(
    {
      name: "Full Stack",
      targetTitles: ["Full Stack Engineer"],
    },
    db
  );
  const ingested = await ingestManualJob(
    {
      title: "Senior Full Stack Engineer",
      companyName: "Cascade Tools",
      descriptionText: "Requirements:\n- TypeScript payment services",
    },
    db
  );
  const draft = await createOrTailorResumeDraft({
    jobId: ingested.job!.id,
    searchProfileId: searchProfile.id,
    personaId,
    mode: "deterministic",
    db,
  });

  return {
    db,
    sqlite,
    draftId: draft.id,
    entryId: `entry-exp-${includedExp.id}`,
    includedExpId: includedExp.id,
    excludedExpId: excludedExp.id,
    excludedSkillId: excludedSkill.id,
  };
}

describe("BUG-115 AI merge re-applies persona exclusions", () => {
  it("drops model summary, bullets, and skills that cite excluded facts", async () => {
    const fixture = await seedDraftFixture();
    try {
      const excludedSummary = "Built Rust systems processing payments at Secret Labs.";
      const excludedBullet = "Built Rust systems processing payments.";
      const result = await proposeAiResumeUpdate({
        resumeDraftId: fixture.draftId,
        scope: "full_resume",
        instruction: "Improve keyword alignment",
        apply: false,
        db: fixture.db,
        generateStructured: (async () => ({
          provider: "claude",
          model: "mock",
          latencyMs: 1,
          data: {
            summary: {
              text: excludedSummary,
              evidenceRefs: [
                { factType: "experience", factId: fixture.excludedExpId },
              ],
            },
            entries: [
              {
                entryId: fixture.entryId,
                bullets: [
                  {
                    text: "Built TypeScript services handling payments.",
                    evidenceRefs: [
                      { factType: "experience", factId: fixture.includedExpId },
                    ],
                  },
                  {
                    text: excludedBullet,
                    evidenceRefs: [
                      { factType: "experience", factId: fixture.excludedExpId },
                    ],
                  },
                ],
              },
            ],
            addedSkills: [
              { factId: fixture.excludedSkillId, groupLabel: "Languages" },
            ],
          },
        })) as never,
      });

      const serialized = JSON.stringify(result.proposedContent);
      expect(result.factualityPassed).toBe(true);
      expect(serialized).not.toContain(excludedSummary);
      expect(serialized).not.toContain(excludedBullet);
      expect(serialized).not.toContain("Secret Labs");
      const skillsSection = result.proposedContent.sections.find(
        (section) => section.type === "skills"
      );
      expect(
        skillsSection?.skillGroups.some((group) =>
          group.items.some((item) => item.factId === fixture.excludedSkillId)
        )
      ).toBe(false);
    } finally {
      fixture.sqlite.close();
    }
  });
});

describe("BUG-116/156 AI merge renumbers locked bullets and marks AI claims needs_review", () => {
  it("keeps locked content first with contiguous sortOrder and needs_review AI claims", async () => {
    const fixture = await seedDraftFixture();
    try {
      const raw = fixture.db
        .select()
        .from(resumeDrafts)
        .where(eq(resumeDrafts.id, fixture.draftId))
        .get()!;
      const doc = StructuredResumeDocumentSchema.parse(
        JSON.parse(raw.structuredContentJson)
      );
      const experience = doc.sections.find((section) => section.type === "experience");
      const entry = experience?.entries.find((item) => item.id === fixture.entryId);
      expect(entry).toBeTruthy();
      entry!.bullets[0].userEditedState = "user_edited";
      entry!.bullets[0].sortOrder = 7;
      const lockedId = entry!.bullets[0].id;

      fixture.db
        .update(resumeDrafts)
        .set({
          structuredContentJson: JSON.stringify(doc),
          updatedAt: new Date().toISOString(),
        })
        .where(eq(resumeDrafts.id, fixture.draftId))
        .run();

      const aiSummary = "Built TypeScript services handling payments.";
      const result = await proposeAiResumeUpdate({
        resumeDraftId: fixture.draftId,
        scope: "full_resume",
        instruction: "Improve keyword alignment",
        apply: false,
        db: fixture.db,
        generateStructured: (async () => ({
          provider: "claude",
          model: "mock",
          latencyMs: 1,
          data: {
            summary: {
              text: aiSummary,
              evidenceRefs: [
                { factType: "experience", factId: fixture.includedExpId },
              ],
            },
            entries: [
              {
                entryId: fixture.entryId,
                bullets: [
                  {
                    text: "Built TypeScript services handling payments.",
                    evidenceRefs: [
                      { factType: "experience", factId: fixture.includedExpId },
                    ],
                  },
                  {
                    text: "Reduced p99 latency by 40%.",
                    evidenceRefs: [
                      { factType: "experience", factId: fixture.includedExpId },
                    ],
                  },
                ],
              },
            ],
            addedSkills: [],
          },
        })) as never,
      });

      const summarySection = result.proposedContent.sections.find(
        (section) => section.type === "summary"
      );
      expect(result.factualityPassed).toBe(true);
      expect(summarySection?.summaryText).toBe(aiSummary);
      expect(summarySection?.summaryVerificationStatus).toBe("needs_review");

      const mergedEntry = result.proposedContent.sections
        .find((section) => section.type === "experience")
        ?.entries.find((item) => item.id === fixture.entryId);
      expect(mergedEntry).toBeTruthy();
      expect(mergedEntry!.bullets[0].id).toBe(lockedId);
      expect(mergedEntry!.bullets.map((bullet) => bullet.sortOrder)).toEqual(
        mergedEntry!.bullets.map((_, index) => index)
      );
      const aiBullets = mergedEntry!.bullets.filter((bullet) =>
        bullet.id.includes("-ai-")
      );
      expect(aiBullets.length).toBe(2);
      expect(aiBullets.every((bullet) => bullet.verificationStatus === "needs_review")).toBe(
        true
      );
    } finally {
      fixture.sqlite.close();
    }
  });
});
