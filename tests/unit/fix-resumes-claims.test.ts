import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import { resumeDrafts } from "@/server/db/schema/applications";
import {
  createAchievement,
  createExperience,
  createProject,
  createSkill,
  upsertProfile,
} from "@/server/services/profile";
import { ingestManualJob } from "@/server/services/jobs";
import { createSearchProfile } from "@/server/services/search-profiles";
import {
  createOrTailorResumeDraft,
  ResumeServiceError,
  updateResumeClaim,
  updateResumeDraft,
} from "@/server/services/resumes";
import type { StructuredResumeDocument } from "@/server/ai/schemas/resume-generation";

type TestDb = ReturnType<typeof createTestDatabase>;

async function seedDraft(db: TestDb["db"]) {
  upsertProfile(
    {
      fullName: "Jordan Patel",
      email: "jordan@example.com",
      headline: "Senior Software Engineer",
      summary: "Built TypeScript and SQLite local-first applications.",
      verificationStatus: "verified",
      origin: "manual",
    },
    db
  );

  const firstExperience = createExperience(
    {
      employer: "Northwind Labs",
      title: "Senior Software Engineer",
      startDate: "2021-04",
      isCurrent: true,
      description: "Architected Next.js and SQLite sync engine serving 15k weekly users.",
      verificationStatus: "verified",
      origin: "manual",
    },
    db
  );
  const secondExperience = createExperience(
    {
      employer: "Contoso",
      title: "Software Engineer",
      startDate: "2018-01",
      endDate: "2021-03",
      description: "Built document export pipelines in Node.js.",
      verificationStatus: "verified",
      origin: "manual",
    },
    db
  );
  createAchievement(
    {
      text: "Cut sync latency by 40% for the Northwind desktop client.",
      experienceId: firstExperience.id,
      verificationStatus: "verified",
      origin: "manual",
    },
    db
  );
  createProject(
    {
      name: "LocalDoc Engine",
      roleContribution: "Creator",
      description: "Deterministic DOCX and PDF rendering pipeline in Node.",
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

  const searchProfile = createSearchProfile(
    { name: "Local-First Platform" },
    db
  );
  const ingested = await ingestManualJob(
    {
      title: "Staff Local-First Software Engineer",
      companyName: "Cascade Tools",
      applyUrl: "https://example.com/jobs/cascade-staff",
      descriptionText:
        "Requirements:\n- Deep TypeScript and SQLite experience.\n- Experience building document export pipelines.",
    },
    db
  );
  const job = ingested.job!;
  expect(job).toBeTruthy();

  const draft = await createOrTailorResumeDraft({
    jobId: job.id,
    searchProfileId: searchProfile.id,
    mode: "deterministic",
    db,
  });

  return { firstExperience, secondExperience, searchProfile, job, draft };
}

function findExperienceSection(doc: StructuredResumeDocument) {
  return doc.sections.find((section) => section.type === "experience");
}

describe("resume claim integrity fixes", () => {
  let testDb: TestDb;

  beforeEach(() => {
    testDb = createTestDatabase();
  });

  afterEach(() => {
    testDb.cleanup();
  });

  it("rejects a summaryClaimId that collides with an existing claim id", async () => {
    const { db } = testDb;
    const { draft } = await seedDraft(db);
    const experienceSection = findExperienceSection(draft.structuredContent);
    const bulletId = experienceSection?.entries[0]?.bullets[0]?.id;
    expect(bulletId).toBeTruthy();

    const structuredContent = {
      ...draft.structuredContent,
      sections: [
        {
          id: "section-summary-duplicate",
          type: "summary" as const,
          title: "Summary",
          sortOrder: 0,
          summaryText: "Engineer with local-first experience.",
          summaryClaimId: bulletId,
          summaryUserEditedState: "generated" as const,
          summaryVerificationStatus: "needs_review" as const,
          summaryEvidenceRefs: [],
          entries: [],
          skillGroups: [],
        },
        ...draft.structuredContent.sections,
      ],
    };

    expect(() =>
      updateResumeDraft(draft.id, { structuredContent }, db)
    ).toThrowError(
      expect.objectContaining({
        code: "DUPLICATE_CLAIM_ID",
        status: 400,
      })
    );
  });

  it("rejects duplicate summaryClaimIds across sections", async () => {
    const { db } = testDb;
    const { draft } = await seedDraft(db);

    const baseSection = {
      type: "summary" as const,
      title: "Summary",
      sortOrder: 0,
      summaryUserEditedState: "generated" as const,
      summaryVerificationStatus: "needs_review" as const,
      summaryEvidenceRefs: [],
      entries: [],
      skillGroups: [],
    };

    const structuredContent = {
      ...draft.structuredContent,
      sections: [
        {
          ...baseSection,
          id: "section-summary-a",
          summaryText: "First summary.",
          summaryClaimId: "claim-summary-duplicate",
        },
        {
          ...baseSection,
          id: "section-summary-b",
          summaryText: "Second summary.",
          summaryClaimId: "claim-summary-duplicate",
        },
        ...draft.structuredContent.sections,
      ],
    };

    expect(() =>
      updateResumeDraft(draft.id, { structuredContent }, db)
    ).toThrowError(
      expect.objectContaining({ code: "DUPLICATE_CLAIM_ID", status: 400 })
    );
  });

  it("rejects claim evidence attributed to a different experience entry", async () => {
    const { db } = testDb;
    const { firstExperience, secondExperience, draft } = await seedDraft(db);

    const experienceSection = findExperienceSection(draft.structuredContent);
    const entry = experienceSection?.entries.find((candidate) =>
      candidate.id.endsWith(firstExperience.id)
    );
    expect(entry).toBeTruthy();
    const claim = draft.claims.find(
      (candidate) => candidate.stableEntryId === entry!.id
    );
    expect(claim).toBeTruthy();

    expect(() =>
      updateResumeClaim(
        {
          resumeDraftId: draft.id,
          claimId: claim!.stableClaimId,
          evidenceRefs: [
            { factType: "experience", factId: secondExperience.id },
          ],
        },
        db
      )
    ).toThrowError(
      expect.objectContaining({
        code: "EVIDENCE_ATTRIBUTION_MISMATCH",
        status: 400,
      })
    );
  });

  it("does not create duplicate drafts for concurrent tailoring of the same job/profile", async () => {
    const { db } = testDb;
    await seedDraft(db);

    const searchProfile = createSearchProfile(
      { name: "Concurrent Profile" },
      db
    );
    const ingested = await ingestManualJob(
      {
        title: "Concurrent Local-First Engineer",
        companyName: "Parallel Tools",
        applyUrl: "https://example.com/jobs/parallel",
        descriptionText: "Requirements:\n- Deep TypeScript experience.",
      },
      db
    );
    const job = ingested.job!;

    const [first, second] = await Promise.all([
      createOrTailorResumeDraft({
        jobId: job.id,
        searchProfileId: searchProfile.id,
        mode: "deterministic",
        db,
      }),
      createOrTailorResumeDraft({
        jobId: job.id,
        searchProfileId: searchProfile.id,
        mode: "deterministic",
        db,
      }),
    ]);

    expect(first.id).toBe(second.id);
    const drafts = db
      .select()
      .from(resumeDrafts)
      .where(
        and(
          eq(resumeDrafts.jobId, job.id),
          eq(resumeDrafts.searchProfileId, searchProfile.id)
        )
      )
      .all();
    expect(drafts).toHaveLength(1);
  });

  it("still allows evidence that belongs to the claim's own entry", async () => {
    const { db } = testDb;
    const { firstExperience, draft } = await seedDraft(db);

    const experienceSection = findExperienceSection(draft.structuredContent);
    const entry = experienceSection?.entries.find((candidate) =>
      candidate.id.endsWith(firstExperience.id)
    );
    const claim = draft.claims.find(
      (candidate) => candidate.stableEntryId === entry!.id
    );
    expect(claim).toBeTruthy();

    const updated = updateResumeClaim(
      {
        resumeDraftId: draft.id,
        claimId: claim!.stableClaimId,
        evidenceRefs: [{ factType: "experience", factId: firstExperience.id }],
      },
      db
    );
    const refreshed = updated.claims.find(
      (candidate) => candidate.stableClaimId === claim!.stableClaimId
    );
    expect(refreshed).toBeTruthy();
  });
});

describe("resume service error type", () => {
  it("exposes code and status for duplicate claim failures", () => {
    const error = new ResumeServiceError("DUPLICATE_CLAIM_ID", 400, "dup");
    expect(error.code).toBe("DUPLICATE_CLAIM_ID");
    expect(error.status).toBe(400);
  });
});
