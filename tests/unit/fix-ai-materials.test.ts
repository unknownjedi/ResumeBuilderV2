import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDatabase } from "@/server/db/client";
import { jobs } from "@/server/db/schema/jobs";
import {
  applyResumeContentBudget,
  resolveResumeContentBudget,
} from "@/server/ai/resume-content-budget";
import { tokenizeKeywords } from "@/server/ai/relevance";
import {
  buildVerifiedFactCatalog,
  validateClaimAgainstCatalog,
  validateStructuredResumeFactuality,
  type StructuredResumeDocument,
} from "@/server/ai/schemas/resume-generation";
import {
  generateApplicationAnswersDraft,
  generateCoverLetterDraft,
  generateTailoredResume,
} from "@/server/ai/workflows/generate-materials";
import {
  createBulletVariant,
} from "@/server/services/personas";
import {
  createExperience,
  createSkill,
  getFullCareerProfile,
  upsertProfile,
} from "@/server/services/profile";
import { updateSettings } from "@/server/services/settings";

function seedProfile(db: ReturnType<typeof createTestDatabase>["db"]) {
  upsertProfile(
    {
      fullName: "Alex Doe",
      email: "alex@example.com",
      headline: "Backend Engineer",
      summary: "Backend engineer with verified TypeScript experience.",
      verificationStatus: "verified",
      origin: "manual",
    },
    db
  );
  const skill = createSkill(
    {
      canonicalName: "TypeScript",
      category: "Languages",
      verificationStatus: "verified",
      origin: "manual",
    },
    db
  );
  createExperience(
    {
      employer: "Acme Systems",
      title: "Backend Engineer",
      startDate: "2021-01",
      isCurrent: true,
      description: "Built TypeScript services and led a team of 5 engineers.",
      skillIds: [skill.id],
      verificationStatus: "verified",
      origin: "manual",
    },
    db
  );
  return { skill };
}

async function seedJob(db: ReturnType<typeof createTestDatabase>["db"]) {
  const now = new Date().toISOString();
  const id = `job-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  db.insert(jobs)
    .values({
      id,
      companyName: "37signals",
      title: "Engineer 10",
      descriptionText: "Requirements: TypeScript and distributed systems.",
      descriptionHash: "hash",
      locationText: "Remote",
      workplaceType: "remote",
      firstSeenAt: now,
      lastSeenAt: now,
      lastVerifiedAt: now,
      status: "open",
      canonicalUrl: "https://37signals.example/jobs/engineer-10",
      applyUrl: "https://37signals.example/jobs/engineer-10",
      analysisStatus: "deterministic",
      createdAt: now,
      updatedAt: now,
    })
    .run();
  return db.select().from(jobs).where(eq(jobs.id, id)).get()!;
}

function enableMockAi(db: ReturnType<typeof createTestDatabase>["db"]) {
  updateSettings(
    {
      ai: {
        provider: "custom",
        cliCommand: "node",
        cliArgsTemplate: "-",
        model: "mock-model",
        dataSharingAccepted: true,
      },
    },
    db
  );
}

describe("BUG-040 AI tailoring no-op detection", () => {
  it("falls back instead of reporting usedAi when the AI returns no changes", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      seedProfile(db);
      const job = await seedJob(db);
      enableMockAi(db);

      const result = await generateTailoredResume({
        jobId: job.id,
        mode: "auto_or_ai",
        db,
        generateStructured: (async () => ({
          data: { experiences: [], projects: [] },
          model: "mock-model",
          provider: "custom",
          latencyMs: 1,
        })) as never,
      });

      expect(result.usedAi).toBe(false);
      expect(result.fallbackReason).toMatch(/no usable resume (tailoring content|changes)/i);
    } finally {
      sqlite.close();
    }
  });

  it("fails ai_required when the AI returns no usable changes", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      seedProfile(db);
      const job = await seedJob(db);
      enableMockAi(db);

      await expect(
        generateTailoredResume({
          jobId: job.id,
          mode: "ai_required",
          db,
          generateStructured: (async () => ({
            data: { experiences: [], projects: [] },
            model: "mock-model",
            provider: "custom",
            latencyMs: 1,
          })) as never,
        })
      ).rejects.toMatchObject({ code: "AI_UNAVAILABLE" });
    } finally {
      sqlite.close();
    }
  });
});

describe("BUG-042 cover-letter numeric job context", () => {
  it("accepts numeric tokens that come from the job title/company", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      seedProfile(db);
      const job = await seedJob(db);

      const result = await generateCoverLetterDraft({
        jobId: job.id,
        mode: "deterministic",
        db,
      });

      expect(result.content.paragraphs[0].text).toContain("Engineer 10");
      expect(result.content.paragraphs[0].text).toContain("37signals");
    } finally {
      sqlite.close();
    }
  });

  it("still rejects fabricated numeric metrics unrelated to the job context", () => {
    const catalog = buildVerifiedFactCatalog({
      profile: null,
      experiences: [],
      projects: [],
      achievements: [],
      skills: [
        {
          id: "skill-1",
          canonicalName: "TypeScript",
          normalizedKey: "typescript",
          aliases: [],
          category: "Languages",
          proficiency: null,
          verificationStatus: "verified",
          evidenceLinks: [],
        } as never,
      ],
      education: [],
      certifications: [],
      languages: [],
      personaItems: [],
    } as never);

    const violations = validateClaimAgainstCatalog({
      text: "I generated $9M in revenue.",
      userEditedState: "generated",
      evidenceRefs: [{ factType: "skill", factId: "skill-1" } as never],
      catalog,
      claimLabel: 'cover letter paragraph "p-1"',
      allowedNumericText: "Engineer 10 | 37signals",
    });

    expect(violations.join(" ")).toMatch(/unverified numeric figure "\$9m"/i);
  });
});

describe("BUG-048 ai_required application answers", () => {
  const prompts = [
    { promptKey: "why", promptText: "Why are you interested in this role?" },
  ];

  it("throws when ai_required produces zero usable answers", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      seedProfile(db);
      const job = await seedJob(db);
      enableMockAi(db);

      await expect(
        generateApplicationAnswersDraft({
          jobId: job.id,
          prompts,
          mode: "ai_required",
          db,
          generateStructured: (async () => ({
            data: { answers: [] },
            model: "mock-model",
            provider: "custom",
            latencyMs: 1,
          })) as never,
        })
      ).rejects.toMatchObject({ code: "AI_UNAVAILABLE" });
    } finally {
      sqlite.close();
    }
  });

  it("still falls back to deterministic answers in auto_or_ai", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      seedProfile(db);
      const job = await seedJob(db);
      enableMockAi(db);

      const result = await generateApplicationAnswersDraft({
        jobId: job.id,
        prompts,
        mode: "auto_or_ai",
        db,
        generateStructured: (async () => ({
          data: { answers: [] },
          model: "mock-model",
          provider: "custom",
          latencyMs: 1,
        })) as never,
      });

      expect(result.usedAi).toBe(false);
      expect(result.items).toHaveLength(1);
      expect(result.items[0].answerText.length).toBeGreaterThan(0);
    } finally {
      sqlite.close();
    }
  });
});

describe("BUG-160 skill item label factuality", () => {
  it("rejects a fabricated skill label even when the factId is verified", () => {
    const { db, sqlite } = createTestDatabase();
    try {
      const { skill } = seedProfile(db);
      const catalog = buildVerifiedFactCatalog(getFullCareerProfile(db));

      const document: StructuredResumeDocument = {
        version: 1,
        header: { fullName: "Alex Doe", links: [] },
        sections: [
          {
            id: "sec-skills",
            type: "skills",
            title: "Skills",
            sortOrder: 0,
            summaryEvidenceRefs: [],
            entries: [],
            skillGroups: [
              {
                id: "group-1",
                label: "Languages",
                items: [
                  {
                    factId: skill.id,
                    name: "Fabricated Skill",
                    evidenceRefs: [],
                  },
                ],
              },
            ],
          },
        ],
      };

      const result = validateStructuredResumeFactuality(document, catalog);
      expect(result.valid).toBe(false);
      expect(result.violations.join(" ")).toMatch(
        /does not match verified skill label "TypeScript"/
      );
    } finally {
      sqlite.close();
    }
  });

  it("accepts the verified canonical skill label", () => {
    const { db, sqlite } = createTestDatabase();
    try {
      const { skill } = seedProfile(db);
      const catalog = buildVerifiedFactCatalog(getFullCareerProfile(db));

      const document: StructuredResumeDocument = {
        version: 1,
        header: { fullName: "Alex Doe", links: [] },
        sections: [
          {
            id: "sec-skills",
            type: "skills",
            title: "Skills",
            sortOrder: 0,
            summaryEvidenceRefs: [],
            entries: [],
            skillGroups: [
              {
                id: "group-1",
                label: "Languages",
                items: [
                  { factId: skill.id, name: "TypeScript", evidenceRefs: [] },
                ],
              },
            ],
          },
        ],
      };

      expect(validateStructuredResumeFactuality(document, catalog).valid).toBe(true);
    } finally {
      sqlite.close();
    }
  });
});

describe("BUG-128 heading-only resume sections", () => {
  it("keeps education/certification entries that have no bullets", () => {
    const document: StructuredResumeDocument = {
      version: 1,
      header: { fullName: "Alex Doe", links: [] },
      sections: [
        {
          id: "sec-education",
          type: "education",
          title: "Education",
          sortOrder: 0,
          summaryEvidenceRefs: [],
          entries: [
            {
              id: "entry-edu-1",
              heading: "B.S. Computer Science",
              subheading: "State University",
              dateRange: "2020",
              sortOrder: 0,
              bullets: [],
            },
          ],
          skillGroups: [],
        },
        {
          id: "sec-certifications",
          type: "certifications",
          title: "Certifications",
          sortOrder: 1,
          summaryEvidenceRefs: [],
          entries: [
            {
              id: "entry-cert-1",
              heading: "AWS Certified Developer",
              sortOrder: 0,
              bullets: [],
            },
          ],
          skillGroups: [],
        },
      ],
    };

    const result = applyResumeContentBudget({
      document,
      job: null,
      requirements: [],
      searchProfile: null,
      budget: resolveResumeContentBudget("1_page"),
    });

    expect(result.sections.map((section) => section.type)).toEqual([
      "education",
      "certifications",
    ]);
  });
});

describe("BUG-139 keyword tokenization", () => {
  it("strips sentence punctuation but preserves technical tokens", () => {
    const tokens = tokenizeKeywords(
      "Built TypeScript. Used C++, C#, .NET, Node.js and PostgreSQL."
    );

    expect(tokens).toContain("typescript");
    expect(tokens).toContain("c++");
    expect(tokens).toContain("c#");
    expect(tokens).toContain(".net");
    expect(tokens).toContain("node.js");
    expect(tokens).not.toContain("typescript.");
  });
});

describe("BUG-118 persona metric currency magnitude", () => {
  it("rejects $2M when the corpus only contains unrelated $ and 2 values", () => {
    const { db, sqlite } = createTestDatabase();
    try {
      const experience = createExperience(
        {
          employer: "Acme",
          title: "Engineer",
          description: "Managed 2 reports and a $5 budget.",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );

      expect(() =>
        createBulletVariant(
          {
            parentType: "experience",
            parentId: experience.id,
            variantLabel: "Impact",
            text: "Drove $2M in revenue.",
          },
          db
        )
      ).toThrow(/unverified numeric\/scale metric/i);
    } finally {
      sqlite.close();
    }
  });

  it("accepts $2M when the exact currency magnitude is in the corpus", () => {
    const { db, sqlite } = createTestDatabase();
    try {
      const experience = createExperience(
        {
          employer: "Acme",
          title: "Engineer",
          description: "Drove $2M in annual revenue across 2 product lines.",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );

      const variant = createBulletVariant(
        {
          parentType: "experience",
          parentId: experience.id,
          variantLabel: "Impact",
          text: "Drove $2M in revenue.",
        },
        db
      );
      expect(variant.text).toBe("Drove $2M in revenue.");
    } finally {
      sqlite.close();
    }
  });
});
