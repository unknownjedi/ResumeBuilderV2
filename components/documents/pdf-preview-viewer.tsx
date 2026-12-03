"use client";

import * as React from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileText,
  Loader2,
  RefreshCw,
  Terminal,
} from "lucide-react";
import { motion } from "motion/react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import { Skeleton } from "@/components/ui/skeleton";

export type PdfPreviewZoomMode = "fit-width" | "100" | "125";

export interface PdfPreviewViewerError {
  message: string;
  installCommand?: string;
}

export interface PdfPreviewViewerProps {
  pdfBytes: Uint8Array | null;
  loading: boolean;
  error: PdfPreviewViewerError | null;
  pageCount?: number;
  charCount?: number;
  warnings?: string[];
  onRetry?: () => void;
  onDownloadPdf?: () => void;
  downloading?: boolean;
  title?: string;
}

const ZOOM_OPTIONS: ReadonlyArray<{
  value: PdfPreviewZoomMode;
  label: string;
}> = [
  { value: "fit-width", label: "Fit Width" },
  { value: "100", label: "100%" },
  { value: "125", label: "125%" },
];

const PDF_WORKER_SRC = "/pdf/pdf.worker.min.mjs";

function computePageScale(
  baseWidth: number,
  zoomMode: PdfPreviewZoomMode,
  trayWidth: number
): number {
  if (zoomMode === "100") return 1;
  if (zoomMode === "125") return 1.25;
  const availableWidth = Math.max(240, trayWidth - 48);
  const raw = availableWidth / Math.max(1, baseWidth);
  return Math.min(2.25, Math.max(0.4, raw));
}

function getAtsBadgeState(
  charCount: number | undefined,
  warnings: string[] | undefined
): {
  tone: "neutral" | "accent" | "warning";
  label: string;
  hasIssue: boolean;
} {
  const warningCount = warnings?.length ?? 0;
  if (warningCount > 0 || charCount === 0) {
    const charsText =
      charCount !== undefined ? `${charCount.toLocaleString()} chars` : "check";
    const warnSuffix =
      warningCount > 0
        ? ` · ${warningCount} ${warningCount === 1 ? "warning" : "warnings"}`
        : "";
    return {
      tone: "warning",
      label: `ATS Text Check · ${charsText}${warnSuffix}`,
      hasIssue: true,
    };
  }
  if (charCount !== undefined) {
    return {
      tone: "accent",
      label: `ATS Text Check · ${charCount.toLocaleString()} chars`,
      hasIssue: false,
    };
  }
  return {
    tone: "neutral",
    label: "ATS Text Check",
    hasIssue: false,
  };
}

/**
 * In-app CSP-safe PDF previewer rendered via `pdfjs-dist` onto HiDPI canvases
 * inside a Stone & Evergreen continuous-scroll page tray (zero embed/iframe).
 */
export function PdfPreviewViewer({
  pdfBytes,
  loading,
  error,
  pageCount: propPageCount,
  charCount,
  warnings,
  onRetry,
  onDownloadPdf,
  downloading = false,
  title = "PDF Preview",
}: PdfPreviewViewerProps) {
  const trayRef = React.useRef<HTMLDivElement | null>(null);
  const canvasRefs = React.useRef<Map<number, HTMLCanvasElement>>(new Map());
  const copyTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const [zoomMode, setZoomMode] =
    React.useState<PdfPreviewZoomMode>("fit-width");
  const [trayWidth, setTrayWidth] = React.useState<number>(680);
  const [loadedState, setLoadedState] = React.useState<{
    bytes: Uint8Array;
    doc: PDFDocumentProxy;
    numPages: number;
  } | null>(null);
  const [renderErrorState, setRenderErrorState] = React.useState<{
    bytes: Uint8Array | null;
    message: string;
  } | null>(null);
  const [renderingPages, setRenderingPages] = React.useState<boolean>(false);
  const [copiedCmd, setCopiedCmd] = React.useState<boolean>(false);

  const hasPdfBytes = Boolean(pdfBytes && pdfBytes.byteLength > 0);
  const loadedDoc =
    hasPdfBytes && loadedState?.bytes === pdfBytes ? loadedState.doc : null;
  const renderedPageCount =
    hasPdfBytes && loadedState?.bytes === pdfBytes ? loadedState.numPages : 0;
  const renderError =
    hasPdfBytes && renderErrorState?.bytes === pdfBytes
      ? renderErrorState.message
      : null;

  const effectivePageCount =
    renderedPageCount > 0 ? renderedPageCount : (propPageCount ?? 0);
  const atsState = getAtsBadgeState(charCount, warnings);

  // Measure tray width for Fit Width scaling.
  React.useEffect(() => {
    const node = trayRef.current;
    if (!node) return;

    const updateWidth = () => {
      const nextWidth = Math.round(node.clientWidth);
      if (nextWidth > 0) {
        setTrayWidth((prev) => (Math.abs(prev - nextWidth) >= 2 ? nextWidth : prev));
      }
    };

    updateWidth();
    if (typeof ResizeObserver === "undefined") {
      return;
    }

    const observer = new ResizeObserver(() => {
      updateWidth();
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, []);

  React.useEffect(() => {
    return () => {
      if (copyTimeoutRef.current !== null) {
        clearTimeout(copyTimeoutRef.current);
        copyTimeoutRef.current = null;
      }
    };
  }, []);

  // Load PDFDocumentProxy inside useEffect so pdfjs-dist never touches SSR.
  React.useEffect(() => {
    if (!pdfBytes || pdfBytes.byteLength === 0) {
      let active = true;
      void Promise.resolve().then(() => {
        if (!active) return;
        setLoadedState((prev) => (prev === null ? prev : null));
        setRenderErrorState((prev) => (prev === null ? prev : null));
        setRenderingPages((prev) => (prev ? false : prev));
      });
      return () => {
        active = false;
      };
    }

    let cancelled = false;
    let activeDoc: PDFDocumentProxy | null = null;
    let activeTask: { destroy?: () => Promise<void> | void } | null = null;

    const loadDocument = async () => {
      try {
        const pdfjs = await import("pdfjs-dist");
        pdfjs.GlobalWorkerOptions.workerSrc = PDF_WORKER_SRC;

        // Clone bytes so worker transfer cannot detach the caller's Uint8Array.
        const loadingTask = pdfjs.getDocument({
          data: Uint8Array.from(pdfBytes),
          verbosity: 0,
        });
        activeTask = loadingTask;

        const doc = await loadingTask.promise;
        if (cancelled) {
          await doc.cleanup();
          await loadingTask.destroy();
          return;
        }
        activeDoc = doc;
        setRenderErrorState(null);
        setLoadedState({ bytes: pdfBytes, doc, numPages: doc.numPages });
      } catch (err) {
        if (cancelled) return;
        setLoadedState(null);
        setRenderErrorState({
          bytes: pdfBytes,
          message:
            err instanceof Error ? err.message : "Failed to parse PDF document.",
        });
      }
    };

    void loadDocument();

    return () => {
      cancelled = true;
      if (activeDoc) {
        void activeDoc.cleanup();
      }
      if (activeTask?.destroy) {
        void activeTask.destroy();
      }
    };
  }, [pdfBytes]);

  // Render every page onto its HiDPI canvas whenever document, zoom, or width changes.
  React.useEffect(() => {
    if (!loadedDoc || renderedPageCount <= 0) {
      let active = true;
      void Promise.resolve().then(() => {
        if (active) {
          setRenderingPages((prev) => (prev ? false : prev));
        }
      });
      return () => {
        active = false;
      };
    }

    let cancelled = false;
    const activeTasks: RenderTask[] = [];

    const renderAllPages = async () => {
      setRenderingPages(true);
      try {
        const dpr = Math.min(
          Math.max(
            typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1,
            1
          ),
          3
        );

        for (let pageNumber = 1; pageNumber <= loadedDoc.numPages; pageNumber++) {
          if (cancelled) return;
          const canvas = canvasRefs.current.get(pageNumber);
          if (!canvas) continue;

          const page = await loadedDoc.getPage(pageNumber);
          if (cancelled) {
            page.cleanup();
            return;
          }

          try {
            const baseViewport = page.getViewport({ scale: 1 });
            const scale = computePageScale(
              baseViewport.width,
              zoomMode,
              trayWidth
            );
            const viewport = page.getViewport({ scale });

            const cssWidth = Math.max(1, Math.floor(viewport.width));
            const cssHeight = Math.max(1, Math.floor(viewport.height));
            const pixelWidth = Math.max(1, Math.floor(viewport.width * dpr));
            const pixelHeight = Math.max(1, Math.floor(viewport.height * dpr));

            if (canvas.width !== pixelWidth) {
              canvas.width = pixelWidth;
            }
            if (canvas.height !== pixelHeight) {
              canvas.height = pixelHeight;
            }
            canvas.style.width = `${cssWidth}px`;
            canvas.style.height = `${cssHeight}px`;

            const renderTask = page.render({
              canvas,
              viewport,
              transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
            });
            activeTasks.push(renderTask);
            await renderTask.promise;
          } finally {
            page.cleanup();
          }
        }
      } catch (err) {
        if (!cancelled) {
          const isCancel =
            err instanceof Error &&
            err.name === "RenderingCancelledException";
          if (!isCancel) {
            setRenderErrorState({
              bytes: pdfBytes,
              message:
                err instanceof Error
                  ? err.message
                  : "Failed to render PDF pages.",
            });
          }
        }
      } finally {
        setRenderingPages(false);
      }
    };

    void renderAllPages();

    return () => {
      cancelled = true;
      for (const task of activeTasks) {
        task.cancel();
      }
    };
  }, [loadedDoc, renderedPageCount, zoomMode, trayWidth, pdfBytes]);

  const setCanvasRef = React.useCallback(
    (pageNumber: number, el: HTMLCanvasElement | null) => {
      if (el) {
        canvasRefs.current.set(pageNumber, el);
      } else {
        canvasRefs.current.delete(pageNumber);
      }
    },
    []
  );

  const handleCopyInstallCommand = React.useCallback(async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      if (copyTimeoutRef.current !== null) {
        clearTimeout(copyTimeoutRef.current);
      }
      setCopiedCmd(true);
      copyTimeoutRef.current = setTimeout(() => {
        copyTimeoutRef.current = null;
        setCopiedCmd(false);
      }, 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts; fail quietly.
    }
  }, []);

  const displayError = error ?? (renderError ? { message: renderError } : null);
  const pageNumbers = React.useMemo(
    () => Array.from({ length: effectivePageCount }, (_, idx) => idx + 1),
    [effectivePageCount]
  );

  return (
    <section
      aria-label={title}
      className="flex h-full min-h-[420px] flex-col overflow-hidden rounded-[6px] border border-[#DAD9D2] bg-[#F5F4F0] text-[#22231F]"
    >
      {/* Top Toolbar */}
      <header className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[#DAD9D2] bg-[#FBFAF7] px-3.5 py-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-[13px] font-medium text-[#22231F]">
            <FileText className="h-4 w-4 shrink-0 text-[#416653]" aria-hidden="true" />
            <span className="truncate">{title}</span>
          </div>

          {effectivePageCount > 0 ? (
            <Badge
              tone="neutral"
              className="font-mono tabular-nums text-[11px]"
            >
              {effectivePageCount} {effectivePageCount === 1 ? "page" : "pages"}
            </Badge>
          ) : null}

          <Badge
            tone={atsState.tone}
            className="font-mono tabular-nums text-[11px]"
          >
            {atsState.hasIssue ? (
              <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
            ) : charCount !== undefined ? (
              <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />
            ) : null}
            <span>{atsState.label}</span>
          </Badge>

          {loading || renderingPages ? (
            <span className="inline-flex items-center gap-1 text-[12px] text-[#55584F]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#416653]" aria-hidden="true" />
              <span>Updating…</span>
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Zoom selector */}
          <div
            role="group"
            aria-label="PDF zoom"
            className="inline-flex items-center rounded-[4px] border border-[#DAD9D2] bg-[#F5F4F0] p-0.5"
          >
            {ZOOM_OPTIONS.map((opt) => {
              const active = zoomMode === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setZoomMode(opt.value)}
                  aria-pressed={active}
                  className={cn(
                    "rounded-[3px] px-2 py-1 font-mono text-[11px] font-medium tabular-nums transition-colors",
                    "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#416653]",
                    active
                      ? "bg-[#416653] text-white"
                      : "text-[#55584F] hover:bg-[#ECEBE6] hover:text-[#22231F]"
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {onDownloadPdf ? (
            <Button
              variant="primary"
              size="sm"
              onClick={onDownloadPdf}
              loading={downloading}
              disabled={!pdfBytes || Boolean(displayError)}
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Download this exact PDF</span>
            </Button>
          ) : null}
        </div>
      </header>

      {/* ATS / Extractability Warning Banner */}
      {warnings && warnings.length > 0 && !displayError ? (
        <div
          role="status"
          className="border-b border-[#DFC99B] bg-[#F5EFE2] px-3.5 py-2 text-[12px] text-[#855F1B]"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <ul className="m-0 list-none space-y-0.5 p-0">
              {warnings.map((warning, idx) => (
                <li key={`${idx}-${warning}`}>{warning}</li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}

      {/* Continuous Paper Tray */}
      <div
        ref={trayRef}
        className="relative flex-1 overflow-y-auto bg-[#EEEDE7] px-4 py-6 sm:px-6"
      >
        {displayError ? (
          <motion.div
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.16 }}
            className="mx-auto max-w-xl rounded-[6px] border border-[#DAD9D2] bg-[#FBFAF7] p-5 shadow-xs"
          >
            {displayError.installCommand ? (
              <div className="space-y-3">
                <div className="flex items-start gap-2.5">
                  <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] border border-[#DFC99B] bg-[#F5EFE2] text-[#855F1B]">
                    <Terminal className="h-4 w-4" aria-hidden="true" />
                  </div>
                  <div className="space-y-1">
                    <h3 className="text-[14px] font-semibold text-[#22231F]">
                      Headless Chromium setup required for PDF rendering
                    </h3>
                    <p className="text-[13px] leading-relaxed text-[#55584F]">
                      {displayError.message}
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 rounded-[4px] border border-[#DAD9D2] bg-[#F5F4F0] px-3 py-2">
                  <code className="overflow-x-auto font-mono text-[12px] text-[#22231F]">
                    {displayError.installCommand}
                  </code>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() =>
                      void handleCopyInstallCommand(
                        displayError.installCommand as string
                      )
                    }
                    aria-label="Copy install command"
                  >
                    {copiedCmd ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[#416653]" aria-hidden="true" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Copy</span>
                      </>
                    )}
                  </Button>
                </div>

                {onRetry ? (
                  <div className="flex justify-end pt-1">
                    <Button variant="primary" size="sm" onClick={onRetry}>
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Retry preview</span>
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle
                    className="mt-0.5 h-4 w-4 shrink-0 text-[#A33B32]"
                    aria-hidden="true"
                  />
                  <div className="space-y-1">
                    <h3 className="text-[14px] font-semibold text-[#22231F]">
                      Unable to render PDF preview
                    </h3>
                    <p className="text-[13px] text-[#55584F]">
                      {displayError.message}
                    </p>
                  </div>
                </div>
                {onRetry ? (
                  <div className="flex justify-end">
                    <Button variant="secondary" size="sm" onClick={onRetry}>
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Retry</span>
                    </Button>
                  </div>
                ) : null}
              </div>
            )}
          </motion.div>
        ) : loading && (!pdfBytes || pageNumbers.length === 0) ? (
          <div className="mx-auto flex max-w-[620px] flex-col items-center gap-5">
            <div className="w-full rounded-[2px] border border-[#DAD9D2] bg-white p-8 shadow-[0_2px_10px_rgba(34,35,31,0.06)]">
              <div className="space-y-4">
                <Skeleton className="h-6 w-2/5" />
                <Skeleton className="h-3.5 w-3/5" />
                <div className="border-t border-[#ECEBE6] pt-4 space-y-2.5">
                  <Skeleton className="h-3.5 w-full" />
                  <Skeleton className="h-3.5 w-11/12" />
                  <Skeleton className="h-3.5 w-4/5" />
                </div>
                <div className="pt-3 space-y-2.5">
                  <Skeleton className="h-4 w-1/3" />
                  <Skeleton className="h-3.5 w-full" />
                  <Skeleton className="h-3.5 w-10/12" />
                  <Skeleton className="h-3.5 w-9/12" />
                </div>
              </div>
            </div>
          </div>
        ) : !pdfBytes || pageNumbers.length === 0 ? (
          <div className="mx-auto flex max-w-md flex-col items-center justify-center rounded-[6px] border border-dashed border-[#B9BAB1] bg-[#FBFAF7] px-6 py-12 text-center">
            <FileText className="mb-2.5 h-6 w-6 text-[#64675F]" aria-hidden="true" />
            <p className="text-[13px] font-medium text-[#22231F]">
              No PDF preview loaded yet
            </p>
            <p className="mt-1 text-[12px] text-[#55584F]">
              Changes to content or layout settings will render an exact PDF preview here.
            </p>
            {onRetry ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={onRetry}
                className="mt-4"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Generate preview</span>
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="flex flex-col items-center gap-6">
            {pageNumbers.map((pageNumber) => (
              <div
                key={pageNumber}
                className="flex flex-col items-center gap-2"
              >
                <div className="flex w-full items-center justify-between px-0.5">
                  <span className="inline-flex items-center rounded-[4px] border border-[#DAD9D2] bg-[#FBFAF7] px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-[#55584F]">
                    Page {pageNumber}
                  </span>
                </div>
                <div className="overflow-hidden rounded-[2px] border border-[#DAD9D2] bg-white shadow-[0_3px_14px_rgba(34,35,31,0.08)]">
                  <canvas
                    ref={(el) => setCanvasRef(pageNumber, el)}
                    aria-label={`${title} — Page ${pageNumber}`}
                    className="block bg-white"
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Bottom Footer Bar */}
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[#DAD9D2] bg-[#FBFAF7] px-3.5 py-2">
        <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums text-[#55584F]">
          <span>
            {effectivePageCount > 0
              ? `${effectivePageCount} ${effectivePageCount === 1 ? "page" : "pages"}`
              : "Waiting for render"}
          </span>
          {charCount !== undefined ? (
            <>
              <span aria-hidden="true">·</span>
              <span>{charCount.toLocaleString()} selectable chars</span>
            </>
          ) : null}
        </div>

        {onDownloadPdf ? (
          <Button
            variant="primary"
            size="sm"
            onClick={onDownloadPdf}
            loading={downloading}
            disabled={!pdfBytes || Boolean(displayError)}
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Download this exact PDF</span>
          </Button>
        ) : null}
      </footer>
    </section>
  );
}
