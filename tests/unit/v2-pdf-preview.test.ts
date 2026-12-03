import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResumeTemplateSettingsSchema } from "@/server/ai/schemas/resume-generation";
import {
  buildPreviewCacheKey,
  buildPreviewPdfHeaders,
  extractPdfPreviewSummary,
  getOrRenderPreviewPdf,
  getPreviewCacheDir,
} from "@/server/documents/preview-cache";

const tempDirs: string[] = [];

function makeTempDataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pjc-v2-pdf-preview-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

/**
 * Generates a valid minimal PDF-1.4 buffer with optional Helvetica text
 * so `pdfjs-dist` can parse pages and extract selectable characters without Chromium.
 */
function createMinimalPdfBuffer(text?: string): Buffer {
  const escaped = (text ?? "")
    .replaceAll("\\", "\\\\")
    .replaceAll("(", "\\(")
    .replaceAll(")", "\\)");

  const streamContent = text
    ? `BT\n/F1 12 Tf\n72 720 Td\n(${escaped}) Tj\nET\n`
    : "";

  const objects: string[] = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    `5 0 obj\n<< /Length ${Buffer.byteLength(streamContent, "ascii")} >>\nstream\n${streamContent}endstream\nendobj\n`,
  ];

  let body = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, "ascii"));
    body += obj;
  }

  const xrefOffset = Buffer.byteLength(body, "ascii");
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }

  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(body + xref + trailer, "ascii");
}

describe("V2 PDF Preview Cache & Extractability Audit", () => {
  it("generates deterministic SHA-256 cache keys sensitive to kind, HTML, paperSize, and settings", () => {
    const baseSettings = ResumeTemplateSettingsSchema.parse({});
    const reorderedSettings = {
      showLanguages: baseSettings.showLanguages,
      marginPreset: baseSettings.marginPreset,
      paperSize: baseSettings.paperSize,
      fontSizeScale: baseSettings.fontSizeScale,
      lineHeightScale: baseSettings.lineHeightScale,
      showSummary: baseSettings.showSummary,
      showProjects: baseSettings.showProjects,
      showAchievements: baseSettings.showAchievements,
      showCertifications: baseSettings.showCertifications,
    };

    const keyA = buildPreviewCacheKey({
      kind: "resume",
      html: "<html><body><h1>Avery Chen</h1></body></html>",
      paperSize: "A4",
      templateSettings: baseSettings,
    });
    const keyB = buildPreviewCacheKey({
      kind: "resume",
      html: "<html><body><h1>Avery Chen</h1></body></html>",
      paperSize: "A4",
      templateSettings: reorderedSettings,
    });

    expect(keyA).toMatch(/^[a-f0-9]{32}$/);
    expect(keyB).toBe(keyA);

    const keyCoverLetter = buildPreviewCacheKey({
      kind: "cover-letter",
      html: "<html><body><h1>Avery Chen</h1></body></html>",
      paperSize: "A4",
      templateSettings: baseSettings,
    });
    const keyLetterSize = buildPreviewCacheKey({
      kind: "resume",
      html: "<html><body><h1>Avery Chen</h1></body></html>",
      paperSize: "Letter",
      templateSettings: { ...baseSettings, paperSize: "Letter" },
    });
    const keyDifferentHtml = buildPreviewCacheKey({
      kind: "resume",
      html: "<html><body><h1>Avery Chen — Updated</h1></body></html>",
      paperSize: "A4",
      templateSettings: baseSettings,
    });

    expect(keyCoverLetter).not.toBe(keyA);
    expect(keyLetterSize).not.toBe(keyA);
    expect(keyDifferentHtml).not.toBe(keyA);
  });

  it("extracts page count and character count and flags 0-char scanned PDFs", async () => {
    const textPdf = createMinimalPdfBuffer(
      "Avery Chen Staff Systems Engineer Distributed Storage"
    );
    const textAudit = await extractPdfPreviewSummary(textPdf);
    expect(textAudit.pageCount).toBe(1);
    expect(textAudit.charCount).toBeGreaterThan(30);
    expect(textAudit.warnings).toEqual([]);

    const emptyTextPdf = createMinimalPdfBuffer("");
    const emptyAudit = await extractPdfPreviewSummary(emptyTextPdf);
    expect(emptyAudit.pageCount).toBe(1);
    expect(emptyAudit.charCount).toBe(0);
    expect(emptyAudit.warnings.length).toBeGreaterThan(0);
    expect(emptyAudit.warnings[0]).toMatch(/No selectable text/i);
  });

  it("caches rendered PDFs securely, serves cache hits with updated mtime, and invalidates on settings change", async () => {
    const appDataDir = makeTempDataDir();
    const settings = ResumeTemplateSettingsSchema.parse({});
    const html = "<html><body><main>Avery Chen Resume</main></body></html>";
    const samplePdf = createMinimalPdfBuffer(
      "Avery Chen Staff Systems Engineer Resume Preview"
    );

    const renderSpy = vi.fn(async () => samplePdf);

    const key1 = buildPreviewCacheKey({
      kind: "resume",
      html,
      paperSize: settings.paperSize,
      templateSettings: settings,
    });

    // 1. Cache miss
    const missResult = await getOrRenderPreviewPdf({
      cacheKey: key1,
      html,
      paperSize: settings.paperSize,
      renderPdfFn: renderSpy,
      appDataDir,
    });

    expect(missResult.cached).toBe(false);
    expect(missResult.cacheKey).toBe(key1);
    expect(missResult.pdfBuffer.equals(samplePdf)).toBe(true);
    expect(missResult.extractAudit.pageCount).toBe(1);
    expect(missResult.extractAudit.charCount).toBeGreaterThan(20);
    expect(renderSpy).toHaveBeenCalledTimes(1);

    const cacheDir = getPreviewCacheDir(appDataDir);
    const cachedFilePath = path.join(cacheDir, `${key1}.pdf`);
    expect(fs.existsSync(cachedFilePath)).toBe(true);
    if (process.platform !== "win32") {
      const mode = fs.statSync(cachedFilePath).mode & 0o777;
      expect(mode).toBe(0o600);
    }

    // Backdate mtime cleanly to verify cache hit touches mtime
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(cachedFilePath, past, past);
    const pastMtimeMs = fs.statSync(cachedFilePath).mtimeMs;

    // 2. Cache hit
    const hitResult = await getOrRenderPreviewPdf({
      cacheKey: key1,
      html,
      paperSize: settings.paperSize,
      renderPdfFn: renderSpy,
      appDataDir,
    });

    expect(hitResult.cached).toBe(true);
    expect(hitResult.pdfBuffer.equals(samplePdf)).toBe(true);
    expect(renderSpy).toHaveBeenCalledTimes(1);
    const touchedMtimeMs = fs.statSync(cachedFilePath).mtimeMs;
    expect(touchedMtimeMs).toBeGreaterThan(pastMtimeMs);

    // 3. Settings change invalidates cache key
    const updatedSettings = ResumeTemplateSettingsSchema.parse({
      ...settings,
      fontSizeScale: 1.1,
    });
    const key2 = buildPreviewCacheKey({
      kind: "resume",
      html,
      paperSize: updatedSettings.paperSize,
      templateSettings: updatedSettings,
    });
    expect(key2).not.toBe(key1);

    const missOnSettingsChange = await getOrRenderPreviewPdf({
      cacheKey: key2,
      html,
      paperSize: updatedSettings.paperSize,
      renderPdfFn: renderSpy,
      appDataDir,
    });

    expect(missOnSettingsChange.cached).toBe(false);
    expect(renderSpy).toHaveBeenCalledTimes(2);

    const headers = buildPreviewPdfHeaders(hitResult);
    expect(headers["Content-Type"]).toBe("application/pdf");
    expect(headers["Cache-Control"]).toBe("no-store");
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(headers["X-Preview-Cache-Hit"]).toBe("true");
    expect(headers["X-Preview-Page-Count"]).toBe("1");
    expect(Number(headers["X-Preview-Char-Count"])).toBeGreaterThan(20);
    expect(JSON.parse(headers["X-Preview-Warnings"])).toEqual([]);
  });

  it("evicts least-recently-used entries beyond maxEntries cap", async () => {
    const appDataDir = makeTempDataDir();
    const settings = ResumeTemplateSettingsSchema.parse({});
    const pdfA = createMinimalPdfBuffer("Entry A Staff Engineer Preview Document");
    const cacheDir = getPreviewCacheDir(appDataDir);

    const keys: string[] = [];
    for (let i = 0; i < 4; i++) {
      const html = `<html><body>Doc ${i}</body></html>`;
      const key = buildPreviewCacheKey({
        kind: "resume",
        html,
        paperSize: "A4",
        templateSettings: settings,
      });
      keys.push(key);
      await getOrRenderPreviewPdf({
        cacheKey: key,
        html,
        paperSize: "A4",
        renderPdfFn: async () => pdfA,
        appDataDir,
        maxEntries: 5,
      });
      const target = path.join(cacheDir, `${key}.pdf`);
      const t = new Date(Date.now() - (10 - i) * 10_000);
      fs.utimesSync(target, t, t);
    }

    // Touch keys[0] (oldest) via cache hit so keys[1] becomes the LRU entry
    await getOrRenderPreviewPdf({
      cacheKey: keys[0],
      html: "<html><body>Doc 0</body></html>",
      paperSize: "A4",
      renderPdfFn: async () => pdfA,
      appDataDir,
      maxEntries: 5,
    });

    // Write a 5th entry with maxEntries = 3 -> should prune keys[1] and keys[2]
    const html4 = "<html><body>Doc 4</body></html>";
    const key4 = buildPreviewCacheKey({
      kind: "resume",
      html: html4,
      paperSize: "A4",
      templateSettings: settings,
    });
    await getOrRenderPreviewPdf({
      cacheKey: key4,
      html: html4,
      paperSize: "A4",
      renderPdfFn: async () => pdfA,
      appDataDir,
      maxEntries: 3,
    });

    const remainingFiles = fs
      .readdirSync(cacheDir)
      .filter((name) => name.endsWith(".pdf"));
    expect(remainingFiles).toHaveLength(3);
    expect(remainingFiles).toContain(`${keys[0]}.pdf`);
    expect(remainingFiles).toContain(`${keys[3]}.pdf`);
    expect(remainingFiles).toContain(`${key4}.pdf`);
    expect(remainingFiles).not.toContain(`${keys[1]}.pdf`);
  });

  it("rejects malformed cache keys to prevent path traversal", async () => {
    const appDataDir = makeTempDataDir();
    await expect(
      getOrRenderPreviewPdf({
        cacheKey: "../../etc/passwd",
        html: "<html></html>",
        paperSize: "A4",
        renderPdfFn: async () => createMinimalPdfBuffer("test"),
        appDataDir,
      })
    ).rejects.toThrow(/Invalid preview cache key/i);
  });
});
