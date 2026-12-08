import type { jobRequirements, jobs } from "../db/schema/jobs";
import { normalizeSkillKey, type SkillRecord } from "../services/profile";
import type { SearchProfileRecord } from "../services/search-profiles";

/**
 * Job-relevance helpers shared by deterministic resume synthesis and the
 * content selection budget. These only score existing verified facts; they
 * never introduce new claims.
 */
export interface JobRelevanceContext {
  targetSkillKeys: Set<string>;
  preferredSkillKeys: Set<string>;
  excludedSkillKeys: Set<string>;
  keywords: Set<string>;
}

export type RelevanceJobRow = typeof jobs.$inferSelect | null | undefined;
export type RelevanceRequirementRow = typeof jobRequirements.$inferSelect;

export function tokenizeKeywords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9+#./-]+/g, " ")
    .split(/\s+/)
    .map((token) =>
      token
        // Strip sentence punctuation and separator-only prefixes/suffixes while
        // preserving meaningful internal characters (c++, c#, .net, node.js).
        .replace(/[.\-/]+$/, "")
        .replace(/^[-/]+/, "")
    )
    .filter((token) => token.length >= 3 || /^[a-z0-9][+#]$/.test(token));
}

export function buildRelevanceContext(
  job: RelevanceJobRow,
  requirements: RelevanceRequirementRow[],
  searchProfile: SearchProfileRecord | null
): JobRelevanceContext {
  const targetSkillKeys = new Set<string>();
  const preferredSkillKeys = new Set<string>();
  const excludedSkillKeys = new Set<string>();
  const keywords = new Set<string>();

  if (job) {
    for (const kw of tokenizeKeywords(job.title)) {
      keywords.add(kw);
    }
    for (const kw of tokenizeKeywords(job.descriptionText)) {
      keywords.add(kw);
    }
  }

  for (const req of requirements) {
    if (req.normalizedSkill) {
      targetSkillKeys.add(normalizeSkillKey(req.normalizedSkill));
    }
    for (const kw of tokenizeKeywords(req.requirementText)) {
      keywords.add(kw);
    }
  }

  if (searchProfile) {
    for (const sk of searchProfile.skills) {
      const key = normalizeSkillKey(sk.normalizedSkillKey || sk.displayLabel);
      if (sk.preference === "excluded") {
        excludedSkillKeys.add(key);
      } else if (sk.preference === "must_have") {
        preferredSkillKeys.add(key);
        targetSkillKeys.add(key);
      } else {
        preferredSkillKeys.add(key);
      }
      for (const alias of sk.aliases) {
        const aliasKey = normalizeSkillKey(alias);
        if (sk.preference === "excluded") {
          excludedSkillKeys.add(aliasKey);
        } else {
          preferredSkillKeys.add(aliasKey);
        }
      }
    }
  }

  return {
    targetSkillKeys,
    preferredSkillKeys,
    excludedSkillKeys,
    keywords,
  };
}

export function scoreSkill(skill: SkillRecord, ctx: JobRelevanceContext): number {
  const keys = [
    normalizeSkillKey(skill.canonicalName),
    normalizeSkillKey(skill.normalizedKey),
    ...skill.aliases.map(normalizeSkillKey),
  ];

  if (keys.some((k) => ctx.excludedSkillKeys.has(k))) return -10;
  let score = 0;
  if (keys.some((k) => ctx.targetSkillKeys.has(k))) score += 10;
  if (keys.some((k) => ctx.preferredSkillKeys.has(k))) score += 5;
  if (keys.some((k) => ctx.keywords.has(k))) score += 3;
  return score;
}

export function scoreTextOverlap(text: string, ctx: JobRelevanceContext): number {
  const tokens = new Set(tokenizeKeywords(text));
  let score = 0;
  for (const kw of ctx.keywords) {
    if (tokens.has(kw)) score += 1;
  }
  return score;
}
