import { describe, expect, it } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import {
  applyResumeContentBudget,
  resolveResumeContentBudget,
} from "@/server/ai/resume-content-budget";
import { tokenizeKeywords } from "@/server/ai/relevance";
import {
  StructuredResumeDocumentSchema,
  validateClaimAgainstCatalog,
  validateStructuredResumeFactuality,
  type VerifiedFactCatalog,
} from "@/server/ai/schemas/resume-generation";
import { createExperience } from "@/server/services/profile";
import { createBulletVariant } from "@/server/services/personas";

function catalogWithCorpus(textCorpus: string): VerifiedFactCatalog {
  const fact = {
    key: "profile:1",
    factType: "profile" as const,
    factId: "1",
    label: "Profile",
    excerpt: textCorpus,
    textCorpus,
    defaultEvidenceLinkId: null,
  };
  return {
    items: [fact],
    byKey: { [fact.key]: fact },
    byType: {
      experience: [],
      project: [],
      achievement: [],
      skill: [],
      education: [],
      certification: [],
      language: [],
      profile: [fact],
    },
  };
}

describe("BUG-042 numeric job context is allowed for cover-letter validation", () => {
  it("accepts job-title/company figures passed as allowed numeric context", () => {
    const violations = validateClaimAgainstCatalog({
      text: "I am applying for the Engineer 10 role at 37signals.",
      userEditedState: "generated",
      evidenceRefs: [{ factType: "profile", factId: "1" }],
      catalog: catalogWithCorpus("Backend engineer with verified experience."),
      claimLabel: "cover letter paragraph",
      allowedNumericText: "Engineer 10 | 37signals",
    });

    expect(violations).toEqual([]);
  });

  it("still rejects an unrelated fabricated metric", () => {
    const violations = validateClaimAgainstCatalog({
      text: "I am applying for the Engineer 10 role and generated $9M in revenue.",
      userEditedState: "generated",
      evidenceRefs: [{ factType: "profile", factId: "1" }],
      catalog: catalogWithCorpus("Backend engineer with verified experience."),
      claimLabel: "cover letter paragraph",
      allowedNumericText: "Engineer 10 | 37signals",
    });

    expect(violations.join(" ")).toMatch(/unverified numeric figure "\$9m"/i);
  });
});

describe("BUG-118 currency magnitude grounding", () => {
  it("rejects $2M when only $ and 2 appear separately in the corpus", () => {
    const violations = validateClaimAgainstCatalog({
      text: "Drove $2M in revenue.",
      userEditedState: "generated",
      evidenceRefs: [{ factType: "profile", factId: "1" }],
      catalog: catalogWithCorpus("Managed 2 reports and a $5 budget."),
      claimLabel: "summary",
    });
    expect(violations.join(" ")).toMatch(/unverified numeric figure "\$2m"/i);
  });

  it("rejects $2M when the corpus only has a bare 2M figure", () => {
    const violations = validateClaimAgainstCatalog({
      text: "Drove $2M in revenue.",
      userEditedState: "generated",
      evidenceRefs: [{ factType: "profile", factId: "1" }],
      catalog: catalogWithCorpus("Served 2M users across 2 reports."),
      claimLabel: "summary",
    });
    expect(violations.join(" ")).toMatch(/unverified numeric figure "\$2m"/i);
  });

  it("accepts $2M when the exact currency magnitude is cited", () => {
    const violations = validateClaimAgainstCatalog({
      text: "Drove $2M in revenue.",
      userEditedState: "generated",
      evidenceRefs: [{ factType: "profile", factId: "1" }],
      catalog: catalogWithCorpus("Drove $2M in revenue."),
      claimLabel: "summary",
    });
    expect(violations).toEqual([]);
  });

  it("applies the same guard to persona bullet variants", () => {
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
});

describe("BUG-160 skill label grounding", () => {
  it("rejects a fabricated label for a real skill fact", () => {
    const skillFact = {
      key: "skill:skill-1",
      factType: "skill" as const,
      factId: "skill-1",
      label: "TypeScript",
      excerpt: "TypeScript",
      textCorpus: "TypeScript | typescript | Languages",
      defaultEvidenceLinkId: null,
    };
    const catalog: VerifiedFactCatalog = {
      items: [skillFact],
      byKey: { [skillFact.key]: skillFact },
      byType: {
        experience: [],
        project: [],
        achievement: [],
        skill: [skillFact],
        education: [],
        certification: [],
        language: [],
        profile: [],
      },
    };
    const document = StructuredResumeDocumentSchema.parse({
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
                { factId: "skill-1", name: "Fabricated Skill", evidenceRefs: [] },
              ],
            },
          ],
        },
      ],
    });

    const result = validateStructuredResumeFactuality(document, catalog);
    expect(result.valid).toBe(false);
    expect(result.violations.join(" ")).toMatch(
      /does not match verified skill label "TypeScript"/
    );
  });

  it("accepts the canonical label", () => {
    const skillFact = {
      key: "skill:skill-1",
      factType: "skill" as const,
      factId: "skill-1",
      label: "TypeScript",
      excerpt: "TypeScript",
      textCorpus: "TypeScript | typescript | Languages",
      defaultEvidenceLinkId: null,
    };
    const catalog: VerifiedFactCatalog = {
      items: [skillFact],
      byKey: { [skillFact.key]: skillFact },
      byType: {
        experience: [],
        project: [],
        achievement: [],
        skill: [skillFact],
        education: [],
        certification: [],
        language: [],
        profile: [],
      },
    };
    const document = StructuredResumeDocumentSchema.parse({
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
              items: [{ factId: "skill-1", name: "TypeScript", evidenceRefs: [] }],
            },
          ],
        },
      ],
    });

    expect(validateStructuredResumeFactuality(document, catalog).valid).toBe(true);
  });
});

describe("BUG-128 heading-only sections survive the budget", () => {
  it("keeps education and certification entries with no bullets", () => {
    const document = StructuredResumeDocumentSchema.parse({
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
    });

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
  it("strips sentence punctuation while preserving technical tokens", () => {
    const tokens = tokenizeKeywords(
      "Built TypeScript. Used C++, C#, .NET, Node.js and PostgreSQL."
    );

    expect(tokens).toEqual(
      expect.arrayContaining([
        "typescript",
        "c++",
        "c#",
        ".net",
        "node.js",
        "postgresql",
      ])
    );
    expect(tokens).not.toContain("typescript.");
  });
});
