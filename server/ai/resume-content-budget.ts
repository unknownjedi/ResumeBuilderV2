import { estimateResumePages } from "../../shared/resume-pages";
import type { jobRequirements, jobs } from "../db/schema/jobs";
import type { SkillRecord } from "../services/profile";
import type { SearchProfileRecord } from "../services/search-profiles";
import type {
  ResumeBullet,
  ResumeSection,
  ResumeSectionEntry,
  ResumeSkillGroup,
  ResumeTemplateSettings,
  StructuredResumeDocument,
} from "./schemas/resume-generation";
import {
  buildRelevanceContext,
  scoreSkill,
  scoreTextOverlap,
  type JobRelevanceContext,
} from "./relevance";

/**
 * Deterministic, factuality-safe content selection for tailored resumes.
 *
 * Selection only ever removes or reorders verified facts. It never rewrites
 * claim text, so every retained bullet still cites its original evidence.
 * The goal is a focused, job-relevant resume within a page budget instead of a
 * full master-resume dump with reordered sections.
 */

export type ResumePagePreference =
  | "1_page"
  | "2_pages"
  | "auto"
  | null
  | undefined;

export interface ResumeContentBudget {
  maxExperiences: number;
  currentRoleBullets: number;
  otherRoleBullets: number;
  maxProjects: number;
  projectBullets: number;
  maxSkillItems: number;
  maxAchievementBullets: number;
}

const ONE_PAGE_BUDGET: ResumeContentBudget = {
  maxExperiences: 3,
  currentRoleBullets: 3,
  otherRoleBullets: 2,
  maxProjects: 2,
  projectBullets: 2,
  maxSkillItems: 14,
  maxAchievementBullets: 2,
};

const TWO_PAGE_BUDGET: ResumeContentBudget = {
  maxExperiences: 4,
  currentRoleBullets: 4,
  otherRoleBullets: 3,
  maxProjects: 3,
  projectBullets: 2,
  maxSkillItems: 20,
  maxAchievementBullets: 3,
};

const TIGHT_BUDGET: ResumeContentBudget = {
  maxExperiences: 3,
  currentRoleBullets: 3,
  otherRoleBullets: 2,
  maxProjects: 2,
  projectBullets: 1,
  maxSkillItems: 12,
  maxAchievementBullets: 2,
};

const MINIMAL_BUDGET: ResumeContentBudget = {
  maxExperiences: 2,
  currentRoleBullets: 2,
  otherRoleBullets: 2,
  maxProjects: 1,
  projectBullets: 1,
  maxSkillItems: 10,
  maxAchievementBullets: 1,
};

const BARE_BUDGET: ResumeContentBudget = {
  maxExperiences: 2,
  currentRoleBullets: 2,
  otherRoleBullets: 1,
  maxProjects: 1,
  projectBullets: 1,
  maxSkillItems: 8,
  maxAchievementBullets: 0,
};

const FIT_PLANS: ResumeContentBudget[] = [
  TIGHT_BUDGET,
  MINIMAL_BUDGET,
  BARE_BUDGET,
];

export function resolveResumePageLimit(
  preference: ResumePagePreference
): 1 | 2 {
  return preference === "1_page" ? 1 : 2;
}

export function resolveResumeContentBudget(
  preference: ResumePagePreference
): ResumeContentBudget {
  return resolveResumePageLimit(preference) === 1
    ? ONE_PAGE_BUDGET
    : TWO_PAGE_BUDGET;
}

interface ContentSelectionParams {
  document: StructuredResumeDocument;
  job: typeof jobs.$inferSelect | null | undefined;
  requirements: Array<typeof jobRequirements.$inferSelect>;
  searchProfile: SearchProfileRecord | null;
  skills?: SkillRecord[];
  budget: ResumeContentBudget;
}

function scoreSkillName(
  item: { factId: string; name: string },
  ctx: JobRelevanceContext,
  skillById: Map<string, SkillRecord>
): number {
  const skill = skillById.get(item.factId);
  if (skill) return scoreSkill(skill, ctx);
  return scoreTextOverlap(item.name, ctx);
}

function isUserLockedBullet(bullet: ResumeBullet): boolean {
  return (
    bullet.userEditedState === "user_edited" ||
    bullet.userEditedState === "user_verified"
  );
}

function renumberBullets(bullets: ResumeBullet[]): ResumeBullet[] {
  return bullets.map((bullet, index) => ({ ...bullet, sortOrder: index }));
}

function trimBullets(
  bullets: ResumeBullet[],
  limit: number,
  ctx: JobRelevanceContext
): ResumeBullet[] {
  if (bullets.length === 0) return [];
  // User-locked claims are never removed by page-budget fitting. When the
  // budget cannot accommodate them we keep every locked bullet and report the
  // over-budget document instead of silently dropping user-authored content.
  const locked = bullets.filter(isUserLockedBullet);
  const generated = bullets.filter((bullet) => !isUserLockedBullet(bullet));
  if (limit <= 0) return renumberBullets(locked);
  const remaining = Math.max(0, Math.max(1, limit) - locked.length);
  const rankedGenerated = generated
    .map((bullet, index) => ({
      bullet,
      index,
      score: scoreTextOverlap(bullet.text, ctx),
    }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, remaining)
    .map(({ bullet }) => bullet);
  return renumberBullets([...locked, ...rankedGenerated]);
}

function selectExperienceEntries(
  entries: ResumeSectionEntry[],
  budget: ResumeContentBudget,
  ctx: JobRelevanceContext
): ResumeSectionEntry[] {
  const maxEntries = Math.max(1, budget.maxExperiences);
  // Entries are identified by position in the source document; any entry
  // carrying a user-locked bullet must survive the entry-count budget too.
  const selected = entries.filter(
    (entry, index) =>
      index < maxEntries || entry.bullets.some(isUserLockedBullet)
  );
  return selected.map((entry) => {
    const isCurrent = /present/i.test(entry.dateRange ?? "");
    const limit = isCurrent
      ? budget.currentRoleBullets
      : budget.otherRoleBullets;
    return {
      ...entry,
      bullets: trimBullets(entry.bullets, limit, ctx),
    };
  });
}

function selectProjectEntries(
  entries: ResumeSectionEntry[],
  budget: ResumeContentBudget,
  ctx: JobRelevanceContext
): ResumeSectionEntry[] {
  if (budget.maxProjects <= 0) {
    return entries.filter((entry) =>
      entry.bullets.some(isUserLockedBullet)
    ).map((entry) => ({
      ...entry,
      bullets: trimBullets(entry.bullets, 0, ctx),
    }));
  }
  return entries
    .filter(
      (entry, index) =>
        index < budget.maxProjects || entry.bullets.some(isUserLockedBullet)
    )
    .map((entry) => ({
      ...entry,
      bullets: trimBullets(entry.bullets, budget.projectBullets, ctx),
    }));
}

function selectSkillGroups(
  groups: ResumeSkillGroup[],
  budget: ResumeContentBudget,
  ctx: JobRelevanceContext,
  skillById: Map<string, SkillRecord>
): ResumeSkillGroup[] {
  const maxItems = Math.max(0, budget.maxSkillItems);
  if (maxItems === 0) return [];

  const candidates = groups.flatMap((group) =>
    group.items.map((item, index) => ({
      item,
      groupId: group.id,
      index,
      score: scoreSkillName(item, ctx, skillById),
    }))
  );
  if (candidates.length === 0) return [];

  candidates.sort((a, b) => b.score - a.score || a.index - b.index);
  const keptIds = new Set(
    candidates.slice(0, maxItems).map((candidate) => candidate.item.factId)
  );
  const scoreByFactId = new Map(
    candidates.map((candidate) => [candidate.item.factId, candidate.score])
  );

  return groups
    .map((group) => ({
      ...group,
      items: group.items
        .filter((item) => keptIds.has(item.factId))
        .sort(
          (a, b) =>
            (scoreByFactId.get(b.factId) ?? 0) -
              (scoreByFactId.get(a.factId) ?? 0) ||
            a.name.localeCompare(b.name)
        ),
    }))
    .filter((group) => group.items.length > 0);
}

function selectAchievementSection(
  section: ResumeSection,
  budget: ResumeContentBudget,
  ctx: JobRelevanceContext
): ResumeSection | null {
  const allBullets = section.entries.flatMap((entry) => entry.bullets);
  const kept = trimBullets(allBullets, budget.maxAchievementBullets, ctx);
  if (kept.length === 0) return null;

  const baseEntry: ResumeSectionEntry = section.entries[0] ?? {
    id: "entry-achievements-1",
    heading: "Key Highlights",
    subheading: null,
    location: null,
    dateRange: null,
    sortOrder: 0,
    bullets: [],
  };

  return {
    ...section,
    entries: [{ ...baseEntry, bullets: kept }],
  };
}

function entryHasRenderedContent(entry: ResumeSectionEntry): boolean {
  return Boolean(
    entry.heading?.trim() ||
      entry.subheading?.trim() ||
      entry.location?.trim() ||
      entry.dateRange?.trim() ||
      entry.bullets.length > 0
  );
}

function sectionHasContent(section: ResumeSection): boolean {
  return (
    Boolean(section.summaryText?.trim()) ||
    section.entries.some(entryHasRenderedContent) ||
    section.skillGroups.some((group) => group.items.length > 0)
  );
}

export function applyResumeContentBudget(
  params: ContentSelectionParams
): StructuredResumeDocument {
  const { document, job, requirements, searchProfile, skills, budget } = params;
  const ctx = buildRelevanceContext(job, requirements, searchProfile);
  const skillById = new Map((skills ?? []).map((skill) => [skill.id, skill]));

  const sections = document.sections
    .map((section) => {
      switch (section.type) {
        case "experience":
          return {
            ...section,
            entries: selectExperienceEntries(section.entries, budget, ctx),
          };
        case "projects":
          return {
            ...section,
            entries: selectProjectEntries(section.entries, budget, ctx),
          };
        case "skills":
          return {
            ...section,
            skillGroups: selectSkillGroups(
              section.skillGroups,
              budget,
              ctx,
              skillById
            ),
          };
        case "achievements": {
          const selected = selectAchievementSection(section, budget, ctx);
          return selected;
        }
        default:
          return section;
      }
    })
    .filter((section): section is ResumeSection => section !== null)
    .filter(sectionHasContent)
    .map((section, index) => ({ ...section, sortOrder: index }));

  return {
    ...document,
    sections,
  };
}

export interface FitResumeToPageBudgetParams {
  document: StructuredResumeDocument;
  job: typeof jobs.$inferSelect | null | undefined;
  requirements: Array<typeof jobRequirements.$inferSelect>;
  searchProfile: SearchProfileRecord | null;
  skills?: SkillRecord[];
  templateSettings: ResumeTemplateSettings;
  pagePreference?: ResumePagePreference;
}

/**
 * Trims a resume to at most one or two estimated pages, escalating through
 * tighter content budgets only when the previous budget still overflows.
 */
export function fitResumeToPageBudget(
  params: FitResumeToPageBudgetParams
): StructuredResumeDocument {
  const {
    document,
    job,
    requirements,
    searchProfile,
    skills,
    templateSettings,
    pagePreference,
  } = params;
  const pageLimit = resolveResumePageLimit(pagePreference);
  const baseBudget = resolveResumeContentBudget(pagePreference);

  let best = applyResumeContentBudget({
    document,
    job,
    requirements,
    searchProfile,
    skills,
    budget: baseBudget,
  });
  let bestPages = estimateResumePages(best, templateSettings);
  if (bestPages <= pageLimit) return best;

  for (const budget of FIT_PLANS) {
    const candidate = applyResumeContentBudget({
      document,
      job,
      requirements,
      searchProfile,
      skills,
      budget,
    });
    const pages = estimateResumePages(candidate, templateSettings);
    if (pages < bestPages) {
      best = candidate;
      bestPages = pages;
    }
    if (pages <= pageLimit) return candidate;
  }

  return best;
}

/**
 * Returns the per-entry bullet cap used by the active budget so callers can
 * clamp AI-rewritten bullets before they inflate the document.
 */
export function bulletLimitForEntry(
  entry: ResumeSectionEntry,
  budget: ResumeContentBudget,
  sectionType: ResumeSection["type"]
): number {
  if (sectionType === "projects") return Math.max(1, budget.projectBullets);
  if (sectionType === "experience") {
    return /present/i.test(entry.dateRange ?? "")
      ? Math.max(1, budget.currentRoleBullets)
      : Math.max(1, budget.otherRoleBullets);
  }
  return Math.max(1, budget.otherRoleBullets);
}
