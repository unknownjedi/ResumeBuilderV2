/**
 * Shared role/title relevance rules used by discovery and per-profile matching.
 *
 * These rules intentionally use only the job title (and optional tags), never
 * the noisy description text, so sales/support/design postings are not admitted
 * merely because their descriptions mention engineering tools.
 */

export const DEFAULT_ENGINEERING_KEYWORDS = [
  "software",
  "engineer",
  "developer",
  "backend",
  "frontend",
  "fullstack",
  "full-stack",
  "sde",
  "platform",
  "systems",
  "devops",
  "infrastructure",
  "cloud",
];

export const ENGINEERING_ROLE_SIGNAL_RE =
  /\b(engineer|engineering|developer|programmer|architect|sde|swe|devops|sre|site reliability|member of technical staff|technical staff)\b/i;

export const NON_ENGINEERING_TITLE_RE =
  /\b(sales|sale|account executive|account manager|business development|business manager|new business|marketing|marketer|growth|customer success|customer support|customer service|technical support|service desk|help desk|desktop support|tier\s+(?:i|ii|iii|1|2|3)|recruiter|talent acquisition|talent partner|finance|accounting|legal|compliance|human resources|people operations|office manager|office assistant|executive assistant|product manager|program manager|project manager|program management|project management|scrum master|designer|ux|ui designer|content|copywriter|editor|social media|community manager|physician|medical|clinical|nurse|assistant|consultant|sap|business central|erp|data entry|call center|unsolicited|initiativbewerbung|civil|structural|forensic|mechanical|electrical|chemical|industrial|transmission|substation|geotechnical|environmental|construction|manufacturing|process engineer)\b/i;

export const NON_TARGET_ENGINEERING_TITLE_RE =
  /\b(test engineer|qa engineer|quality assurance|automation qa|solutions engineer|sales engineer|developer relations|developer advocate|support engineer|technical writer|engineering manager|engineering director|vp engineering|head of engineering)\b/i;

export const GENERIC_ROLE_TOKENS = new Set([
  "senior",
  "sr",
  "staff",
  "principal",
  "lead",
  "junior",
  "jr",
  "mid",
  "entry",
  "level",
  "engineer",
  "engineering",
  "developer",
  "software",
  "sde",
  "swe",
  "ii",
  "iii",
  "iv",
  "i",
  "the",
  "and",
  "for",
  "with",
  "role",
  "roles",
  "position",
  "remote",
]);

const AI_ROLE_TOKEN_ALIASES = [
  "ai",
  "ml",
  "machine",
  "learning",
  "llm",
  "genai",
  "deep",
];

/**
 * Canonicalizes compound role words so "Full Stack", "Full-Stack" and
 * "Fullstack" all compare as the same token on both the profile and job side.
 */
function normalizeCompoundRoleText(text: string): string {
  return text
    .replace(/\bfull[\s_-]*stack\b/gi, "fullstack")
    .replace(/\bfront[\s_-]*end\b/gi, "frontend")
    .replace(/\bback[\s_-]*end\b/gi, "backend")
    .replace(/\bback[\s_-]*office\b/gi, "backoffice");
}

export function deriveRoleCoreTokens(titles: readonly string[]): string[] {
  const tokens = new Set<string>();
  for (const rawTitle of titles) {
    const title = normalizeCompoundRoleText(rawTitle.toLowerCase());
    if (
      /\bai\b|\bml\b|machine learning|\bllm\b|genai|deep learning/.test(title)
    ) {
      for (const alias of AI_ROLE_TOKEN_ALIASES) tokens.add(alias);
    }
    const matches = title.match(/[a-z0-9]+(?:[+#./-][a-z0-9]+)*/g) ?? [];
    for (const token of matches) {
      if (token.length < 2) continue;
      if (GENERIC_ROLE_TOKENS.has(token)) continue;
      tokens.add(token);
    }
  }
  return Array.from(tokens);
}

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Checks whether a candidate job is a relevant engineering role for a target
 * title set. Title/tag relevance only.
 */
export function matchesRoleKeywords(
  candidate: {
    title: string;
    descriptionText: string;
    tags: string[];
  },
  options: {
    keywords?: readonly string[];
    targetTitles?: readonly string[];
    roleCoreTokens?: readonly string[];
    excludedKeywords?: readonly string[];
  }
): boolean {
  const titleLower = normalizeCompoundRoleText(
    candidate.title.toLowerCase().trim()
  );
  const tagsLower = candidate.tags.map((t) =>
    normalizeCompoundRoleText(t.toLowerCase())
  );
  const titleAndTags = `${titleLower}\n${tagsLower.join(" ")}`;
  const targetTitles = (options.targetTitles ?? []).map((t) =>
    normalizeCompoundRoleText(t.toLowerCase().trim())
  );
  const targetText = targetTitles.join(" ");

  if (!titleLower) return false;
  if (NON_ENGINEERING_TITLE_RE.test(titleLower)) return false;
  if (
    NON_TARGET_ENGINEERING_TITLE_RE.test(titleLower) &&
    !NON_TARGET_ENGINEERING_TITLE_RE.test(targetText)
  ) {
    return false;
  }

  const engineeringSignal = ENGINEERING_ROLE_SIGNAL_RE.test(titleLower);
  if (!engineeringSignal) return false;

  const excludedKeywords = options.excludedKeywords ?? [];
  if (
    excludedKeywords.some(
      (kw) => kw.length >= 3 && titleAndTags.includes(kw.toLowerCase())
    )
  ) {
    return false;
  }

  for (const title of targetTitles) {
    if (title.length >= 3 && titleLower.includes(title)) return true;
  }

  const coreTokens = (options.roleCoreTokens ?? []).map((token) =>
    normalizeCompoundRoleText(token)
  );
  if (coreTokens.length > 0) {
    if (
      coreTokens.some((token) => {
        const re = new RegExp(
          `(?<![a-z0-9])${escapeRegExpLiteral(token)}(?![a-z0-9])`
        );
        return re.test(titleAndTags);
      })
    ) {
      return true;
    }
    // A generic target title (e.g. "Senior Software Engineer") makes the
    // search broad. A profile that only has specialised targets (e.g. "AI
    // Engineer") stays narrow unless another generic target is present.
    const hasBroadTarget = targetTitles.some(
      (title) =>
        ENGINEERING_ROLE_SIGNAL_RE.test(title) &&
        deriveRoleCoreTokens([title]).length === 0
    );
    return hasBroadTarget;
  }

  // No explicit target titles: keep the historical engineering fallback.
  return DEFAULT_ENGINEERING_KEYWORDS.some((kw) => titleLower.includes(kw));
}

/**
 * Title-only relevance helper for per-profile matching. Passing no tags keeps
 * the check independent from aggregator descriptions.
 */
export function matchesTargetRoleTitle(
  title: string,
  options: {
    targetTitles?: readonly string[];
    roleCoreTokens?: readonly string[];
    excludedKeywords?: readonly string[];
  }
): boolean {
  return matchesRoleKeywords(
    { title, descriptionText: "", tags: [] },
    options
  );
}
