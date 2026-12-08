import { getResumeTemplateDefinition } from "./resume-templates";

/**
 * Shared resume page estimator used by both the client preview and the server
 * tailoring budget. Keeping one implementation means the page count the user
 * sees in the studio matches the budget the generator targets.
 */

export interface ResumePageEstimateSettings {
  template: string;
  paperSize: "A4" | "Letter";
  fontSizeScale: number;
  lineHeightScale: number;
  marginPreset: "compact" | "standard" | "relaxed";
  showSummary: boolean;
  showProjects: boolean;
  showAchievements: boolean;
  showCertifications: boolean;
  showLanguages: boolean;
}

export interface ResumePageEstimateSection {
  type: string;
  summaryText?: string | null;
  entries: ReadonlyArray<{ bullets: ReadonlyArray<{ text: string }> }>;
  skillGroups: ReadonlyArray<{ items: ReadonlyArray<{ name: string }> }>;
}

export interface ResumePageEstimateContent {
  sections: ReadonlyArray<ResumePageEstimateSection>;
}

export function isResumeSectionVisibleForPageEstimate(
  sectionType: string,
  settings: ResumePageEstimateSettings
): boolean {
  switch (sectionType) {
    case "summary":
      return settings.showSummary;
    case "projects":
      return settings.showProjects;
    case "achievements":
      return settings.showAchievements;
    case "certifications":
      return settings.showCertifications;
    case "languages":
      return settings.showLanguages;
    default:
      return true;
  }
}

/**
 * Estimates page count from word & line density and paper/margin configuration.
 */
export function estimateResumePages(
  content: ResumePageEstimateContent,
  settings: ResumePageEstimateSettings
): number {
  let words = 0;
  let lines = 4;
  for (const sec of content.sections) {
    if (!isResumeSectionVisibleForPageEstimate(sec.type, settings)) continue;
    lines += 2.2;
    if (sec.summaryText) {
      const w = sec.summaryText.trim().split(/\s+/).filter(Boolean).length;
      words += w;
      lines += Math.max(1, Math.ceil(w / 14));
    }
    for (const sg of sec.skillGroups) {
      const w = sg.items
        .map((i) => i.name)
        .join(", ")
        .split(/\s+/)
        .filter(Boolean).length;
      words += w;
      lines += Math.max(1.3, Math.ceil(w / 13));
    }
    for (const ent of sec.entries) {
      lines += 2;
      for (const b of ent.bullets) {
        const w = b.text.trim().split(/\s+/).filter(Boolean).length;
        words += w;
        lines += Math.max(1, Math.ceil(w / 13));
      }
    }
  }
  const marginLinesBonus =
    settings.marginPreset === "compact"
      ? 4
      : settings.marginPreset === "relaxed"
        ? -4
        : 0;
  const paperFactor = settings.paperSize === "A4" ? 1.04 : 1.0;
  const template = getResumeTemplateDefinition(settings.template);
  const templateDensityFactor =
    template.style.baseFontScale * template.style.lineHeightScale;
  const linesPerPage = Math.max(
    28,
    (46 + marginLinesBonus) *
      paperFactor *
      (1 / settings.fontSizeScale) *
      (1 / settings.lineHeightScale) *
      (1 / templateDensityFactor)
  );
  if (words === 0 && lines <= 5) return 1;
  return Math.max(1, Math.ceil(lines / linesPerPage));
}
