import { describe, expect, it } from "vitest";
import type { StructuredResumeDocument } from "@/server/ai/schemas/resume-generation";
import {
  CANONICAL_SENIORITIES,
  DEFAULT_ALLOWED_SENIORITIES,
  classifyJobSeniority,
  evaluateSeniorityMatch,
} from "@/server/services/seniority";
import { auditPdfParseIntegrity } from "@/server/services/ats/parse-integrity";
import {
  extractVerifiedResumeText,
  scoreLexicalBm25,
} from "@/server/services/ats/lexical-bm25";
import {
  computeTfidfBigramCosine,
  scoreSemanticAndSeniority,
  tryComputeLocalOnnxCosine,
} from "@/server/services/ats/semantic-seniority";
import { evaluateEngineeringRubric } from "@/server/services/ats/engineering-rubric";
import type { AtsRequirementInput } from "@/server/services/ats/types";
import type { FullCareerProfile } from "@/server/services/profile";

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

/**
 * Generates a minimal valid multi-page PDF 1.4 buffer with positioned text items
 * so pdfjs-dist parses authentic X/Y coordinates (`transform[4]`, `transform[5]`).
 */
function buildPositionedPdfBuffer(pages: PdfTextLine[][]): Buffer {
  const objects: string[] = [];
  const pageCount = pages.length;

  // 1: Catalog, 2: Pages, 3: Font (Helvetica)
  const pageObjectIds: number[] = [];
  for (let i = 0; i < pageCount; i++) {
    pageObjectIds.push(4 + i * 2);
  }

  objects.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageCount} >>\nendobj\n`
  );
  objects.push(
    "3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n"
  );

  for (let i = 0; i < pageCount; i++) {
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

function makeSampleResumeDoc(overrides?: Partial<StructuredResumeDocument>): StructuredResumeDocument {
  return {
    version: 1,
    header: {
      fullName: "Aarav Sharma",
      headline: "Senior Backend Engineer",
      email: "aarav.sharma@example.com",
      phone: "+1-555-0199",
      location: "Seattle, WA",
      links: [{ label: "GitHub", url: "https://github.com/aaravsharma" }],
    },
    sections: [
      {
        id: "sec-summary",
        type: "summary",
        title: "Summary",
        sortOrder: 0,
        summaryText: "Distributed systems engineer building Kubernetes and TypeScript services.",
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
        summaryEvidenceRefs: [],
        skillGroups: [],
        entries: [
          {
            id: "exp-1",
            heading: "Acme Cloud — Software Engineer II",
            subheading: "Core Platform",
            location: "Seattle, WA",
            dateRange: "2022 - Present",
            sortOrder: 0,
            bullets: [
              {
                id: "b1",
                sectionId: "sec-exp",
                stableEntryId: "exp-1",
                text: "Architected high-throughput TypeScript microservices on k8s handling 12k RPS with 99.95% SLA.",
                sortOrder: 0,
                userEditedState: "generated",
                verificationStatus: "verified",
                evidenceRefs: [{ factType: "experience", factId: "exp-1" }],
              },
              {
                id: "b2",
                sectionId: "sec-exp",
                stableEntryId: "exp-1",
                text: "Unverified AI draft claiming 50x speedup using GraphQL and Rust.",
                sortOrder: 1,
                userEditedState: "generated",
                verificationStatus: "needs_review",
                evidenceRefs: [{ factType: "experience", factId: "exp-1" }],
              },
            ],
          },
        ],
      },
      {
        id: "sec-skills",
        type: "skills",
        title: "Skills",
        sortOrder: 2,
        summaryEvidenceRefs: [],
        entries: [],
        skillGroups: [
          {
            id: "sg-1",
            label: "Languages & Infra",
            items: [
              {
                factId: "sk-ts",
                name: "TypeScript",
                proficiency: "expert",
                evidenceRefs: [{ factType: "skill", factId: "sk-ts" }],
              },
              {
                factId: "sk-k8s",
                name: "Kubernetes",
                proficiency: "advanced",
                evidenceRefs: [{ factType: "skill", factId: "sk-k8s" }],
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
        summaryEvidenceRefs: [],
        skillGroups: [],
        entries: [
          {
            id: "edu-1",
            heading: "University of Washington — B.S. Computer Science",
            sortOrder: 0,
            bullets: [],
          },
        ],
      },
    ],
    ...overrides,
  };
}

function makeCareerProfile(options?: { includeUnverified?: boolean }): FullCareerProfile {
  const now = "2026-01-01T00:00:00.000Z";
  const includeUnverified = options?.includeUnverified ?? false;

  const base: FullCareerProfile = {
    profile: {
      id: 1,
      fullName: "Aarav Sharma",
      email: "aarav.sharma@example.com",
      phone: "+1-555-0199",
      location: "Seattle, WA",
      headline: "Senior Software Engineer",
      summary: "Systems engineer",
      websiteUrl: "https://aarav.dev",
      linkedinUrl: "https://linkedin.com/in/aarav",
      githubUrl: "https://github.com/aaravsharma",
      noticePeriod: null,
      workAuthorizationSummary: null,
      additionalDetailsJson: null,
      additionalDetails: null,
      verificationStatus: "verified",
      origin: "manual",
      verifiedAt: now,
      createdAt: now,
      updatedAt: now,
      evidenceLinks: [],
    },
    experiences: [
      {
        id: "exp-1",
        employer: "Acme Cloud",
        title: "Software Engineer II",
        location: "Seattle, WA",
        startDate: "2022-01",
        endDate: null,
        isCurrent: true,
        employmentType: "full-time",
        description:
          "Built distributed TypeScript and Go ingestion pipelines on Kubernetes serving 12k RPS at 45ms p99 latency and cut AWS compute cost by 28%.",
        sortOrder: 0,
        verificationStatus: "verified",
        origin: "manual",
        verifiedAt: now,
        createdAt: now,
        updatedAt: now,
        skillIds: ["sk-ts", "sk-k8s"],
        skills: [
          {
            id: "sk-ts",
            canonicalName: "TypeScript",
            normalizedKey: "typescript",
            category: "language",
            proficiency: "expert",
            verificationStatus: "verified",
          },
          {
            id: "sk-k8s",
            canonicalName: "Kubernetes",
            normalizedKey: "kubernetes",
            category: "cloud",
            proficiency: "advanced",
            verificationStatus: "verified",
          },
        ],
        evidenceLinks: [],
      },
    ],
    projects: [
      {
        id: "proj-1",
        experienceId: null,
        name: "kube-stream-router",
        problem: "High tail latency across multi-cluster gRPC ingress routing.",
        description:
          "Open-source Go and Kubernetes ingress router with eBPF health checks and reproducible load-test benchmarks.",
        roleContribution: "Creator and primary maintainer",
        architecture: "Control plane in Go with Envoy xDS snapshots and Prometheus metrics",
        challengesSolved: "Zero-downtime config hot-reloading under 10k RPS burst load",
        outcomes: "Reduced p99 tail latency by 38% across 300+ GitHub stars",
        metricsJson: '{"githubStars": 340, "p99ReductionPct": 38}',
        metrics: { githubStars: 340, p99ReductionPct: 38 },
        startDate: "2024-02",
        endDate: "2025-01",
        url: "https://github.com/aaravsharma/kube-stream-router",
        targetRolesJson: "[]",
        targetRoles: [],
        sortOrder: 0,
        verificationStatus: "verified",
        origin: "manual",
        verifiedAt: now,
        createdAt: now,
        updatedAt: now,
        skillIds: ["sk-k8s"],
        skills: [
          {
            id: "sk-k8s",
            canonicalName: "Kubernetes",
            normalizedKey: "kubernetes",
            category: "cloud",
            proficiency: "advanced",
            verificationStatus: "verified",
          },
        ],
        evidenceLinks: [],
      },
    ],
    achievements: [
      {
        id: "ach-1",
        experienceId: "exp-1",
        projectId: null,
        text: "Reduced p99 API latency by 42% and saved $18k/month in EKS cluster spend.",
        metricValue: 42,
        metricUnit: "%",
        metricContext: "p99 API latency reduction",
        sortOrder: 0,
        verificationStatus: "verified",
        origin: "manual",
        verifiedAt: now,
        createdAt: now,
        updatedAt: now,
        skillIds: [],
        skills: [],
        evidenceLinks: [],
      },
    ],
    skills: [
      {
        id: "sk-ts",
        canonicalName: "TypeScript",
        normalizedKey: "typescript",
        category: "language",
        proficiency: "expert",
        verificationStatus: "verified",
        aliasesJson: '["ts"]',
        aliases: ["ts"],
        origin: "manual",
        verifiedAt: now,
        createdAt: now,
        updatedAt: now,
        evidenceLinks: [],
      },
      {
        id: "sk-k8s",
        canonicalName: "Kubernetes",
        normalizedKey: "kubernetes",
        category: "cloud",
        proficiency: "advanced",
        verificationStatus: "verified",
        aliasesJson: '["k8s"]',
        aliases: ["k8s"],
        origin: "manual",
        verifiedAt: now,
        createdAt: now,
        updatedAt: now,
        evidenceLinks: [],
      },
      {
        id: "sk-pg",
        canonicalName: "PostgreSQL",
        normalizedKey: "postgresql",
        category: "database",
        proficiency: "advanced",
        verificationStatus: "verified",
        aliasesJson: '["postgres"]',
        aliases: ["postgres"],
        origin: "manual",
        verifiedAt: now,
        createdAt: now,
        updatedAt: now,
        evidenceLinks: [],
      },
    ],
    education: [
      {
        id: "edu-1",
        institution: "University of Washington",
        qualification: "B.S.",
        fieldOfStudy: "Computer Science",
        startDate: "2018-09",
        endDate: "2022-06",
        details: null,
        sortOrder: 0,
        verificationStatus: "verified",
        origin: "manual",
        verifiedAt: now,
        createdAt: now,
        updatedAt: now,
        evidenceLinks: [],
      },
    ],
    certifications: [],
    languages: [],
    sourceDocuments: [],
    evidenceLinks: [],
    needsReviewCount: includeUnverified ? 4 : 0,
  };

  if (includeUnverified) {
    base.experiences.push({
      ...base.experiences[0],
      id: "exp-unverified",
      employer: "Fake Corp",
      title: "Principal Architect",
      description:
        "Led 50 engineers, 99.999% uptime, 500k RPS, $10M savings (unverified extraction).",
      verificationStatus: "needs_review",
      verifiedAt: null,
    });
    base.projects.push({
      ...base.projects[0],
      id: "proj-unverified",
      name: "unverified-oss-framework",
      description: "Open-source Rust framework with 10000 GitHub stars and 90% speedup.",
      url: "https://github.com/example/unverified",
      verificationStatus: "needs_review",
      verifiedAt: null,
    });
    base.achievements.push({
      ...base.achievements[0],
      id: "ach-rejected",
      text: "Cut latency by 95% and won company award.",
      metricValue: 95,
      verificationStatus: "rejected",
      verifiedAt: null,
    });
    base.skills.push({
      ...base.skills[0],
      id: "sk-unverified",
      canonicalName: "Rust",
      normalizedKey: "rust",
      verificationStatus: "needs_review",
      verifiedAt: null,
    });
  }

  return base;
}

describe("Wave 1 Seniority Taxonomy & 4-Stage ATS Foundations", () => {
  describe("Seniority Taxonomy & Filtering", () => {
    it("exports canonical seniorities and classifies SDE2/SDE3/Senior/Intern/NewGrad/Staff/Principal accurately", () => {
      expect(CANONICAL_SENIORITIES).toContain("sde2");
      expect(CANONICAL_SENIORITIES).toContain("sde3");
      expect(CANONICAL_SENIORITIES).toContain("senior_sde");
      expect(DEFAULT_ALLOWED_SENIORITIES).toEqual(["sde2", "sde3", "senior_sde"]);

      expect(
        classifyJobSeniority("Software Engineer II (SDE-2)", "2-5 years experience required").detectedSeniority
      ).toBe("sde2");
      expect(
        classifyJobSeniority("Backend Engineer", "Level L4, 3-5 years of experience").detectedSeniority
      ).toBe("sde2");
      expect(
        classifyJobSeniority("SDE III - Distributed Systems", "4-8 years building services").detectedSeniority
      ).toBe("sde3");
      expect(
        classifyJobSeniority("Software Engineer", "L5/IC3 role with 5-7 years of experience").detectedSeniority
      ).toBe("sde3");
      expect(
        classifyJobSeniority("Senior Full-Stack Engineer", "5+ years building TypeScript apps").detectedSeniority
      ).toBe("senior_sde");
      expect(
        classifyJobSeniority("Sr. AI Engineer", "Production LLM systems").detectedSeniority
      ).toBe("senior_sde");

      expect(
        classifyJobSeniority("Software Engineering Intern", "Summer internship").detectedSeniority
      ).toBe("intern");
      expect(
        classifyJobSeniority("Software Engineer - New Grad", "University graduate").detectedSeniority
      ).toBe("entry_sde1");
      expect(
        classifyJobSeniority("Associate Software Engineer (SDE I)", "0-1 years experience").detectedSeniority
      ).toBe("entry_sde1");
      expect(
        classifyJobSeniority("Staff Software Engineer", "8+ years experience").detectedSeniority
      ).toBe("staff");
      expect(
        classifyJobSeniority("Principal Engineer", "Org-wide architecture").detectedSeniority
      ).toBe("principal");
      expect(
        classifyJobSeniority("Lead Software Architect", "Cross-team technical lead").detectedSeniority
      ).toBe("lead_architect");
      expect(
        classifyJobSeniority("Engineering Manager", "Manage 8 engineers").detectedSeniority
      ).toBe("manager_plus");
    });

    it("allows SDE2/SDE3/Senior SDE and rejects Intern/NewGrad/Staff/Principal with explicit reasons", () => {
      const config = {
        allowedSeniorities: DEFAULT_ALLOWED_SENIORITIES,
        seniorityHardFilter: true,
        treatUnspecifiedAs: "penalize" as const,
        minYearsExp: 2,
        maxYearsExp: 7,
        experienceHardFilter: true,
      };

      for (const allowed of ["sde2", "sde3", "senior_sde"] as const) {
        const res = evaluateSeniorityMatch(allowed, 3, 6, config);
        expect(res.passed).toBe(true);
        expect(res.fitScore).toBe(100);
      }

      for (const rejected of ["intern", "entry_sde1", "staff", "principal"] as const) {
        const res = evaluateSeniorityMatch(rejected, null, null, config);
        expect(res.passed).toBe(false);
        expect(res.fitScore).toBe(0);
        expect(res.reason).toContain(rejected);
        expect(res.reason).toContain("outside allowed levels");
      }

      const expRejected = evaluateSeniorityMatch("senior_sde", 10, 12, config);
      expect(expRejected.passed).toBe(false);
      expect(expRejected.reason).toContain("exceeding max configured 7 years");

      const unspecifiedReject = evaluateSeniorityMatch("unspecified", null, null, {
        ...config,
        treatUnspecifiedAs: "reject",
      });
      expect(unspecifiedReject.passed).toBe(false);

      const unspecifiedPass = evaluateSeniorityMatch("unspecified", null, null, {
        ...config,
        treatUnspecifiedAs: "pass",
      });
      expect(unspecifiedPass.passed).toBe(true);
      expect(unspecifiedPass.fitScore).toBe(85);
    });
  });

  describe("Stage 1: Parse Integrity (pdfjs-dist + AST)", () => {
    it("passes clean single-column generated PDF with contact, sections, and reading order", async () => {
      const doc = makeSampleResumeDoc();
      const singleColumnPdf = buildPositionedPdfBuffer([
        [
          { x: 54, y: 740, text: "Aarav Sharma" },
          { x: 54, y: 724, text: "aarav.sharma@example.com | Seattle, WA | github.com/aaravsharma" },
          { x: 54, y: 696, text: "Summary" },
          { x: 54, y: 680, text: "Distributed systems engineer building Kubernetes and TypeScript services." },
          { x: 54, y: 650, text: "Experience" },
          { x: 54, y: 634, text: "Acme Cloud - Software Engineer II" },
          { x: 460, y: 634, text: "2022 - Present" },
          { x: 54, y: 618, text: "Architected TypeScript microservices on Kubernetes handling 12k RPS with 99.95% SLA." },
          { x: 54, y: 590, text: "Skills" },
          { x: 54, y: 574, text: "Languages & Infra: TypeScript, Kubernetes, PostgreSQL, Go, Docker" },
          { x: 54, y: 546, text: "Education" },
          { x: 54, y: 530, text: "University of Washington - B.S. Computer Science" },
        ],
      ]);

      const result = await auditPdfParseIntegrity(singleColumnPdf, doc);
      expect(result.pageCount).toBe(1);
      expect(result.charCount).toBeGreaterThanOrEqual(100);
      expect(result.columnBleedDetected).toBe(false);
      expect(result.contactParsedOk).toBe(true);
      expect(result.missingSections).toEqual([]);
      expect(result.score).toBeGreaterThanOrEqual(90);
    });

    it("detects multi-column X-coordinate interleaving (column bleed) on the same Y-band", async () => {
      const doc = makeSampleResumeDoc();
      const twoColumnPdf = buildPositionedPdfBuffer([
        [
          { x: 54, y: 740, text: "Aarav Sharma" },
          { x: 54, y: 724, text: "aarav.sharma@example.com" },
          { x: 54, y: 690, text: "Experience" },
          { x: 320, y: 690, text: "Skills and Certifications" },
          { x: 54, y: 672, text: "Built distributed TypeScript services" },
          { x: 320, y: 672, text: "TypeScript, Kubernetes, PostgreSQL, Go" },
          { x: 54, y: 654, text: "Designed event-driven Kafka consumers" },
          { x: 320, y: 654, text: "Docker, Terraform, AWS EKS, Linux" },
          { x: 54, y: 636, text: "Reduced API p99 latency by 42 percent" },
          { x: 320, y: 636, text: "University of Washington Education CS" },
        ],
      ]);

      const result = await auditPdfParseIntegrity(twoColumnPdf, doc);
      expect(result.columnBleedDetected).toBe(true);
      expect(result.warnings.some((w) => w.toLowerCase().includes("column bleed"))).toBe(
        true
      );
      expect(result.score).toBeLessThan(80);
    });

    it("audits StructuredResumeDocument AST cleanly when pdfBuffer is null", async () => {
      const doc = makeSampleResumeDoc();
      const astResult = await auditPdfParseIntegrity(null, doc);
      expect(astResult.columnBleedDetected).toBe(false);
      expect(astResult.contactParsedOk).toBe(true);
      expect(astResult.missingSections).toEqual([]);
      expect(astResult.score).toBeGreaterThanOrEqual(85);
    });
  });

  describe("Stage 2: Lexical BM25 & Skill Alias Expansion", () => {
    it("matches k8s -> Kubernetes and ts -> TypeScript, separating required vs preferred scores", () => {
      const doc = makeSampleResumeDoc();
      const verifiedText = extractVerifiedResumeText(doc);

      // Unverified bullet mentioning GraphQL/Rust must NOT be included
      expect(verifiedText).not.toContain("GraphQL");
      expect(verifiedText).not.toContain("Rust");

      const requirements: AtsRequirementInput[] = [
        {
          id: "req-1",
          text: "Production experience with Kubernetes orchestration",
          requirementKey: "skill:kubernetes",
          normalizedSkill: "Kubernetes",
          priority: "must_have",
          category: "skill",
        },
        {
          id: "req-2",
          text: "Strong TypeScript backend engineering",
          requirementKey: "skill:typescript",
          normalizedSkill: "TypeScript",
          priority: "must_have",
          category: "skill",
        },
        {
          id: "req-3",
          text: "Experience with Rust systems programming",
          requirementKey: "skill:rust",
          normalizedSkill: "Rust",
          priority: "must_have",
          category: "skill",
        },
        {
          id: "req-4",
          text: "Preferred familiarity with GraphQL APIs",
          requirementKey: "skill:graphql",
          normalizedSkill: "GraphQL",
          priority: "preferred",
          category: "skill",
        },
      ];

      // Even if draft text only used "k8s" + "ts", alias expansion matches Kubernetes + TypeScript
      const res = scoreLexicalBm25(
        "Built microservices with ts and k8s handling 12k RPS.",
        requirements
      );

      expect(res.matchedKeywords).toContain("Kubernetes");
      expect(res.matchedKeywords).toContain("TypeScript");
      expect(res.missingRequired).toEqual(["Rust"]);
      expect(res.missingPreferred).toEqual(["GraphQL"]);
      expect(res.requiredScore).toBeGreaterThan(50);
      expect(res.requiredScore).toBeLessThan(90);
      expect(res.preferredScore).toBe(0);
      expect(res.score).toBeGreaterThan(35);

      // Verified-only extraction should still exclude unverified Rust/GraphQL claims
      const verifiedRes = scoreLexicalBm25(verifiedText, requirements);
      expect(verifiedRes.missingRequired).toEqual(["Rust"]);
      expect(verifiedRes.missingPreferred).toEqual(["GraphQL"]);
    });
  });

  describe("Stage 3: Semantic Similarity & Seniority Alignment", () => {
    it("scores TF-IDF bigram similarity and refuses silent ONNX downloads", async () => {
      const relevantCosine = computeTfidfBigramCosine(
        "Senior Backend Engineer building distributed systems with TypeScript microservices and Kubernetes.",
        "Architected distributed systems and TypeScript microservices on Kubernetes handling 12k RPS."
      );
      const unrelatedCosine = computeTfidfBigramCosine(
        "Senior Backend Engineer building distributed systems with TypeScript microservices and Kubernetes.",
        "Pastry chef specializing in sourdough fermentation and French croissants."
      );

      expect(relevantCosine).toBeGreaterThan(unrelatedCosine);
      expect(relevantCosine).toBeGreaterThan(0.2);
      expect(unrelatedCosine).toBe(0);

      const onnxDisabled = await tryComputeLocalOnnxCosine({
        jdText: "TypeScript Kubernetes",
        resumeText: "TypeScript Kubernetes",
        enableLocalEmbeddings: false,
        localEmbeddingModelDownloaded: false,
        modelDir: "/nonexistent/onnx/model/dir",
      });
      expect(onnxDisabled).toBeNull();

      const stage3Pass = await scoreSemanticAndSeniority({
        jdTitle: "Senior Software Engineer",
        jdText: "Build distributed TypeScript microservices on Kubernetes.",
        verifiedResumeText:
          "Architected TypeScript microservices on Kubernetes for distributed systems.",
        seniorityConfig: {
          allowedSeniorities: DEFAULT_ALLOWED_SENIORITIES,
          seniorityHardFilter: true,
          treatUnspecifiedAs: "penalize",
        },
      });
      expect(stage3Pass.embeddingBackend).toBe("tfidf_bigram");
      expect(stage3Pass.seniorityPassed).toBe(true);
      expect(stage3Pass.detectedJobSeniority).toBe("senior_sde");
      expect(stage3Pass.score).toBeGreaterThan(50);

      const stage3Reject = await scoreSemanticAndSeniority({
        jdTitle: "Principal Engineer",
        jdText: "Build distributed TypeScript microservices on Kubernetes.",
        verifiedResumeText:
          "Architected TypeScript microservices on Kubernetes for distributed systems.",
        seniorityConfig: {
          allowedSeniorities: DEFAULT_ALLOWED_SENIORITIES,
          seniorityHardFilter: true,
          treatUnspecifiedAs: "penalize",
        },
      });
      expect(stage3Reject.seniorityPassed).toBe(false);
      expect(stage3Reject.detectedJobSeniority).toBe("principal");
      expect(stage3Reject.score).toBeLessThanOrEqual(35);
    });
  });

  describe("Stage 4: Engineering Quality Rubric (Zero-Hallucination)", () => {
    it("scores verified facts across 0-120 rubric and strictly ignores needs_review & rejected facts", () => {
      const verifiedOnlyProfile = makeCareerProfile({ includeUnverified: false });
      const mixedProfile = makeCareerProfile({ includeUnverified: true });
      const doc = makeSampleResumeDoc();

      const cleanResult = evaluateEngineeringRubric({
        careerProfile: verifiedOnlyProfile,
        doc,
      });
      const mixedResult = evaluateEngineeringRubric({
        careerProfile: mixedProfile,
        doc,
      });

      // Adding unverified/rejected Master facts must NOT change the score at all
      expect(mixedResult.hiringAgentScore120).toBe(cleanResult.hiringAgentScore120);
      expect(mixedResult.engineeringQualityScore).toBe(
        cleanResult.engineeringQualityScore
      );
      expect(mixedResult.productionExperience.score).toBe(
        cleanResult.productionExperience.score
      );
      expect(mixedResult.selfProjects.score).toBe(cleanResult.selfProjects.score);
      expect(mixedResult.openSourceAndPublicCode.score).toBe(
        cleanResult.openSourceAndPublicCode.score
      );
      expect(mixedResult.ignoredUnverifiedCount).toBe(
        4 + 1 // 4 unverified Master facts + 1 needs_review bullet in doc
      );

      expect(cleanResult.hiringAgentScore120).toBeGreaterThan(50);
      expect(cleanResult.hiringAgentScore120).toBeLessThanOrEqual(120);
      expect(cleanResult.engineeringQualityScore).toBeGreaterThan(40);
      expect(cleanResult.engineeringQualityScore).toBeLessThanOrEqual(100);
      expect(cleanResult.justifications.length).toBeGreaterThan(3);
    });

    it("applies vagueness deductions when verified claims lack concrete outcomes", () => {
      const profile = makeCareerProfile({ includeUnverified: false });
      profile.experiences[0].description = "Responsible for worked on various backend tasks.";
      profile.achievements = [];

      const res = evaluateEngineeringRubric({ careerProfile: profile });
      expect(res.vaguenessDeduction.points).toBeGreaterThan(0);
      expect(res.vaguenessDeduction.reasons.length).toBeGreaterThan(0);
    });
  });
});
