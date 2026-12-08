import type {
  ResumeSection,
  StructuredResumeDocument,
} from "../../ai/schemas/resume-generation";
import type { AtsStage1ParseIntegrityResult } from "./types";

interface PositionedTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  rawIndex: number;
}

interface YBand {
  y: number;
  items: PositionedTextItem[];
}

const CORE_ATS_SECTIONS = ["experience", "skills", "education"] as const;

const DATE_YEAR = "(?:19|20)\\d{2}";
const DATE_MONTH =
  "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?";
const DATE_MONTH_YEAR = `(?:${DATE_MONTH}\\s+(?:${DATE_YEAR}|'?\\d{2})|\\d{1,2}[/.]${DATE_YEAR})`;
const DATE_ISO_MONTH = `${DATE_YEAR}[-/.]\\d{1,2}`;
const DATE_POINT = `(?:${DATE_MONTH_YEAR}|${DATE_ISO_MONTH}|${DATE_YEAR}|present|current|now|remote|hybrid|on[- ]?site|onsite)`;
const DATE_RANGE_RE = new RegExp(
  `^${DATE_POINT}\\s*(?:-|–|—|to|through|until)\\s*${DATE_POINT}$`,
  "i"
);
const DATE_POINT_ONLY_RE = new RegExp(`^${DATE_POINT}$`, "i");
const REMOTE_META_RE =
  /^(?:remote|hybrid|on[- ]?site)(?:\s*[-–—/]\s*(?:worldwide|global|anywhere))?(?:\s*\([^)]*\))?$/i;
const LOCATION_SHORT_RE =
  /^[^,]{2,24},\s*(?:[A-Z]{2}|(?:United States|USA|Canada|India|United Kingdom|UK|Germany|France|Netherlands|Singapore|Ireland|Spain|Japan|Switzerland|Sweden|Poland|Brazil|Mexico|Australia|Remote))$/;

function normalizeForMatch(raw: string): string {
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function getSectionContentText(section: ResumeSection): string[] {
  const parts: string[] = [];
  if (section.summaryText?.trim()) {
    parts.push(section.summaryText.trim());
  }
  for (const entry of section.entries) {
    parts.push(entry.heading);
    if (entry.subheading) parts.push(entry.subheading);
    if (entry.location) parts.push(entry.location);
    if (entry.dateRange) parts.push(entry.dateRange);
    for (const bullet of entry.bullets) {
      parts.push(bullet.text);
    }
  }
  for (const group of section.skillGroups) {
    if (group.label) parts.push(group.label);
    for (const item of group.items) {
      parts.push(item.name);
    }
  }
  return parts.filter((p) => p.trim().length > 0);
}

function groupItemsIntoYBands(
  items: PositionedTextItem[],
  tolerance = 4
): YBand[] {
  const bands: YBand[] = [];
  for (const item of items) {
    let targetBand: YBand | null = null;
    for (const band of bands) {
      if (Math.abs(band.y - item.y) <= tolerance) {
        targetBand = band;
        break;
      }
    }
    if (targetBand) {
      targetBand.items.push(item);
    } else {
      bands.push({ y: item.y, items: [item] });
    }
  }

  // PDF Y-coordinates grow upward; sort top-to-bottom (descending Y).
  bands.sort((a, b) => b.y - a.y);
  for (const band of bands) {
    band.items.sort((a, b) => a.x - b.x);
  }
  return bands;
}

function isLikelyRightAlignedMeta(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length > 36) return false;
  const normalized = trimmed.replace(/\s+/g, " ");
  if (DATE_RANGE_RE.test(normalized) || DATE_POINT_ONLY_RE.test(normalized)) {
    return true;
  }
  if (REMOTE_META_RE.test(normalized)) return true;
  return LOCATION_SHORT_RE.test(normalized);
}

/**
 * Inspects Y-bands on a PDF page for multi-column X-coordinate interleaving
 * (e.g., two prose columns sharing Y coordinates) while avoiding false positives
 * on single-column right-aligned dates or contact rows.
 */
function detectPageColumnBleed(bands: YBand[], pageWidth: number): boolean {
  const midX = pageWidth * 0.45;
  let multiColumnProseBands = 0;
  let interleavedBands = 0;

  // Skip the topmost header band(s) where contact info may sit side-by-side
  const bodyBands = bands.length > 2 ? bands.slice(2) : bands;

  for (const band of bodyBands) {
    const nonEmpty = band.items.filter((i) => i.str.trim().length > 0);
    if (nonEmpty.length < 2) continue;

    // Check raw PDF stream X reversals on the same Y-band
    const rawOrdered = [...nonEmpty].sort((a, b) => a.rawIndex - b.rawIndex);
    for (let i = 1; i < rawOrdered.length; i++) {
      if (rawOrdered[i].x + 25 < rawOrdered[i - 1].x) {
        interleavedBands += 1;
        break;
      }
    }

    // Group horizontally close items into column clusters separated by > 45pt gaps
    const clusters: { startX: number; endX: number; text: string }[] = [];
    for (const item of nonEmpty) {
      const estEnd = item.x + Math.max(item.width, item.str.length * 4.5);
      const prev = clusters[clusters.length - 1];
      if (prev && item.x - prev.endX <= 45) {
        prev.endX = Math.max(prev.endX, estEnd);
        prev.text = `${prev.text} ${item.str.trim()}`.trim();
      } else {
        clusters.push({
          startX: item.x,
          endX: estEnd,
          text: item.str.trim(),
        });
      }
    }

    if (clusters.length >= 2) {
      const left = clusters[0];
      const right = clusters[clusters.length - 1];
      const gap = right.startX - left.endX;
      const spansMidline = left.startX < midX && right.startX >= midX * 0.85;
      const rightIsProse =
        !isLikelyRightAlignedMeta(right.text) &&
        (right.text.length >= 16 || right.text.split(/\s+/).length >= 3);

      if (gap > 45 && spansMidline && (clusters.length >= 3 || rightIsProse)) {
        multiColumnProseBands += 1;
      }
    }
  }

  return multiColumnProseBands >= 3 || interleavedBands >= 3;
}

function checkContactInfo(
  textNorm: string,
  doc: StructuredResumeDocument
): { ok: boolean; warning: string | null } {
  const fullNameNorm = normalizeForMatch(doc.header.fullName);
  const nameTokens = fullNameNorm.split(/\s+/).filter((t) => t.length >= 2);
  const nameFound =
    fullNameNorm.length > 0 &&
    (textNorm.includes(fullNameNorm) ||
      (nameTokens.length > 0 && nameTokens.every((tok) => textNorm.includes(tok))));

  const email = doc.header.email?.trim().toLowerCase() ?? "";
  const emailFound = email
    ? textNorm.includes(email)
    : /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(textNorm);

  if (!nameFound && !emailFound) {
    return {
      ok: false,
      warning: "Candidate name and email could not be parsed cleanly from PDF text.",
    };
  }
  if (!nameFound) {
    return {
      ok: false,
      warning: `Candidate name "${doc.header.fullName}" was not found in extracted text.`,
    };
  }
  if (!emailFound) {
    return {
      ok: false,
      warning: "Candidate email address could not be parsed cleanly.",
    };
  }
  return { ok: true, warning: null };
}

function checkSectionsPresence(
  textNorm: string,
  doc: StructuredResumeDocument
): { missingSections: string[]; warnings: string[] } {
  const missingSections: string[] = [];
  const warnings: string[] = [];

  const presentTypes = new Set(
    doc.sections
      .filter((s) => getSectionContentText(s).length > 0)
      .map((s) => s.type)
  );

  for (const core of CORE_ATS_SECTIONS) {
    if (!presentTypes.has(core)) {
      missingSections.push(core);
    }
  }

  // Verify section titles in the document are actually legible in extracted text
  for (const section of doc.sections) {
    if (getSectionContentText(section).length === 0) continue;
    const titleNorm = normalizeForMatch(section.title);
    const typeAlias = section.type.toLowerCase();
    if (
      titleNorm &&
      !textNorm.includes(titleNorm) &&
      !textNorm.includes(typeAlias)
    ) {
      missingSections.push(section.type);
      warnings.push(
        `Section header "${section.title}" (${section.type}) was missing or garbled in parsed text.`
      );
    }
  }

  const dedupedMissing = Array.from(new Set(missingSections));
  if (dedupedMissing.length > 0 && warnings.length === 0) {
    warnings.push(
      `Missing standard ATS sections: ${dedupedMissing.join(", ")}.`
    );
  }

  return { missingSections: dedupedMissing, warnings };
}

/**
 * Fast structural AST audit when no rendered PDF buffer is available
 * (used during inner refinement loops before final PDF rendering).
 */
function auditAstStructure(
  doc: StructuredResumeDocument
): AtsStage1ParseIntegrityResult {
  const warnings: string[] = [];
  const textParts: string[] = [
    doc.header.fullName,
    doc.header.headline ?? "",
    doc.header.email ?? "",
    doc.header.phone ?? "",
    doc.header.location ?? "",
    ...doc.header.links.map((l) => `${l.label} ${l.url}`),
  ];

  let emptySectionsCount = 0;
  for (const section of doc.sections) {
    const content = getSectionContentText(section);
    if (content.length === 0) {
      emptySectionsCount += 1;
    } else {
      textParts.push(section.title, ...content);
    }
  }

  const combinedText = textParts.filter(Boolean).join("\n");
  const textNorm = normalizeForMatch(combinedText);
  const charCount = combinedText.replace(/\s+/g, " ").trim().length;
  const estimatedPages = Math.max(1, Math.ceil(charCount / 3000));

  const contact = checkContactInfo(textNorm, doc);
  if (contact.warning) warnings.push(contact.warning);

  const sectionCheck = checkSectionsPresence(textNorm, doc);
  warnings.push(...sectionCheck.warnings);

  if (emptySectionsCount > 0) {
    warnings.push(`${emptySectionsCount} resume section(s) contain no content.`);
  }
  if (charCount < 100) {
    warnings.push(
      `Extracted resume AST text is too sparse (${charCount} chars; minimum 100 recommended).`
    );
  }
  if (estimatedPages > 2) {
    warnings.push(
      `Estimated length (${estimatedPages} pages) exceeds recommended 1–2 page ATS target.`
    );
  }

  let score = 100;
  if (!contact.ok) score -= 20;
  if (charCount < 100) score -= 35;
  score -= Math.min(30, sectionCheck.missingSections.length * 10);
  if (emptySectionsCount > 0) score -= Math.min(10, emptySectionsCount * 5);
  if (estimatedPages > 2) score -= Math.min(20, (estimatedPages - 2) * 10);

  return {
    score: Math.max(0, Math.min(100, Math.round(score))),
    pageCount: estimatedPages,
    charCount,
    columnBleedDetected: false,
    missingSections: sectionCheck.missingSections,
    contactParsedOk: contact.ok,
    warnings: Array.from(new Set(warnings)),
    readingOrderText: combinedText,
  };
}

/**
 * Audits rendered PDF parse integrity (Workday/Greenhouse style) using `pdfjs-dist`
 * X/Y text coordinates to detect column bleed, reading-order extraction, contact
 * parsing, section header legibility, and page budget fit.
 * Falls back to structural AST check when `pdfBuffer === null`.
 */
export async function auditPdfParseIntegrity(
  pdfBuffer: Buffer | null,
  doc: StructuredResumeDocument
): Promise<AtsStage1ParseIntegrityResult> {
  if (pdfBuffer === null) {
    return auditAstStructure(doc);
  }

  const warnings: string[] = [];
  let pageCount = 0;
  let columnBleedDetected = false;
  const pageTexts: string[] = [];
  const pageNonWsCounts: number[] = [];

  let loadingTask: { destroy: () => Promise<void> } | null = null;

  try {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const data = Uint8Array.from(pdfBuffer);

    const task = pdfjs.getDocument({
      data,
      verbosity: 0,
      isEvalSupported: false,
      useSystemFonts: true,
      disableFontFace: true,
      useWorkerFetch: false,
      disableWorkerRendering: true,
      disableWorker: true,
    } as Parameters<typeof pdfjs.getDocument>[0] & { disableWorker?: boolean });
    loadingTask = task;

    const pdfDoc = await task.promise;
    pageCount = pdfDoc.numPages;

    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
      const page = await pdfDoc.getPage(pageNum);
      try {
        const viewport = page.getViewport({ scale: 1 });
        const textContent = await page.getTextContent();
        const positioned: PositionedTextItem[] = [];

        for (let idx = 0; idx < textContent.items.length; idx++) {
          const item = textContent.items[idx];
          if (!("str" in item)) continue;
          const textItem = item as {
            str: string;
            transform?: number[];
            width?: number;
          };
          const str = textItem.str ?? "";
          if (!str.trim()) continue;
          const transform = Array.isArray(textItem.transform)
            ? textItem.transform
            : [1, 0, 0, 1, 0, 0];
          positioned.push({
            str,
            x: Number(transform[4] ?? 0),
            y: Number(transform[5] ?? 0),
            width: Number(textItem.width ?? 0),
            rawIndex: idx,
          });
        }

        const bands = groupItemsIntoYBands(positioned);
        if (detectPageColumnBleed(bands, viewport.width || 612)) {
          columnBleedDetected = true;
        }

        const lines = bands.map((b) =>
          b.items
            .map((i) => i.str.trim())
            .filter(Boolean)
            .join(" ")
        );
        const pageText = lines.join("\n").trim();
        pageTexts.push(pageText);
        pageNonWsCounts.push(pageText.replace(/\s+/g, "").length);
      } finally {
        page.cleanup();
      }
    }
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to parse PDF buffer.";
    return {
      score: 0,
      pageCount: 0,
      charCount: 0,
      columnBleedDetected: false,
      missingSections: [...CORE_ATS_SECTIONS],
      contactParsedOk: false,
      warnings: [`PDF parse failure: ${message}`],
      readingOrderText: "",
    };
  } finally {
    if (loadingTask) {
      await loadingTask.destroy().catch(() => {
        // Ignore cleanup errors after completion or failure
      });
    }
  }

  const readingOrderText = pageTexts.join("\n\n").trim();
  const charCount = readingOrderText.replace(/\s+/g, " ").trim().length;
  const textNorm = normalizeForMatch(readingOrderText);

  if (columnBleedDetected) {
    warnings.push(
      "Multi-column X-coordinate interleaving (column bleed) detected on same Y-band; single-column ATS layout recommended."
    );
  }

  if (charCount < 100) {
    warnings.push(
      `Extracted PDF text is nearly empty (${charCount} chars; minimum 100 required for ATS parsing).`
    );
  }

  const contact = checkContactInfo(textNorm, doc);
  if (contact.warning) warnings.push(contact.warning);

  const sectionCheck = checkSectionsPresence(textNorm, doc);
  warnings.push(...sectionCheck.warnings);

  if (pageCount === 0) {
    warnings.push("PDF contains 0 pages.");
  } else if (pageCount > 2) {
    warnings.push(
      `Resume spans ${pageCount} pages; 1–2 pages optimal for ATS screening.`
    );
  } else if (pageCount === 2 && pageNonWsCounts[0] > 0) {
    const page2Ratio = pageNonWsCounts[1] / pageNonWsCounts[0];
    if (page2Ratio < 0.3) {
      warnings.push(
        `Sparse second-page overflow detected (${Math.round(page2Ratio * 100)}% of page 1 density).`
      );
    }
  }

  let score = 100;
  if (columnBleedDetected) score -= 28;
  if (charCount < 100) score -= 40;
  if (!contact.ok) score -= 20;
  score -= Math.min(30, sectionCheck.missingSections.length * 10);
  if (pageCount > 2) {
    score -= Math.min(20, (pageCount - 2) * 10);
  } else if (
    pageCount === 2 &&
    pageNonWsCounts[0] > 0 &&
    pageNonWsCounts[1] / pageNonWsCounts[0] < 0.3
  ) {
    score -= 8;
  }

  return {
    score: Math.max(0, Math.min(100, Math.round(score))),
    pageCount,
    charCount,
    columnBleedDetected,
    missingSections: sectionCheck.missingSections,
    contactParsedOk: contact.ok,
    warnings: Array.from(new Set(warnings)),
    readingOrderText,
  };
}
