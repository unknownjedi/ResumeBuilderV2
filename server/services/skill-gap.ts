import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  normalizeSkillTerm,
  expandSkillAliases,
} from "../ai/workflows/analyze-job";
import { getDb, type AppDatabase } from "../db/client";
import { skills as careerSkills } from "../db/schema/career";
import {
  jobRequirements,
  jobs,
  matchRuns,
  searchProfiles,
  searchProfileSkills,
} from "../db/schema/jobs";
import { normalizeSkillKey } from "./profile";

export class SkillGapServiceError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = "SkillGapServiceError";
    this.code = code;
    this.status = status;
  }
}

export interface SkillGapSampleJob {
  id: string;
  title: string;
  companyName: string;
}

export interface SkillGapCoveredSkill {
  skill: string;
  display: string;
  count: number;
  share: number;
}

export interface SkillGapItem {
  skill: string;
  display: string;
  count: number;
  frequency: number;
  weightedScore: number;
  sampleJobTitles: string[];
  sampleJobs: SkillGapSampleJob[];
}

export interface SkillGapLearnNextItem {
  rank: number;
  skill: string;
  display: string;
  score: number;
  reason: string;
}

export interface SkillGapReport {
  searchProfileId: string;
  generatedAt: string;
  totalJobsConsidered: number;
  totalRequirementsAnalyzed: number;
  jobSource: "match_runs" | "title_fallback" | "mixed" | "empty";
  coveredSkills: SkillGapCoveredSkill[];
  gaps: SkillGapItem[];
  learnNext: SkillGapLearnNextItem[];
}

const PRIORITY_WEIGHT: Record<string, number> = {
  must_have: 3,
  preferred: 2,
  responsibility: 1,
  unspecified: 1,
};

function safeParseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === "string")
      : [];
  } catch {
    return [];
  }
}

function titleTokens(title: string): string[] {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9+#.\s]/g, " ")
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length >= 3);
}

function matchesTargetTitle(
  jobTitle: string,
  targetTitles: readonly string[]
): boolean {
  const jobLower = jobTitle.toLowerCase();
  const jobTokens = new Set(titleTokens(jobTitle));
  for (const target of targetTitles) {
    const targetLower = target.trim().toLowerCase();
    if (!targetLower) continue;
    if (jobLower.includes(targetLower)) return true;
    const overlap = titleTokens(targetLower).filter((token) => jobTokens.has(token));
    if (overlap.length >= 2) return true;
  }
  return false;
}

function canonicalGapKey(term: string): string {
  return normalizeSkillTerm(term) || normalizeSkillKey(term) || term.trim().toLowerCase();
}

function pickDisplay(term: string): string {
  const trimmed = term.trim();
  if (!trimmed) return "Unnamed skill";
  return trimmed.length > 60 ? `${trimmed.slice(0, 57)}...` : trimmed;
}

function addAliases(target: Set<string>, term: string, extra: string[]): void {
  for (const alias of expandSkillAliases(term, extra)) {
    target.add(alias);
  }
  const key = normalizeSkillKey(term);
  if (key) target.add(key);
}

/**
 * Aggregates job requirements across eligible open jobs for a search profile.
 * Eligible jobs are those with a stored match run on the profile, falling back
 * to jobs whose titles match the profile's target titles when matches are sparse.
 */
export function getSkillGapReport(
  searchProfileId: string,
  db: AppDatabase = getDb()
): SkillGapReport {
  const profile = db
    .select()
    .from(searchProfiles)
    .where(eq(searchProfiles.id, searchProfileId))
    .get();
  if (!profile) {
    throw new SkillGapServiceError(
      "SEARCH_PROFILE_NOT_FOUND",
      404,
      `Search profile not found: ${searchProfileId}`
    );
  }

  const targetTitles = safeParseStringArray(profile.targetTitlesJson);
  const profileSkillRows = db
    .select()
    .from(searchProfileSkills)
    .where(eq(searchProfileSkills.searchProfileId, searchProfileId))
    .all();

  const coveredAliases = new Set<string>();
  for (const skill of profileSkillRows) {
    if (skill.preference === "excluded") continue;
    addAliases(coveredAliases, skill.displayLabel, safeParseStringArray(skill.aliasesJson));
  }
  for (const skill of db.select().from(careerSkills).all()) {
    // Only user-verified skills count as real coverage. Rejected/archived skills
    // are explicitly not part of the candidate's background, and unverified
    // (needs_review) skills must not hide a real gap either.
    if (skill.verificationStatus !== "verified") {
      continue;
    }
    addAliases(
      coveredAliases,
      skill.canonicalName,
      safeParseStringArray(skill.aliasesJson)
    );
  }

  const matchRows = db
    .select({
      jobId: matchRuns.jobId,
      hardFilterPassed: matchRuns.hardFilterPassed,
    })
    .from(matchRuns)
    .where(eq(matchRuns.searchProfileId, searchProfileId))
    .all();

  const matchedJobIds = Array.from(
    new Set(matchRows.filter((row) => row.hardFilterPassed).map((row) => row.jobId))
  );

  const openJobs = db
    .select({
      id: jobs.id,
      title: jobs.title,
      companyName: jobs.companyName,
    })
    .from(jobs)
    .where(and(eq(jobs.status, "open"), isNull(jobs.mergedIntoJobId)))
    .all();

  const jobsById = new Map(openJobs.map((job) => [job.id, job]));
  const eligibleJobs = new Map<string, { id: string; title: string; companyName: string }>();

  for (const jobId of matchedJobIds) {
    const job = jobsById.get(jobId);
    if (job) eligibleJobs.set(job.id, job);
  }

  let source: SkillGapReport["jobSource"] =
    eligibleJobs.size > 0 ? "match_runs" : "empty";

  if (eligibleJobs.size < 3 && targetTitles.length > 0) {
    for (const job of openJobs) {
      if (eligibleJobs.size >= 200) break;
      if (matchesTargetTitle(job.title, targetTitles)) {
        eligibleJobs.set(job.id, job);
      }
    }
    if (eligibleJobs.size > 0) {
      source =
        matchedJobIds.length > 0 && eligibleJobs.size > matchedJobIds.length
          ? "mixed"
          : "title_fallback";
    }
  }

  const jobIds = Array.from(eligibleJobs.keys());
  const requirementRows =
    jobIds.length > 0
      ? db
          .select()
          .from(jobRequirements)
          .where(inArray(jobRequirements.jobId, jobIds))
          .all()
      : [];
  // Orphaned overrides are no longer part of the requirement set the user sees
  // on the job detail, so they must not influence the gap report either.
  const rows = requirementRows.filter(
    (requirement) => requirement.overrideState !== "orphaned"
  );

  const totalJobsConsidered = eligibleJobs.size;
  const totalRequirementsAnalyzed = rows.length;

  interface Aggregate {
    key: string;
    display: string;
    count: number;
    weightedScore: number;
    jobs: Map<string, SkillGapSampleJob>;
    jobWeights: Map<string, number>;
    covered: boolean;
  }

  const aggregates = new Map<string, Aggregate>();

  for (const requirement of rows) {
    if (requirement.category !== "skill") continue;
    const term =
      requirement.normalizedSkill?.trim() ||
      requirement.requirementKey?.trim() ||
      requirement.requirementText?.trim() ||
      "";
    if (!term) continue;

    const key = canonicalGapKey(term);
    if (!key) continue;

    const job = eligibleJobs.get(requirement.jobId);
    if (!job) continue;

    const aliases = expandSkillAliases(term);
    const isDeclined =
      requirement.candidateResponse === "candidate_confirms_does_not_have";
    const isCovered =
      !isDeclined &&
      (coveredAliases.has(key) || aliases.some((alias) => coveredAliases.has(alias)));

    let aggregate = aggregates.get(key);
    if (!aggregate) {
      aggregate = {
        key,
        display: pickDisplay(
          requirement.normalizedSkill?.trim() || requirement.requirementText || term
        ),
        count: 0,
        weightedScore: 0,
        jobs: new Map(),
        jobWeights: new Map(),
        covered: isCovered,
      };
      aggregates.set(key, aggregate);
    } else if (!aggregate.covered && isCovered) {
      aggregate.covered = true;
    }

    // Frequency is "share of matching jobs", so a job that mentions the same
    // skill in several requirement rows is only counted once.
    const effectivePriority =
      requirement.userPriorityOverride ?? requirement.priority;
    const weight =
      PRIORITY_WEIGHT[effectivePriority] ?? PRIORITY_WEIGHT.unspecified;
    const previousWeight = aggregate.jobWeights.get(job.id);
    if (previousWeight === undefined) {
      aggregate.jobWeights.set(job.id, weight);
      aggregate.count += 1;
      aggregate.weightedScore += weight;
      aggregate.jobs.set(job.id, job);
    } else if (weight > previousWeight) {
      aggregate.jobWeights.set(job.id, weight);
      aggregate.weightedScore += weight - previousWeight;
    }
  }

  const coveredSkills: SkillGapCoveredSkill[] = [];
  const gaps: SkillGapItem[] = [];

  for (const aggregate of aggregates.values()) {
    const sampleJobs = Array.from(aggregate.jobs.values()).slice(0, 3);
    const frequency =
      totalJobsConsidered > 0
        ? Number((aggregate.count / totalJobsConsidered).toFixed(3))
        : 0;

    if (aggregate.covered) {
      coveredSkills.push({
        skill: aggregate.key,
        display: aggregate.display,
        count: aggregate.count,
        share: frequency,
      });
    } else {
      gaps.push({
        skill: aggregate.key,
        display: aggregate.display,
        count: aggregate.count,
        frequency,
        weightedScore: Number(aggregate.weightedScore.toFixed(2)),
        sampleJobTitles: sampleJobs.map((job) => job.title),
        sampleJobs,
      });
    }
  }

  coveredSkills.sort((a, b) => b.count - a.count || a.display.localeCompare(b.display));
  gaps.sort(
    (a, b) =>
      b.weightedScore - a.weightedScore ||
      b.count - a.count ||
      a.display.localeCompare(b.display)
  );

  const learnNext: SkillGapLearnNextItem[] = gaps.slice(0, 8).map((gap, index) => ({
    rank: index + 1,
    skill: gap.skill,
    display: gap.display,
    score: gap.weightedScore,
    reason: `Requested by ${gap.count} of ${totalJobsConsidered} matching job${
      totalJobsConsidered === 1 ? "" : "s"
    }${gap.sampleJobTitles.length > 0 ? `, e.g. ${gap.sampleJobTitles[0]}` : ""}.`,
  }));

  return {
    searchProfileId,
    generatedAt: new Date().toISOString(),
    totalJobsConsidered,
    totalRequirementsAnalyzed,
    jobSource: totalJobsConsidered === 0 ? "empty" : source,
    coveredSkills,
    gaps,
    learnNext,
  };
}
