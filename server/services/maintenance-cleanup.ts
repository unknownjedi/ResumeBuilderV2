import { eq, isNotNull } from "drizzle-orm";
import {
  canonicalizeApplicationPromptKey,
} from "../ai/workflows/generate-materials";
import { getDb, type AppDatabase } from "../db/client";
import {
  applicationAnswers,
  applications,
} from "../db/schema/applications";
import { jobs, userJobStates } from "../db/schema/jobs";
import {
  deriveRoleCoreTokens,
  matchesRoleKeywords,
} from "./discovery";
import { setUserJobState } from "./jobs";
import { listSearchProfiles, type SearchProfileRecord } from "./search-profiles";

export class LegacyCleanupError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = "LegacyCleanupError";
    this.code = code;
    this.status = status;
  }
}

export interface LegacyCleanupJobSample {
  jobId: string;
  title: string;
  companyName: string;
}

export interface LegacyCleanupPreview {
  searchProfileId: string;
  searchProfileName: string;
  irrelevantDiscoveredJobCount: number;
  irrelevantDiscoveredJobs: LegacyCleanupJobSample[];
  duplicateAnswerCount: number;
}

export interface LegacyCleanupResult extends LegacyCleanupPreview {
  dismissedJobCount: number;
  deletedAnswerCount: number;
}

function resolveProfile(
  db: AppDatabase,
  searchProfileId?: string | null
): SearchProfileRecord {
  const profiles = listSearchProfiles(db);
  const profile = searchProfileId
    ? profiles.find((p) => p.id === searchProfileId)
    : profiles.find((p) => p.isDefault && p.enabled) ??
      profiles.find((p) => p.enabled) ??
      profiles[0];
  if (!profile) {
    throw new LegacyCleanupError(
      "SEARCH_PROFILE_NOT_FOUND",
      404,
      "Create a search profile before cleaning up discovered jobs."
    );
  }
  return profile;
}

function normalizeAnswerTextKey(promptText: string): string {
  return promptText
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

interface DuplicateAnswerGroup {
  keepId: string;
  duplicateIds: string[];
}

function findDuplicateAnswerGroups(db: AppDatabase): DuplicateAnswerGroup[] {
  const rows = db.select().from(applicationAnswers).all();
  const groups = new Map<
    string,
    Array<(typeof applicationAnswers.$inferSelect)>
  >();

  for (const row of rows) {
    const key = [
      row.jobId,
      row.searchProfileId,
      canonicalizeApplicationPromptKey(row.promptKey),
      normalizeAnswerTextKey(row.promptText),
    ].join("\u0000");
    const existing = groups.get(key);
    if (existing) {
      existing.push(row);
    } else {
      groups.set(key, [row]);
    }
  }

  const result: DuplicateAnswerGroup[] = [];
  for (const group of groups.values()) {
    if (group.length <= 1) continue;
    const sorted = [...group].sort((a, b) => {
      const aFilled = a.answerText.trim().length > 0;
      const bFilled = b.answerText.trim().length > 0;
      if (aFilled !== bFilled) return aFilled ? -1 : 1;
      const aTime = Date.parse(a.updatedAt || a.createdAt);
      const bTime = Date.parse(b.updatedAt || b.createdAt);
      if (Number.isFinite(aTime) && Number.isFinite(bTime) && aTime !== bTime) {
        return bTime - aTime;
      }
      return b.createdAt.localeCompare(a.createdAt);
    });
    const [keep, ...duplicates] = sorted;
    if (keep) {
      result.push({
        keepId: keep.id,
        duplicateIds: duplicates.map((row) => row.id),
      });
    }
  }
  return result;
}

function findIrrelevantDiscoveredJobs(
  db: AppDatabase,
  profile: SearchProfileRecord
): LegacyCleanupJobSample[] {
  const discovered = db
    .select({
      id: jobs.id,
      title: jobs.title,
      companyName: jobs.companyName,
      descriptionText: jobs.descriptionText,
      discoveryScanId: jobs.discoveryScanId,
    })
    .from(jobs)
    .where(isNotNull(jobs.discoveryScanId))
    .all();

  if (discovered.length === 0) return [];

  const existingStates = db
    .select({ jobId: userJobStates.jobId })
    .from(userJobStates)
    .all();
  const hasUserState = new Set(existingStates.map((row) => row.jobId));

  const appliedJobIds = new Set(
    db
      .select({ jobId: applications.jobId })
      .from(applications)
      .all()
      .map((row) => row.jobId)
  );

  const targetTitles = [...profile.targetTitles, ...profile.titleAliases];
  const roleCoreTokens = deriveRoleCoreTokens(targetTitles);

  return discovered
    .filter((row) => {
      if (!row.discoveryScanId) return false;
      if (hasUserState.has(row.id)) return false;
      if (appliedJobIds.has(row.id)) return false;
      if (targetTitles.length === 0) return false;
      return !matchesRoleKeywords(
        {
          title: row.title,
          descriptionText: row.descriptionText,
          tags: [],
        },
        {
          keywords: [],
          targetTitles,
          roleCoreTokens,
        }
      );
    })
    .slice(0, 200)
    .map((row) => ({
      jobId: row.id,
      title: row.title,
      companyName: row.companyName,
    }));
}

/**
 * Previews non-destructive cleanup of legacy discovery noise and duplicate
 * application-answer rows. Discovery jobs are only listed when they have no
 * user state and no application; saved/applied jobs are never touched.
 */
export function previewLegacyCleanup(options?: {
  searchProfileId?: string | null;
  db?: AppDatabase;
}): LegacyCleanupPreview {
  const db = options?.db ?? getDb();
  const profile = resolveProfile(db, options?.searchProfileId);
  const irrelevant = findIrrelevantDiscoveredJobs(db, profile);
  const duplicateGroups = findDuplicateAnswerGroups(db);
  return {
    searchProfileId: profile.id,
    searchProfileName: profile.name,
    irrelevantDiscoveredJobCount: irrelevant.length,
    irrelevantDiscoveredJobs: irrelevant.slice(0, 25),
    duplicateAnswerCount: duplicateGroups.reduce(
      (sum, group) => sum + group.duplicateIds.length,
      0
    ),
  };
}

/**
 * Applies the previewed cleanup. Legacy irrelevant discovered jobs are marked
 * `dismissed` for the selected profile (reversible in Discover), and older
 * duplicate application answers are deleted while keeping the best-filled row.
 */
export function applyLegacyCleanup(options?: {
  searchProfileId?: string | null;
  db?: AppDatabase;
}): LegacyCleanupResult {
  const db = options?.db ?? getDb();
  const profile = resolveProfile(db, options?.searchProfileId);
  const irrelevant = findIrrelevantDiscoveredJobs(db, profile);
  const duplicateGroups = findDuplicateAnswerGroups(db);

  let dismissedJobCount = 0;
  for (const job of irrelevant) {
    setUserJobState(
      {
        jobId: job.jobId,
        searchProfileId: profile.id,
        state: "dismissed",
        notes: "Auto-filtered legacy discovery noise",
      },
      db
    );
    dismissedJobCount += 1;
  }

  let deletedAnswerCount = 0;
  for (const group of duplicateGroups) {
    for (const id of group.duplicateIds) {
      const result = db
        .delete(applicationAnswers)
        .where(eq(applicationAnswers.id, id))
        .run();
      if (result.changes > 0) deletedAnswerCount += 1;
    }
  }

  return {
    searchProfileId: profile.id,
    searchProfileName: profile.name,
    irrelevantDiscoveredJobCount: irrelevant.length,
    irrelevantDiscoveredJobs: irrelevant.slice(0, 25),
    duplicateAnswerCount: groupCount(duplicateGroups),
    dismissedJobCount,
    deletedAnswerCount,
  };
}

function groupCount(groups: DuplicateAnswerGroup[]): number {
  return groups.reduce((sum, group) => sum + group.duplicateIds.length, 0);
}
