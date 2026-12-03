import type { StructuredResumeDocument } from "../../ai/schemas/resume-generation";
import type {
  AchievementRecord,
  ExperienceRecord,
  FullCareerProfile,
  ProjectRecord,
} from "../profile";
import type {
  AtsRubricCategoryBreakdown,
  AtsStage4EngineeringRubricResult,
} from "./types";

const OSS_URL_RE =
  /\b(?:github\.com|gitlab\.com|bitbucket\.org|npmjs\.com|pypi\.org|crates\.io|pkg\.go\.dev|huggingface\.co)\b/i;

const OSS_KEYWORD_RE =
  /\b(?:open[- ]source|oss|maintainer|contributor|pull\s+request|merged\s+pr|github\s+stars?|downloads?|npm\s+package|pypi\s+package|crate|benchmark(?:s|ed|ing)?|public\s+repo(?:sitory)?|rfc)\b/i;

const QUANTIFIED_METRIC_RE =
  /(?:\b\d+(?:\.\d+)?\s*(?:%|ms|s|sec|rps|qps|tps|gb|tb|mb|kb|k|m|b|x)\b|\$\s*\d+|\b\d{2,}\+?\s*(?:users|customers|requests|services|endpoints|developers|engineers|deployments|tests|stars|forks|downloads|clusters|nodes|shards|ms|percent)\b|\bp9[59]\b|\bsla\b|\b99\.\d+%\b)/i;

const VAGUE_PHRASE_RE =
  /\b(?:responsible\s+for|worked\s+on\s+(?:various|multiple|different)|helped\s+(?:with|out)|assisted\s+(?:with|the\s+team)|duties\s+included|participated\s+in\s+meetings|tasked\s+with)\b/i;

function estimateMonthsFromDates(
  startDate: string | null,
  endDate: string | null,
  isCurrent: boolean
): number {
  if (!startDate) return 0;
  const parseYearMonth = (raw: string): number | null => {
    const yearMatch = raw.match(/\b(19\d{2}|20\d{2})\b/);
    if (!yearMatch) return null;
    const year = Number(yearMatch[1]);
    const monthMatch = raw.match(/\b(0?[1-9]|1[0-2])\b/);
    const month = monthMatch ? Number(monthMatch[1]) : 6;
    return year * 12 + month;
  };

  const startYm = parseYearMonth(startDate);
  if (startYm === null) return 0;

  let endYm: number | null = null;
  if (isCurrent || (endDate && /present|current|now/i.test(endDate))) {
    const now = new Date();
    endYm = now.getUTCFullYear() * 12 + (now.getUTCMonth() + 1);
  } else if (endDate) {
    endYm = parseYearMonth(endDate);
  }

  if (endYm === null || endYm < startYm) return 6;
  return Math.max(1, Math.min(240, endYm - startYm));
}

function hasQuantifiedImpact(text: string): boolean {
  return QUANTIFIED_METRIC_RE.test(text);
}

function countDistinctMetricMatches(text: string): number {
  const matches = text.match(new RegExp(QUANTIFIED_METRIC_RE.source, "gi")) ?? [];
  return new Set(matches.map((m) => m.toLowerCase().trim())).size;
}

function scoreProductionExperience(
  verifiedExperiences: readonly ExperienceRecord[],
  verifiedAchievements: readonly AchievementRecord[],
  verifiedBulletTexts: readonly string[]
): AtsRubricCategoryBreakdown {
  const justifications: string[] = [];
  if (verifiedExperiences.length === 0) {
    justifications.push("No verified production work experience records found.");
    return { score: 0, maxScore: 25, justifications };
  }

  let totalMonths = 0;
  let substantiveRoles = 0;
  let linkedSkillCount = 0;

  for (const exp of verifiedExperiences) {
    totalMonths += estimateMonthsFromDates(
      exp.startDate,
      exp.endDate,
      exp.isCurrent
    );
    const desc = exp.description?.trim() ?? "";
    if (desc.length >= 60) {
      substantiveRoles += 1;
    }
    linkedSkillCount += exp.skills.filter(
      (s) => s.verificationStatus === "verified"
    ).length;
  }

  const expAchievements = verifiedAchievements.filter((a) => a.experienceId !== null);

  let score = 0;
  // Up to 10 pts for count & substantive descriptions
  score += Math.min(6, verifiedExperiences.length * 3);
  score += Math.min(4, substantiveRoles * 2);
  // Up to 8 pts for verified engineering tenure (36+ months reaches full tenure pts)
  score += Math.min(8, Math.round((totalMonths / 36) * 8));
  // Up to 7 pts for linked verified skills, achievements, and verified resume bullets
  score += Math.min(3, Math.floor(linkedSkillCount / 2));
  score += Math.min(
    4,
    expAchievements.length * 2 + Math.min(2, Math.floor(verifiedBulletTexts.length / 3))
  );

  score = Math.min(25, score);
  justifications.push(
    `${verifiedExperiences.length} verified production role(s) (~${totalMonths} months total tenure, ${substantiveRoles} with detailed descriptions).`
  );
  if (expAchievements.length > 0) {
    justifications.push(
      `${expAchievements.length} verified achievement(s) tied directly to production roles.`
    );
  }

  return { score, maxScore: 25, justifications };
}

function scoreSelfProjects(
  verifiedProjects: readonly ProjectRecord[],
  verifiedAchievements: readonly AchievementRecord[]
): AtsRubricCategoryBreakdown {
  const justifications: string[] = [];
  if (verifiedProjects.length === 0) {
    justifications.push("No verified engineering project records found.");
    return { score: 0, maxScore: 30, justifications };
  }

  let depthPoints = 0;
  let deepProjectCount = 0;
  let liveUrlCount = 0;

  for (const proj of verifiedProjects) {
    const hasArchitecture = Boolean(proj.architecture?.trim());
    const hasChallenges = Boolean(proj.challengesSolved?.trim());
    const hasProblem = Boolean(proj.problem?.trim());
    const hasOutcomes = Boolean(proj.outcomes?.trim());
    const hasDesc = (proj.description?.trim().length ?? 0) >= 40;
    const hasMetrics =
      proj.metrics !== null || Boolean(proj.metricsJson?.trim());
    const verifiedSkills = proj.skills.filter(
      (s) => s.verificationStatus === "verified"
    ).length;

    const signalCount = [
      hasArchitecture,
      hasChallenges,
      hasProblem,
      hasOutcomes,
      hasDesc,
      hasMetrics,
    ].filter(Boolean).length;

    if (signalCount >= 3) deepProjectCount += 1;
    if (proj.url?.trim()) liveUrlCount += 1;

    depthPoints += Math.min(
      9,
      3 +
        (hasArchitecture ? 2 : 0) +
        (hasChallenges ? 2 : 0) +
        (hasOutcomes || hasMetrics ? 2 : 0) +
        (verifiedSkills >= 2 ? 1 : 0)
    );
  }

  const projAchievements = verifiedAchievements.filter((a) => a.projectId !== null);
  const rawScore = depthPoints + Math.min(4, liveUrlCount * 2) + Math.min(3, projAchievements.length * 1.5);
  const score = Math.min(30, Math.round(rawScore));

  justifications.push(
    `${verifiedProjects.length} verified engineering project(s) (${deepProjectCount} with architectural/problem-solving depth, ${liveUrlCount} with live/repo URLs).`
  );

  return { score, maxScore: 30, justifications };
}

function scoreOpenSourceAndPublicCode(
  careerProfile: FullCareerProfile,
  verifiedProjects: readonly ProjectRecord[],
  verifiedExperiences: readonly ExperienceRecord[],
  verifiedAchievements: readonly AchievementRecord[],
  verifiedBulletTexts: readonly string[]
): AtsRubricCategoryBreakdown {
  const justifications: string[] = [];
  let score = 0;

  const verifiedProfile =
    careerProfile.profile?.verificationStatus === "verified"
      ? careerProfile.profile
      : null;

  if (verifiedProfile?.githubUrl?.trim()) {
    score += 7;
    justifications.push("Verified GitHub profile URL present.");
  }
  if (verifiedProfile?.websiteUrl?.trim()) {
    score += 3;
    justifications.push("Verified engineering portfolio/website URL present.");
  }

  let publicRepoProjects = 0;
  let ossKeywordSignals = 0;

  for (const proj of verifiedProjects) {
    if (proj.url && OSS_URL_RE.test(proj.url)) {
      publicRepoProjects += 1;
    }
    const text = [
      proj.name,
      proj.description,
      proj.architecture,
      proj.challengesSolved,
      proj.outcomes,
    ]
      .filter(Boolean)
      .join(" ");
    if (OSS_KEYWORD_RE.test(text)) {
      ossKeywordSignals += 1;
    }
  }

  for (const exp of verifiedExperiences) {
    if (exp.description && OSS_KEYWORD_RE.test(exp.description)) {
      ossKeywordSignals += 1;
    }
  }

  for (const ach of verifiedAchievements) {
    if (OSS_KEYWORD_RE.test(ach.text)) {
      ossKeywordSignals += 1;
    }
  }

  for (const bullet of verifiedBulletTexts) {
    if (OSS_KEYWORD_RE.test(bullet) || OSS_URL_RE.test(bullet)) {
      ossKeywordSignals += 1;
    }
  }

  const verifiedOssEvidenceLinks = careerProfile.evidenceLinks.filter(
    (link) =>
      link.verificationStatus === "verified" &&
      Boolean(link.excerpt && (OSS_URL_RE.test(link.excerpt) || OSS_KEYWORD_RE.test(link.excerpt)))
  ).length;

  score += Math.min(14, publicRepoProjects * 7);
  score += Math.min(10, ossKeywordSignals * 4);
  score += Math.min(4, verifiedOssEvidenceLinks * 2);

  score = Math.min(35, score);

  if (publicRepoProjects > 0) {
    justifications.push(
      `${publicRepoProjects} verified project(s) linked to public source repositories.`
    );
  }
  if (ossKeywordSignals > 0) {
    justifications.push(
      `${ossKeywordSignals} verified open-source, benchmark, or public package contribution signal(s).`
    );
  }
  if (score === 0) {
    justifications.push(
      "No verified GitHub URL, public repository links, or OSS contributions recorded."
    );
  }

  return { score, maxScore: 35, justifications };
}

function scoreTechnicalSkillsDepth(
  careerProfile: FullCareerProfile
): AtsRubricCategoryBreakdown {
  const justifications: string[] = [];
  const verifiedSkills = careerProfile.skills.filter(
    (s) => s.verificationStatus === "verified"
  );

  if (verifiedSkills.length === 0) {
    justifications.push("No verified technical skills found.");
    return { score: 0, maxScore: 10, justifications };
  }

  const categories = new Set(
    verifiedSkills
      .map((s) => s.category?.trim().toLowerCase())
      .filter((c): c is string => Boolean(c))
  );
  const withProficiency = verifiedSkills.filter((s) =>
    Boolean(s.proficiency?.trim())
  ).length;

  const breadthPts = Math.min(5, Math.floor(verifiedSkills.length / 3));
  const categoryPts = Math.min(3, categories.size);
  const proficiencyPts = withProficiency >= 3 ? 2 : withProficiency >= 1 ? 1 : 0;

  const score = Math.min(10, breadthPts + categoryPts + proficiencyPts);
  justifications.push(
    `${verifiedSkills.length} verified skill(s) spanning ${Math.max(1, categories.size)} category group(s).`
  );

  return { score, maxScore: 10, justifications };
}

function scoreQuantifiedImpactBonus(
  verifiedExperiences: readonly ExperienceRecord[],
  verifiedProjects: readonly ProjectRecord[],
  verifiedAchievements: readonly AchievementRecord[],
  verifiedBulletTexts: readonly string[]
): AtsRubricCategoryBreakdown {
  const justifications: string[] = [];
  let metricSignals = 0;

  for (const ach of verifiedAchievements) {
    if (ach.metricValue !== null || hasQuantifiedImpact(ach.text)) {
      metricSignals += 1;
    }
  }

  for (const proj of verifiedProjects) {
    const projCorpus = [proj.outcomes, proj.description, proj.metricsJson]
      .filter(Boolean)
      .join(" ");
    if (proj.metrics !== null || hasQuantifiedImpact(projCorpus)) {
      metricSignals += countDistinctMetricMatches(projCorpus) || 1;
    }
  }

  for (const exp of verifiedExperiences) {
    if (exp.description && hasQuantifiedImpact(exp.description)) {
      metricSignals += Math.min(3, countDistinctMetricMatches(exp.description));
    }
  }

  for (const bullet of verifiedBulletTexts) {
    if (hasQuantifiedImpact(bullet)) {
      metricSignals += 1;
    }
  }

  const verifiedLiveLinks = verifiedProjects.filter((p) =>
    Boolean(p.url?.trim())
  ).length;

  const score = Math.min(20, metricSignals * 3 + Math.min(4, verifiedLiveLinks * 2));
  if (metricSignals > 0) {
    justifications.push(
      `${metricSignals} verified quantified scale/impact signal(s) detected.`
    );
  } else {
    justifications.push(
      "No quantified metrics (latency, throughput, cost, users, %) verified yet."
    );
  }

  return { score, maxScore: 20, justifications };
}

function computeVaguenessDeduction(
  verifiedExperiences: readonly ExperienceRecord[],
  verifiedProjects: readonly ProjectRecord[],
  verifiedBulletTexts: readonly string[]
): { points: number; reasons: string[] } {
  let vagueCount = 0;
  const reasons: string[] = [];

  for (const exp of verifiedExperiences) {
    const desc = exp.description?.trim() ?? "";
    if (desc.length > 0 && desc.length < 25 && !hasQuantifiedImpact(desc)) {
      vagueCount += 1;
      reasons.push(`Experience "${exp.title}" has an overly brief description.`);
    } else if (desc && VAGUE_PHRASE_RE.test(desc) && !hasQuantifiedImpact(desc)) {
      vagueCount += 1;
      reasons.push(`Experience "${exp.title}" contains generic phrasing without concrete outcomes.`);
    }
  }

  for (const proj of verifiedProjects) {
    const combined = [proj.description, proj.outcomes, proj.roleContribution]
      .filter(Boolean)
      .join(" ")
      .trim();
    if (combined.length > 0 && combined.length < 25) {
      vagueCount += 1;
      reasons.push(`Project "${proj.name}" lacks technical detail.`);
    }
  }

  for (const bullet of verifiedBulletTexts) {
    if (VAGUE_PHRASE_RE.test(bullet) && !hasQuantifiedImpact(bullet)) {
      vagueCount += 1;
      reasons.push(`Resume bullet uses generic phrasing ("${bullet.slice(0, 48)}...").`);
    }
  }

  const points = Math.min(15, vagueCount * 3);
  return { points, reasons: reasons.slice(0, 5) };
}

/**
 * Stage 4 HackerRank `hiring-agent`-inspired SWE Portfolio & Engineering Quality
 * rubric (0–120). Strictly evaluates ONLY `verificationStatus === "verified"` facts
 * and verified resume bullets, completely ignoring `needs_review` and `rejected` items.
 */
export function evaluateEngineeringRubric(params: {
  careerProfile: FullCareerProfile;
  doc?: StructuredResumeDocument | null;
}): AtsStage4EngineeringRubricResult {
  const { careerProfile, doc } = params;

  const verifiedExperiences = careerProfile.experiences.filter(
    (e) => e.verificationStatus === "verified"
  );
  const verifiedProjects = careerProfile.projects.filter(
    (p) => p.verificationStatus === "verified"
  );
  const verifiedAchievements = careerProfile.achievements.filter(
    (a) => a.verificationStatus === "verified"
  );
  const verifiedSkills = careerProfile.skills.filter(
    (s) => s.verificationStatus === "verified"
  );
  const verifiedCerts = careerProfile.certifications.filter(
    (c) => c.verificationStatus === "verified"
  );
  const verifiedEducation = careerProfile.education.filter(
    (ed) => ed.verificationStatus === "verified"
  );

  let ignoredUnverifiedCount =
    (careerProfile.experiences.length - verifiedExperiences.length) +
    (careerProfile.projects.length - verifiedProjects.length) +
    (careerProfile.achievements.length - verifiedAchievements.length) +
    (careerProfile.skills.length - verifiedSkills.length) +
    (careerProfile.certifications.length - verifiedCerts.length) +
    (careerProfile.education.length - verifiedEducation.length);

  if (
    careerProfile.profile &&
    careerProfile.profile.verificationStatus !== "verified"
  ) {
    ignoredUnverifiedCount += 1;
  }

  const verifiedBulletTexts: string[] = [];
  if (doc) {
    for (const section of doc.sections) {
      if (section.type === "summary" && section.summaryText?.trim()) {
        if (section.summaryVerificationStatus === "verified") {
          verifiedBulletTexts.push(section.summaryText.trim());
        } else {
          ignoredUnverifiedCount += 1;
        }
      }
      for (const entry of section.entries) {
        for (const bullet of entry.bullets) {
          if (bullet.verificationStatus === "verified") {
            verifiedBulletTexts.push(bullet.text);
          } else {
            ignoredUnverifiedCount += 1;
          }
        }
      }
    }
  }

  const verifiedClaimsCount =
    verifiedExperiences.length +
    verifiedProjects.length +
    verifiedAchievements.length +
    verifiedSkills.length +
    verifiedCerts.length +
    verifiedEducation.length +
    (careerProfile.profile?.verificationStatus === "verified" ? 1 : 0);

  const productionExperience = scoreProductionExperience(
    verifiedExperiences,
    verifiedAchievements,
    verifiedBulletTexts
  );
  const selfProjects = scoreSelfProjects(verifiedProjects, verifiedAchievements);
  const openSourceAndPublicCode = scoreOpenSourceAndPublicCode(
    careerProfile,
    verifiedProjects,
    verifiedExperiences,
    verifiedAchievements,
    verifiedBulletTexts
  );
  const technicalSkillsDepth = scoreTechnicalSkillsDepth(careerProfile);
  const quantifiedImpactBonus = scoreQuantifiedImpactBonus(
    verifiedExperiences,
    verifiedProjects,
    verifiedAchievements,
    verifiedBulletTexts
  );
  const vaguenessDeduction = computeVaguenessDeduction(
    verifiedExperiences,
    verifiedProjects,
    verifiedBulletTexts
  );

  const rawTotal =
    productionExperience.score +
    selfProjects.score +
    openSourceAndPublicCode.score +
    technicalSkillsDepth.score +
    quantifiedImpactBonus.score -
    vaguenessDeduction.points;

  const hiringAgentScore120 = Math.max(0, Math.min(120, Math.round(rawTotal)));
  const engineeringQualityScore = Math.max(
    0,
    Math.min(100, Math.round((hiringAgentScore120 / 120) * 100))
  );

  const justifications = [
    ...productionExperience.justifications,
    ...selfProjects.justifications,
    ...openSourceAndPublicCode.justifications,
    ...technicalSkillsDepth.justifications,
    ...quantifiedImpactBonus.justifications,
    ...(vaguenessDeduction.points > 0
      ? [`-${vaguenessDeduction.points} pts vagueness deduction applied.`]
      : []),
    ...(ignoredUnverifiedCount > 0
      ? [
          `Strictly excluded ${ignoredUnverifiedCount} unverified/rejected Master or draft claim(s) from rubric scoring.`,
        ]
      : []),
  ];

  return {
    hiringAgentScore120,
    engineeringQualityScore,
    productionExperience,
    selfProjects,
    openSourceAndPublicCode,
    technicalSkillsDepth,
    quantifiedImpactBonus,
    vaguenessDeduction,
    verifiedClaimsCount,
    ignoredUnverifiedCount,
    justifications,
  };
}
