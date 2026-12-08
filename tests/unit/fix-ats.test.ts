import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  ResumeTemplateSettingsSchema,
  StructuredResumeDocumentSchema,
  type ResumeBullet,
  type StructuredResumeDocument,
} from "@/server/ai/schemas/resume-generation";
import { fitResumeToPageBudget } from "@/server/ai/resume-content-budget";
import { createTestDatabase } from "@/server/db/client";
import { resumeDrafts } from "@/server/db/schema/applications";
import { jobRequirements } from "@/server/db/schema/jobs";
import { proposeAiResumeUpdate } from "@/server/services/ats/refine";
import { evaluateResumeDraftAts } from "@/server/services/ats/evaluator";
import { auditPdfParseIntegrity } from "@/server/services/ats/parse-integrity";
import { scoreLexicalBm25 } from "@/server/services/ats/lexical-bm25";
import type { AtsRequirementInput } from "@/server/services/ats/types";
import { createOrTailorResumeDraft } from "@/server/services/resumes";
import { ingestManualJob } from "@/server/services/jobs";
import { createPersona, putPersonaItems } from "@/server/services/personas";
import {
  createExperience,
  createSkill,
  upsertProfile,
} from "@/server/services/profile";
import { createSearchProfile } from "@/server/services/search-profiles";
import { getSettings } from "@/server/services/settings";

interface PdfTextLine {
  x: number;
  y: number;
  text: string;
}

function escapePdfString(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

/** Minimal valid PDF with positioned text so pdfjs reports real coordinates. */
function buildPositionedPdfBuffer(pages: PdfTextLine[][]): Buffer {
  const objects: string[] = [];
  const pageObjectIds: number[] = [];
  for (let i = 0; i < pages.length; i++) {
    pageObjectIds.push(4 + i * 2);
  }

  objects.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>\nendobj\n`
  );
  objects.push(
    "3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n"
  );

  for (let i = 0; i < pages.length; i++) {
    const pageObjId = 4 + i * 2;
    const contentObjId = pageObjId + 1;
    const streamCommands = pages[i]
      .map(
        (line) =>
          `BT /F1 10 Tf 1 0 0 1 ${line.x} ${line.y} Tm (${escapePdfString(line.text)}) Tj ET`
      )
      .join("\n");

    objects.push(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`
    );
    objects.push(
      `${contentObjId} 0 obj\n<< /Length ${Buffer.byteLength(streamCommands, "utf8")} >>\nstream\n${streamCommands}\nendstream\nendobj\n`
    );
  }

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, "utf8"));
    pdf += obj;
  }

  const xrefOffset = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, "utf8");
}

function makeBullet(
  id: string,
  sectionId: string,
  stableEntryId: string,
  text: string,
  sortOrder: number,
  userEditedState: ResumeBullet["userEditedState"] = "generated"
): ResumeBullet {
  return {
    id,
    sectionId,
    stableEntryId,
    text,
    sortOrder,
    userEditedState,
    verificationStatus: "verified",
    evidenceRefs: [
      {
        factType: "experience",
        factId: stableEntryId.replace(/^entry-(?:exp|proj)-/, ""),
      },
    ],
  };
}

function makeSimpleDoc(): StructuredResumeDocument {
  return StructuredResumeDocumentSchema.parse({
    version: 1,
    header: {
      fullName: "Aarav Sharma",
      email: "aarav.sharma@example.com",
      phone: "+1-555-0199",
      location: "Seattle, WA",
      links: [],
    },
    sections: [
      {
        id: "sec-summary",
        type: "summary",
        title: "Summary",
        sortOrder: 0,
        summaryText:
          "Backend engineer focused on Kubernetes, TypeScript and reliable distributed systems.",
        summaryClaimId: "claim-sum",
        summaryUserEditedState: "generated",
        summaryVerificationStatus: "verified",
        summaryEvidenceRefs: [{ factType: "profile", factId: "1" }],
        entries: [],
        skillGroups: [],
      },
      {
        id: "sec-exp",
        type: "experience",
        title: "Experience",
        sortOrder: 1,
        entries: [
          {
            id: "entry-exp-1",
            heading: "Acme Cloud - Software Engineer",
            subheading: null,
            location: "Seattle, WA",
            dateRange: "2020 - Present",
            sortOrder: 0,
            bullets: [
              makeBullet(
                "claim-exp-1",
                "sec-exp",
                "entry-exp-1",
                "Built TypeScript and Kubernetes services handling production traffic.",
                0
              ),
            ],
          },
        ],
        skillGroups: [],
      },
      {
        id: "sec-skills",
        type: "skills",
        title: "Skills",
        sortOrder: 2,
        entries: [],
        skillGroups: [
          {
            id: "group-lang",
            label: "Languages",
            items: [
              {
                factId: "skill-ts",
                name: "TypeScript",
                proficiency: null,
                evidenceRefs: [{ factType: "skill", factId: "skill-ts" }],
              },
            ],
          },
        ],
      },
      {
        id: "sec-edu",
        type: "education",
        title: "Education",
        sortOrder: 3,
        entries: [
          {
            id: "entry-edu-1",
            heading: "University of Washington",
            subheading: "B.S. Computer Science",
            location: null,
            dateRange: "2014 - 2018",
            sortOrder: 0,
            bullets: [],
          },
        ],
        skillGroups: [],
      },
    ],
  });
}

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

describe("Fix ATS bugs", () => {
  it("BUG-105: right-aligned date ranges and locations are not treated as column bleed", async () => {
    const doc = makeSimpleDoc();
    const pdf = buildPositionedPdfBuffer([
      [
        { x: 54, y: 740, text: "Aarav Sharma" },
        { x: 54, y: 724, text: "aarav.sharma@example.com | Seattle, WA" },
        { x: 54, y: 708, text: "Experience" },
        { x: 54, y: 692, text: "Acme Cloud - Software Engineer" },
        { x: 460, y: 692, text: "Jan 2020 - Present" },
        { x: 54, y: 676, text: "Beta Corp - Senior Engineer" },
        { x: 460, y: 676, text: "March 2019 - June 2021" },
        { x: 54, y: 660, text: "Gamma Labs - Engineer" },
        { x: 460, y: 660, text: "Feb 2017 - Dec 2018" },
        { x: 54, y: 644, text: "Skills" },
        { x: 54, y: 628, text: "Languages & Infra: TypeScript, Kubernetes" },
        { x: 54, y: 612, text: "Education" },
        { x: 54, y: 596, text: "University of Washington - B.S. Computer Science" },
        { x: 54, y: 580, text: "Delta - Intern" },
        { x: 460, y: 580, text: "Bengaluru, India" },
        { x: 54, y: 564, text: "Epsilon - Analyst" },
        { x: 460, y: 564, text: "Remote - Worldwide" },
        { x: 54, y: 548, text: "Zeta - Contractor" },
        { x: 460, y: 548, text: "2020-01 - 2022-03" },
        { x: 54, y: 532, text: "Eta - Consultant" },
        { x: 460, y: 532, text: "01/2020 – 03/2022" },
        { x: 54, y: 516, text: "Theta - Advisor" },
        { x: 460, y: 516, text: "2020–2022" },
      ],
    ]);

    const result = await auditPdfParseIntegrity(pdf, doc);
    expect(result.columnBleedDetected).toBe(false);
    expect(result.warnings.some((w) => w.toLowerCase().includes("column bleed"))).toBe(
      false
    );
    expect(result.contactParsedOk).toBe(true);
    expect(result.score).toBeGreaterThanOrEqual(80);
  });

  it("BUG-106: page-budget fitting keeps user-locked bullets and their entries", () => {
    const lockedEntryId = "entry-locked";
    const lockedBullets = [
      makeBullet(
        "locked-1",
        "sec-exp",
        lockedEntryId,
        "User verified: led the migration with zero downtime.",
        11,
        "user_verified"
      ),
      makeBullet(
        "locked-2",
        "sec-exp",
        lockedEntryId,
        "User edited: reduced latency by 42 percent.",
        12,
        "user_edited"
      ),
    ];
    const entries = Array.from({ length: 8 }, (_, index) => {
      const id = index === 7 ? lockedEntryId : `entry-exp-${index}`;
      return {
        id,
        heading: `Role ${index}`,
        subheading: null,
        location: null,
        dateRange: "2010 - 2020",
        sortOrder: index,
        bullets:
          index === 7
            ? lockedBullets
            : [
                makeBullet(
                  `generated-${index}`,
                  "sec-exp",
                  id,
                  `Generated responsibility ${index} with enough words to occupy vertical space.`,
                  0
                ),
              ],
      };
    });
    const document = StructuredResumeDocumentSchema.parse({
      version: 1,
      header: { fullName: "Aarav Sharma", links: [] },
      sections: [
        {
          id: "sec-exp",
          type: "experience",
          title: "Experience",
          sortOrder: 0,
          entries,
          skillGroups: [],
        },
      ],
    });

    const fitted = fitResumeToPageBudget({
      document,
      job: null,
      requirements: [],
      searchProfile: null,
      templateSettings: ResumeTemplateSettingsSchema.parse({}),
      pagePreference: "1_page",
    });

    const experience = fitted.sections.find((s) => s.type === "experience");
    const lockedEntry = experience?.entries.find((e) => e.id === lockedEntryId);
    expect(lockedEntry).toBeTruthy();
    expect(
      lockedEntry?.bullets.filter(
        (b) => b.userEditedState === "user_edited" || b.userEditedState === "user_verified"
      )
    ).toHaveLength(2);
    expect(lockedEntry?.bullets.map((b) => b.id)).toEqual([
      "locked-1",
      "locked-2",
    ]);
    const allBullets = experience?.entries.flatMap((entry) => entry.bullets) ?? [];
    for (const entry of experience?.entries ?? []) {
      expect(entry.bullets.map((b) => b.sortOrder)).toEqual(
        entry.bullets.map((_, index) => index)
      );
    }
    expect(allBullets.some((b) => b.id === "locked-1")).toBe(true);
  });

  it("BUG-109: empty requirement groups are excluded instead of scoring 100", async () => {
    const requirements: AtsRequirementInput[] = [
      {
        id: "pref-1",
        text: "Preferred experience with GraphQL",
        requirementKey: "skill:graphql",
        normalizedSkill: "GraphQL",
        priority: "preferred",
        category: "skill",
      },
    ];
    const lexical = scoreLexicalBm25("TypeScript and Kubernetes", requirements);
    expect(lexical.requiredCount).toBe(0);
    expect(lexical.requiredScore).toBe(0);
    expect(lexical.score).toBe(lexical.preferredScore);

    const { db, sqlite } = createTestDatabase();
    try {
      const ingested = await ingestManualJob(
        {
          title: "Software Engineer",
          companyName: "Empty Requirements Inc",
          descriptionText: "Build reliable software.",
        },
        db
      );
      // One orphaned row prevents deterministic analysis from adding new
      // requirements, leaving both requirement groups empty for evaluation.
      insertRequirement(db, ingested.job!.id, {
        overrideState: "orphaned",
        requirementKey: "orphaned",
      });

      const evaluation = await evaluateResumeDraftAts({
        doc: makeSimpleDoc(),
        jobId: ingested.job!.id,
        db,
      });
      expect(evaluation.stage2LexicalBm25.requiredCount).toBe(0);
      expect(evaluation.stage2LexicalBm25.preferredCount).toBe(0);

      const settings = getSettings(db);
      const weights = settings.ats.weights;
      const rubricWeight = settings.ats.enableHiringAgentRubric
        ? weights.engineeringQualityRubric
        : 0;
      const totalWeight =
        weights.semanticAndSeniorityFit +
        weights.pdfParseIntegrity +
        rubricWeight;
      const expected = Math.round(
        (evaluation.stage3SemanticSeniority.score * weights.semanticAndSeniorityFit +
          evaluation.stage1ParseIntegrity.score * weights.pdfParseIntegrity +
          evaluation.stage4EngineeringRubric.engineeringQualityScore * rubricWeight) /
          totalWeight
      );
      expect(evaluation.overallScore).toBe(expected);
    } finally {
      sqlite.close();
    }
  });

  it("BUG-110: parse-gate failure keeps the structural diagnosis over skill-gap diagnosis", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      const ingested = await ingestManualJob(
        {
          title: "Software Engineer",
          companyName: "Parse Gate Co",
          descriptionText: "Must have Kubernetes and distributed systems.",
        },
        db
      );
      insertRequirement(db, ingested.job!.id);

      const brokenDoc: StructuredResumeDocument = StructuredResumeDocumentSchema.parse({
        version: 1,
        header: { fullName: "Aarav Sharma", links: [] },
        sections: [],
      });
      const evaluation = await evaluateResumeDraftAts({
        doc: brokenDoc,
        jobId: ingested.job!.id,
        db,
      });
      expect(evaluation.passedGate).toBe(false);
      expect(evaluation.diagnosis.primaryReason).toBe("structural_constraint");
      expect(evaluation.diagnosis.recommendationAction).toBe("mismatch_skip");
      expect(evaluation.diagnosis.plainLanguageSummary.toLowerCase()).toContain(
        "parse"
      );
    } finally {
      sqlite.close();
    }
  });

  it("BUG-115/116/156: AI merge honors persona exclusions, renumbers bullets, and marks model content needs_review", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      upsertProfile(
        {
          fullName: "Samira Rao",
          email: "samira@example.com",
          headline: "Backend Engineer",
          summary: "Built backend services.",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );
      const allowedExp = createExperience(
        {
          employer: "Acme Cloud",
          title: "Backend Engineer",
          startDate: "2020-01",
          isCurrent: true,
          description: "Built TypeScript services with Kubernetes.",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );
      const excludedExp = createExperience(
        {
          employer: "PixelCraft",
          title: "Frontend Engineer",
          startDate: "2018-01",
          endDate: "2019-12",
          description: "Built React design systems.",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );
      const excludedSkill = createSkill(
        {
          canonicalName: "React",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );

      const persona = createPersona(
        {
          name: "Backend Only",
          isDefault: true,
        },
        db
      );
      putPersonaItems(
        persona.id,
        {
          items: [
            {
              itemType: "experience",
              itemId: excludedExp.id,
              included: false,
              sortOrder: 1,
            },
            {
              itemType: "skill",
              itemId: excludedSkill.id,
              included: false,
              sortOrder: 2,
            },
          ],
        },
        db
      );

      const sp = createSearchProfile({ name: "Backend", personaId: persona.id }, db);
      const ingested = await ingestManualJob(
        {
          title: "Senior Backend Engineer",
          companyName: "Target Co",
          descriptionText: "Requirements:\n- TypeScript\n- Kubernetes",
        },
        db
      );
      const draft = await createOrTailorResumeDraft({
        jobId: ingested.job!.id,
        searchProfileId: sp.id,
        personaId: persona.id,
        mode: "deterministic",
        db,
      });

      const row = db
        .select()
        .from(resumeDrafts)
        .where(eq(resumeDrafts.id, draft.id))
        .get()!;
      const parsed = StructuredResumeDocumentSchema.parse(
        JSON.parse(row.structuredContentJson)
      );
      const expSection = parsed.sections.find((s) => s.type === "experience")!;
      const allowedEntry = expSection.entries[0];
      expect(allowedEntry).toBeTruthy();
      const excludedEntryId = `entry-exp-${excludedExp.id}`;
      if (!expSection.entries.some((entry) => entry.id === excludedEntryId)) {
        expSection.entries.push({
          id: excludedEntryId,
          heading: excludedExp.title,
          subheading: excludedExp.employer,
          location: null,
          dateRange: "2018 - 2019",
          sortOrder: expSection.entries.length,
          bullets: [
            makeBullet(
              "locked-excluded",
              expSection.id,
              excludedEntryId,
              "Locked claim about the excluded frontend role.",
              9,
              "user_verified"
            ),
          ],
        });
      }
      const originalBulletId = allowedEntry.bullets[0]?.id;
      allowedEntry.bullets = [
        makeBullet(
          originalBulletId ?? "locked-allowed",
          expSection.id,
          allowedEntry.id,
          "Locked verified backend claim about TypeScript services.",
          7,
          "user_verified"
        ),
      ];
      db.update(resumeDrafts)
        .set({ structuredContentJson: JSON.stringify(parsed) })
        .where(eq(resumeDrafts.id, draft.id))
        .run();

      // 1. Excluded facts in AI output must not be merged back in.
      const excludedOnly = await proposeAiResumeUpdate({
        resumeDraftId: draft.id,
        scope: "full_resume",
        instruction: "Improve",
        apply: false,
        db,
        generateStructured: (async () => ({
          provider: "claude",
          model: "mock",
          latencyMs: 1,
          data: {
            summary: {
              text: "Frontend engineer focused on React design systems.",
              evidenceRefs: [{ factType: "experience", factId: excludedExp.id }],
            },
            entries: [
              {
                entryId: excludedEntryId,
                bullets: [
                  {
                    text: "Reintroduced excluded React design system work.",
                    evidenceRefs: [
                      { factType: "experience", factId: excludedExp.id },
                    ],
                  },
                ],
              },
            ],
            addedSkills: [
              {
                factId: excludedSkill.id,
                groupLabel: "Frontend",
              },
            ],
          },
        })) as never,
      });
      const afterExcluded = JSON.stringify(excludedOnly.proposedContent);
      expect(afterExcluded).not.toContain("Reintroduced excluded React");
      expect(afterExcluded).not.toContain("Frontend engineer focused on React");
      expect(afterExcluded).not.toContain(excludedSkill.id);

      // 2. Allowed AI content is persisted as needs_review and all bullets are
      // renumbered deterministically after the locked bullet.
      const allowed = await proposeAiResumeUpdate({
        resumeDraftId: draft.id,
        scope: "full_resume",
        instruction: "Improve",
        apply: false,
        db,
        generateStructured: (async () => ({
          provider: "claude",
          model: "mock",
          latencyMs: 1,
          data: {
            summary: {
              text: "Backend engineer building TypeScript services on Kubernetes.",
              evidenceRefs: [{ factType: "experience", factId: allowedExp.id }],
            },
            entries: [
              {
                entryId: allowedEntry.id,
                bullets: [
                  {
                    text: "Delivered TypeScript services with Kubernetes.",
                    evidenceRefs: [
                      { factType: "experience", factId: allowedExp.id },
                    ],
                  },
                ],
              },
            ],
            addedSkills: [],
          },
        })) as never,
      });
      const summary = allowed.proposedContent.sections.find(
        (s) => s.type === "summary"
      );
      expect(summary?.summaryVerificationStatus).toBe("needs_review");
      const mergedEntry = allowed.proposedContent.sections
        .find((s) => s.type === "experience")
        ?.entries.find((entry) => entry.id === allowedEntry.id);
      expect(mergedEntry?.bullets.length).toBeGreaterThanOrEqual(2);
      expect(mergedEntry?.bullets[0].userEditedState).toBe("user_verified");
      expect(
        mergedEntry?.bullets.slice(1).every((b) => b.verificationStatus === "needs_review")
      ).toBe(true);
      expect(mergedEntry?.bullets.map((b) => b.sortOrder)).toEqual(
        mergedEntry?.bullets.map((_, index) => index)
      );
    } finally {
      sqlite.close();
    }
  });
});
