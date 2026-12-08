import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  isSensitiveApplicationPrompt,
  PaperSizeSchema,
  ResumeTemplateSettingsSchema,
  type StructuredResumeDocument,
} from "../ai/schemas/resume-generation";
import { analyzeJobWithBudget } from "../ai/workflows/analyze-job";
import { getDb, getSqlite, type AppDatabase, type SqliteDatabase } from "../db/client";
import {
  APPLICATION_STATUSES,
  applications,
  EXPORT_FORMATS,
  type ApplicationStatus,
  type ExportFormat,
} from "../db/schema/applications";
import { bulletVariants, careerPersonas } from "../db/schema/career";
import { JOB_STATUSES, type JobStatus } from "../db/schema/jobs";
import {
  mcpToolRuns,
  type McpToolRunStatus,
  type McpToolTransport,
} from "../db/schema/system";
import {
  buildPreviewCacheKey,
  getOrRenderPreviewPdf,
} from "../documents/preview-cache";
import { renderResumeHtml } from "../documents/resume-renderer";
import { ensureAppDirectories, writeSecureFile } from "../files/paths";
import { logger } from "../logging/logger";
import { redactPaths, redactString, redactValue } from "../security/redaction";
import {
  createOrPrepareApplication,
  exportCoverLetter,
  generateAndSaveApplicationAnswers,
  generateAndSaveCoverLetter,
  listApplications,
  transitionApplicationStatus,
} from "../services/applications";
import {
  evaluateResumeDraftAts,
  refineResumeToAtsThreshold,
} from "../services/ats";
import { runActiveJobDiscoveryScan } from "../services/discovery";
import {
  getJobDetail,
  ingestManualJob,
  searchJobs,
  type SearchJobsFilters,
} from "../services/jobs";
import { computeJobMatch } from "../services/matching";
import { getPersonaDetail, listPersonas } from "../services/personas";
import { getFullCareerProfile } from "../services/profile";
import {
  CANONICAL_SENIORITIES,
  type CanonicalSeniority,
} from "../services/seniority";
import {
  createOrTailorResumeDraft,
  exportResumeDocument,
  getResumeDraftDetail,
  resolveCanonicalJobRow,
  resolveEffectiveSearchProfile,
  updateResumeDraft,
} from "../services/resumes";
import { listSearchProfiles } from "../services/search-profiles";
import { getSettings } from "../services/settings";

export const MCP_SERVER_NAME = "personal-job-copilot";
export const MCP_SERVER_VERSION = "2.0.0";

const ALLOWED_LOCAL_HOST_RE = /^(127\.0\.0\.1|localhost):(\d{1,5})$/;
const ALLOWED_LOCAL_ORIGIN_RE =
  /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):(\d{1,5})$/;
const MAX_HTTP_BODY_BYTES = 2 * 1024 * 1024;

export class McpToolGuardError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 403) {
    super(message);
    this.name = "McpToolGuardError";
    this.code = code;
    this.status = status;
  }
}

export interface PjcMcpContextOptions {
  db?: AppDatabase;
  sqlite?: SqliteDatabase;
  appDataDir?: string;
  transport?: McpToolTransport;
  now?: () => Date;
}

export interface McpTokenStatus {
  configured: boolean;
  tokenPreview: string | null;
  tokenPathRedacted: string;
  updatedAt: string | null;
}

export interface McpToolRunLogItem {
  id: string;
  toolName: string;
  transport: McpToolTransport;
  status: McpToolRunStatus;
  requestSummary: Record<string, unknown>;
  errorCode: string | null;
  durationMs: number | null;
  createdAt: string;
}

function maskTokenPreview(token: string): string {
  const trimmed = token.trim();
  if (trimmed.length <= 8) return "••••••••";
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

/**
 * Ensures `APP_DATA_DIR/secrets/mcp.token` exists with `0600` permissions and returns the token.
 */
export function ensureMcpToken(appDataDir?: string): string {
  const paths = ensureAppDirectories(appDataDir);
  if (fs.existsSync(paths.mcpTokenFile)) {
    const existing = fs.readFileSync(paths.mcpTokenFile, "utf-8").trim();
    if (existing.length >= 32) {
      return existing;
    }
  }
  const fresh = crypto.randomBytes(32).toString("hex");
  writeSecureFile(paths.mcpTokenFile, `${fresh}\n`);
  return fresh;
}

/**
 * Generates and persists a fresh 256-bit MCP bearer token at `APP_DATA_DIR/secrets/mcp.token` (0600).
 */
export function rotateMcpToken(appDataDir?: string): {
  token: string;
  tokenPreview: string;
  tokenPathRedacted: string;
  rotatedAt: string;
} {
  const paths = ensureAppDirectories(appDataDir);
  const token = crypto.randomBytes(32).toString("hex");
  writeSecureFile(paths.mcpTokenFile, `${token}\n`);
  return {
    token,
    tokenPreview: maskTokenPreview(token),
    tokenPathRedacted: redactPaths(paths.mcpTokenFile),
    rotatedAt: new Date().toISOString(),
  };
}

/**
 * Returns non-secret metadata about the persisted MCP bearer token.
 */
export function getMcpTokenStatus(appDataDir?: string): McpTokenStatus {
  const paths = ensureAppDirectories(appDataDir);
  if (!fs.existsSync(paths.mcpTokenFile)) {
    return {
      configured: false,
      tokenPreview: null,
      tokenPathRedacted: redactPaths(paths.mcpTokenFile),
      updatedAt: null,
    };
  }
  const raw = fs.readFileSync(paths.mcpTokenFile, "utf-8").trim();
  const stat = fs.statSync(paths.mcpTokenFile);
  return {
    configured: raw.length >= 32,
    tokenPreview: raw.length > 0 ? maskTokenPreview(raw) : null,
    tokenPathRedacted: redactPaths(paths.mcpTokenFile),
    updatedAt: stat.mtime.toISOString(),
  };
}

/**
 * Constant-time Bearer token validation against `APP_DATA_DIR/secrets/mcp.token`.
 */
export function validateMcpBearerToken(
  authHeader: string | null | undefined,
  appDataDir?: string
): boolean {
  if (!authHeader) return false;
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  if (!match) return false;
  const candidate = match[1].trim();
  if (!candidate) return false;

  const expected = ensureMcpToken(appDataDir);
  const candidateBuf = Buffer.from(candidate, "utf-8");
  const expectedBuf = Buffer.from(expected, "utf-8");
  if (candidateBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(candidateBuf, expectedBuf);
}

/**
 * Builds a copy-ready MCP client stdio configuration snippet with zero embedded secrets.
 */
export function buildMcpStdioSnippet(appDataDir?: string): {
  mcpServers: Record<
    string,
    {
      command: string;
      args: string[];
      cwd: string;
      env: Record<string, string>;
    }
  >;
} {
  const paths = ensureAppDirectories(appDataDir);
  return {
    mcpServers: {
      "personal-job-copilot": {
        command: "npx",
        args: ["tsx", "scripts/mcp-server.mjs", "--stdio"],
        cwd: path.resolve(process.cwd()),
        env: {
          APP_DATA_DIR: paths.base,
        },
      },
    },
  };
}

/**
 * Persists an audit row in `mcp_tool_runs` with strictly redacted request summaries.
 */
export function recordMcpToolRun(params: {
  toolName: string;
  transport: McpToolTransport;
  status: McpToolRunStatus;
  requestSummary?: Record<string, unknown>;
  errorCode?: string | null;
  durationMs?: number | null;
  db?: AppDatabase;
  now?: () => Date;
}): string {
  const db = params.db ?? getDb();
  const nowIso = (params.now ? params.now() : new Date()).toISOString();
  const id = crypto.randomUUID();
  const redactedSummary = redactValue(params.requestSummary ?? {});

  db.insert(mcpToolRuns)
    .values({
      id,
      toolName: params.toolName,
      transport: params.transport,
      status: params.status,
      requestSummaryJson: JSON.stringify(redactedSummary),
      errorCode: params.errorCode ?? null,
      durationMs:
        typeof params.durationMs === "number" && Number.isFinite(params.durationMs)
          ? Math.max(0, Math.round(params.durationMs))
          : null,
      createdAt: nowIso,
    })
    .run();

  return id;
}

/**
 * Lists recent MCP tool execution audit logs from `mcp_tool_runs`.
 */
export function listMcpToolRuns(options?: {
  limit?: number;
  toolName?: string;
  db?: AppDatabase;
}): McpToolRunLogItem[] {
  const db = options?.db ?? getDb();
  const limit = Math.max(1, Math.min(200, Math.floor(options?.limit ?? 50)));
  const rows = options?.toolName
    ? db
        .select()
        .from(mcpToolRuns)
        .where(eq(mcpToolRuns.toolName, options.toolName))
        .orderBy(desc(mcpToolRuns.createdAt))
        .limit(limit)
        .all()
    : db
        .select()
        .from(mcpToolRuns)
        .orderBy(desc(mcpToolRuns.createdAt))
        .limit(limit)
        .all();

  return rows.map((row) => {
    let parsed: Record<string, unknown> = {};
    try {
      const obj = JSON.parse(row.requestSummaryJson);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        parsed = obj as Record<string, unknown>;
      }
    } catch {
      parsed = {};
    }
    return {
      id: row.id,
      toolName: row.toolName,
      transport: row.transport,
      status: row.status,
      requestSummary: parsed,
      errorCode: row.errorCode,
      durationMs: row.durationMs,
      createdAt: row.createdAt,
    };
  });
}

function resolveErrorCode(err: unknown): string {
  if (err instanceof McpToolGuardError) return err.code;
  if (
    err &&
    typeof err === "object" &&
    "code" in err &&
    typeof (err as { code?: unknown }).code === "string"
  ) {
    return (err as { code: string }).code;
  }
  if (err instanceof z.ZodError) return "VALIDATION_ERROR";
  return "MCP_TOOL_FAILED";
}

function isRejectionError(err: unknown): boolean {
  if (err instanceof McpToolGuardError) return true;
  const code = resolveErrorCode(err);
  return (
    code === "CONFIRMATION_REQUIRED" ||
    code === "RESTRICTED_SOURCE" ||
    code === "VALIDATION_ERROR" ||
    code === "FACTUALITY_VALIDATION_FAILED"
  );
}

function filterVerifiedMasterProfile(db: AppDatabase) {
  const full = getFullCareerProfile(db);
  const onlyVerified = <T extends { verificationStatus: string }>(items: T[]): T[] =>
    items.filter((item) => item.verificationStatus === "verified");

  const verifiedExperiences = onlyVerified(full.experiences).map((e) => {
    const skills = onlyVerified(e.skills);
    return {
      ...e,
      skills,
      skillIds: skills.map((s) => s.id),
      evidenceLinks: onlyVerified(e.evidenceLinks),
    };
  });
  const verifiedProjects = onlyVerified(full.projects).map((p) => {
    const skills = onlyVerified(p.skills);
    return {
      ...p,
      skills,
      skillIds: skills.map((s) => s.id),
      evidenceLinks: onlyVerified(p.evidenceLinks),
    };
  });
  const verifiedAchievements = onlyVerified(full.achievements).map((a) => {
    const skills = onlyVerified(a.skills);
    return {
      ...a,
      skills,
      skillIds: skills.map((s) => s.id),
      evidenceLinks: onlyVerified(a.evidenceLinks),
    };
  });
  const verifiedSkills = onlyVerified(full.skills).map((s) => ({
    ...s,
    evidenceLinks: onlyVerified(s.evidenceLinks),
  }));
  const verifiedEducation = onlyVerified(full.education).map((e) => ({
    ...e,
    evidenceLinks: onlyVerified(e.evidenceLinks),
  }));
  const verifiedCertifications = onlyVerified(full.certifications).map((c) => ({
    ...c,
    evidenceLinks: onlyVerified(c.evidenceLinks),
  }));
  const verifiedLanguages = onlyVerified(full.languages).map((l) => ({
    ...l,
    evidenceLinks: onlyVerified(l.evidenceLinks),
  }));
  const verifiedEvidenceLinks = onlyVerified(full.evidenceLinks);
  const verifiedVariants = db
    .select()
    .from(bulletVariants)
    .where(eq(bulletVariants.verificationStatus, "verified"))
    .all()
    .map((v) => ({
      id: v.id,
      parentType: v.parentType,
      parentId: v.parentId,
      variantLabel: v.variantLabel,
      text: v.text,
      focusTags: (() => {
        try {
          const parsed = JSON.parse(v.focusTagsJson);
          return Array.isArray(parsed) ? parsed : [];
        } catch {
          return [];
        }
      })(),
      verificationStatus: v.verificationStatus,
    }));

  const verifiedProfile =
    full.profile && full.profile.verificationStatus === "verified"
      ? {
          fullName: full.profile.fullName,
          headline: full.profile.headline,
          summary: full.profile.summary,
          location: full.profile.location,
          websiteUrl: full.profile.websiteUrl,
          linkedinUrl: full.profile.linkedinUrl,
          githubUrl: full.profile.githubUrl,
          verificationStatus: full.profile.verificationStatus,
        }
      : null;

  return {
    verifiedOnly: true as const,
    profile: verifiedProfile,
    experiences: verifiedExperiences,
    projects: verifiedProjects,
    achievements: verifiedAchievements,
    skills: verifiedSkills,
    education: verifiedEducation,
    certifications: verifiedCertifications,
    languages: verifiedLanguages,
    evidenceLinks: verifiedEvidenceLinks,
    bulletVariants: verifiedVariants,
  };
}

const PASTED_RESUME_CLAIM_ID = "pasted-resume-text";

const PASTED_SECTION_PATTERNS: Array<{
  type:
    | "summary"
    | "experience"
    | "projects"
    | "skills"
    | "education"
    | "certifications"
    | "achievements";
  title: string;
  pattern: RegExp;
}> = [
  {
    type: "summary",
    title: "Summary",
    pattern: /^(?:professional\s+)?summary$|^profile$|^objective$/i,
  },
  {
    type: "experience",
    title: "Experience",
    pattern: /^(?:work\s+|professional\s+|relevant\s+)?experience$|^employment(?:\s+history)?$/i,
  },
  {
    type: "projects",
    title: "Projects",
    pattern: /^(?:personal\s+|selected\s+|key\s+)?projects?$/i,
  },
  {
    type: "skills",
    title: "Skills",
    pattern: /^(?:technical\s+|core\s+)?skills$|^technologies$|^tech\s+stack$/i,
  },
  {
    type: "education",
    title: "Education",
    pattern: /^education$|^academic\s+background$/i,
  },
  {
    type: "certifications",
    title: "Certifications",
    pattern: /^certifications?$|^licenses?(?:\s+and\s+certifications)?$/i,
  },
  {
    type: "achievements",
    title: "Achievements",
    pattern: /^(?:key\s+|selected\s+)?achievements?$|^awards?$/i,
  },
];

function normalizePastedHeading(line: string): string {
  return line
    .trim()
    .replace(/^[#*]+\s*/, "")
    .replace(/[:]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function stripPastedBullet(line: string): string {
  return line
    .trim()
    .replace(/^(?:[-*•▪◦·—–]|\d+[.)])\s+/, "")
    .trim();
}

function parsePastedSkillNames(lines: readonly string[]): string[] {
  const raw = lines
    .join(", ")
    .split(/[,|•▪◦·;]/)
    .map((part) => part.replace(/^(?:[-*—–]|\d+[.)])\s*/, "").trim())
    .filter(Boolean);
  return Array.from(new Set(raw));
}

/**
 * Wraps pasted resume text in a structured, verified document so the full ATS
 * engine (including PDF spatial parse integrity) can evaluate it without
 * persisting a resume draft. Section headings are detected heuristically; the
 * user's actual text is never fabricated or rewritten.
 */
function buildSyntheticResumeDocument(
  resumeText: string
): StructuredResumeDocument {
  const lines = resumeText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const email = resumeText.match(
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/
  )?.[0];
  const phone = resumeText.match(
    /(?:\+?\d{1,3}[\s-]?)?(?:\(?\d{2,4}\)?[\s-]?)?\d{3}[\s-]?\d{3,4}[\s-]?\d{0,4}/
  )?.[0];
  const firstLine = lines[0] ?? "";
  const fullName =
    firstLine &&
    firstLine.length <= 80 &&
    !firstLine.includes("@") &&
    !/https?:\/\//i.test(firstLine) &&
    firstLine.split(/\s+/).length <= 6
      ? firstLine
      : "Pasted Resume Text";

  const blocks: Array<{
    type: (typeof PASTED_SECTION_PATTERNS)[number]["type"];
    title: string;
    lines: string[];
  }> = [];
  let current: (typeof blocks)[number] | null = null;
  const preamble: string[] = [];

  for (const line of lines) {
    const heading = normalizePastedHeading(line);
    const match = PASTED_SECTION_PATTERNS.find((section) =>
      section.pattern.test(heading)
    );
    if (match) {
      current = { type: match.type, title: match.title, lines: [] };
      blocks.push(current);
      continue;
    }
    if (current) {
      current.lines.push(line);
    } else if (line !== firstLine) {
      preamble.push(line);
    }
  }

  const sections: StructuredResumeDocument["sections"] = [];
  let sectionOrder = 0;

  const addBulletSection = (
    type: "experience" | "projects" | "education" | "certifications" | "achievements",
    title: string,
    blockLines: readonly string[]
  ) => {
    const bullets = blockLines
      .map(stripPastedBullet)
      .filter(Boolean)
      .map((text, index) => ({
        id: `pasted-${type}-bullet-${index}`,
        sectionId: `pasted-${type}`,
        stableEntryId: `pasted-${type}-entry`,
        text,
        sortOrder: index,
        userEditedState: "generated" as const,
        verificationStatus: "verified" as const,
        evidenceRefs: [],
      }));
    if (bullets.length === 0) return;
    sections.push({
      id: `pasted-${type}`,
      type,
      title,
      sortOrder: sectionOrder++,
      summaryText: null,
      summaryClaimId: null,
      summaryEvidenceRefs: [],
      entries: [
        {
          id: `pasted-${type}-entry`,
          heading: title,
          subheading: null,
          location: null,
          dateRange: null,
          sortOrder: 0,
          bullets,
        },
      ],
      skillGroups: [],
    });
  };

  for (const block of blocks) {
    if (block.type === "summary") {
      const text = block.lines.join("\n").trim();
      if (text) {
        sections.push({
          id: "pasted-summary",
          type: "summary",
          title: block.title,
          sortOrder: sectionOrder++,
          summaryText: text,
          summaryClaimId: PASTED_RESUME_CLAIM_ID,
          summaryUserEditedState: "generated",
          summaryVerificationStatus: "verified",
          summaryEvidenceRefs: [],
          entries: [],
          skillGroups: [],
        });
      }
      continue;
    }
    if (block.type === "skills") {
      const names = parsePastedSkillNames(block.lines);
      if (names.length > 0) {
        sections.push({
          id: "pasted-skills",
          type: "skills",
          title: block.title,
          sortOrder: sectionOrder++,
          summaryText: null,
          summaryClaimId: null,
          summaryEvidenceRefs: [],
          entries: [],
          skillGroups: [
            {
              id: "pasted-skills-group",
              label: "Technical Skills",
              items: names.map((name, index) => {
                const factId = `pasted-skill-${index}`;
                return {
                  factId,
                  name,
                  proficiency: null,
                  evidenceRefs: [
                    {
                      factType: "skill" as const,
                      factId,
                      evidenceLinkId: null,
                      excerpt: name,
                    },
                  ],
                };
              }),
            },
          ],
        });
      }
      continue;
    }
    addBulletSection(block.type, block.title, block.lines);
  }

  const preambleText = preamble.join("\n").trim();
  if (sections.length === 0) {
    sections.push({
      id: "pasted-summary",
      type: "summary",
      title: "Pasted Resume Text",
      sortOrder: 0,
      summaryText: resumeText,
      summaryClaimId: PASTED_RESUME_CLAIM_ID,
      summaryUserEditedState: "generated",
      summaryVerificationStatus: "verified",
      summaryEvidenceRefs: [],
      entries: [],
      skillGroups: [],
    });
  } else if (
    preambleText &&
    !sections.some((section) => section.type === "summary")
  ) {
    sections.unshift({
      id: "pasted-summary",
      type: "summary",
      title: "Summary",
      sortOrder: 0,
      summaryText: preambleText,
      summaryClaimId: PASTED_RESUME_CLAIM_ID,
      summaryUserEditedState: "generated",
      summaryVerificationStatus: "verified",
      summaryEvidenceRefs: [],
      entries: [],
      skillGroups: [],
    });
    sections.forEach((section, index) => {
      section.sortOrder = index;
    });
  }

  return {
    version: 1,
    header: {
      fullName,
      headline: null,
      email: email ?? null,
      phone: phone ?? null,
      location: null,
      links: [],
    },
    sections,
  };
}


/**
 * Creates direct, service-backed MCP tool handlers with audit logging and safety guardrails.
 */
export function createPjcMcpHandlers(options: PjcMcpContextOptions = {}) {
  const resolveDb = () => options.db ?? getDb();
  const resolveSqlite = () => options.sqlite ?? getSqlite();
  const transport: McpToolTransport = options.transport ?? "stdio";

  /**
   * Persists the audit row without letting telemetry failures change the outcome
   * of the tool call: a successful operation must stay successful even if the
   * audit insert fails (for example on SQLITE_BUSY / SQLITE_FULL).
   */
  function recordMcpToolRunSafely(params: Parameters<typeof recordMcpToolRun>[0]): void {
    try {
      recordMcpToolRun(params);
    } catch (err) {
      logger.warn(
        "mcp.audit_write_failed",
        "Failed to persist MCP tool run telemetry.",
        {
          errorCode: "MCP_AUDIT_WRITE_FAILED",
          meta: {
            toolName: params.toolName,
            transport: params.transport,
            reason: err instanceof Error ? err.message : String(err),
          },
        }
      );
    }
  }

  async function runAudited<T>(
    toolName: string,
    args: Record<string, unknown>,
    fn: () => Promise<T> | T
  ): Promise<T> {
    const startMs = Date.now();
    try {
      const result = await fn();
      recordMcpToolRunSafely({
        toolName,
        transport,
        status: "succeeded",
        requestSummary: args,
        durationMs: Date.now() - startMs,
        db: resolveDb(),
        now: options.now,
      });
      return result;
    } catch (err) {
      const errorCode = resolveErrorCode(err);
      recordMcpToolRunSafely({
        toolName,
        transport,
        status: isRejectionError(err) ? "rejected" : "failed",
        requestSummary: args,
        errorCode,
        durationMs: Date.now() - startMs,
        db: resolveDb(),
        now: options.now,
      });
      throw err;
    }
  }

  return {
    list_personas: async (args?: { includeDisabled?: boolean }) =>
      runAudited("list_personas", args ?? {}, () => {
        const all = listPersonas(resolveDb());
        return {
          ok: true,
          items: args?.includeDisabled ? all : all.filter((p) => p.enabled),
        };
      }),

    get_master_profile: async () =>
      runAudited("get_master_profile", {}, () =>
        filterVerifiedMasterProfile(resolveDb())
      ),

    list_search_profiles: async () =>
      runAudited("list_search_profiles", {}, () => {
        const db = resolveDb();
        const ats = getSettings(db).ats;
        return {
          ok: true,
          items: listSearchProfiles(db),
          atsSettings: {
            threshold: ats.threshold,
            maxRefinementPasses: ats.maxRefinementPasses,
            minImprovementDelta: ats.minImprovementDelta,
            autoRefineOnTailor: ats.autoRefineOnTailor,
          },
        };
      }),

    search_jobs: async (args: {
      q?: string;
      searchProfileId?: string;
      workplaceType?: "remote" | "hybrid" | "onsite" | "unspecified";
      seniority?: CanonicalSeniority;
      status?: JobStatus;
      limit?: number;
      offset?: number;
    }) =>
      runAudited("search_jobs", args, () => {
        const filters: SearchJobsFilters = {
          q: args.q,
          searchProfileId: args.searchProfileId,
          workplaceType: args.workplaceType,
          seniority: args.seniority,
          status: args.status,
          limit: args.limit,
          offset: args.offset,
        };
        return searchJobs(filters, resolveDb(), resolveSqlite());
      }),

    get_job_detail: async (args: {
      jobId: string;
      searchProfileId?: string;
    }) =>
      runAudited("get_job_detail", args, () => {
        const detail = getJobDetail(args.jobId, resolveDb(), {
          searchProfileId: args.searchProfileId,
        });
        if (!detail) {
          throw new McpToolGuardError(
            "JOB_NOT_FOUND",
            `Job not found: ${args.jobId}`,
            404
          );
        }
        return detail;
      }),

    scan_related_jobs: async (args: {
      seedJobIds?: string[];
      maxNewSources?: number;
    }) =>
      runAudited("scan_related_jobs", args, () =>
        runActiveJobDiscoveryScan({
          seedJobIds: args.seedJobIds,
          maxNewSources: args.maxNewSources,
          db: resolveDb(),
          sqlite: resolveSqlite(),
        })
      ),

    import_job: async (args: {
      title?: string;
      companyName?: string;
      descriptionText?: string;
      canonicalUrl?: string;
      applyUrl?: string;
      locationText?: string;
      workplaceType?: "remote" | "hybrid" | "onsite" | "unspecified";
    }) =>
      runAudited("import_job", args, () =>
        ingestManualJob(args, resolveDb(), resolveSqlite())
      ),

    analyze_job: async (args: {
      jobId: string;
      mode?: "auto_or_ai" | "ai_required" | "deterministic";
    }) =>
      runAudited("analyze_job", args, () =>
        analyzeJobWithBudget({
          jobIds: [args.jobId],
          mode: args.mode ?? "auto_or_ai",
          db: resolveDb(),
          sqlite: resolveSqlite(),
          now: options.now,
        })
      ),

    compute_job_match: async (args: {
      jobId: string;
      searchProfileId?: string;
    }) =>
      runAudited("compute_job_match", args, () => {
        const db = resolveDb();
        const searchProfile = resolveEffectiveSearchProfile(
          db,
          args.searchProfileId
        );
        return computeJobMatch({
          jobId: args.jobId,
          searchProfileId: searchProfile.id,
          db,
          sqlite: resolveSqlite(),
          now: options.now,
        });
      }),

    tailor_resume: async (args: {
      jobId: string;
      searchProfileId?: string;
      personaId?: string;
      mode?: "auto_or_ai" | "ai_required" | "deterministic";
      regenerate?: boolean;
    }) =>
      runAudited("tailor_resume", args, () =>
        createOrTailorResumeDraft({
          jobId: args.jobId,
          searchProfileId: args.searchProfileId,
          personaId: args.personaId,
          mode: args.mode,
          regenerate: args.regenerate,
          db: resolveDb(),
          now: options.now,
        })
      ),

    score_resume_ats: async (args: {
      resumeDraftId?: string;
      resumeText?: string;
      jobId?: string;
      includePdfCheck?: boolean;
    }) =>
      runAudited("score_resume_ats", args, async () => {
        const db = resolveDb();
        const pastedText = args.resumeText?.trim() ?? "";

        if (pastedText) {
          if (!args.jobId) {
            throw new McpToolGuardError(
              "VALIDATION_ERROR",
              "jobId is required when scoring pasted resumeText.",
              400
            );
          }
          const warning =
            "Pasted resume text was parsed into a temporary structured document and rendered to an in-memory PDF for the full parse-integrity audit. No draft was saved.";
          const result = await evaluateResumeDraftAts({
            doc: buildSyntheticResumeDocument(pastedText),
            jobId: args.jobId,
            includePdfCheck: args.includePdfCheck ?? true,
            db,
            now: options.now,
          });
          return {
            ...result,
            evaluationMode: "pasted_text" as const,
            warnings: [warning],
            parseWarnings: Array.from(
              new Set([...result.parseWarnings, warning])
            ),
          };
        }

        if (!args.resumeDraftId) {
          throw new McpToolGuardError(
            "VALIDATION_ERROR",
            "Provide either resumeDraftId or resumeText (max 60000 chars) to evaluate.",
            400
          );
        }

        const draft = getResumeDraftDetail(args.resumeDraftId, db);
        if (!draft) {
          throw new McpToolGuardError(
            "RESUME_NOT_FOUND",
            `Resume draft not found: ${args.resumeDraftId}`,
            404
          );
        }
        return {
          ...(await evaluateResumeDraftAts({
            draftId: draft.id,
            doc: draft.structuredContent,
            templateSettings: draft.templateSettings,
            jobId: draft.jobId,
            searchProfileId: draft.searchProfileId,
            includePdfCheck: args.includePdfCheck ?? false,
            db,
            now: options.now,
          })),
          evaluationMode: "resume_draft" as const,
        };
      }),

    refine_resume: async (args: {
      resumeDraftId: string;
      targetThreshold?: number;
      maxPasses?: number;
      instruction?: string;
      mode?: "auto_or_ai" | "ai_required" | "deterministic";
    }) =>
      runAudited("refine_resume", args, () =>
        refineResumeToAtsThreshold({
          resumeDraftId: args.resumeDraftId,
          targetThreshold: args.targetThreshold,
          maxPasses: args.maxPasses,
          instruction: args.instruction,
          mode: args.mode,
          db: resolveDb(),
          now: options.now,
        })
      ),

    update_resume_manually: async (args: {
      resumeDraftId: string;
      structuredContent?: unknown;
      templateSettings?: unknown;
      state?: "draft" | "reviewed" | "exported" | "archived";
    }) =>
      runAudited("update_resume_manually", args, () =>
        updateResumeDraft(
          args.resumeDraftId,
          {
            structuredContent: args.structuredContent,
            templateSettings: args.templateSettings,
            state: args.state,
          },
          resolveDb(),
          options.now
        )
      ),

    preview_resume_pdf: async (args: {
      resumeDraftId: string;
      paperSize?: "A4" | "Letter";
      versionId?: string;
    }) =>
      runAudited("preview_resume_pdf", args, async () => {
        const db = resolveDb();
        const draft = getResumeDraftDetail(args.resumeDraftId, db);
        if (!draft) {
          throw new McpToolGuardError(
            "RESUME_NOT_FOUND",
            `Resume draft not found: ${args.resumeDraftId}`,
            404
          );
        }
        const selectedVersion = args.versionId
          ? draft.versions.find((v) => v.id === args.versionId) ?? null
          : null;
        if (args.versionId && !selectedVersion) {
          throw new McpToolGuardError(
            "VERSION_NOT_FOUND",
            `Resume version not found: ${args.versionId}`,
            404
          );
        }
        const effectiveContent =
          selectedVersion?.structuredContent ?? draft.structuredContent;
        const effectiveSettings = ResumeTemplateSettingsSchema.parse({
          ...(selectedVersion?.templateSettings ?? draft.templateSettings),
          ...(args.paperSize ? { paperSize: args.paperSize } : {}),
        });
        const html = renderResumeHtml(effectiveContent, effectiveSettings, {
          title: `${effectiveContent.header.fullName} - ${draft.jobTitle}`,
        });
        const cacheKey = buildPreviewCacheKey({
          kind: "resume",
          html,
          paperSize: effectiveSettings.paperSize,
          templateSettings: effectiveSettings,
        });
        const result = await getOrRenderPreviewPdf({
          cacheKey,
          html,
          paperSize: effectiveSettings.paperSize,
          appDataDir: options.appDataDir,
        });
        return {
          resumeDraftId: draft.id,
          paperSize: effectiveSettings.paperSize,
          pageCount: result.extractAudit.pageCount,
          charCount: result.extractAudit.charCount,
          textPreview: result.extractAudit.textPreview,
          warnings: result.extractAudit.warnings,
          cached: result.cached,
          cacheKey: result.cacheKey,
        };
      }),

    export_resume: async (args: {
      resumeDraftId: string;
      format: ExportFormat;
      versionId?: string;
      paperSize?: "A4" | "Letter";
    }) =>
      runAudited("export_resume", args, async () => {
        const res = await exportResumeDocument({
          resumeDraftId: args.resumeDraftId,
          format: args.format,
          versionId: args.versionId,
          paperSize: args.paperSize,
          db: resolveDb(),
          appDataDir: options.appDataDir,
          now: options.now,
        });
        return {
          exportId: res.exportRecord.id,
          versionId: res.version.id,
          versionNumber: res.version.versionNumber,
          format: res.exportRecord.format,
          fileName: res.exportRecord.fileName,
          fileSizeBytes: res.exportRecord.fileSizeBytes,
          fileHash: res.exportRecord.fileHash,
          downloadUrl: res.downloadUrl,
        };
      }),

    generate_cover_letter: async (args: {
      jobId: string;
      searchProfileId?: string;
      applicationId?: string;
      tone?: "balanced" | "concise" | "direct";
      length?: "short" | "medium" | "detailed";
      mode?: "auto_or_ai" | "ai_required" | "deterministic";
    }) =>
      runAudited("generate_cover_letter", args, () =>
        generateAndSaveCoverLetter({
          jobId: args.jobId,
          searchProfileId: args.searchProfileId,
          applicationId: args.applicationId,
          tone: args.tone,
          length: args.length,
          mode: args.mode,
          db: resolveDb(),
          now: options.now,
        })
      ),

    export_cover_letter: async (args: {
      coverLetterId: string;
      format: ExportFormat;
    }) =>
      runAudited("export_cover_letter", args, async () => {
        const res = await exportCoverLetter({
          coverLetterId: args.coverLetterId,
          format: args.format,
          db: resolveDb(),
          appDataDir: options.appDataDir,
          now: options.now,
        });
        return {
          exportId: res.exportRecord.id,
          coverLetterId: res.coverLetter.id,
          format: res.exportRecord.format,
          fileName: res.exportRecord.fileName,
          fileSizeBytes: res.exportRecord.fileSizeBytes,
          fileHash: res.exportRecord.fileHash,
          downloadUrl: res.downloadUrl,
        };
      }),

    draft_application_answers: async (args: {
      jobId: string;
      searchProfileId?: string;
      applicationId?: string;
      promptKeys?: string[];
      customPrompt?: string;
      mode?: "auto_or_ai" | "ai_required" | "deterministic";
    }) =>
      runAudited("draft_application_answers", args, async () => {
        const res = await generateAndSaveApplicationAnswers({
          jobId: args.jobId,
          searchProfileId: args.searchProfileId,
          applicationId: args.applicationId,
          promptKeys: args.promptKeys,
          customPrompt: args.customPrompt,
          mode: args.mode,
          db: resolveDb(),
          now: options.now,
        });

        // Hard safety invariant: never return auto-filled text for sensitive prompts.
        const safeItems = res.items.map((item) => {
          const sensitive =
            item.requiresHumanInput ||
            item.requiresManualInput ||
            isSensitiveApplicationPrompt(item.promptText).sensitive;
          return {
            ...item,
            requiresHumanInput: sensitive,
            requiresManualInput: sensitive,
            answerText: sensitive ? "" : item.answerText,
          };
        });

        return {
          ...res,
          items: safeItems,
        };
      }),

    prepare_application: async (args: {
      jobId: string;
      searchProfileId?: string;
      resumeVersionId?: string;
      originalApplyUrl?: string;
      notes?: string;
      status?: string;
    }) =>
      runAudited("prepare_application", args, () => {
        if (args.status === "applied") {
          throw new McpToolGuardError(
            "CONFIRMATION_REQUIRED",
            "MCP tools cannot autonomously mark an application as applied. Human confirmation in the web UI is required.",
            403
          );
        }
        // Validate the requested status before touching the application so an
        // invalid call cannot create or mutate a prepared application.
        if (
          args.status !== undefined &&
          !APPLICATION_STATUSES.includes(args.status as ApplicationStatus)
        ) {
          throw new McpToolGuardError(
            "INVALID_APPLICATION_STATUS",
            `Invalid application status: ${args.status}`,
            400
          );
        }
        const db = resolveDb();
        const canonicalJob = resolveCanonicalJobRow(db, args.jobId);
        const searchProfile = resolveEffectiveSearchProfile(
          db,
          args.searchProfileId
        );
        const existingApp = db
          .select({ id: applications.id, status: applications.status })
          .from(applications)
          .where(
            and(
              eq(applications.jobId, canonicalJob.id),
              eq(applications.searchProfileId, searchProfile.id)
            )
          )
          .get();

        if (existingApp && existingApp.status === "applied") {
          throw new McpToolGuardError(
            "CONFIRMATION_REQUIRED",
            "Application is already marked as applied and cannot be reverted or modified via MCP.",
            403
          );
        }

        const detail = createOrPrepareApplication(
          {
            jobId: canonicalJob.id,
            searchProfileId: searchProfile.id,
            resumeVersionId: args.resumeVersionId,
            originalApplyUrl: args.originalApplyUrl,
            notes: args.notes,
          },
          db,
          options.now
        );

        if (args.status && args.status !== detail.status) {
          return transitionApplicationStatus(
            {
              applicationId: detail.id,
              newStatus: args.status as ApplicationStatus,
            },
            db,
            options.now
          );
        }

        return detail;
      }),

    mark_applied_blocked: async (args: {
      applicationId?: string;
      note?: string;
    }) =>
      runAudited("mark_applied_blocked", args, () => {
        throw new McpToolGuardError(
          "CONFIRMATION_REQUIRED",
          "Autonomous submission / marking an application as applied via MCP is blocked by policy. Confirm submission manually in the Applications UI.",
          403
        );
      }),

    list_applications: async (args: {
      status?: ApplicationStatus;
      searchProfileId?: string;
    }) =>
      runAudited("list_applications", args, () => ({
        ok: true,
        items: listApplications(resolveDb(), {
          status: args.status,
          searchProfileId: args.searchProfileId,
        }),
      })),
  };
}

function toToolSuccess(payload: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

function toToolError(err: unknown) {
  const code = resolveErrorCode(err);
  const rawMessage =
    err instanceof Error ? err.message : "MCP tool execution failed.";
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({
          ok: false,
          error: {
            code,
            message: redactPaths(redactString(rawMessage)),
          },
        }),
      },
    ],
  };
}

/**
 * Creates a configured `@modelcontextprotocol/sdk` `McpServer` with all V2 tools and resources.
 */
export function createMcpServer(options: PjcMcpContextOptions = {}): McpServer {
  const server = new McpServer({
    name: MCP_SERVER_NAME,
    version: MCP_SERVER_VERSION,
  });

  const handlers = createPjcMcpHandlers(options);
  const resolveDb = () => options.db ?? getDb();

  const wrap =
    <TArgs>(fn: (args: TArgs) => Promise<unknown>) =>
    async (args: TArgs) => {
      try {
        const result = await fn(args);
        return toToolSuccess(result);
      } catch (err) {
        return toToolError(err);
      }
    };

  server.registerTool(
    "list_personas",
    {
      description: "List enabled career personas configured in Master Profile.",
      inputSchema: z.object({
        includeDisabled: z.boolean().optional(),
      }),
    },
    wrap(async (args) => handlers.list_personas(args))
  );

  server.registerTool(
    "get_master_profile",
    {
      description:
        "Return the verified-only Master Career Profile (never returns unverified or rejected facts).",
      inputSchema: z.object({}),
    },
    wrap(async () => handlers.get_master_profile())
  );

  server.registerTool(
    "list_search_profiles",
    {
      description:
        "List search profiles with filters, target seniority, and current ATS settings.",
      inputSchema: z.object({}),
    },
    wrap(async () => handlers.list_search_profiles())
  );

  server.registerTool(
    "search_jobs",
    {
      description: "Search locally ingested jobs using keyword/FTS and filters.",
      inputSchema: z.object({
        q: z.string().optional(),
        searchProfileId: z.string().optional(),
        workplaceType: z
          .enum(["remote", "hybrid", "onsite", "unspecified"])
          .optional(),
        seniority: z.enum(CANONICAL_SENIORITIES).optional(),
        status: z.enum(JOB_STATUSES).optional(),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
      }),
    },
    wrap((args) => handlers.search_jobs(args))
  );

  server.registerTool(
    "get_job_detail",
    {
      description:
        "Retrieve full normalized job detail, requirements, and match breakdown.",
      inputSchema: z.object({
        jobId: z.string().min(1),
        searchProfileId: z.string().optional(),
      }),
    },
    wrap((args) => handlers.get_job_detail(args))
  );

  server.registerTool(
    "scan_related_jobs",
    {
      description:
        "Discover related career portals/ATS boards and ingest matching active jobs.",
      inputSchema: z.object({
        seedJobIds: z.array(z.string()).optional(),
        maxNewSources: z.number().int().min(1).max(50).optional(),
      }),
    },
    wrap((args) => handlers.scan_related_jobs(args))
  );

  server.registerTool(
    "import_job",
    {
      description: "Manually import a job description or safe public job URL.",
      inputSchema: z.object({
        title: z.string().optional(),
        companyName: z.string().optional(),
        descriptionText: z.string().optional(),
        canonicalUrl: z.string().optional(),
        applyUrl: z.string().optional(),
        locationText: z.string().optional(),
        workplaceType: z
          .enum(["remote", "hybrid", "onsite", "unspecified"])
          .optional(),
      }),
    },
    wrap((args) => handlers.import_job(args))
  );

  server.registerTool(
    "analyze_job",
    {
      description: "Analyze job requirements with deterministic/AI budget guard.",
      inputSchema: z.object({
        jobId: z.string().min(1),
        mode: z
          .enum(["auto_or_ai", "ai_required", "deterministic"])
          .optional(),
      }),
    },
    wrap((args) => handlers.analyze_job(args))
  );

  server.registerTool(
    "compute_job_match",
    {
      description: "Compute documented fit and ranking score for a job.",
      inputSchema: z.object({
        jobId: z.string().min(1),
        searchProfileId: z.string().optional(),
      }),
    },
    wrap((args) => handlers.compute_job_match(args))
  );

  server.registerTool(
    "tailor_resume",
    {
      description:
        "Create or retrieve a tailored, fact-grounded resume draft for a job.",
      inputSchema: z.object({
        jobId: z.string().min(1),
        searchProfileId: z.string().optional(),
        personaId: z.string().optional(),
        mode: z
          .enum(["auto_or_ai", "ai_required", "deterministic"])
          .optional(),
        regenerate: z.boolean().optional(),
      }),
    },
    wrap((args) => handlers.tailor_resume(args))
  );

  server.registerTool(
    "score_resume_ats",
    {
      description:
        "Evaluate a resume draft (resumeDraftId) or pasted resume text (resumeText + jobId) with the 4-stage ATS engine. Pasted text is evaluated structurally and is not persisted.",
      inputSchema: z.object({
        resumeDraftId: z.string().min(1).optional(),
        resumeText: z.string().trim().min(1).max(60_000).optional(),
        jobId: z.string().min(1).optional(),
        includePdfCheck: z.boolean().optional(),
      }),
    },
    wrap((args) => handlers.score_resume_ats(args))
  );

  server.registerTool(
    "refine_resume",
    {
      description:
        "Run bounded, zero-hallucination refinement passes toward the ATS threshold.",
      inputSchema: z.object({
        resumeDraftId: z.string().min(1),
        targetThreshold: z.number().min(50).max(95).optional(),
        maxPasses: z.number().int().min(1).max(5).optional(),
        instruction: z.string().optional(),
        mode: z
          .enum(["auto_or_ai", "ai_required", "deterministic"])
          .optional(),
      }),
    },
    wrap((args) => handlers.refine_resume(args))
  );

  server.registerTool(
    "update_resume_manually",
    {
      description:
        "Update structured resume content or template settings while preserving factuality.",
      inputSchema: z.object({
        resumeDraftId: z.string().min(1),
        structuredContent: z.unknown().optional(),
        templateSettings: z.unknown().optional(),
        state: z
          .enum(["draft", "reviewed", "exported", "archived"])
          .optional(),
      }),
    },
    wrap((args) => handlers.update_resume_manually(args))
  );

  server.registerTool(
    "preview_resume_pdf",
    {
      description:
        "Render and audit a resume PDF preview returning page count, char count, bounded extracted text, and warnings.",
      inputSchema: z.object({
        resumeDraftId: z.string().min(1),
        paperSize: PaperSizeSchema.optional(),
        versionId: z.string().optional(),
      }),
    },
    wrap((args) => handlers.preview_resume_pdf(args))
  );

  server.registerTool(
    "export_resume",
    {
      description:
        "Export an immutable resume version as docx, pdf, txt, or md.",
      inputSchema: z.object({
        resumeDraftId: z.string().min(1),
        format: z.enum(EXPORT_FORMATS),
        versionId: z.string().optional(),
        paperSize: PaperSizeSchema.optional(),
      }),
    },
    wrap((args) => handlers.export_resume(args))
  );

  server.registerTool(
    "generate_cover_letter",
    {
      description:
        "Generate a grounded cover letter draft using verified profile facts.",
      inputSchema: z.object({
        jobId: z.string().min(1),
        searchProfileId: z.string().optional(),
        applicationId: z.string().optional(),
        tone: z.enum(["balanced", "concise", "direct"]).optional(),
        length: z.enum(["short", "medium", "detailed"]).optional(),
        mode: z
          .enum(["auto_or_ai", "ai_required", "deterministic"])
          .optional(),
      }),
    },
    wrap((args) => handlers.generate_cover_letter(args))
  );

  server.registerTool(
    "export_cover_letter",
    {
      description: "Export a cover letter as docx, pdf, txt, or md.",
      inputSchema: z.object({
        coverLetterId: z.string().min(1),
        format: z.enum(EXPORT_FORMATS),
      }),
    },
    wrap((args) => handlers.export_cover_letter(args))
  );

  server.registerTool(
    "draft_application_answers",
    {
      description:
        "Draft evidence-backed answers; strictly blocks sensitive visa/work-auth/EEO questions with requiresHumanInput: true.",
      inputSchema: z.object({
        jobId: z.string().min(1),
        searchProfileId: z.string().optional(),
        applicationId: z.string().optional(),
        promptKeys: z.array(z.string()).optional(),
        customPrompt: z.string().optional(),
        mode: z
          .enum(["auto_or_ai", "ai_required", "deterministic"])
          .optional(),
      }),
    },
    wrap((args) => handlers.draft_application_answers(args))
  );

  server.registerTool(
    "prepare_application",
    {
      description:
        "Prepare or update an application record. Refuses autonomous transition to applied with CONFIRMATION_REQUIRED.",
      inputSchema: z.object({
        jobId: z.string().min(1),
        searchProfileId: z.string().optional(),
        resumeVersionId: z.string().optional(),
        originalApplyUrl: z.string().optional(),
        notes: z.string().optional(),
        status: z.string().optional(),
      }),
    },
    wrap((args) => handlers.prepare_application(args))
  );

  server.registerTool(
    "mark_applied_blocked",
    {
      description:
        "Guardrail tool: always refuses autonomous marking as applied (CONFIRMATION_REQUIRED).",
      inputSchema: z.object({
        applicationId: z.string().optional(),
        note: z.string().optional(),
      }),
    },
    wrap((args) => handlers.mark_applied_blocked(args))
  );

  server.registerTool(
    "list_applications",
    {
      description: "List applications filtered by pipeline status or search profile.",
      inputSchema: z.object({
        status: z.enum(APPLICATION_STATUSES).optional(),
        searchProfileId: z.string().optional(),
      }),
    },
    wrap((args) => handlers.list_applications(args))
  );

  // MCP Resources
  server.registerResource(
    "master-profile",
    "pjc://profile/master",
    {
      title: "Verified Master Career Profile",
      description: "Verified-only career facts, experiences, projects, and skills.",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(filterVerifiedMasterProfile(resolveDb()), null, 2),
        },
      ],
    })
  );

  server.registerResource(
    "persona-detail",
    new ResourceTemplate("pjc://personas/{slug}", {
      list: async () => {
        const personas = listPersonas(resolveDb()).filter((p) => p.enabled);
        return {
          resources: personas.map((p) => ({
            uri: `pjc://personas/${encodeURIComponent(p.slug)}`,
            name: p.name,
            mimeType: "application/json",
          })),
        };
      },
    }),
    {
      title: "Career Persona Detail",
      description: "Persona configuration and prioritized career items.",
      mimeType: "application/json",
    },
    async (uri, variables) => {
      const slug = String(variables.slug ?? "");
      const db = resolveDb();
      const row = db
        .select()
        .from(careerPersonas)
        .where(eq(careerPersonas.slug, slug))
        .get();
      const detail = row ? getPersonaDetail(row.id, db) : null;
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(detail ?? { error: "PERSONA_NOT_FOUND", slug }, null, 2),
          },
        ],
      };
    }
  );

  server.registerResource(
    "job-detail",
    new ResourceTemplate("pjc://jobs/{id}", { list: undefined }),
    {
      title: "Job Detail",
      description: "Canonical job record, requirements, and match summary.",
      mimeType: "application/json",
    },
    async (uri, variables) => {
      const id = String(variables.id ?? "");
      // Hydrate with the effective search profile so the drawer/badges reflect
      // the caller's profile instead of the first row of any profile.
      const searchProfile = resolveEffectiveSearchProfile(resolveDb());
      const detail = getJobDetail(id, resolveDb(), {
        searchProfileId: searchProfile.id,
      });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(detail ?? { error: "JOB_NOT_FOUND", id }, null, 2),
          },
        ],
      };
    }
  );

  server.registerResource(
    "resume-detail",
    new ResourceTemplate("pjc://resumes/{id}", { list: undefined }),
    {
      title: "Resume Draft",
      description: "Structured resume draft JSON and provenance metadata.",
      mimeType: "application/json",
    },
    async (uri, variables) => {
      const id = String(variables.id ?? "");
      const draft = getResumeDraftDetail(id, resolveDb());
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(draft ?? { error: "RESUME_NOT_FOUND", id }, null, 2),
          },
        ],
      };
    }
  );

  server.registerResource(
    "resume-rendered-html",
    new ResourceTemplate("pjc://resumes/{id}/rendered.html", { list: undefined }),
    {
      title: "Rendered Resume HTML",
      description: "ATS-safe rendered HTML for a resume draft.",
      mimeType: "text/html",
    },
    async (uri, variables) => {
      const id = String(variables.id ?? "");
      const draft = getResumeDraftDetail(id, resolveDb());
      const html = draft
        ? renderResumeHtml(draft.structuredContent, draft.templateSettings, {
            title: `${draft.structuredContent.header.fullName} - ${draft.jobTitle}`,
          })
        : "<html><body><p>Resume draft not found.</p></body></html>";
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/html",
            text: html,
          },
        ],
      };
    }
  );

  return server;
}

/**
 * Starts the MCP server over stdio (default mode for Claude Desktop / Cursor / CLI clients).
 */
export async function startMcpStdioServer(
  options: Omit<PjcMcpContextOptions, "transport"> = {}
): Promise<McpServer> {
  const server = createMcpServer({ ...options, transport: "stdio" });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  return server;
}

function readJsonRequestBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > MAX_HTTP_BODY_BYTES) {
        reject(new Error("Request body too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf-8").trim();
      if (!raw) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("Invalid JSON request body."));
      }
    });
    req.on("error", reject);
  });
}

function isAllowedLocalOrigin(
  originHeader: string | string[] | undefined
): boolean {
  if (originHeader === undefined) return true;
  const raw = Array.isArray(originHeader) ? originHeader[0] : originHeader;
  const match = ALLOWED_LOCAL_ORIGIN_RE.exec(raw.trim());
  if (!match) return false;
  const port = Number(match[2]);
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

/**
 * Starts the loopback-only Streamable HTTP MCP server on `127.0.0.1` with Bearer token auth.
 */
export async function startMcpHttpServer(
  options: Omit<PjcMcpContextOptions, "transport"> & { port?: number } = {}
): Promise<{ server: http.Server; port: number; host: string }> {
  // Avoid touching the database when an explicit port is supplied (the worker
  // supervisor already read settings and may race a maintenance close).
  const port =
    options.port ?? getSettings(options.db ?? getDb()).mcp.httpPort ?? 3105;
  const host = "127.0.0.1";

  // Ensure token exists before listening.
  ensureMcpToken(options.appDataDir);

  const httpServer = http.createServer(async (req, res) => {
    const hostHeader = (req.headers.host ?? "").trim();
    if (!ALLOWED_LOCAL_HOST_RE.test(hostHeader)) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: false,
          error: {
            code: "FORBIDDEN_HOST",
            message: "MCP HTTP server only accepts localhost or 127.0.0.1 Host headers.",
          },
        })
      );
      return;
    }

    if (!isAllowedLocalOrigin(req.headers.origin)) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: false,
          error: {
            code: "FORBIDDEN_ORIGIN",
            message:
              "MCP HTTP server rejects requests with non-local Origin headers.",
          },
        })
      );
      return;
    }

    if (!validateMcpBearerToken(req.headers.authorization, options.appDataDir)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: false,
          error: {
            code: "UNAUTHORIZED",
            message: "Missing or invalid Bearer token.",
          },
        })
      );
      return;
    }

    let reqUrl: URL;
    try {
      reqUrl = new URL(req.url ?? "/", `http://${host}:${port}`);
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: false,
          error: {
            code: "INVALID_URL",
            message: "Malformed request URL.",
          },
        })
      );
      return;
    }
    if (reqUrl.pathname !== "/mcp") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: false,
          error: { code: "NOT_FOUND", message: "Use /mcp endpoint." },
        })
      );
      return;
    }

    let parsedBody: unknown;
    try {
      parsedBody = await readJsonRequestBody(req);
    } catch (err) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: false,
          error: {
            code: "INVALID_JSON",
            message: err instanceof Error ? err.message : "Invalid body.",
          },
        })
      );
      return;
    }

    const mcpServer = createMcpServer({ ...options, transport: "http" });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    res.on("close", () => {
      void transport.close();
      void mcpServer.close();
    });

    try {
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, parsedBody);
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: false,
            error: {
              code: "MCP_HTTP_ERROR",
              message: err instanceof Error ? redactPaths(redactString(err.message)) : "MCP error.",
            },
          })
        );
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(port, host, () => {
      httpServer.off("error", reject);
      resolve();
    });
  });

  return { server: httpServer, port, host };
}
