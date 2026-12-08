import crypto from "node:crypto";
import { asc, desc, eq } from "drizzle-orm";
import {
  ResumeTemplateSettingsSchema,
  type PaperSize,
  type ResumeTemplateSettings,
  type StructuredResumeDocument,
} from "../../ai/schemas/resume-generation";
import {
  expandSkillAliases,
  normalizeSkillTerm,
  runDeterministicJobAnalysis,
  textContainsSkillAlias,
} from "../../ai/workflows/analyze-job";
import { getDb, type AppDatabase } from "../../db/client";
import {
  atsEvaluations,
  resumeDrafts,
  type AtsEvaluationStatus,
  type ResumeAtsStatus,
} from "../../db/schema/applications";
import { jobRequirements, jobs, searchProfiles } from "../../db/schema/jobs";
import {
  exportHtmlToPdfBuffer,
  PdfBrowserMissingError,
  renderResumeHtml,
} from "../../documents/resume-renderer";
import { ensureAppDirectories } from "../../files/paths";
import { getFullCareerProfile, type FullCareerProfile } from "../profile";
import {
  CanonicalSenioritySchema,
  DEFAULT_ALLOWED_SENIORITIES,
  mapTreatUnspecifiedSeniorityPolicy,
  type CanonicalSeniority,
  type SeniorityEvaluationConfig,
} from "../seniority";
import { getSettings } from "../settings";
import { evaluateEngineeringRubric } from "./engineering-rubric";
import { extractVerifiedResumeText, scoreLexicalBm25 } from "./lexical-bm25";
import { auditPdfParseIntegrity } from "./parse-integrity";
import { scoreSemanticAndSeniority } from "./semantic-seniority";
import type {
  AtsEvaluationBreakdown,
  AtsMismatchDiagnosis,
  AtsRecommendationAction,
  AtsRequirementInput,
  AtsStage1ParseIntegrityResult,
  AtsStage2LexicalBm25Result,
  AtsStage3SemanticSeniorityResult,
} from "./types";

export class AtsEvaluationError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = "AtsEvaluationError";
    this.code = code;
    this.status = status;
  }
}

export interface EvaluateResumeDraftAtsInput {
  draftId?: string;
  resumeVersionId?: string | null;
  doc: StructuredResumeDocument;
  templateSettings?: Partial<ResumeTemplateSettings>;
  jobId: string;
  searchProfileId?: string | null;
  passNumber?: number;
  includePdfCheck?: boolean;
  evidenceUsed?: string[];
  resolvedKeywordsByFact?: Record<string, string[]>;
  targetThresholdOverride?: number;
  db?: AppDatabase;
  now?: () => Date;
  renderPdfFn?: (html: string, paperSize: PaperSize) => Promise<Buffer>;
}

export interface AtsEvaluationRecord extends AtsEvaluationBreakdown {
  id: string | null;
  resumeDraftId: string | null;
  resumeVersionId: string | null;
  jobId: string;
  passNumber: number;
  compositeScore: number;
  thresholdTarget: number;
  status: AtsEvaluationStatus;
  parseIntegrityScore: number;
  lexicalBm25Score: number;
  semanticSeniorityScore: number;
  preferredSkillsScore: number;
  engineeringQualityScore: number;
  hiringAgentScore120: number | null;
  matchedKeywords: string[];
  missingRequired: string[];
  missingPreferred: string[];
  parseWarnings: string[];
  evidenceUsed: string[];
  resolvedKeywordsByFact: Record<string, string[]>;
  mismatchDiagnosis: AtsMismatchDiagnosis;
  createdAt: string;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function resolveCanonicalJob(
  db: AppDatabase,
  jobId: string
): typeof jobs.$inferSelect {
  let current = db.select().from(jobs).where(eq(jobs.id, jobId)).get();
  if (!current) {
    throw new AtsEvaluationError("JOB_NOT_FOUND", 404, `Job not found: ${jobId}`);
  }

  const visited = new Set<string>([current.id]);
  let hops = 0;
  while (current.mergedIntoJobId && hops < 10) {
    if (visited.has(current.mergedIntoJobId)) break;
    visited.add(current.mergedIntoJobId);
    const nextJob = db
      .select()
      .from(jobs)
      .where(eq(jobs.id, current.mergedIntoJobId))
      .get();
    if (!nextJob) break;
    current = nextJob;
    hops += 1;
  }
  return current;
}

function buildSeniorityConfig(
  db: AppDatabase,
  searchProfileId?: string | null
): SeniorityEvaluationConfig {
  const sp = searchProfileId
    ? db
        .select()
        .from(searchProfiles)
        .where(eq(searchProfiles.id, searchProfileId))
        .get() ?? null
    : null;

  if (!sp) {
    return {
      allowedSeniorities: [...DEFAULT_ALLOWED_SENIORITIES],
      seniorityHardFilter: false,
      treatUnspecifiedAs: "pass",
    };
  }

  const rawAllowed = safeJsonParse<unknown[]>(sp.allowedSenioritiesJson, []);
  const rawFallback = safeJsonParse<unknown[]>(sp.targetSeniorityJson, []);
  const parsedAllowed = [...rawAllowed, ...rawFallback]
    .map((val) => CanonicalSenioritySchema.safeParse(val))
    .filter((res): res is { success: true; data: CanonicalSeniority } => res.success)
    .map((res) => res.data);

  const treatUnspecifiedAs = mapTreatUnspecifiedSeniorityPolicy(
    sp.treatUnspecifiedSeniorityAs
  );

  return {
    allowedSeniorities:
      parsedAllowed.length > 0
        ? Array.from(new Set(parsedAllowed))
        : [...DEFAULT_ALLOWED_SENIORITIES],
    seniorityHardFilter: sp.seniorityHardFilter,
    treatUnspecifiedAs,
    minYearsExp: sp.experienceMinYears ?? sp.minYearsExperience,
    maxYearsExp: sp.experienceMaxYears ?? sp.maxYearsExperience,
    experienceHardFilter: sp.experienceHardFilter,
  };
}

function loadRequirementsForEvaluation(
  db: AppDatabase,
  jobId: string
): AtsRequirementInput[] {
  let rows = db
    .select()
    .from(jobRequirements)
    .where(eq(jobRequirements.jobId, jobId))
    .orderBy(asc(jobRequirements.sortOrder), asc(jobRequirements.createdAt))
    .all();

  if (rows.length === 0) {
    runDeterministicJobAnalysis(jobId, db);
    rows = db
      .select()
      .from(jobRequirements)
      .where(eq(jobRequirements.jobId, jobId))
      .orderBy(asc(jobRequirements.sortOrder), asc(jobRequirements.createdAt))
      .all();
  }

  return rows
    .filter(
      (r) =>
        r.overrideState !== "orphaned" &&
        r.candidateResponse !== "candidate_confirms_does_not_have"
    )
    .map((r) => {
      const declaredPriority = r.userPriorityOverride ?? r.priority;
      // Soft/behavioral "requirements" such as "Excellent communication
      // skills" must not be treated as hard technical qualifications.
      const effectivePriority =
        declaredPriority === "must_have" &&
        r.category === "other" &&
        !r.normalizedSkill
          ? "preferred"
          : declaredPriority;
      return {
        id: r.id,
        text: r.requirementText,
        requirementKey: r.requirementKey,
        normalizedSkill: r.normalizedSkill,
        priority: effectivePriority,
        category: r.category,
      };
    });
}

function buildMasterCorpusText(
  careerProfile: FullCareerProfile,
  statusFilter: "verified" | "needs_review"
): { combinedText: string; labeledSnippets: Array<{ label: string; text: string }> } {
  const labeledSnippets: Array<{ label: string; text: string }> = [];

  for (const sk of careerProfile.skills) {
    if (sk.verificationStatus !== statusFilter) continue;
    const text = [sk.canonicalName, sk.normalizedKey, ...sk.aliases, sk.category]
      .filter(Boolean)
      .join(" ");
    labeledSnippets.push({ label: `Skill: ${sk.canonicalName}`, text });
  }

  for (const exp of careerProfile.experiences) {
    if (exp.verificationStatus !== statusFilter) continue;
    const text = [
      exp.title,
      exp.employer,
      exp.description,
      ...exp.skills
        .filter((s) => s.verificationStatus === statusFilter)
        .map((s) => s.canonicalName),
    ]
      .filter(Boolean)
      .join(" ");
    labeledSnippets.push({
      label: `Experience: ${exp.title} at ${exp.employer}`,
      text,
    });
  }

  for (const proj of careerProfile.projects) {
    if (proj.verificationStatus !== statusFilter) continue;
    const text = [
      proj.name,
      proj.description,
      proj.roleContribution,
      proj.architecture,
      proj.challengesSolved,
      proj.outcomes,
      ...proj.skills
        .filter((s) => s.verificationStatus === statusFilter)
        .map((s) => s.canonicalName),
    ]
      .filter(Boolean)
      .join(" ");
    labeledSnippets.push({ label: `Project: ${proj.name}`, text });
  }

  for (const ach of careerProfile.achievements) {
    if (ach.verificationStatus !== statusFilter) continue;
    labeledSnippets.push({
      label: `Achievement: ${ach.text.slice(0, 72)}`,
      text: [ach.text, ach.metricContext].filter(Boolean).join(" "),
    });
  }

  for (const cert of careerProfile.certifications) {
    if (cert.verificationStatus !== statusFilter) continue;
    labeledSnippets.push({
      label: `Certification: ${cert.name}`,
      text: [cert.name, cert.issuer].filter(Boolean).join(" "),
    });
  }

  for (const ed of careerProfile.education) {
    if (ed.verificationStatus !== statusFilter) continue;
    labeledSnippets.push({
      label: `Education: ${ed.qualification} (${ed.institution})`,
      text: [ed.qualification, ed.fieldOfStudy, ed.institution, ed.details]
        .filter(Boolean)
        .join(" "),
    });
  }

  return {
    combinedText: labeledSnippets.map((s) => s.text).join("\n"),
    labeledSnippets,
  };
}

function requirementMatchesText(req: AtsRequirementInput, corpus: string): boolean {
  if (!corpus.trim()) return false;
  const rawSkill = req.normalizedSkill?.trim() || "";
  const canonicalSkill = rawSkill
    ? normalizeSkillTerm(rawSkill)
    : req.category === "skill"
      ? normalizeSkillTerm(req.requirementKey.replace(/^skill:/, ""))
      : "";

  if (canonicalSkill) {
    const aliases = expandSkillAliases(canonicalSkill, rawSkill ? [rawSkill] : []);
    if (textContainsSkillAlias(corpus, aliases)) {
      return true;
    }
  }

  const tokens = req.text
    .toLowerCase()
    .match(/[a-z0-9]+(?:[+#./_-][a-z0-9]+)*[+#]*/g);
  if (!tokens || tokens.length === 0) return false;
  const meaningful = tokens.filter((t) => t.length >= 3);
  if (meaningful.length === 0) return false;
  const corpusLower = corpus.toLowerCase();
  const hitCount = meaningful.filter((tok) => {
    const aliases = expandSkillAliases(tok);
    return (
      corpusLower.includes(tok) ||
      (aliases.length > 1 && textContainsSkillAlias(corpus, aliases))
    );
  }).length;
  return meaningful.length <= 2
    ? hitCount >= 1
    : hitCount / meaningful.length >= 0.45;
}

export function buildMismatchDiagnosis(params: {
  overallScore: number;
  thresholdTarget: number;
  passedGate: boolean;
  parseGatePassed: boolean;
  stage1: AtsStage1ParseIntegrityResult;
  stage2: AtsStage2LexicalBm25Result;
  stage3: AtsStage3SemanticSeniorityResult;
  requirements: readonly AtsRequirementInput[];
  careerProfile: FullCareerProfile;
}): { diagnosis: AtsMismatchDiagnosis; status: AtsEvaluationStatus } {
  const {
    overallScore,
    thresholdTarget,
    passedGate,
    parseGatePassed,
    stage1,
    stage2,
    stage3,
    requirements,
    careerProfile,
  } = params;

  const missingRequiredIdSet = new Set(stage2.missingRequiredIds);
  const missingRequiredReqs = requirements.filter((r) =>
    missingRequiredIdSet.has(r.id)
  );
  const labelForRequirement = (req: AtsRequirementInput): string =>
    req.normalizedSkill?.trim() || req.text.trim().slice(0, 80);
  const reqByLabel = new Map(
    requirements.map((r) => [labelForRequirement(r).toLowerCase(), r])
  );
  const missingPreferredReqs = stage2.missingPreferred
    .map((label) => reqByLabel.get(label.toLowerCase()))
    .filter((r): r is AtsRequirementInput => Boolean(r));

  const verifiedCorpus = buildMasterCorpusText(careerProfile, "verified");
  const unverifiedCorpus = buildMasterCorpusText(careerProfile, "needs_review");

  const diagnoseGapSet = (
    reqs: readonly AtsRequirementInput[],
    prefix: string
  ): {
    hints: string[];
    recoverable: string[];
    absent: string[];
  } => {
    const hints: string[] = [];
    const recoverable: string[] = [];
    const absent: string[] = [];
    for (const req of reqs) {
      const label = labelForRequirement(req);
      const inVerified = requirementMatchesText(req, verifiedCorpus.combinedText);
      if (inVerified) {
        recoverable.push(label);
        continue;
      }

      const matchingUnverified = unverifiedCorpus.labeledSnippets.filter(
        (snippet) => requirementMatchesText(req, snippet.text)
      );
      if (matchingUnverified.length > 0) {
        for (const hit of matchingUnverified) {
          hints.push(
            `${prefix}"${label}" matches unverified item (${hit.label}) marked needs_review`
          );
        }
      } else {
        absent.push(label);
      }
    }
    return { hints, recoverable, absent };
  };

  const requiredGaps = diagnoseGapSet(missingRequiredReqs, "");
  const preferredGaps = diagnoseGapSet(missingPreferredReqs, "Optional: ");

  const dedupedHints = Array.from(
    new Set([...requiredGaps.hints, ...preferredGaps.hints])
  );
  const dedupedRecoverable = Array.from(
    new Set([...requiredGaps.recoverable, ...preferredGaps.recoverable])
  );
  const dedupedAbsent = Array.from(
    new Set([...requiredGaps.absent, ...preferredGaps.absent])
  );
  const dedupedRequiredAbsent = Array.from(new Set(requiredGaps.absent));
  const dedupedPreferredAbsent = Array.from(new Set(preferredGaps.absent));

  if (passedGate) {
    return {
      status: "threshold_met",
      diagnosis: {
        primaryReason: "threshold_met",
        plainLanguageSummary: `Composite ATS score ${overallScore}/100 meets the ${thresholdTarget} threshold with clean parse integrity.`,
        unmatchedRequiredKeywords: stage2.missingRequired,
        unmatchedPreferredKeywords: stage2.missingPreferred,
        unverifiedMasterHints: dedupedHints,
        recommendation:
          stage2.missingPreferred.length > 0
            ? `Strong verified match. Optional preferred gaps (${stage2.missingPreferred.slice(0, 3).join(", ")}) were not fabricated.`
            : "Resume is ready to version and export.",
      },
    };
  }

  const hasHardSeniorityMismatch = !stage3.seniorityPassed;
  const hasRequiredGap = dedupedRequiredAbsent.length > 0;
  const hasUnverifiedOnly =
    dedupedHints.length > 0 && dedupedAbsent.length === 0;
  const isMismatch =
    !parseGatePassed ||
    hasHardSeniorityMismatch ||
    hasRequiredGap ||
    (hasUnverifiedOnly && dedupedRecoverable.length === 0);
  const status: AtsEvaluationStatus = isMismatch ? "mismatch" : "below_threshold";

  let primaryReason = "insufficient_master_evidence";
  let recommendationAction: AtsRecommendationAction = "run_refinement";
  const summaryParts: string[] = [];
  let recommendation = "";

  if (!parseGatePassed) {
    primaryReason = "structural_constraint";
    summaryParts.push(
      `PDF/AST parse integrity checks failed (score ${stage1.score}/100${stage1.columnBleedDetected ? ", column bleed detected" : ""}${!stage1.contactParsedOk ? ", contact info incomplete" : ""}).`
    );
    recommendationAction = "mismatch_skip";
  }

  if (parseGatePassed && hasHardSeniorityMismatch) {
    primaryReason = "seniority_mismatch";
    summaryParts.push(stage3.seniorityReason);
    recommendationAction = "mismatch_skip";
  }

  if (parseGatePassed && !hasHardSeniorityMismatch) {
    if (hasRequiredGap) {
      const domainGap = missingRequiredReqs.some(
        (r) =>
          dedupedRequiredAbsent.includes(labelForRequirement(r)) &&
          (r.category === "domain" || r.category === "experience")
      );
      primaryReason = domainGap ? "domain_experience_gap" : "hard_skill_gap";
      summaryParts.push(
        `Missing required JD qualifications absent from your verified Career Profile: ${dedupedRequiredAbsent.join(", ")}.`
      );
      recommendationAction = "add_real_project_to_master";
    } else if (hasUnverifiedOnly) {
      primaryReason = "insufficient_master_evidence";
      recommendationAction = "verify_existing_facts";
    } else if (dedupedRecoverable.length > 0) {
      primaryReason = "insufficient_master_evidence";
      recommendationAction = "run_refinement";
    } else if (dedupedPreferredAbsent.length > 0) {
      const technicalPreferredGap = missingPreferredReqs.some(
        (r) =>
          dedupedPreferredAbsent.includes(labelForRequirement(r)) &&
          (Boolean(r.normalizedSkill) ||
            r.category === "skill" ||
            r.category === "domain")
      );
      primaryReason = technicalPreferredGap
        ? "hard_skill_gap"
        : "insufficient_master_evidence";
      recommendationAction = "add_real_project_to_master";
    }
  }

  if (dedupedPreferredAbsent.length > 0) {
    summaryParts.push(
      `Missing preferred JD qualifications (not fabricated): ${dedupedPreferredAbsent.join(", ")}.`
    );
  }
  if (dedupedHints.length > 0) {
    summaryParts.push(
      `Some JD requirements match unverified (needs_review) Career Profile items that are strictly excluded until verified.`
    );
  }
  if (dedupedRecoverable.length > 0) {
    summaryParts.push(
      `Verified Master Profile facts cover ${dedupedRecoverable.join(", ")} and can be surfaced via bounded refinement.`
    );
  }
  if (summaryParts.length === 0) {
    summaryParts.push(
      `Composite ATS score ${overallScore}/100 is below the ${thresholdTarget} target threshold.`
    );
  }

  if (!parseGatePassed) {
    recommendation =
      "Fix contact header visibility, missing standard sections, or multi-column layout warnings before exporting.";
  } else if (hasHardSeniorityMismatch) {
    recommendation =
      "Role seniority falls outside your Search Profile bounds; consider skipping unless intentionally targeting this level.";
  } else if (hasRequiredGap) {
    recommendation =
      "Your verified Career Profile lacks these required skills/qualifications. Only add them to Master Profile if you genuinely hold that experience; otherwise treat this role as a mismatch.";
  } else if (hasUnverifiedOnly) {
    recommendation =
      "Review and verify matching 'needs_review' items in Career Profile if accurate, then re-run ATS evaluation.";
  } else if (dedupedRecoverable.length > 0) {
    recommendation =
      "Run bounded ATS refinement to surface matching verified Master Profile facts and bullet variants.";
  } else {
    recommendation =
      "The verified Master Profile has no supporting facts for the remaining preferred gaps; do not fabricate them.";
  }

  return {
    status,
    diagnosis: {
      primaryReason,
      plainLanguageSummary: summaryParts.join(" "),
      unmatchedRequiredKeywords: stage2.missingRequired,
      unmatchedPreferredKeywords: stage2.missingPreferred,
      unverifiedMasterHints: dedupedHints,
      recommendation,
      recommendationAction,
    },
  };
}

/**
 * Runs the 4-stage ATS composite evaluator against a StructuredResumeDocument
 * and optional rendered PDF, persisting `ats_evaluations` and updating
 * `resume_drafts` when `draftId` is provided.
 */
export async function evaluateResumeDraftAts(
  input: EvaluateResumeDraftAtsInput
): Promise<AtsEvaluationRecord> {
  const db = input.db ?? getDb();
  const nowIso = (input.now ? input.now() : new Date()).toISOString();
  const settings = getSettings(db);
  const canonicalJob = resolveCanonicalJob(db, input.jobId);
  const templateSettings = ResumeTemplateSettingsSchema.parse(
    input.templateSettings ?? {}
  );
  const careerProfile = getFullCareerProfile(db);
  const requirements = loadRequirementsForEvaluation(db, canonicalJob.id);

  // Stage 1: Workday/Greenhouse PDF Parse Integrity Audit
  let pdfBuffer: Buffer | null = null;
  let pdfFallbackWarning: string | null = null;
  if (input.includePdfCheck) {
    const html = renderResumeHtml(input.doc, templateSettings, {
      title: `${input.doc.header.fullName} - ${canonicalJob.title}`,
    });
    try {
      pdfBuffer = input.renderPdfFn
        ? await input.renderPdfFn(html, templateSettings.paperSize)
        : await exportHtmlToPdfBuffer(html, templateSettings.paperSize);
    } catch (err) {
      if (err instanceof PdfBrowserMissingError) {
        pdfFallbackWarning =
          "PDF browser not installed; evaluated parse integrity using structural AST audit.";
      } else {
        throw err;
      }
    }
  }

  const stage1 = await auditPdfParseIntegrity(pdfBuffer, input.doc);
  if (pdfFallbackWarning) {
    stage1.warnings = Array.from(new Set([...stage1.warnings, pdfFallbackWarning]));
  }

  // Stage 2: Greenhouse-style Lexical BM25 + Skill Alias Scoring (verified text only)
  const verifiedResumeText = extractVerifiedResumeText(input.doc);
  const stage2 = scoreLexicalBm25(verifiedResumeText, requirements);

  // Stage 3: Workday Skills Cloud Semantic Similarity + Seniority Fit
  const seniorityConfig = buildSeniorityConfig(db, input.searchProfileId);
  const precomputedSeniority =
    canonicalJob.detectedSeniority &&
    CanonicalSenioritySchema.safeParse(canonicalJob.detectedSeniority).success
      ? {
          detectedSeniority: canonicalJob.detectedSeniority as CanonicalSeniority,
          minYears: canonicalJob.detectedMinYears,
          maxYears: canonicalJob.detectedMaxYears,
        }
      : undefined;

  const paths = ensureAppDirectories();
  const stage3 = await scoreSemanticAndSeniority({
    jdTitle: canonicalJob.title,
    jdText: canonicalJob.descriptionText,
    verifiedResumeText,
    seniorityConfig,
    precomputedSeniority,
    localOnnxOptions: {
      enableLocalEmbeddings: settings.ats.enableLocalEmbeddings,
      localEmbeddingModelDownloaded: settings.ats.localEmbeddingModelDownloaded,
      modelDir: paths.modelsRuntime,
    },
  });

  // Stage 4: HackerRank Hiring-Agent Engineering Rubric (0-120 -> 0-100)
  const stage4 = evaluateEngineeringRubric({
    careerProfile,
    doc: input.doc,
  });

  const w = settings.ats.weights;
  const effectiveRubricWeight = settings.ats.enableHiringAgentRubric
    ? w.engineeringQualityRubric
    : 0;
  const hasRequiredGroup =
    stage2.requiredCount === undefined ? true : stage2.requiredCount > 0;
  const hasPreferredGroup =
    stage2.preferredCount === undefined ? true : stage2.preferredCount > 0;
  const requiredLexicalWeight = hasRequiredGroup
    ? w.requiredSkillsLexical
    : 0;
  const preferredSkillsWeight = hasPreferredGroup ? w.preferredSkills : 0;
  const totalWeight =
    requiredLexicalWeight +
    w.semanticAndSeniorityFit +
    preferredSkillsWeight +
    w.pdfParseIntegrity +
    effectiveRubricWeight;

  const overallScore =
    totalWeight > 0
      ? Math.max(
          0,
          Math.min(
            100,
            Math.round(
              (stage2.requiredScore * requiredLexicalWeight +
                stage3.score * w.semanticAndSeniorityFit +
                stage2.preferredScore * preferredSkillsWeight +
                stage1.score * w.pdfParseIntegrity +
                stage4.engineeringQualityScore * effectiveRubricWeight) /
                totalWeight
            )
          )
        )
      : 0;

  const thresholdTarget =
    input.targetThresholdOverride ?? settings.ats.threshold;
  const parseGatePassed =
    !stage1.columnBleedDetected &&
    stage1.contactParsedOk &&
    stage1.score >= 50;
  const passedGate = parseGatePassed && overallScore >= thresholdTarget;

  const { diagnosis, status } = buildMismatchDiagnosis({
    overallScore,
    thresholdTarget,
    passedGate,
    parseGatePassed,
    stage1,
    stage2,
    stage3,
    requirements,
    careerProfile,
  });

  const passNumber = input.passNumber ?? 1;
  const evidenceUsed = Array.from(new Set(input.evidenceUsed ?? []));
  const resolvedKeywordsByFact = input.resolvedKeywordsByFact ?? {};
  let persistedId: string | null = null;

  if (input.draftId) {
    const evalId = crypto.randomUUID();
    persistedId = evalId;
    db.transaction(
      (tx) => {
        tx.insert(atsEvaluations)
          .values({
            id: evalId,
            resumeDraftId: input.draftId!,
            resumeVersionId: input.resumeVersionId ?? null,
            jobId: canonicalJob.id,
            passNumber,
            compositeScore: overallScore,
            thresholdTarget,
            status,
            parseIntegrityScore: stage1.score,
            lexicalBm25Score: stage2.score,
            semanticSeniorityScore: stage3.score,
            preferredSkillsScore: stage2.preferredScore,
            engineeringQualityScore: stage4.engineeringQualityScore,
            hiringAgentScore120: stage4.hiringAgentScore120,
            matchedKeywordsJson: JSON.stringify(stage2.matchedKeywords),
            missingRequiredJson: JSON.stringify(stage2.missingRequired),
            missingPreferredJson: JSON.stringify(stage2.missingPreferred),
            parseWarningsJson: JSON.stringify(stage1.warnings),
            mismatchDiagnosisJson: JSON.stringify(diagnosis),
            evidenceUsedJson: JSON.stringify(evidenceUsed),
            resolvedKeywordsJson: JSON.stringify(resolvedKeywordsByFact),
            createdAt: nowIso,
          })
          .run();

        tx.update(resumeDrafts)
          .set({
            latestAtsScore: overallScore,
            atsStatus: status as ResumeAtsStatus,
            atsEvaluationId: evalId,
            updatedAt: nowIso,
          })
          .where(eq(resumeDrafts.id, input.draftId!))
          .run();
      },
      { behavior: "immediate" }
    );
  }

  return {
    id: persistedId,
    resumeDraftId: input.draftId ?? null,
    resumeVersionId: input.resumeVersionId ?? null,
    jobId: canonicalJob.id,
    passNumber,
    overallScore,
    compositeScore: overallScore,
    thresholdTarget,
    passedGate,
    status,
    parseIntegrityScore: stage1.score,
    lexicalBm25Score: stage2.score,
    semanticSeniorityScore: stage3.score,
    preferredSkillsScore: stage2.preferredScore,
    engineeringQualityScore: stage4.engineeringQualityScore,
    hiringAgentScore120: stage4.hiringAgentScore120,
    matchedKeywords: stage2.matchedKeywords,
    missingRequired: stage2.missingRequired,
    missingPreferred: stage2.missingPreferred,
    parseWarnings: stage1.warnings,
    evidenceUsed,
    resolvedKeywordsByFact,
    stage1ParseIntegrity: stage1,
    stage2LexicalBm25: stage2,
    stage3SemanticSeniority: stage3,
    stage4EngineeringRubric: stage4,
    diagnosis,
    mismatchDiagnosis: diagnosis,
    evaluatedAt: nowIso,
    createdAt: nowIso,
  };
}

export interface PersistedAtsEvaluationSummary {
  id: string;
  resumeDraftId: string;
  resumeVersionId: string | null;
  jobId: string;
  passNumber: number;
  compositeScore: number;
  thresholdTarget: number;
  status: AtsEvaluationStatus;
  parseIntegrityScore: number;
  lexicalBm25Score: number;
  semanticSeniorityScore: number;
  preferredSkillsScore: number;
  engineeringQualityScore: number;
  hiringAgentScore120: number | null;
  matchedKeywords: string[];
  missingRequired: string[];
  missingPreferred: string[];
  parseWarnings: string[];
  diagnosis: AtsMismatchDiagnosis | null;
  evidenceUsed: string[];
  resolvedKeywordsByFact: Record<string, string[]>;
  createdAt: string;
}

export function listAtsEvaluationsForDraft(
  resumeDraftId: string,
  db: AppDatabase = getDb()
): PersistedAtsEvaluationSummary[] {
  const rows = db
    .select()
    .from(atsEvaluations)
    .where(eq(atsEvaluations.resumeDraftId, resumeDraftId))
    .orderBy(asc(atsEvaluations.passNumber), asc(atsEvaluations.createdAt))
    .all();

  return rows.map((row) => ({
    id: row.id,
    resumeDraftId: row.resumeDraftId,
    resumeVersionId: row.resumeVersionId,
    jobId: row.jobId,
    passNumber: row.passNumber,
    compositeScore: row.compositeScore,
    thresholdTarget: row.thresholdTarget,
    status: row.status,
    parseIntegrityScore: row.parseIntegrityScore,
    lexicalBm25Score: row.lexicalBm25Score,
    semanticSeniorityScore: row.semanticSeniorityScore,
    preferredSkillsScore: row.preferredSkillsScore,
    engineeringQualityScore: row.engineeringQualityScore,
    hiringAgentScore120: row.hiringAgentScore120,
    matchedKeywords: safeJsonParse<string[]>(row.matchedKeywordsJson, []),
    missingRequired: safeJsonParse<string[]>(row.missingRequiredJson, []),
    missingPreferred: safeJsonParse<string[]>(row.missingPreferredJson, []),
    parseWarnings: safeJsonParse<string[]>(row.parseWarningsJson, []),
    diagnosis: safeJsonParse<AtsMismatchDiagnosis | null>(
      row.mismatchDiagnosisJson,
      null
    ),
    evidenceUsed: safeJsonParse<string[]>(row.evidenceUsedJson, []),
    resolvedKeywordsByFact: safeJsonParse<Record<string, string[]>>(
      row.resolvedKeywordsJson,
      {}
    ),
    createdAt: row.createdAt,
  }));
}

export function getLatestAtsEvaluationRow(
  resumeDraftId: string,
  db: AppDatabase = getDb()
): PersistedAtsEvaluationSummary | null {
  const row = db
    .select()
    .from(atsEvaluations)
    .where(eq(atsEvaluations.resumeDraftId, resumeDraftId))
    .orderBy(desc(atsEvaluations.createdAt), desc(atsEvaluations.passNumber))
    .get();
  if (!row) return null;

  return {
    id: row.id,
    resumeDraftId: row.resumeDraftId,
    resumeVersionId: row.resumeVersionId,
    jobId: row.jobId,
    passNumber: row.passNumber,
    compositeScore: row.compositeScore,
    thresholdTarget: row.thresholdTarget,
    status: row.status,
    parseIntegrityScore: row.parseIntegrityScore,
    lexicalBm25Score: row.lexicalBm25Score,
    semanticSeniorityScore: row.semanticSeniorityScore,
    preferredSkillsScore: row.preferredSkillsScore,
    engineeringQualityScore: row.engineeringQualityScore,
    hiringAgentScore120: row.hiringAgentScore120,
    matchedKeywords: safeJsonParse<string[]>(row.matchedKeywordsJson, []),
    missingRequired: safeJsonParse<string[]>(row.missingRequiredJson, []),
    missingPreferred: safeJsonParse<string[]>(row.missingPreferredJson, []),
    parseWarnings: safeJsonParse<string[]>(row.parseWarningsJson, []),
    diagnosis: safeJsonParse<AtsMismatchDiagnosis | null>(
      row.mismatchDiagnosisJson,
      null
    ),
    evidenceUsed: safeJsonParse<string[]>(row.evidenceUsedJson, []),
    resolvedKeywordsByFact: safeJsonParse<Record<string, string[]>>(
      row.resolvedKeywordsJson,
      {}
    ),
    createdAt: row.createdAt,
  };
}
