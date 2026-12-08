import { z } from "zod";

export const CANONICAL_SENIORITIES = [
  "intern",
  "entry_sde1",
  "sde2",
  "sde3",
  "senior_sde",
  "staff",
  "principal",
  "lead_architect",
  "manager_plus",
  "unspecified",
] as const;

export type CanonicalSeniority = (typeof CANONICAL_SENIORITIES)[number];

export const CanonicalSenioritySchema = z.enum(CANONICAL_SENIORITIES);

export const DEFAULT_ALLOWED_SENIORITIES: readonly CanonicalSeniority[] = [
  "sde2",
  "sde3",
  "senior_sde",
] as const;

export const UNSPECIFIED_SENIORITY_POLICIES = [
  "pass",
  "penalize",
  "reject",
] as const;

export type UnspecifiedSeniorityPolicy =
  (typeof UNSPECIFIED_SENIORITY_POLICIES)[number];

/**
 * Maps stored or API unspecified-seniority policy tokens into canonical
 * `UnspecifiedSeniorityPolicy` values (`"reject"` for strict exclusion,
 * `"penalize"` for soft review/fallback).
 */
export function mapTreatUnspecifiedSeniorityPolicy(
  raw: string | null | undefined
): UnspecifiedSeniorityPolicy {
  if (raw === "exclude" || raw === "reject" || raw === "require_explicit") {
    return "reject";
  }
  return "penalize";
}

export interface JobSeniorityClassification {
  detectedSeniority: CanonicalSeniority;
  confidence: number;
  minYears: number | null;
  maxYears: number | null;
  signals: string[];
}

export interface SeniorityEvaluationConfig {
  allowedSeniorities: readonly CanonicalSeniority[];
  seniorityHardFilter: boolean;
  treatUnspecifiedAs: UnspecifiedSeniorityPolicy;
  minYearsExp?: number | null;
  maxYearsExp?: number | null;
  experienceHardFilter?: boolean;
}

export interface SeniorityMatchResult {
  passed: boolean;
  reason: string;
  fitScore: number;
}

const SENIORITY_RANK: Record<Exclude<CanonicalSeniority, "unspecified">, number> = {
  intern: 0,
  entry_sde1: 1,
  sde2: 2,
  sde3: 3,
  senior_sde: 3,
  staff: 4,
  lead_architect: 4,
  principal: 5,
  manager_plus: 5,
};

const MAX_PLAUSIBLE_YEARS = 25;

interface ExtractedYearsRange {
  minYears: number | null;
  maxYears: number | null;
  signals: string[];
}

/**
 * Extracts explicit years-of-experience ranges or minimums from job text,
 * ignoring implausible numbers (such as company age or founding years).
 */
export function extractYearsExperienceRange(
  title: string,
  descriptionText: string
): ExtractedYearsRange {
  const combined = `${title}\n${descriptionText}`.normalize("NFKC");
  const signals: string[] = [];
  const mins: number[] = [];
  const maxs: number[] = [];

  const rangePattern =
    /\b(\d{1,2})\s*(?:-|–|—|to)\s*(\d{1,2})\s*\+?\s*(?:years?|yrs?)(?:\s+of)?(?:\s+(?:relevant|software|engineering|professional|industry|hands-on|full[- ]stack|backend|frontend|production))*\s*(?:experience|exp)?\b/gi;
  for (const match of combined.matchAll(rangePattern)) {
    const low = Number(match[1]);
    const high = Number(match[2]);
    if (
      Number.isInteger(low) &&
      Number.isInteger(high) &&
      low >= 0 &&
      high >= low &&
      high <= MAX_PLAUSIBLE_YEARS
    ) {
      // Skip obvious non-experience phrases like "last 5 to 10 years in business"
      const snippetStart = Math.max(0, (match.index ?? 0) - 40);
      const fullSnippet = combined
        .slice(snippetStart, (match.index ?? 0) + match[0].length + 40)
        .toLowerCase();
      if (/in business|founded|history|company age|serving/.test(fullSnippet)) {
        continue;
      }
      mins.push(low);
      maxs.push(high);
      signals.push(`years_range:${low}-${high}`);
    }
  }

  const minPattern =
    /\b(?:at\s+least|minimum(?:\s+of)?|min\.?)?\s*(\d{1,2})\s*(?:\+|plus)?\s*(?:years?|yrs?)(?:\s+of)?(?:\s+(?:relevant|software|engineering|professional|industry|hands-on|full[- ]stack|backend|frontend|production))*\s+(?:experience|exp)\b|\b(\d{1,2})\+\s*(?:years?|yrs?)\b/gi;
  for (const match of combined.matchAll(minPattern)) {
    const rawNum = match[1] ?? match[2];
    if (!rawNum) continue;
    const val = Number(rawNum);
    if (Number.isInteger(val) && val >= 0 && val <= MAX_PLAUSIBLE_YEARS) {
      const start = Math.max(0, (match.index ?? 0) - 40);
      const context = combined.slice(start, (match.index ?? 0) + match[0].length + 40).toLowerCase();
      if (/company|founded|in business|industry leader|over \d+ years of serving/.test(context)) {
        continue;
      }
      mins.push(val);
      signals.push(`years_min:${val}+`);
    }
  }

  if (mins.length === 0 && maxs.length === 0) {
    return { minYears: null, maxYears: null, signals: [] };
  }

  // Prefer explicit range if extracted, otherwise use bounded min/max
  const minYears = mins.length > 0 ? Math.min(...mins) : null;
  const maxYears = maxs.length > 0 ? Math.max(...maxs) : null;
  return {
    minYears,
    maxYears: maxYears !== null && minYears !== null && maxYears < minYears ? null : maxYears,
    signals: Array.from(new Set(signals)),
  };
}

function matchPattern(text: string, pattern: RegExp): string | null {
  const m = text.match(pattern);
  return m ? m[0].trim() : null;
}

/**
 * Classifies a job posting into a canonical engineering seniority tier using
 * title signals, explicit level codes (IC/L/SDE I-III), and years-of-experience context.
 */
export function classifyJobSeniority(
  title: string,
  descriptionText: string
): JobSeniorityClassification {
  const cleanTitle = title.normalize("NFKC").trim();
  const cleanDesc = descriptionText.normalize("NFKC").trim();
  const yearsInfo = extractYearsExperienceRange(cleanTitle, cleanDesc);
  const signals = [...yearsInfo.signals];

  const { minYears, maxYears } = yearsInfo;

  // 1. Intern / Co-op / Apprentice (highest priority in title or explicit role header)
  const internTitleMatch = matchPattern(
    cleanTitle,
    /\b(?:intern(?:ship)?|co[- ]?op|apprentice(?:ship)?|summer\s+analyst|student\s+engineer)\b/i
  );
  if (internTitleMatch) {
    signals.push(`title:${internTitleMatch}`);
    return {
      detectedSeniority: "intern",
      confidence: 0.96,
      minYears,
      maxYears,
      signals,
    };
  }

  // 2. Engineering Management / Executive
  const managerTitleMatch = matchPattern(
    cleanTitle,
    /\b(?:engineering\s+manager|software\s+development\s+manager|sdm|director\s+of\s+engineering|vp\s+(?:of\s+)?engineering|head\s+of\s+engineering|chief\s+technology\s+officer|cto|tech\s+lead\s+manager)\b/i
  );
  if (managerTitleMatch) {
    signals.push(`title:${managerTitleMatch}`);
    return {
      detectedSeniority: "manager_plus",
      confidence: 0.95,
      minYears,
      maxYears,
      signals,
    };
  }

  // 3. Principal / Distinguished / Fellow
  const principalTitleMatch = matchPattern(
    cleanTitle,
    /\b(?:principal|distinguished|fellow)\b/i
  );
  if (principalTitleMatch) {
    signals.push(`title:${principalTitleMatch}`);
    return {
      detectedSeniority: "principal",
      confidence: 0.95,
      minYears,
      maxYears,
      signals,
    };
  }

  // 4. Staff Engineer
  const staffTitleMatch = matchPattern(
    cleanTitle,
    /\bstaff\s+(?:software|sde|swe|backend|front[- ]?end|full[- ]?stack|platform|systems|infrastructure|cloud|data|ai|ml|security|product)?\s*(?:engineer|developer|sde|swe)\b|\bstaff\s+engineer\b/i
  );
  if (staffTitleMatch) {
    signals.push(`title:${staffTitleMatch}`);
    return {
      detectedSeniority: "staff",
      confidence: 0.95,
      minYears,
      maxYears,
      signals,
    };
  }

  // 5. Lead / Architect
  const leadArchitectMatch = matchPattern(
    cleanTitle,
    /\b(?:software\s+architect|solutions?\s+architect|systems?\s+architect|enterprise\s+architect|cloud\s+architect|tech(?:nical)?\s+lead|team\s+lead|lead\s+(?:software|sde|swe|backend|front[- ]?end|full[- ]?stack|platform|systems|ai|ml)\s*(?:engineer|developer)|lead\s+engineer)\b/i
  );
  if (leadArchitectMatch) {
    signals.push(`title:${leadArchitectMatch}`);
    return {
      detectedSeniority: "lead_architect",
      confidence: 0.9,
      minYears,
      maxYears,
      signals,
    };
  }

  // 6. Explicit SDE 3 / SDE-3 / SDE III / Software Engineer III / IC3
  const sde3TitleMatch = matchPattern(
    cleanTitle,
    /\b(?:sde\s*[-–—]?\s*(?:3|iii)|software\s+(?:development\s+)?engineer\s+(?:3|iii)|swe\s*[-–—]?\s*(?:3|iii)|engineer\s+(?:3|iii)|ic\s*[-–—]?\s*3)\b/i
  );
  if (sde3TitleMatch) {
    signals.push(`title:${sde3TitleMatch}`);
    return {
      detectedSeniority: "sde3",
      confidence: 0.94,
      minYears,
      maxYears,
      signals,
    };
  }

  // 7. Senior Software Engineer / Sr. SDE / Senior <Domain> Engineer
  const seniorTitleMatch = matchPattern(
    cleanTitle,
    /\b(?:senior|sr\.?)\s+(?:software|sde|swe|full[- ]?stack|front[- ]?end|back[- ]?end|backend|frontend|ai|ml|machine\s+learning|platform|systems|cloud|devops|data|product|web|mobile|application)?\s*(?:engineer|developer|sde|swe)\b|\b(?:senior|sr\.?)\s+sde\b/i
  );
  if (seniorTitleMatch) {
    signals.push(`title:${seniorTitleMatch}`);
    return {
      detectedSeniority: "senior_sde",
      confidence: 0.94,
      minYears,
      maxYears,
      signals,
    };
  }

  // 8. Explicit SDE 2 / SDE-2 / SDE II / Software Engineer II / IC2 / Mid-level
  const sde2TitleMatch = matchPattern(
    cleanTitle,
    /\b(?:sde\s*[-–—]?\s*(?:2|ii)|software\s+(?:development\s+)?engineer\s+(?:2|ii)|swe\s*[-–—]?\s*(?:2|ii)|engineer\s+(?:2|ii)|ic\s*[-–—]?\s*2|mid[- ]?level|intermediate)\b/i
  );
  if (sde2TitleMatch) {
    signals.push(`title:${sde2TitleMatch}`);
    return {
      detectedSeniority: "sde2",
      confidence: 0.93,
      minYears,
      maxYears,
      signals,
    };
  }

  // 9. Entry / New Grad / Junior / SDE 1 / SDE I / Associate / IC1
  const entryTitleMatch = matchPattern(
    cleanTitle,
    /\b(?:new\s+grad(?:uate)?|university\s+grad(?:uate)?|college\s+grad(?:uate)?|entry[- ]?level|junior|jr\.?|associate\s+(?:software|systems|platform|application)?\s*(?:engineer|developer)|sde\s*[-–—]?\s*(?:1|i)\b|software\s+(?:development\s+)?engineer\s+(?:1|i)\b|swe\s*[-–—]?\s*(?:1|i)\b|ic\s*[-–—]?\s*1)\b/i
  );
  if (entryTitleMatch) {
    signals.push(`title:${entryTitleMatch}`);
    return {
      detectedSeniority: "entry_sde1",
      confidence: 0.93,
      minYears,
      maxYears,
      signals,
    };
  }

  // 10. Level tokens in title or description (L3, L4, L5, L6, IC2, IC3, SDE II/III)
  const combined = `${cleanTitle}\n${cleanDesc}`;

  const descSde3 = matchPattern(
    combined,
    /\b(?:sde\s*[-–—]?\s*(?:3|iii)|software\s+engineer\s+(?:3|iii)|ic\s*[-–—]?\s*3)\b/i
  );
  if (descSde3) {
    signals.push(`level:${descSde3}`);
    return {
      detectedSeniority: "sde3",
      confidence: 0.84,
      minYears,
      maxYears,
      signals,
    };
  }

  const descSde2 = matchPattern(
    combined,
    /\b(?:sde\s*[-–—]?\s*(?:2|ii)|software\s+engineer\s+(?:2|ii)|ic\s*[-–—]?\s*2)\b/i
  );
  if (descSde2) {
    signals.push(`level:${descSde2}`);
    return {
      detectedSeniority: "sde2",
      confidence: 0.84,
      minYears,
      maxYears,
      signals,
    };
  }

  const levelCodeMatch = matchPattern(combined, /\bL([3-7])\b/);
  if (levelCodeMatch) {
    signals.push(`level:${levelCodeMatch}`);
    const levelNum = Number(levelCodeMatch.slice(1));
    if (levelNum === 3) {
      return {
        detectedSeniority: "entry_sde1",
        confidence: 0.8,
        minYears,
        maxYears,
        signals,
      };
    }
    if (levelNum === 4) {
      return {
        detectedSeniority: "sde2",
        confidence: 0.82,
        minYears,
        maxYears,
        signals,
      };
    }
    if (levelNum === 5) {
      // L5 with 4–8 yrs maps to sde3; L5 with 2–5 yrs (or without >=4 yrs) maps to sde2
      const isSde3Range = minYears !== null && minYears >= 4;
      return {
        detectedSeniority: isSde3Range ? "sde3" : "sde2",
        confidence: 0.78,
        minYears,
        maxYears,
        signals,
      };
    }
    if (levelNum === 6) {
      const isStaff =
        /\bstaff\b/i.test(combined) || (minYears !== null && minYears >= 8);
      return {
        detectedSeniority: isStaff ? "staff" : "sde3",
        confidence: 0.76,
        minYears,
        maxYears,
        signals,
      };
    }
    if (levelNum >= 7) {
      return {
        detectedSeniority: "principal",
        confidence: 0.78,
        minYears,
        maxYears,
        signals,
      };
    }
  }

  // 11. Description-only explicit new grad / intern signals
  const descInternMatch = matchPattern(
    cleanDesc,
    /\b(?:currently\s+enrolled\s+in\s+(?:a\s+)?(?:bachelor|master|bs|ms)|summer\s+internship|co[- ]?op\s+program)\b/i
  );
  if (descInternMatch) {
    signals.push(`desc:${descInternMatch}`);
    return {
      detectedSeniority: "intern",
      confidence: 0.75,
      minYears,
      maxYears,
      signals,
    };
  }

  const descEntryMatch = matchPattern(
    cleanDesc,
    /\b(?:new\s+grad(?:uate)?|university\s+grad(?:uate)?|recent\s+graduate|entry[- ]?level\s+(?:role|position|engineer))\b/i
  );
  if (descEntryMatch) {
    signals.push(`desc:${descEntryMatch}`);
    return {
      detectedSeniority: "entry_sde1",
      confidence: 0.76,
      minYears,
      maxYears,
      signals,
    };
  }

  // 12. Infer from explicit years-of-experience when title is generic (e.g. "Software Engineer")
  if (minYears !== null) {
    if (minYears <= 1 && (maxYears === null || maxYears <= 2)) {
      signals.push("inferred_from_years:entry_sde1");
      return {
        detectedSeniority: "entry_sde1",
        confidence: 0.68,
        minYears,
        maxYears,
        signals,
      };
    }
    if (minYears >= 2 && minYears <= 3 && (maxYears === null || maxYears <= 5)) {
      signals.push("inferred_from_years:sde2");
      return {
        detectedSeniority: "sde2",
        confidence: 0.68,
        minYears,
        maxYears,
        signals,
      };
    }
    if (minYears === 4 && (maxYears === null || maxYears <= 8)) {
      signals.push("inferred_from_years:sde3");
      return {
        detectedSeniority: "sde3",
        confidence: 0.66,
        minYears,
        maxYears,
        signals,
      };
    }
    if (minYears >= 5 && minYears <= 7) {
      signals.push("inferred_from_years:senior_sde");
      return {
        detectedSeniority: "senior_sde",
        confidence: 0.68,
        minYears,
        maxYears,
        signals,
      };
    }
    if (minYears >= 8) {
      signals.push("inferred_from_years:staff");
      return {
        detectedSeniority: "staff",
        confidence: 0.65,
        minYears,
        maxYears,
        signals,
      };
    }
  }

  return {
    detectedSeniority: "unspecified",
    confidence: 0,
    minYears,
    maxYears,
    signals,
  };
}

function minSeniorityDistance(
  jobSeniority: Exclude<CanonicalSeniority, "unspecified">,
  allowed: readonly CanonicalSeniority[]
): number {
  const jobRank = SENIORITY_RANK[jobSeniority];
  let best = Infinity;
  for (const candidate of allowed) {
    if (candidate === "unspecified") continue;
    const dist = Math.abs(jobRank - SENIORITY_RANK[candidate]);
    if (dist < best) best = dist;
  }
  return Number.isFinite(best) ? best : 3;
}

/**
 * Evaluates whether a job's detected seniority and years-of-experience bounds
 * align with the candidate's target seniority configuration.
 */
export function evaluateSeniorityMatch(
  jobSeniority: CanonicalSeniority,
  jobMinYears: number | null,
  jobMaxYears: number | null,
  config: SeniorityEvaluationConfig
): SeniorityMatchResult {
  const allowed =
    config.allowedSeniorities.length > 0
      ? config.allowedSeniorities
      : DEFAULT_ALLOWED_SENIORITIES;
  const experienceHard = config.experienceHardFilter ?? false;

  let passed = true;
  let fitScore = 100;
  const reasons: string[] = [];

  if (jobSeniority === "unspecified") {
    if (config.treatUnspecifiedAs === "reject") {
      if (config.seniorityHardFilter) {
        passed = false;
        fitScore = 0;
      } else {
        fitScore = 30;
      }
      reasons.push("Job seniority is unspecified and configured policy rejects unspecified seniority.");
    } else if (config.treatUnspecifiedAs === "penalize") {
      fitScore = 60;
      reasons.push("Job seniority is unspecified (penalized under preference policy).");
    } else {
      fitScore = 85;
      reasons.push("Job seniority is unspecified (allowed).");
    }
  } else if (allowed.includes(jobSeniority)) {
    fitScore = 100;
    reasons.push(`Job seniority "${jobSeniority}" matches allowed levels.`);
  } else {
    const dist = minSeniorityDistance(jobSeniority, allowed);
    if (config.seniorityHardFilter) {
      passed = false;
      fitScore = 0;
      reasons.push(
        `Job seniority "${jobSeniority}" is outside allowed levels (${allowed.join(", ")}).`
      );
    } else {
      fitScore = Math.max(15, 70 - dist * 20);
      reasons.push(
        `Job seniority "${jobSeniority}" is outside preferred levels (${allowed.join(", ")}), soft-penalized.`
      );
    }
  }

  // Evaluate experience bounds if both job and candidate bounds are supplied
  if (
    config.maxYearsExp !== undefined &&
    config.maxYearsExp !== null &&
    jobMinYears !== null &&
    jobMinYears > config.maxYearsExp
  ) {
    const gap = jobMinYears - config.maxYearsExp;
    const expMsg = `Job requires at least ${jobMinYears} years of experience, exceeding max configured ${config.maxYearsExp} years.`;
    reasons.push(expMsg);
    if (experienceHard) {
      passed = false;
      fitScore = 0;
    } else {
      fitScore = Math.max(0, fitScore - Math.min(45, gap * 15));
    }
  }

  if (
    config.minYearsExp !== undefined &&
    config.minYearsExp !== null &&
    jobMaxYears !== null &&
    jobMaxYears < config.minYearsExp
  ) {
    const gap = config.minYearsExp - jobMaxYears;
    const expMsg = `Job caps experience at ${jobMaxYears} years, below min configured ${config.minYearsExp} years.`;
    reasons.push(expMsg);
    if (experienceHard) {
      passed = false;
      fitScore = 0;
    } else {
      fitScore = Math.max(0, fitScore - Math.min(40, gap * 12));
    }
  }

  return {
    passed,
    reason: reasons.join(" "),
    fitScore: Math.max(0, Math.min(100, Math.round(fitScore))),
  };
}
