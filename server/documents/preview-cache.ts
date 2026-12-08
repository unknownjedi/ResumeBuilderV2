import crypto from "node:crypto";
import fs from "node:fs";
import {
  ResumeTemplateSettingsSchema,
  type PaperSize,
  type ResumeTemplateSettings,
} from "../ai/schemas/resume-generation";
import {
  assertPathWithin,
  ensureAppDirectories,
  writeSecureFile,
} from "../files/paths";
import { exportHtmlToPdfBuffer } from "./resume-renderer";

export type PreviewDocumentKind = "resume" | "cover-letter";

export interface PdfPreviewExtractAudit {
  charCount: number;
  pageCount: number;
  warnings: string[];
  /** Bounded (first 4000 chars) reading-order text extracted from the PDF. */
  textPreview: string;
}

export interface PreviewCacheKeyInput {
  kind: PreviewDocumentKind;
  html: string;
  paperSize: PaperSize;
  templateSettings: ResumeTemplateSettings | Record<string, unknown>;
}

export interface GetOrRenderPreviewPdfInput {
  cacheKey: string;
  html: string;
  paperSize: PaperSize;
  renderPdfFn?: (html: string, paperSize: PaperSize) => Promise<Buffer>;
  appDataDir?: string;
  maxEntries?: number;
}

export interface GetOrRenderPreviewPdfResult {
  pdfBuffer: Buffer;
  cacheKey: string;
  cached: boolean;
  extractAudit: PdfPreviewExtractAudit;
}

export const PREVIEW_CACHE_MAX_ENTRIES = 50;
const CACHE_KEY_HEX_LENGTH = 32;
const CACHE_KEY_RE = /^[a-f0-9]{16,64}$/;
const MIN_SELECTABLE_TEXT_CHARS = 20;
export const PDF_TEXT_PREVIEW_MAX_CHARS = 4000;
const isPosix = process.platform !== "win32";

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry !== undefined) {
        sorted[key] = canonicalizeValue(entry);
      }
    }
    return sorted;
  }
  return value;
}

/**
 * Computes a stable SHA-256 content cache key (32 lowercase hex characters)
 * from document kind, rendered HTML, paper size, and template settings.
 */
export function buildPreviewCacheKey(input: PreviewCacheKeyInput): string {
  const parsedSettings = ResumeTemplateSettingsSchema.safeParse(
    input.templateSettings
  );
  const canonicalSettings = JSON.stringify(
    canonicalizeValue(
      parsedSettings.success ? parsedSettings.data : input.templateSettings
    )
  );
  return crypto
    .createHash("sha256")
    .update(input.kind)
    .update("\0")
    .update(input.paperSize)
    .update("\0")
    .update(canonicalSettings)
    .update("\0")
    .update(input.html)
    .digest("hex")
    .slice(0, CACHE_KEY_HEX_LENGTH);
}

/**
 * Ensures and returns the private preview-cache directory inside `tmp/preview-cache`.
 */
export function getPreviewCacheDir(appDataDir?: string): string {
  const paths = ensureAppDirectories(appDataDir);
  const cacheDir = assertPathWithin(paths.tmp, "preview-cache");
  fs.mkdirSync(cacheDir, {
    recursive: true,
    ...(isPosix ? { mode: 0o700 } : {}),
  });
  if (isPosix) {
    fs.chmodSync(cacheDir, 0o700);
  }
  return cacheDir;
}

function normalizeExtractedText(raw: string): string {
  return raw
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n+/g, " ")
    .trim();
}

/**
 * Uses `pdfjs-dist/legacy/build/pdf.mjs` to inspect page count, selectable
 * character count, and ATS text-extractability layout warnings.
 */
export async function extractPdfPreviewSummary(
  pdfBuffer: Buffer | Uint8Array
): Promise<PdfPreviewExtractAudit> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const data = Uint8Array.from(pdfBuffer);

  const loadingTask = pdfjs.getDocument({
    data,
    verbosity: 0,
    isEvalSupported: false,
    useSystemFonts: true,
    disableFontFace: true,
    useWorkerFetch: false,
    disableWorkerRendering: true,
    disableWorker: true,
  } as Parameters<typeof pdfjs.getDocument>[0] & { disableWorker?: boolean });

  let doc: Awaited<typeof loadingTask.promise> | null = null;
  try {
    doc = await loadingTask.promise;
    const pageCount = doc.numPages;
    const pageTexts: string[] = [];

    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber++) {
      const page = await doc.getPage(pageNumber);
      try {
        const textContent = await page.getTextContent();
        const parts: string[] = [];
        for (const item of textContent.items) {
          if (!("str" in item) || typeof item.str !== "string") continue;
          if (item.str.length > 0) {
            parts.push(item.str);
          }
        }
        const cleaned = normalizeExtractedText(parts.join(" "));
        if (cleaned) {
          pageTexts.push(cleaned);
        }
      } finally {
        page.cleanup();
      }
    }

    const combinedText = normalizeExtractedText(pageTexts.join(" "));
    const charCount = combinedText.length;
    const warnings: string[] = [];

    if (pageCount === 0) {
      warnings.push("Rendered PDF contains 0 pages.");
    } else if (charCount === 0) {
      warnings.push(
        "No selectable text detected in PDF (rendered pages may be scanned or image-only)."
      );
    } else if (charCount < MIN_SELECTABLE_TEXT_CHARS) {
      warnings.push(
        `Low selectable text count (${charCount} chars); verify ATS text extractability.`
      );
    }

    return {
      charCount,
      pageCount,
      warnings,
      textPreview: combinedText.slice(0, PDF_TEXT_PREVIEW_MAX_CHARS),
    };
  } finally {
    if (doc) {
      await doc.cleanup();
    }
    await loadingTask.destroy();
  }
}

function prunePreviewCache(
  cacheDir: string,
  maxEntries: number,
  preserveFileName?: string
): void {
  const entries = fs.readdirSync(cacheDir, { withFileTypes: true });
  const files: Array<{ name: string; fullPath: string; mtimeMs: number }> = [];

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".pdf")) {
      continue;
    }
    const fullPath = assertPathWithin(cacheDir, entry.name);
    const stat = fs.statSync(fullPath);
    files.push({
      name: entry.name,
      fullPath,
      mtimeMs: stat.mtimeMs,
    });
  }

  if (files.length <= maxEntries) {
    return;
  }

  files.sort((a, b) => {
    if (a.mtimeMs !== b.mtimeMs) {
      return a.mtimeMs - b.mtimeMs;
    }
    return a.name.localeCompare(b.name);
  });

  let remaining = files.length;
  for (const file of files) {
    if (remaining <= maxEntries) {
      break;
    }
    if (preserveFileName && file.name === preserveFileName) {
      continue;
    }
    fs.unlinkSync(file.fullPath);
    remaining -= 1;
  }
}

/**
 * Returns a cached PDF preview buffer when present (updating mtime for LRU),
 * or renders, caches (`0600`), prunes LRU entries beyond `maxEntries` (default 50),
 * and returns PDF extractability metadata.
 */
export async function getOrRenderPreviewPdf(
  input: GetOrRenderPreviewPdfInput
): Promise<GetOrRenderPreviewPdfResult> {
  if (!CACHE_KEY_RE.test(input.cacheKey)) {
    throw new Error(`Invalid preview cache key: ${input.cacheKey}`);
  }

  const cacheDir = getPreviewCacheDir(input.appDataDir);
  const cacheFileName = `${input.cacheKey}.pdf`;
  const cachePath = assertPathWithin(cacheDir, cacheFileName);

  if (fs.existsSync(cachePath)) {
    const stat = fs.statSync(cachePath);
    if (stat.isFile() && stat.size > 0) {
      const pdfBuffer = fs.readFileSync(cachePath);
      const now = new Date();
      fs.utimesSync(cachePath, now, now);
      const extractAudit = await extractPdfPreviewSummary(pdfBuffer);
      return {
        pdfBuffer,
        cacheKey: input.cacheKey,
        cached: true,
        extractAudit,
      };
    }
  }

  const rendered = input.renderPdfFn
    ? await input.renderPdfFn(input.html, input.paperSize)
    : await exportHtmlToPdfBuffer(input.html, input.paperSize);
  const pdfBuffer = Buffer.isBuffer(rendered)
    ? rendered
    : Buffer.from(rendered);

  writeSecureFile(cachePath, pdfBuffer);
  prunePreviewCache(
    cacheDir,
    Math.max(1, input.maxEntries ?? PREVIEW_CACHE_MAX_ENTRIES),
    cacheFileName
  );

  const extractAudit = await extractPdfPreviewSummary(pdfBuffer);
  return {
    pdfBuffer,
    cacheKey: input.cacheKey,
    cached: false,
    extractAudit,
  };
}

function toAsciiHeaderJson(value: unknown): string {
  return JSON.stringify(value).replace(/[^\x20-\x7E]/g, (ch) => {
    const code = ch.charCodeAt(0).toString(16).padStart(4, "0");
    return `\\u${code}`;
  });
}

/**
 * Builds standard security, caching, and ATS extractability headers for
 * binary PDF preview responses.
 */
export function buildPreviewPdfHeaders(
  result: GetOrRenderPreviewPdfResult
): Record<string, string> {
  return {
    "Content-Type": "application/pdf",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Preview-Cache-Hit": result.cached ? "true" : "false",
    "X-Preview-Page-Count": String(result.extractAudit.pageCount),
    "X-Preview-Char-Count": String(result.extractAudit.charCount),
    "X-Preview-Warnings": toAsciiHeaderJson(result.extractAudit.warnings),
  };
}
