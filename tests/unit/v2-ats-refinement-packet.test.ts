import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import mammoth from "mammoth";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildVerifiedFactCatalog,
  StructuredResumeDocumentSchema,
  validateStructuredResumeFactuality,
} from "@/server/ai/schemas/resume-generation";
import { createTestDatabase } from "@/server/db/client";
import { resolveAppDataDir } from "@/server/files/paths";
import { resumeDrafts } from "@/server/db/schema/applications";
import {
  bulletVariants,
  careerPersonaItems,
  careerPersonas,
} from "@/server/db/schema/career";
import {
  proposeAiResumeUpdate,
  refineResumeToAtsThreshold,
} from "@/server/services/ats";
import {
  bundleApplicationPacketZip,
  createApplicationFollowup,
  createOrPrepareApplication,
  generateAndSaveApplicationAnswers,
  generateAndSaveCoverLetter,
  listApplicationFollowups,
  updateApplicationFollowup,
} from "@/server/services/applications";
import { ingestManualJob } from "@/server/services/jobs";
import {
  createAchievement,
  createEducation,
  createExperience,
  createProject,
  createSkill,
  getFullCareerProfile,
  upsertProfile,
} from "@/server/services/profile";
import {
  createImmutableResumeVersion,
  createOrTailorResumeDraft,
  evaluateDraftAts,
  getResumeAtsHistory,
  getResumeDraftDetail,
  refineDraftById,
} from "@/server/services/resumes";
import { createSearchProfile } from "@/server/services/search-profiles";
import { updateSettings } from "@/server/services/settings";

const tempDirs: string[] = [];

function makeTempDataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pjc-v2-trackb-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Track B: 4-Stage ATS Evaluator, Bounded Refinement, AI Diff & Application Packet", () => {
  it("improves ATS score monotonically via untried Master facts & bullet_variants, and rolls back simulated AI hallucinations", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      updateSettings({ ats: { autoRefineOnTailor: false, threshold: 75 } }, db);

      upsertProfile(
        {
          fullName: "Elena Vance",
          email: "elena@example.com",
          location: "Bengaluru, IN",
          headline: "Backend Systems Engineer",
          summary: "Designed fault-tolerant Go services.",
          githubUrl: "https://github.com/elenavance",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );

      const exp = createExperience(
        {
          employer: "ScaleMesh",
          title: "Senior Software Engineer",
          startDate: "2022-01",
          isCurrent: true,
          description:
            "Built distributed Go payment pipelines processing 40k RPS with PostgreSQL.\nOperated Kubernetes clusters and Kafka event streams across 3 regions.",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );

      const proj = createProject(
        {
          name: "StreamGuard",
          description: "Open-source Kafka & Kubernetes telemetry collector in Go.",
          architecture: "Lock-free ring buffer with gRPC streaming.",
          outcomes: "Reduced p99 tail latency by 38% across 1200 nodes.",
          url: "https://github.com/elenavance/streamguard",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );

      const goSkill = createSkill(
        { canonicalName: "Go", verificationStatus: "verified", origin: "manual" },
        db
      );
      const pgSkill = createSkill(
        {
          canonicalName: "PostgreSQL",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );
      const k8sSkill = createSkill(
        {
          canonicalName: "Kubernetes",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );
      const kafkaSkill = createSkill(
        {
          canonicalName: "Kafka",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );

      createEducation(
        {
          institution: "IIT Madras",
          qualification: "B.Tech",
          fieldOfStudy: "Computer Science",
          startDate: "2016",
          endDate: "2020",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );

      const nowIso = new Date().toISOString();
      const variantId = "var-k8s-kafka";
      db.insert(bulletVariants)
        .values({
          id: variantId,
          parentType: "experience",
          parentId: exp.id,
          variantLabel: "Kubernetes & Kafka Focus",
          text: "Operated Kubernetes workloads and Kafka event pipelines in Go at 40k RPS with PostgreSQL.",
          focusTagsJson: JSON.stringify(["Kubernetes", "Kafka", "Go", "PostgreSQL"]),
          verificationStatus: "verified",
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();

      // Persona includes k8sSkill, kafkaSkill, and proj so refinement can surface them.
      const personaId = "persona-minimal";
      db.insert(careerPersonas)
        .values({
          id: personaId,
          slug: "minimal-go",
          name: "Minimal Go",
          isDefault: false,
          customHeadline: "Backend Engineer",
          customSummary: "Built Go services.",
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
            id: "pi-1",
            personaId,
            itemType: "skill",
            itemId: k8sSkill.id,
            included: true,
            sortOrder: 0,
            priorityBoost: 0,
          },
          {
            id: "pi-2",
            personaId,
            itemType: "skill",
            itemId: kafkaSkill.id,
            included: true,
            sortOrder: 1,
            priorityBoost: 0,
          },
          {
            id: "pi-3",
            personaId,
            itemType: "project",
            itemId: proj.id,
            included: true,
            sortOrder: 2,
            priorityBoost: 0,
          },
          {
            id: "pi-4",
            personaId,
            itemType: "skill",
            itemId: goSkill.id,
            included: true,
            sortOrder: 3,
            priorityBoost: 0,
          },
          {
            id: "pi-5",
            personaId,
            itemType: "skill",
            itemId: pgSkill.id,
            included: true,
            sortOrder: 4,
            priorityBoost: 0,
          },
        ])
        .run();

      const sp = createSearchProfile(
        {
          name: "Senior Backend",
          targetTitles: ["Senior Software Engineer"],
        },
        db
      );

      const ingested = await ingestManualJob(
        {
          title: "Senior Backend Engineer",
          companyName: "CloudScale",
          descriptionText: [
            "Required Skills:",
            "- Go",
            "- PostgreSQL",
            "- Kubernetes",
            "- Kafka",
            "Preferred:",
            "- gRPC",
          ].join("\n"),
        },
        db
      );

      const draft = await createOrTailorResumeDraft({
        jobId: ingested.job!.id,
        searchProfileId: sp.id,
        personaId,
        mode: "deterministic",
        db,
      });

      expect(draft.personaId).toBe(personaId);
      expect(draft.structuredContent.header.headline).toBe("Backend Engineer");

      const pass0 = await evaluateDraftAts(draft.id, { db });
      const initialScore = pass0.evaluation.overallScore;
      // The deterministic tailor must cover every required skill in the job
      // description before refinement has anything to improve.
      expect(pass0.evaluation.stage2LexicalBm25.missingRequired).toEqual([]);
      expect(
        pass0.evaluation.stage2LexicalBm25.matchedRequirementIds.length
      ).toBeGreaterThan(0);

      // Run bounded refinement: retrieves excluded Master facts + verified bullet_variant
      const refined = await refineDraftById({
        resumeDraftId: draft.id,
        targetThreshold: 85,
        maxPasses: 3,
        mode: "deterministic",
        db,
      });

      expect(refined.improved).toBe(true);
      expect(refined.passesRun).toBeGreaterThanOrEqual(1);
      expect(refined.latestEvaluation.overallScore).toBeGreaterThan(initialScore);
      expect(refined.draft.latestAtsScore).toBe(refined.latestEvaluation.overallScore);
      expect(
        refined.evaluations.some(
          (evaluation) =>
            Object.keys(evaluation.resolvedKeywordsByFact ?? {}).length > 0
        )
      ).toBe(true);

      const history = getResumeAtsHistory(draft.id, db);
      expect(history.length).toBeGreaterThanOrEqual(2);

      // Simulate AI hallucination during refinement: must reject and roll back cleanly
      const preHallucinationDraft = getResumeDraftDetail(draft.id, db)!;
      const hallucinationResult = await refineResumeToAtsThreshold({
        resumeDraftId: draft.id,
        targetThreshold: 95,
        maxPasses: 1,
        instruction: "Make it stronger",
        mode: "ai_required",
        db,
        generateStructured: (async () => ({
          provider: "claude",
          model: "mock-hallucinator",
          latencyMs: 5,
          data: {
            summary: null,
            entries: [
              {
                entryId: `entry-exp-${exp.id}`,
                bullets: [
                  {
                    text: "Achieved 99.999% uptime across 50000 clusters saving $9M annually.",
                    evidenceRefs: [{ factType: "experience", factId: exp.id }],
                  },
                ],
              },
            ],
            addedSkills: [],
          },
        })) as never,
      });

      expect(hallucinationResult.rejectedPasses.length).toBeGreaterThanOrEqual(1);
      expect(hallucinationResult.rejectedPasses[0].reason).toContain("unverified numeric figure");

      const afterHallucinationDraft = getResumeDraftDetail(draft.id, db)!;
      expect(JSON.stringify(afterHallucinationDraft.structuredContent)).not.toContain("50000 clusters");
      expect(afterHallucinationDraft.latestAtsScore).toBe(
        preHallucinationDraft.latestAtsScore
      );

      const catalog = buildVerifiedFactCatalog(getFullCareerProfile(db));
      expect(
        validateStructuredResumeFactuality(
          afterHallucinationDraft.structuredContent,
          catalog
        ).valid
      ).toBe(true);
    } finally {
      sqlite.close();
    }
  });

  it("outputs honest mismatch diagnosis when Master Profile lacks JD requirements and previews AI diff without mutating when apply is false", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      updateSettings({ ats: { autoRefineOnTailor: false, threshold: 80 } }, db);

      upsertProfile(
        {
          fullName: "Samira Rao",
          email: "samira@example.com",
          headline: "Frontend Engineer",
          summary: "Built accessible React web apps.",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );

      createExperience(
        {
          employer: "PixelCraft",
          title: "Frontend Engineer",
          startDate: "2023-01",
          isCurrent: true,
          description: "Developed React and TypeScript design systems.",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );

      createSkill(
        { canonicalName: "React", verificationStatus: "verified", origin: "manual" },
        db
      );
      createSkill(
        { canonicalName: "TypeScript", verificationStatus: "verified", origin: "manual" },
        db
      );
      // Unverified needs_review skill matching JD requirement
      createSkill(
        { canonicalName: "Rust", verificationStatus: "needs_review", origin: "resume_import" },
        db
      );

      const sp = createSearchProfile({ name: "Frontend" }, db);
      const ingested = await ingestManualJob(
        {
          title: "Principal Embedded Systems Engineer",
          companyName: "SiliconCore",
          descriptionText: [
            "Must have:",
            "- Rust",
            "- CUDA",
            "- FPGA",
            "- C++",
          ].join("\n"),
        },
        db
      );

      const draft = await createOrTailorResumeDraft({
        jobId: ingested.job!.id,
        searchProfileId: sp.id,
        mode: "deterministic",
        db,
      });

      const evalRes = await evaluateDraftAts(draft.id, { db });
      expect(evalRes.evaluation.status).toBe("mismatch");
      expect(evalRes.evaluation.passedGate).toBe(false);
      expect(evalRes.evaluation.diagnosis.unmatchedRequiredKeywords.length).toBeGreaterThanOrEqual(2);
      expect(
        evalRes.evaluation.diagnosis.unverifiedMasterHints.some((h) =>
          h.toLowerCase().includes("rust")
        )
      ).toBe(true);

      // Add a new verified skill after tailoring, then preview AI diff with apply: false
      const graphqlSkill = createSkill(
        { canonicalName: "GraphQL", verificationStatus: "verified", origin: "manual" },
        db
      );

      const rawBefore = db
        .select()
        .from(resumeDrafts)
        .where(eq(resumeDrafts.id, draft.id))
        .get()!;

      const preview = await proposeAiResumeUpdate({
        resumeDraftId: draft.id,
        scope: "skills",
        instruction: "Add GraphQL to skills section",
        focusKeywords: ["GraphQL"],
        apply: false,
        db,
      });

      expect(preview.factualityPassed).toBe(true);
      expect(preview.applied).toBe(false);
      expect(preview.diffItems.some((d) => d.claimId === `skill-${graphqlSkill.id}`)).toBe(
        true
      );
      expect(
        StructuredResumeDocumentSchema.safeParse(preview.proposedContent).success
      ).toBe(true);

      // Verify DB was NOT mutated when apply === false
      const rawAfter = db
        .select()
        .from(resumeDrafts)
        .where(eq(resumeDrafts.id, draft.id))
        .get()!;
      expect(rawAfter.structuredContentJson).toBe(rawBefore.structuredContentJson);

      // Simulated hallucinated ai-update must fail factuality and refuse to apply
      const rejectedUpdate = await proposeAiResumeUpdate({
        resumeDraftId: draft.id,
        scope: "summary",
        instruction: "Claim 10x performance",
        apply: true,
        db,
        generateStructured: (async () => ({
          provider: "claude",
          model: "mock-hallucinator",
          latencyMs: 3,
          data: {
            summary: {
              text: "Built React apps delivering 95% faster load times across 40000 users.",
              evidenceRefs: [{ factType: "skill", factId: graphqlSkill.id }],
            },
            entries: [],
            addedSkills: [],
          },
        })) as never,
      });

      expect(rejectedUpdate.factualityPassed).toBe(false);
      expect(rejectedUpdate.applied).toBe(false);
      expect(rejectedUpdate.rejectionReason).toContain("unverified numeric figure");
    } finally {
      sqlite.close();
    }
  });

  it("generates Story Spotlight cover letter, bundles valid .zip packet excluding unfilled sensitive answers, and manages follow-ups", async () => {
    const appDataDir = makeTempDataDir();
    const { db, sqlite } = createTestDatabase();
    try {
      updateSettings({ ats: { autoRefineOnTailor: false } }, db);

      upsertProfile(
        {
          fullName: "Jordan Patel",
          email: "jordan@example.com",
          location: "Seattle, WA",
          headline: "Senior Platform Engineer",
          summary: "Built TypeScript and SQLite local-first tools.",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );

      const exp = createExperience(
        {
          employer: "Northwind Labs",
          title: "Senior Software Engineer",
          startDate: "2022-01",
          isCurrent: true,
          description: "Architected Next.js and SQLite sync engine serving 15k weekly users.",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );

      const spotlightProj = createProject(
        {
          name: "VaultSync",
          description: "Zero-knowledge encrypted document bundler.",
          outcomes: "Cut export bundle size by 45% using streaming compression.",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );

      const spotlightAch = createAchievement(
        {
          experienceId: exp.id,
          text: "Led SQLite WAL migration eliminating 100% of write-lock timeouts.",
          metricValue: 100,
          metricUnit: "%",
          metricContext: "write-lock timeout elimination",
          verificationStatus: "verified",
          origin: "manual",
        },
        db
      );

      createSkill(
        { canonicalName: "TypeScript", verificationStatus: "verified", origin: "manual" },
        db
      );

      const sp = createSearchProfile({ name: "Platform" }, db);
      const ingested = await ingestManualJob(
        {
          title: "Staff Platform Engineer",
          companyName: "Cascade Tools",
          applyUrl: "https://example.com/jobs/cascade-staff",
          descriptionText: "Requirements:\n- TypeScript\n- SQLite\n- Document export pipelines",
        },
        db
      );
      const job = ingested.job!;

      const draft = await createOrTailorResumeDraft({
        jobId: job.id,
        searchProfileId: sp.id,
        mode: "deterministic",
        db,
      });
      const version = createImmutableResumeVersion(draft.id, db).version;

      const app = createOrPrepareApplication(
        {
          jobId: job.id,
          searchProfileId: sp.id,
          resumeVersionId: version.id,
        },
        db
      );

      // Story Spotlight Cover Letter prioritizing spotlightProj + spotlightAch
      const coverLetter = await generateAndSaveCoverLetter({
        jobId: job.id,
        searchProfileId: sp.id,
        applicationId: app.id,
        mode: "deterministic",
        storyFactIds: [spotlightProj.id, spotlightAch.id],
        regenerate: true,
        db,
      });

      expect(coverLetter.text).toContain("VaultSync");
      expect(coverLetter.text).toContain("write-lock timeouts");
      expect(coverLetter.evidenceRefs.some((r) => r.factId === spotlightProj.id)).toBe(
        true
      );
      expect(coverLetter.evidenceRefs.some((r) => r.factId === spotlightAch.id)).toBe(
        true
      );

      // Generate Application Answers with 1 normal + 1 unfilled sensitive prompt
      const answers = await generateAndSaveApplicationAnswers({
        jobId: job.id,
        searchProfileId: sp.id,
        applicationId: app.id,
        mode: "deterministic",
        prompts: [
          {
            promptKey: "why_this_role",
            promptText: "Why are you interested in this role?",
          },
          {
            promptKey: "work_auth",
            promptText:
              "Are you legally authorized to work in the United States and will you require visa sponsorship?",
          },
        ],
        db,
      });
      expect(answers.items.find((i) => i.promptKey === "work_auth")?.requiresHumanInput).toBe(
        true
      );

      // Use the managed Playwright Chromium (or an explicit override) without
      // leaking PLAYWRIGHT_BROWSERS_PATH into later tests.
      const packet = await (async () => {
        const previousBrowsersPath = process.env.PLAYWRIGHT_BROWSERS_PATH;
        const browsersPath =
          previousBrowsersPath?.trim() ||
          path.join(resolveAppDataDir(), "runtime", "playwright-browsers");
        try {
          if (fs.existsSync(browsersPath)) {
            process.env.PLAYWRIGHT_BROWSERS_PATH = browsersPath;
          }
          return await bundleApplicationPacketZip(app.id, {
            db,
            appDataDir,
          });
        } finally {
          if (previousBrowsersPath === undefined) {
            delete process.env.PLAYWRIGHT_BROWSERS_PATH;
          } else {
            process.env.PLAYWRIGHT_BROWSERS_PATH = previousBrowsersPath;
          }
        }
      })();

      const packetBaseName =
        "Jordan_Patel_Cascade_Tools_Staff_Platform_Engineer";
      expect(packet.mimeType).toBe("application/zip");
      expect(packet.filename).toBe(`${packetBaseName}_Packet.zip`);
      expect(packet.includedFiles).toEqual(
        expect.arrayContaining([
          `${packetBaseName}_Resume.pdf`,
          `${packetBaseName}_Resume.docx`,
          `${packetBaseName}_Cover_Letter.pdf`,
          `${packetBaseName}_Cover_Letter.docx`,
          `${packetBaseName}_Application_Answers.md`,
        ])
      );

      const zip = await JSZip.loadAsync(packet.buffer);
      const resumePdfBuf = await zip
        .file(`${packetBaseName}_Resume.pdf`)!
        .async("nodebuffer");
      expect(resumePdfBuf.subarray(0, 5).toString("ascii")).toBe("%PDF-");

      const resumeDocxBuf = await zip
        .file(`${packetBaseName}_Resume.docx`)!
        .async("nodebuffer");
      const docxText = await mammoth.extractRawText({ buffer: resumeDocxBuf });
      expect(docxText.value).toContain("Jordan Patel");

      const answersMd = await zip
        .file(`${packetBaseName}_Application_Answers.md`)!
        .async("string");
      expect(answersMd).toContain("Why are you interested in this role?");
      expect(answersMd).not.toContain("visa sponsorship");

      // Application Follow-ups CRUD
      const createdFollowup = createApplicationFollowup(
        app.id,
        {
          dueAt: "2026-12-05T10:00:00.000Z",
          reminderType: "recruiter_ping",
          note: "Follow up on Staff Platform application.",
        },
        db
      );
      expect(createdFollowup.completedAt).toBeNull();

      const listed = listApplicationFollowups(app.id, db);
      expect(listed).toHaveLength(1);
      expect(listed[0].id).toBe(createdFollowup.id);

      const updatedFollowup = updateApplicationFollowup(
        app.id,
        {
          followupId: createdFollowup.id,
          completed: true,
          note: "Sent follow-up email.",
        },
        db
      );
      expect(updatedFollowup.completedAt).not.toBeNull();
      expect(updatedFollowup.note).toBe("Sent follow-up email.");
    } finally {
      sqlite.close();
    }
  }, 20_000);
});
