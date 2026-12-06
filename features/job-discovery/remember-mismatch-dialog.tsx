"use client";

import * as React from "react";
import { Ban, Building2, Briefcase } from "lucide-react";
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
import { createExclusion } from "@/features/search-profiles/api";

export interface RememberMismatchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  jobTitle: string | null;
  companyName: string | null;
  searchProfileId: string | null;
  onCreated?: () => void;
}

/**
 * Offers to remember a rejected-fit mismatch as a Never Show title or company
 * exclusion on the active search profile.
 */
export function RememberMismatchDialog({
  open,
  onOpenChange,
  jobTitle,
  companyName,
  searchProfileId,
  onCreated,
}: RememberMismatchDialogProps) {
  const { toast } = useToast();
  const [saving, setSaving] = React.useState<"title" | "company" | null>(null);

  const addRule = async (kind: "title" | "company") => {
    const value = kind === "title" ? jobTitle : companyName;
    if (!searchProfileId || !value?.trim()) return;
    setSaving(kind);
    try {
      await createExclusion(searchProfileId, { kind, value: value.trim() });
      toast({
        title: "Never Show rule added",
        description:
          kind === "title"
            ? `Future jobs titled “${value.trim()}” will be hidden.`
            : `Future jobs at “${value.trim()}” will be hidden.`,
        tone: "accent",
      });
      onCreated?.();
      onOpenChange(false);
    } catch (err) {
      toast({
        title: "Could not add Never Show rule",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setSaving(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Ban className="h-4 w-4 text-[var(--danger)]" aria-hidden="true" />
            Remember this mismatch?
          </DialogTitle>
          <DialogDescription>
            Add a Never Show rule so similar postings are filtered from future
            discovery scans and the job list. Nothing is hidden for jobs you
            explicitly save.
          </DialogDescription>
        </DialogHeader>

        {!searchProfileId ? (
          <p className="rounded-[6px] border border-[#DFC99B] bg-[#F5EFE2] px-3 py-2 text-[12px] text-[var(--text-primary)]">
            Select an active search profile before remembering a mismatch.
          </p>
        ) : null}

        <div className="space-y-2">
          <button
            type="button"
            disabled={!searchProfileId || !jobTitle?.trim() || saving !== null}
            onClick={() => void addRule("title")}
            className="flex w-full items-start gap-3 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-left transition-colors hover:bg-[var(--surface-muted)] disabled:opacity-50"
          >
            <Briefcase className="mt-0.5 h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
            <span>
              <span className="block text-[13px] font-medium text-[var(--text-primary)]">
                Exclude this job title
              </span>
              <span className="block text-[12px] text-[var(--text-secondary)]">
                {jobTitle?.trim() || "No title available"}
              </span>
            </span>
          </button>

          <button
            type="button"
            disabled={!searchProfileId || !companyName?.trim() || saving !== null}
            onClick={() => void addRule("company")}
            className="flex w-full items-start gap-3 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-left transition-colors hover:bg-[var(--surface-muted)] disabled:opacity-50"
          >
            <Building2 className="mt-0.5 h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
            <span>
              <span className="block text-[13px] font-medium text-[var(--text-primary)]">
                Exclude this company
              </span>
              <span className="block text-[12px] text-[var(--text-secondary)]">
                {companyName?.trim() || "No company available"}
              </span>
            </span>
          </button>
        </div>

        <DialogFooter>
          <Button
            variant="secondary"
            disabled={saving !== null}
            onClick={() => onOpenChange(false)}
          >
            Not now
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
