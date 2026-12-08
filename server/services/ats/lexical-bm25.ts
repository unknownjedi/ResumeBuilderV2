import {
  expandSkillAliases,
  normalizeSkillTerm,
  textContainsSkillAlias,
} from "../../ai/workflows/analyze-job";
import type { StructuredResumeDocument } from "../../ai/schemas/resume-generation";
import type {
  AtsRequirementInput,
  AtsStage2LexicalBm25Result,
} from "./types";

const BM25_K1 = 1.2;
const BM25_B = 0.75;
const TYPICAL_RESUME_TOKEN_LEN = 320;

const LEXICAL_STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "has",
  "have",
  "in",
  "into",
  "is",
  "it",
  "of",
  "on",
  "or",
  "our",
  "that",
  "the",
  "their",
  "this",
  "to",
  "with",
  "you",
  "your",
  "ability",
  "build",
  "building",
  "candidate",
  "experience",
  "experienced",
  "familiarity",
  "knowledge",
  "must",
  "plus",
  "preferred",
  "proficiency",
  "proficient",
  "required",
  "requirements",
  "skills",
  "strong",
  "understanding",
  "using",
  "work",
  "working",
  "years",
]);

const CASE_SENSITIVE_SHORT_ALIASES = new Set(["c", "r", "go"]);

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function tokenizeTechnicalText(text: string): string[] {
  const normalized = text.normalize("NFKC").toLowerCase();
  const matches =
    normalized.match(/[a-z0-9]+(?:[+#./_-][a-z0-9]+)*[+#]*/g) ?? [];
  return matches.filter((t) => t.length > 0);
}

function extractMeaningfulTokens(text: string): string[] {
  const raw = tokenizeTechnicalText(text);
  const meaningful: string[] = [];
  const seen = new Set<string>();
  for (const tok of raw) {
    if (tok.length <= 1 && !/^[cr]$/.test(tok)) continue;
    if (LEXICAL_STOPWORDS.has(tok)) continue;
    if (!seen.has(tok)) {
      seen.add(tok);
      meaningful.push(tok);
    }
  }
  return meaningful;
}

function countAliasOccurrences(text: string, aliases: readonly string[]): number {
  if (!text || aliases.length === 0) return 0;
  const normalizedInput = text.normalize("NFKC");
  let count = 0;

  for (const rawAlias of aliases) {
    const alias = rawAlias.trim().toLowerCase();
    if (!alias) continue;
    const escaped = escapeRegex(alias);
    const startsWithDot = alias.startsWith(".");
    const prefix = startsWithDot ? "(?<![a-zA-Z0-9_])" : "(?<![a-zA-Z0-9_+#])";
    const suffix = "(?![a-zA-Z0-9_+#])";

    if (CASE_SENSITIVE_SHORT_ALIASES.has(alias)) {
      const target =
        alias === "go"
          ? `${escapeRegex("Go")}|${escapeRegex("GO")}`
          : escapeRegex(alias.toUpperCase());
      const re = new RegExp(`${prefix}(?:${target})${suffix}`, "g");
      count += (normalizedInput.match(re) ?? []).length;
    } else {
      const re = new RegExp(`${prefix}${escaped}${suffix}`, "gi");
      count += (normalizedInput.match(re) ?? []).length;
    }
  }

  return count;
}

function bm25TermSaturation(tf: number, docLen: number): number {
  if (tf <= 0) return 0;
  const safeDocLen = Math.max(40, docLen);
  const normFactor = 1 - BM25_B + BM25_B * (safeDocLen / TYPICAL_RESUME_TOKEN_LEN);
  return (tf * (BM25_K1 + 1)) / (tf + BM25_K1 * normFactor);
}

function buildResumeTokenFrequency(tokens: readonly string[]): Map<string, number> {
  const freq = new Map<string, number>();
  for (const tok of tokens) {
    freq.set(tok, (freq.get(tok) ?? 0) + 1);
  }
  return freq;
}

interface RequirementMatchEvaluation {
  matched: boolean;
  label: string;
  bm25Contribution: number;
  bm25Max: number;
}

function evaluateSingleRequirement(
  req: AtsRequirementInput,
  resumeText: string,
  resumeTokens: readonly string[],
  resumeTokenFreq: Map<string, number>
): RequirementMatchEvaluation {
  const docLen = resumeTokens.length;

  // 1. Skill-based requirement (alias-expanded via analyze-job helpers)
  const rawSkill = req.normalizedSkill?.trim() || "";
  const canonicalSkill = rawSkill
    ? normalizeSkillTerm(rawSkill)
    : req.category === "skill"
      ? normalizeSkillTerm(req.requirementKey.replace(/^skill:/, ""))
      : "";

  if (canonicalSkill) {
    const aliases = expandSkillAliases(canonicalSkill, rawSkill ? [rawSkill] : []);
    const hasMatch = textContainsSkillAlias(resumeText, aliases);
    const tf = hasMatch ? Math.max(1, countAliasOccurrences(resumeText, aliases)) : 0;
    const idf = 1.85;
    const maxSat = (BM25_K1 + 1) * idf;
    const contribution = hasMatch ? bm25TermSaturation(tf, docLen) * idf : 0;

    return {
      matched: hasMatch,
      label: req.normalizedSkill?.trim() || canonicalSkill,
      bm25Contribution: contribution,
      bm25Max: maxSat,
    };
  }

  // 2. Prose / responsibility / experience requirement
  const queryTokens = extractMeaningfulTokens(req.text);
  if (queryTokens.length === 0) {
    return {
      matched: false,
      label: req.text.trim(),
      bm25Contribution: 0,
      bm25Max: 1,
    };
  }

  let matchedTokens = 0;
  let contribution = 0;
  let maxContribution = 0;

  for (const token of queryTokens) {
    const aliases = expandSkillAliases(token);
    const tokenIdf = aliases.length > 1 ? 1.6 : 1.2;
    maxContribution += (BM25_K1 + 1) * tokenIdf;

    let tf = resumeTokenFreq.get(token) ?? 0;
    if (tf === 0 && aliases.length > 1 && textContainsSkillAlias(resumeText, aliases)) {
      tf = Math.max(1, countAliasOccurrences(resumeText, aliases));
    }
    if (tf > 0) {
      matchedTokens += 1;
      contribution += bm25TermSaturation(tf, docLen) * tokenIdf;
    }
  }

  const tokenCoverage = matchedTokens / queryTokens.length;
  const matched =
    queryTokens.length <= 2 ? matchedTokens >= 1 : tokenCoverage >= 0.45;

  return {
    matched,
    label: req.text.trim().slice(0, 80),
    bm25Contribution: contribution,
    bm25Max: Math.max(1, maxContribution),
  };
}

function computeGroupScore(evals: RequirementMatchEvaluation[]): number {
  if (evals.length === 0) return 100;

  let matchedCount = 0;
  let bm25Sum = 0;
  let bm25MaxSum = 0;

  for (const item of evals) {
    if (item.matched) matchedCount += 1;
    bm25Sum += item.bm25Contribution;
    bm25MaxSum += item.bm25Max;
  }

  const coveragePct = (matchedCount / evals.length) * 100;
  // Normalize BM25 relative to realistic saturated term ceiling (~0.68 of theoretical max)
  const bm25Normalized =
    bm25MaxSum > 0 ? Math.min(100, (bm25Sum / (bm25MaxSum * 0.68)) * 100) : 0;

  return Math.max(
    0,
    Math.min(100, Math.round(coveragePct * 0.65 + bm25Normalized * 0.35))
  );
}

/**
 * Extracts ONLY verified resume text from a StructuredResumeDocument
 * (`verificationStatus === "verified"` for summary/bullets, plus verified-linked skills).
 */
export function extractVerifiedResumeText(
  doc: StructuredResumeDocument
): string {
  const parts: string[] = [];
  if (doc.header.headline?.trim()) {
    parts.push(doc.header.headline.trim());
  }

  for (const section of doc.sections) {
    if (
      section.type === "summary" &&
      section.summaryText?.trim() &&
      section.summaryVerificationStatus === "verified"
    ) {
      parts.push(section.summaryText.trim());
    }

    for (const entry of section.entries) {
      const verifiedBullets = entry.bullets.filter(
        (b) => b.verificationStatus === "verified"
      );
      if (verifiedBullets.length > 0) {
        parts.push(entry.heading);
        if (entry.subheading) parts.push(entry.subheading);
        for (const bullet of verifiedBullets) {
          parts.push(bullet.text);
        }
      }
    }

    for (const group of section.skillGroups) {
      for (const item of group.items) {
        if (item.evidenceRefs.length > 0) {
          parts.push(item.name);
        }
      }
    }
  }

  return parts.join("\n").trim();
}

/**
 * Stage 2 Greenhouse-style lexical BM25 + skill-alias scoring engine.
 * Strictly evaluates only the verified resume text passed in by the caller.
 */
export function scoreLexicalBm25(
  resumeText: string,
  requirements: readonly AtsRequirementInput[]
): AtsStage2LexicalBm25Result {
  const cleanResume = resumeText.trim();
  if (requirements.length === 0) {
    return {
      score: 0,
      requiredScore: 0,
      preferredScore: 0,
      requiredCount: 0,
      preferredCount: 0,
      bm25RawScore: 0,
      matchedKeywords: [],
      missingRequired: [],
      missingPreferred: [],
      matchedRequirementIds: [],
      missingRequiredIds: [],
    };
  }

  const resumeTokens = tokenizeTechnicalText(cleanResume);
  const resumeTokenFreq = buildResumeTokenFrequency(resumeTokens);

  const requiredEvals: RequirementMatchEvaluation[] = [];
  const preferredEvals: RequirementMatchEvaluation[] = [];
  const matchedKeywords: string[] = [];
  const missingRequired: string[] = [];
  const missingPreferred: string[] = [];
  const matchedRequirementIds: string[] = [];
  const missingRequiredIds: string[] = [];

  let bm25RawScore = 0;

  for (const req of requirements) {
    const evaluated = evaluateSingleRequirement(
      req,
      cleanResume,
      resumeTokens,
      resumeTokenFreq
    );
    bm25RawScore += evaluated.bm25Contribution;

    if (evaluated.matched) {
      matchedKeywords.push(evaluated.label);
      matchedRequirementIds.push(req.id);
    }

    if (req.priority === "must_have") {
      requiredEvals.push(evaluated);
      if (!evaluated.matched) {
        missingRequired.push(evaluated.label);
        missingRequiredIds.push(req.id);
      }
    } else {
      preferredEvals.push(evaluated);
      if (!evaluated.matched) {
        missingPreferred.push(evaluated.label);
      }
    }
  }

  const requiredScore =
    requiredEvals.length > 0 ? computeGroupScore(requiredEvals) : 0;
  const preferredScore =
    preferredEvals.length > 0 ? computeGroupScore(preferredEvals) : 0;

  // Empty requirement groups are excluded from the composite rather than
  // contributing a perfect 100 into a fixed-weight average.
  let score: number;
  if (requiredEvals.length > 0 && preferredEvals.length > 0) {
    score = Math.round(requiredScore * 0.72 + preferredScore * 0.28);
  } else if (requiredEvals.length > 0) {
    score = requiredScore;
  } else if (preferredEvals.length > 0) {
    score = preferredScore;
  } else {
    score = 0;
  }

  return {
    score: Math.max(0, Math.min(100, score)),
    requiredScore,
    preferredScore,
    requiredCount: requiredEvals.length,
    preferredCount: preferredEvals.length,
    bm25RawScore: Number(bm25RawScore.toFixed(3)),
    matchedKeywords: Array.from(new Set(matchedKeywords)),
    missingRequired: Array.from(new Set(missingRequired)),
    missingPreferred: Array.from(new Set(missingPreferred)),
    matchedRequirementIds,
    missingRequiredIds,
  };
}
