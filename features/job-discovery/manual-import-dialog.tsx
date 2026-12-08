"use client";

import * as React from "react";
import { AlertTriangle, CheckCircle2, Link2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { importManualJob, previewJobLink } from "./api";
import type {
  DuplicateCandidateItem,
  ImportJobResponseExclusion,
  JobDetailItem,
  JobLinkPreview,
  SalaryPeriod,
  WorkplaceType,
} from "./types";

export interface ManualImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImported: (
    job: JobDetailItem,
    duplicateCandidates: DuplicateCandidateItem[],
    exclusion: ImportJobResponseExclusion | null,
    duplicateCandidatesCreated: number
  ) => void;
  initialUrl?: string | null;
  initialTitle?: string | null;
  searchProfileId?: string | null;
}

interface PreviewMeta {
  canonicalUrl: string | null;
  applyUrl: string | null;
  employerPostedAt: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: SalaryPeriod | null;
}

function previewMetaFrom(preview: JobLinkPreview): PreviewMeta {
  const period = preview.salaryPeriod;
  return {
    canonicalUrl: preview.canonicalUrl,
    applyUrl: preview.applyUrl,
    employerPostedAt: preview.employerPostedAt,
    salaryMin: preview.salaryMin,
    salaryMax: preview.salaryMax,
    salaryCurrency: preview.salaryCurrency,
    salaryPeriod:
      period === "hour" || period === "month" || period === "year"
        ? period
        : period === "unknown"
          ? "unknown"
          : null,
  };
}

function isRestrictedPortalUrl(rawUrl: string): boolean {
  const lower = rawUrl.trim().toLowerCase();
  if (!lower) return false;
  return (
    lower.includes("linkedin.com") ||
    lower.includes("naukri.com") ||
    lower.includes("lnkd.in")
  );
}

/**
 * Modal dialog for manually importing a job from a public URL and/or pasted description.
 * Explicitly supports LinkedIn and Naukri URLs as stored references alongside pasted JD text.
 */
export function ManualImportDialog({
  open,
  onOpenChange,
  onImported,
  initialUrl,
  initialTitle,
  searchProfileId,
}: ManualImportDialogProps) {
  const [url, setUrl] = React.useState("");
  const [descriptionText, setDescriptionText] = React.useState("");
  const [title, setTitle] = React.useState("");
  const [companyName, setCompanyName] = React.useState("");
  const [locationText, setLocationText] = React.useState("");
  const [workplaceType, setWorkplaceType] =
    React.useState<WorkplaceType>("unspecified");
  const [employmentType, setEmploymentType] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const [fetchingDetails, setFetchingDetails] = React.useState(false);
  const [fetchedSummary, setFetchedSummary] = React.useState<string | null>(
    null
  );
  const [previewMeta, setPreviewMeta] = React.useState<PreviewMeta | null>(
    null
  );
  const autoFetchUrlRef = React.useRef<string | null>(null);
  const previewAbortRef = React.useRef<AbortController | null>(null);
  const previewRequestIdRef = React.useRef(0);
  const openRef = React.useRef(open);
  React.useEffect(() => {
    openRef.current = open;
  }, [open]);

  const resetForm = React.useCallback(() => {
    previewRequestIdRef.current += 1;
    previewAbortRef.current?.abort();
    previewAbortRef.current = null;
    setUrl("");
    setDescriptionText("");
    setTitle("");
    setCompanyName("");
    setLocationText("");
    setWorkplaceType("unspecified");
    setEmploymentType("");
    setError(null);
    setFetchedSummary(null);
    setPreviewMeta(null);
    autoFetchUrlRef.current = null;
  }, []);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && !submitting) {
      resetForm();
    }
    onOpenChange(nextOpen);
  };

  // Prefill from the quick-capture bookmarklet (?capture=...&title=...).
  React.useEffect(() => {
    if (!open) return;
    // Defer past the render commit to avoid a synchronous cascading update.
    queueMicrotask(() => {
      if (initialUrl?.trim()) {
        const nextUrl = initialUrl.trim();
        autoFetchUrlRef.current = nextUrl;
        setUrl(nextUrl);
      }
      if (initialTitle?.trim()) setTitle(initialTitle.trim());
    });
    // Only apply when the dialog opens; user edits remain local.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const restrictedUrlDetected = isRestrictedPortalUrl(url);

  const handleFetchDetails = React.useCallback(async () => {
    const trimmedUrl = url.trim();
    if (!trimmedUrl) {
      setError("Paste a public job URL first.");
      return;
    }
    if (restrictedUrlDetected) {
      setError(
        "LinkedIn and Naukri URLs cannot be fetched automatically. Paste the job description text instead."
      );
      return;
    }

    previewAbortRef.current?.abort();
    const controller = new AbortController();
    previewAbortRef.current = controller;
    const requestId = ++previewRequestIdRef.current;

    setError(null);
    setFetchedSummary(null);
    setPreviewMeta(null);
    setFetchingDetails(true);
    try {
      const preview = await previewJobLink(trimmedUrl, controller.signal);
      // Ignore responses that were superseded by a newer request/URL edit or
      // completed after the dialog closed.
      if (requestId !== previewRequestIdRef.current || !openRef.current) {
        return;
      }
      if (preview.title.trim()) setTitle(preview.title.trim());
      if (preview.companyName.trim()) setCompanyName(preview.companyName.trim());
      if (preview.locationText?.trim()) setLocationText(preview.locationText.trim());
      if (preview.workplaceType !== "unspecified") {
        setWorkplaceType(preview.workplaceType);
      }
      if (preview.employmentType?.trim()) {
        setEmploymentType(preview.employmentType.trim());
      }
      if (preview.descriptionText.trim()) {
        setDescriptionText(preview.descriptionText.trim());
      }
      setPreviewMeta(previewMetaFrom(preview));
      setFetchedSummary(
        `${preview.title || "Job"} — ${preview.companyName || "Company"} · ${preview.locationText || "Location not listed"}`
      );
    } catch (err) {
      if (controller.signal.aborted || requestId !== previewRequestIdRef.current) {
        return;
      }
      setError(
        err instanceof Error
          ? `${err.message} You can paste the job description manually below.`
          : "Could not fetch job details. Paste the description manually below."
      );
    } finally {
      if (previewAbortRef.current === controller) {
        previewAbortRef.current = null;
        setFetchingDetails(false);
      }
    }
  }, [restrictedUrlDetected, url]);

  React.useEffect(() => {
    if (!open) return;
    const pendingUrl = autoFetchUrlRef.current;
    if (!pendingUrl || pendingUrl !== url.trim()) return;
    autoFetchUrlRef.current = null;
    void handleFetchDetails();
  }, [handleFetchDetails, open, url]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedUrl = url.trim();
    const trimmedJd = descriptionText.trim();

    if (!trimmedUrl && !trimmedJd) {
      setError("Paste a job description or provide a public job URL.");
      return;
    }

    if (restrictedUrlDetected && !trimmedJd) {
      setError(
        "LinkedIn and Naukri URLs are stored as references only and are not scraped. Please paste the job description text below."
      );
      return;
    }

    setSubmitting(true);
    try {
      const result = await importManualJob({
        url: trimmedUrl || undefined,
        descriptionText: trimmedJd || undefined,
        title: title.trim() || undefined,
        companyName: companyName.trim() || undefined,
        locationText: locationText.trim() || undefined,
        workplaceType,
        employmentType: employmentType.trim() || undefined,
        searchProfileId: searchProfileId ?? null,
        canonicalUrl: previewMeta?.canonicalUrl ?? undefined,
        applyUrl: previewMeta?.applyUrl ?? undefined,
        employerPostedAt: previewMeta?.employerPostedAt ?? undefined,
        salaryMin: previewMeta?.salaryMin ?? undefined,
        salaryMax: previewMeta?.salaryMax ?? undefined,
        salaryCurrency: previewMeta?.salaryCurrency ?? undefined,
        salaryPeriod: previewMeta?.salaryPeriod ?? undefined,
      });

      resetForm();
      onOpenChange(false);
      onImported(
        result.job,
        result.duplicateCandidates,
        result.exclusion,
        result.duplicateCandidatesCreated
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not import job.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Import a job from a link or description</DialogTitle>
          <DialogDescription>
            Paste a public job URL and click <strong>Fetch details</strong> to pull in the title, company, location, and description. Review or edit the fields, then import the job and continue to resume tailoring. LinkedIn and Naukri URLs are saved as references only — paste their description text manually.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="import-job-url"
              className="block text-[13px] font-medium text-[var(--text-primary)]"
            >
              Job URL or LinkedIn / Naukri reference URL
            </label>
            <div className="flex gap-2">
              <div className="relative min-w-0 flex-1">
                <Link2
                  className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-[var(--text-tertiary)]"
                  aria-hidden="true"
                />
                <Input
                  id="import-job-url"
                  type="url"
                  className="pl-9 font-data"
                  value={url}
                  onChange={(e) => {
                    setUrl(e.target.value);
                    setFetchedSummary(null);
                    setPreviewMeta(null);
                    previewRequestIdRef.current += 1;
                    previewAbortRef.current?.abort();
                  }}
                  placeholder="https://company.com/careers/job/123"
                />
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="shrink-0 self-start"
                loading={fetchingDetails}
                disabled={submitting || !url.trim() || restrictedUrlDetected}
                onClick={() => void handleFetchDetails()}
              >
                Fetch details
              </Button>
            </div>
            {fetchedSummary ? (
              <div className="flex items-start gap-2 rounded-[6px] border border-[#C4D6CA] bg-[var(--accent-soft)] px-3 py-2 text-[12px] text-[var(--text-primary)]">
                <CheckCircle2
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
                  aria-hidden="true"
                />
                <span>
                  Fetched <strong>{fetchedSummary}</strong>. Review the fields
                  below, then click <strong>Import &amp; tailor</strong>.
                </span>
              </div>
            ) : null}
            {restrictedUrlDetected ? (
              <div className="flex items-start gap-2 rounded-[6px] border border-[#DFC99B] bg-[#F5EFE2] px-3 py-2 text-[12px] text-[var(--text-primary)]">
                <AlertTriangle
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--warning)]"
                  aria-hidden="true"
                />
                <span>
                  LinkedIn/Naukri URL detected. It will be saved as the apply reference URL; paste the job description text below so it can be analyzed locally.
                </span>
              </div>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="import-job-description"
              className="block text-[13px] font-medium text-[var(--text-primary)]"
            >
              Pasted job description
              {restrictedUrlDetected ? " (required for LinkedIn / Naukri)" : ""}
            </label>
            <Textarea
              id="import-job-description"
              rows={7}
              value={descriptionText}
              onChange={(e) => setDescriptionText(e.target.value)}
              placeholder="Paste the full role responsibilities, qualifications, and compensation details if listed..."
            />
          </div>

          <div className="grid gap-3 border-t border-[var(--border)] pt-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label
                htmlFor="import-job-title"
                className="block text-[12px] font-medium text-[var(--text-secondary)]"
              >
                Job title (optional override)
              </label>
              <Input
                id="import-job-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Senior Backend Engineer"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="import-job-company"
                className="block text-[12px] font-medium text-[var(--text-secondary)]"
              >
                Company (optional override)
              </label>
              <Input
                id="import-job-company"
                value={companyName}
                onChange={(e) => setCompanyName(e.target.value)}
                placeholder="e.g. Acme Corp"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="import-job-location"
                className="block text-[12px] font-medium text-[var(--text-secondary)]"
              >
                Location (optional)
              </label>
              <Input
                id="import-job-location"
                value={locationText}
                onChange={(e) => setLocationText(e.target.value)}
                placeholder="e.g. Bengaluru / Remote"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="import-job-workplace"
                className="block text-[12px] font-medium text-[var(--text-secondary)]"
              >
                Workplace type
              </label>
              <Select
                value={workplaceType}
                onValueChange={(val) => setWorkplaceType(val as WorkplaceType)}
              >
                <SelectTrigger id="import-job-workplace">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="unspecified">Unspecified</SelectItem>
                  <SelectItem value="remote">Remote</SelectItem>
                  <SelectItem value="hybrid">Hybrid</SelectItem>
                  <SelectItem value="onsite">Onsite</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {error ? (
            <div
              role="alert"
              className="rounded-[6px] border border-[#E4B8B4] bg-[#F8EAE8] px-3 py-2 text-[12px] text-[var(--danger)]"
            >
              {error}
            </div>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={submitting}
              onClick={() => handleOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={submitting}>
              Import &amp; tailor
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
