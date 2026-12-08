/**
 * Shared ATS-safe resume template catalog.
 *
 * Every template is a single-column layout that uses standard fonts, selectable
 * text, real heading paragraphs, and no tables, text boxes, columns, icons, or
 * images. Templates only change typography, color, alignment, and spacing so
 * exported PDF/DOCX files stay easy for applicant tracking systems to parse.
 */

export const RESUME_TEMPLATE_IDS = [
  "ats-classic",
  "ats-modern",
  "ats-compact",
  "ats-executive",
] as const;

export type ResumeTemplateId = (typeof RESUME_TEMPLATE_IDS)[number];

export type ResumeTemplateFontFamily = "sans" | "serif";
export type ResumeTemplateHeaderAlign = "left" | "center";
export type ResumeTemplateHeadingRule = "full" | "accent" | "none";

export interface ResumeTemplateStyle {
  fontFamily: ResumeTemplateFontFamily;
  accentColor: string;
  headingColor: string;
  nameColor: string;
  headerAlign: ResumeTemplateHeaderAlign;
  headerRule: ResumeTemplateHeadingRule;
  headerRuleColor: string;
  headerRuleWidthPt: number;
  sectionRule: ResumeTemplateHeadingRule;
  sectionRuleColor: string;
  sectionRuleWidthPt: number;
  sectionHeadingLetterSpacingEm: number;
  nameSizeEm: number;
  baseFontScale: number;
  lineHeightScale: number;
  sectionGapPt: number;
  entryGapPt: number;
  bulletIndentPt: number;
}

export interface ResumeTemplateDefinition {
  id: ResumeTemplateId;
  name: string;
  tagline: string;
  description: string;
  bestFor: string;
  atsNotes: string;
  style: ResumeTemplateStyle;
}

export const RESUME_TEMPLATE_CATALOG: readonly ResumeTemplateDefinition[] = [
  {
    id: "ats-classic",
    name: "ATS Classic",
    tagline: "Timeless single-column structure",
    description:
      "A conservative, high-contrast layout with clear uppercase section headings and generous line spacing.",
    bestFor: "General applications and conservative industries",
    atsNotes:
      "Single column, standard sans-serif type, plain headings, no tables or graphics.",
    style: {
      fontFamily: "sans",
      accentColor: "#111827",
      headingColor: "#111827",
      nameColor: "#0f172a",
      headerAlign: "left",
      headerRule: "accent",
      headerRuleColor: "#111827",
      headerRuleWidthPt: 1.25,
      sectionRule: "full",
      sectionRuleColor: "#d1d5db",
      sectionRuleWidthPt: 0.75,
      sectionHeadingLetterSpacingEm: 0.06,
      nameSizeEm: 1.85,
      baseFontScale: 1,
      lineHeightScale: 1,
      sectionGapPt: 10,
      entryGapPt: 6,
      bulletIndentPt: 14,
    },
  },
  {
    id: "ats-modern",
    name: "ATS Modern",
    tagline: "Crisp navy hierarchy for tech roles",
    description:
      "A clean left-aligned layout with a restrained navy accent, strong section breaks, and compact bullet rhythm.",
    bestFor: "Software, product, data, and technical roles",
    atsNotes:
      "Single column, standard sans-serif type, text-only accents, real list elements.",
    style: {
      fontFamily: "sans",
      accentColor: "#1f3a5f",
      headingColor: "#1f3a5f",
      nameColor: "#0f172a",
      headerAlign: "left",
      headerRule: "accent",
      headerRuleColor: "#1f3a5f",
      headerRuleWidthPt: 1.5,
      sectionRule: "full",
      sectionRuleColor: "#c7d2e0",
      sectionRuleWidthPt: 0.9,
      sectionHeadingLetterSpacingEm: 0.08,
      nameSizeEm: 1.9,
      baseFontScale: 1,
      lineHeightScale: 1,
      sectionGapPt: 10,
      entryGapPt: 6,
      bulletIndentPt: 14,
    },
  },
  {
    id: "ats-compact",
    name: "ATS Compact",
    tagline: "More evidence on a single page",
    description:
      "Tighter margins, slightly smaller type, and denser spacing for skill-heavy profiles that need every line.",
    bestFor: "Dense, skill-heavy, or one-page profiles",
    atsNotes:
      "Single column, standard sans-serif type, plain headings, no tables or graphics.",
    style: {
      fontFamily: "sans",
      accentColor: "#334155",
      headingColor: "#334155",
      nameColor: "#0f172a",
      headerAlign: "left",
      headerRule: "accent",
      headerRuleColor: "#334155",
      headerRuleWidthPt: 1.25,
      sectionRule: "full",
      sectionRuleColor: "#d7dde5",
      sectionRuleWidthPt: 0.75,
      sectionHeadingLetterSpacingEm: 0.05,
      nameSizeEm: 1.65,
      baseFontScale: 0.96,
      lineHeightScale: 0.94,
      sectionGapPt: 8,
      entryGapPt: 5,
      bulletIndentPt: 12,
    },
  },
  {
    id: "ats-executive",
    name: "ATS Executive",
    tagline: "Serif polish for senior candidates",
    description:
      "A centered serif header and measured section spacing that reads as senior without sacrificing machine parsing.",
    bestFor: "Staff, lead, architect, and leadership roles",
    atsNotes:
      "Single column, standard serif type, centered text-only header, real list elements.",
    style: {
      fontFamily: "serif",
      accentColor: "#3f3f46",
      headingColor: "#3f3f46",
      nameColor: "#18181b",
      headerAlign: "center",
      headerRule: "accent",
      headerRuleColor: "#a1a1aa",
      headerRuleWidthPt: 1,
      sectionRule: "full",
      sectionRuleColor: "#d6d3d1",
      sectionRuleWidthPt: 0.75,
      sectionHeadingLetterSpacingEm: 0.11,
      nameSizeEm: 2,
      baseFontScale: 1.02,
      lineHeightScale: 1.03,
      sectionGapPt: 11,
      entryGapPt: 7,
      bulletIndentPt: 15,
    },
  },
];

export const DEFAULT_RESUME_TEMPLATE_ID: ResumeTemplateId = "ats-modern";

export function isResumeTemplateId(value: unknown): value is ResumeTemplateId {
  return (
    typeof value === "string" &&
    (RESUME_TEMPLATE_IDS as readonly string[]).includes(value)
  );
}

export function getResumeTemplateDefinition(
  id: ResumeTemplateId | string | null | undefined
): ResumeTemplateDefinition {
  return (
    RESUME_TEMPLATE_CATALOG.find((template) => template.id === id) ??
    RESUME_TEMPLATE_CATALOG.find(
      (template) => template.id === DEFAULT_RESUME_TEMPLATE_ID
    )!
  );
}

export interface ResumeTemplateRecommendationInput {
  targetTitles?: string[];
  personaName?: string | null;
  personaTargetRoleFocus?: string | null;
  yearsExperience?: number | null;
  skillCount?: number | null;
  pagePreference?: "1_page" | "2_pages" | "auto" | null;
}

const SENIORITY_TEMPLATE_RE =
  /\b(principal|staff|lead|leader|director|head|vp|vice president|manager|architect)\b/i;
const TECHNICAL_TEMPLATE_RE =
  /\b(software|backend|back-end|frontend|front-end|full[- ]?stack|engineer|developer|platform|devops|cloud|data|ai|machine learning|security|mobile|sre)\b/i;

/**
 * Picks the template that best fits a candidate profile. Technical and
 * skill-dense profiles get Modern, senior leadership gets Executive, explicit
 * one-page targets get Compact, and everything else gets Classic.
 */
export function recommendResumeTemplate(
  input: ResumeTemplateRecommendationInput
): ResumeTemplateId {
  const roleText = [
    ...(input.targetTitles ?? []),
    input.personaName ?? "",
    input.personaTargetRoleFocus ?? "",
  ]
    .join(" ")
    .toLowerCase();
  const years = input.yearsExperience ?? 0;
  const skills = input.skillCount ?? 0;

  if (SENIORITY_TEMPLATE_RE.test(roleText) || years >= 9) {
    return "ats-executive";
  }
  if (input.pagePreference === "1_page" || skills >= 65) {
    return "ats-compact";
  }
  if (TECHNICAL_TEMPLATE_RE.test(roleText) || skills >= 20) {
    return "ats-modern";
  }
  return "ats-classic";
}
