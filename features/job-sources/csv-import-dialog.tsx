"use client";

import * as React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  Upload,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { importSourcesCsv } from "./api";
import type { SourceCsvImportSummary } from "./types";

export interface CsvImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImported: (summary: SourceCsvImportSummary) => void;
}

export function CsvImportDialog({
  open,
  onOpenChange,
  onImported,
}: CsvImportDialogProps) {
  const { toast } = useToast();
  const [file, setFile] = React.useState<File | null>(null);
  const [enabled, setEnabled] = React.useState(true);
  const [summary, setSummary] = React.useState<SourceCsvImportSummary | null>(
    null
  );
  const [error, setError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  const reset = () => {
    setFile(null);
    setSummary(null);
    setError(null);
    setSubmitting(false);
    setEnabled(true);
    if (inputRef.current) inputRef.current.value = "";
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && !submitting) reset();
    onOpenChange(nextOpen);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!file) {
      setError("Choose a CSV file first.");
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const result = await importSourcesCsv(file, { enabled });
      setSummary(result);
      onImported(result);
      toast({
        title: "CSV import complete",
        description: `${result.imported} added, ${result.updated} updated, ${result.skipped} skipped, ${result.invalid} invalid.`,
        tone: result.invalid > 0 || result.skipped > 0 ? "warning" : "accent",
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "CSV import failed.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Import job sources from CSV</DialogTitle>
          <DialogDescription>
            Upload a company research CSV with at least{" "}
            <code className="font-data">company_name</code> and{" "}
            <code className="font-data">careers_page</code> columns. ATS links
            (Greenhouse, Lever, Ashby) become native sources; other career pages
            become structured career-page sources.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div className="rounded-[8px] border border-dashed border-[var(--border-strong)] bg-[var(--canvas)] p-4">
            <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-3">
                <FileSpreadsheet
                  className="mt-0.5 h-5 w-5 shrink-0 text-[var(--accent)]"
                  aria-hidden="true"
                />
                <div>
                  <p className="text-[13px] font-medium text-[var(--text-primary)]">
                    {file ? file.name : "Choose a .csv file"}
                  </p>
                  <p className="text-[12px] text-[var(--text-secondary)]">
                    Up to 10 MB. 2,000+ rows are supported; the registry is
                    paginated after import.
                  </p>
                </div>
              </div>
              <input
                ref={inputRef}
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={(event) => {
                  setFile(event.target.files?.[0] ?? null);
                  setSummary(null);
                  setError(null);
                }}
              />
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => inputRef.current?.click()}
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                Select file
              </Button>
            </div>
          </div>

          <label className="flex cursor-pointer items-start gap-2 text-[12px] text-[var(--text-primary)]">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(event) => setEnabled(event.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-[var(--border)]"
            />
            <span>
              Enable imported sources for scheduled scans.
              <span className="block text-[11px] text-[var(--text-secondary)]">
                Uncheck to import them paused and enable later.
              </span>
            </span>
          </label>

          {error ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-[6px] border border-[#E4B8B4] bg-[#F8EAE8] px-3 py-2 text-[12px] text-[var(--danger)]"
            >
              <AlertTriangle
                className="mt-0.5 h-3.5 w-3.5 shrink-0"
                aria-hidden="true"
              />
              <span>{error}</span>
            </div>
          ) : null}

          {summary ? (
            <div className="space-y-3">
              <div className="rounded-[6px] border border-[#C4D6CA] bg-[var(--accent-soft)] px-3 py-2.5">
                <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--accent)]">
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  Import complete
                </div>
                <div className="mt-2 grid grid-cols-2 gap-2 text-[12px] sm:grid-cols-6">
                  <div>
                    <div className="text-[var(--text-tertiary)]">Rows</div>
                    <div className="font-data font-semibold">
                      {summary.totalRows}
                    </div>
                  </div>
                  <div>
                    <div className="text-[var(--text-tertiary)]">Added</div>
                    <div className="font-data font-semibold">
                      {summary.imported}
                    </div>
                  </div>
                  <div>
                    <div className="text-[var(--text-tertiary)]">Updated</div>
                    <div className="font-data font-semibold">
                      {summary.updated}
                    </div>
                  </div>
                  <div>
                    <div className="text-[var(--text-tertiary)]">Skipped</div>
                    <div className="font-data font-semibold">
                      {summary.skipped}
                    </div>
                  </div>
                  <div>
                    <div className="text-[var(--text-tertiary)]">Enabled</div>
                    <div className="font-data font-semibold text-[var(--accent)]">
                      {summary.enabled}
                    </div>
                  </div>
                  <div>
                    <div className="text-[var(--text-tertiary)]">Paused</div>
                    <div className="font-data font-semibold">
                      {summary.disabled}
                    </div>
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {Object.entries(summary.bySourceType).map(([type, count]) => (
                    <Badge key={type} tone="neutral">
                      {type}: {count}
                    </Badge>
                  ))}
                  {summary.invalid > 0 ? (
                    <Badge tone="warning">invalid: {summary.invalid}</Badge>
                  ) : null}
                </div>
              </div>

              {summary.errors.length > 0 ? (
                <div className="max-h-44 overflow-y-auto rounded-[6px] border border-[#DFC99B] bg-[#F5EFE2] p-2 text-[11px]">
                  <div className="mb-1 font-semibold text-[var(--warning)]">
                    Rows needing attention
                  </div>
                  <ul className="space-y-1">
                    {summary.errors.map((row, index) => (
                      <li key={`${row.companyName}-${index}`}>
                        <span className="font-medium">{row.companyName}</span>
                        {row.reason ? ` — ${row.reason}` : ""}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {summary.sample.length > 0 ? (
                <div className="overflow-hidden rounded-[6px] border border-[var(--border)]">
                  <div className="max-h-48 overflow-y-auto">
                    <table className="w-full text-left text-[11px]">
                      <thead className="sticky top-0 bg-[var(--surface-muted)] text-[var(--text-secondary)]">
                        <tr>
                          <th className="px-2 py-1.5 font-medium">Company</th>
                          <th className="px-2 py-1.5 font-medium">Type</th>
                          <th className="px-2 py-1.5 font-medium">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border)]">
                        {summary.sample.map((row) => (
                          <tr key={`${row.companyName}-${row.sourceId ?? row.status}`}>
                            <td className="px-2 py-1.5">{row.companyName}</td>
                            <td className="px-2 py-1.5 font-data">
                              {row.sourceType}
                            </td>
                            <td className="px-2 py-1.5">{row.status}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={submitting}
              onClick={() => handleOpenChange(false)}
            >
              {summary ? "Close" : "Cancel"}
            </Button>
            <Button type="submit" variant="primary" loading={submitting}>
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              Import CSV
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
