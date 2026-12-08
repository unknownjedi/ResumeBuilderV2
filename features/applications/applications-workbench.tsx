"use client";

import * as React from "react";
import Link from "next/link";
import { motion, useReducedMotion } from "motion/react";
import {
  ArrowRight,
  ArrowUpRight,
  Bell,
  CalendarDays,
  CalendarPlus,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileArchive,
  FileText,
  Lock,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { useSse } from "@/components/shell/sse-provider";
import {
  formatDateTime,
  formatShortDate,
  isSafeExternalHttpUrl,
} from "@/features/job-discovery/types";
import {
  createApplicationFollowup,
  exportApplicationPacket,
  getApplication,
  listApplicationFollowups,
  listApplications,
  transitionApplicationStatus,
  updateApplication,
  updateApplicationFollowup,
} from "./api";
import { ConfirmAppliedDialog } from "./confirm-applied-dialog";
import { CoverLetterAnswersPanel } from "./cover-letter-answers-panel";
import { InterviewPanel } from "./interview-panel";
import { OfferPanel } from "./offer-panel";
import { AnswerBankPanel } from "./answer-bank-panel";
import {
  APPLICATION_STATUSES,
  APPLICATION_STATUS_META,
  type ApplicationFollowupRecord,
  type ApplicationRecord,
  type ApplicationStatus,
} from "./types";

type PipelineFilter = "all" | ApplicationStatus;

const QUICK_FOLLOWUP_ACTIONS = [
  {
    id: "linkedin_follow_up",
    label: "Sent LinkedIn/recruiter follow-up",
    note: "Sent LinkedIn/recruiter follow-up",
    rescheduleDays: null,
  },
  {
    id: "recruiter_screen_scheduled",
    label: "Recruiter screen scheduled",
    note: "Recruiter screen scheduled",
    rescheduleDays: null,
  },
  {
    id: "follow_up_again",
    label: "Follow up again",
    note: "Follow up again",
    rescheduleDays: 7,
  },
] as const;

type QuickFollowupAction = (typeof QUICK_FOLLOWUP_ACTIONS)[number];

export function ApplicationsWorkbench({
  initialApplicationId = null,
}: {
  initialApplicationId?: string | null;
}) {
  const { toast } = useToast();
  const { subscribe } = useSse();
  const shouldReduceMotion = useReducedMotion();

  const [applications, setApplications] = React.useState<ApplicationRecord[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [statusFilter, setStatusFilter] = React.useState<PipelineFilter>("all");
  const [selectedId, setSelectedId] = React.useState<string | null>(
    initialApplicationId
  );
  const applicationsRequestIdRef = React.useRef(0);

  const [notesEdit, setNotesEdit] = React.useState<{
    id: string;
    text: string;
  } | null>(null);
  const [savingMeta, setSavingMeta] = React.useState(false);
  const [transitioningStatus, setTransitioningStatus] = React.useState(false);
  const [confirmAppliedOpen, setConfirmAppliedOpen] = React.useState(false);
  const [exportingPacket, setExportingPacket] = React.useState(false);

  const [followupsState, setFollowupsState] = React.useState<{
    appId: string;
    items: ApplicationFollowupRecord[];
  }>({ appId: "", items: [] });
  const [detailRefreshNonce, setDetailRefreshNonce] = React.useState(0);
  const [creatingFollowup, setCreatingFollowup] = React.useState(false);
  const [updatingFollowupId, setUpdatingFollowupId] = React.useState<
    string | null
  >(null);
  const [followupDate, setFollowupDate] = React.useState<string>(() => {
    const d = new Date(Date.now() + 7 * 86_400_000);
    return d.toISOString().slice(0, 10);
  });
  const [followupType, setFollowupType] = React.useState<string>("check_in");
  const [followupNote, setFollowupNote] = React.useState<string>("");

  const loadApplications = React.useCallback(
    async (options?: { refreshSelected?: boolean }) => {
      const requestId = ++applicationsRequestIdRef.current;
      try {
        const list = await listApplications();
        if (requestId !== applicationsRequestIdRef.current) return;
        setError(null);
        setApplications(list);
        if (options?.refreshSelected !== false) {
          setDetailRefreshNonce((n) => n + 1);
        }
        setSelectedId((prev) => {
          if (prev && list.some((a) => a.id === prev)) return prev;
          if (
            initialApplicationId &&
            list.some((a) => a.id === initialApplicationId)
          ) {
            return initialApplicationId;
          }
          return list[0]?.id ?? null;
        });
      } catch (err) {
        if (requestId !== applicationsRequestIdRef.current) return;
        setError(
          err instanceof Error ? err.message : "Failed to load applications."
        );
      } finally {
        if (requestId === applicationsRequestIdRef.current) setLoading(false);
      }
    },
    [initialApplicationId]
  );

  React.useEffect(() => {
    // Defer past the render commit: loadApplications flips the loading flag
    // synchronously, and its request-identity guard discards stale responses.
    const handle = window.setTimeout(() => {
      void loadApplications({ refreshSelected: false });
    }, 0);
    return () => window.clearTimeout(handle);
  }, [loadApplications]);

  React.useEffect(() => {
    return subscribe((msg) => {
      if (msg.kind === "reset") {
        void loadApplications();
        return;
      }
      if (msg.kind !== "event") return;
      // Only application-related events affect this workbench; unrelated
      // resource updates (sources, jobs, resumes) must not refetch the list.
      const isApplicationResource =
        msg.event.resourceType === "application" ||
        msg.event.taskType?.startsWith("application.");
      if (isApplicationResource) {
        void loadApplications();
      }
    });
  }, [loadApplications, subscribe]);

  const countsByStatus = React.useMemo(() => {
    const counts: Record<PipelineFilter, number> = {
      all: applications.length,
      preparing: 0,
      ready_to_apply: 0,
      applied: 0,
      response_received: 0,
      interviewing: 0,
      offer: 0,
      accepted: 0,
      rejected: 0,
      withdrawn: 0,
      archived: 0,
    };
    for (const app of applications) {
      counts[app.status] = (counts[app.status] ?? 0) + 1;
    }
    return counts;
  }, [applications]);

  const filteredApplications = React.useMemo(() => {
    if (statusFilter === "all") return applications;
    return applications.filter((a) => a.status === statusFilter);
  }, [applications, statusFilter]);

  const selectedApplication = React.useMemo(() => {
    // Resolve within the visible (status-filtered) list so the inspector never
    // targets a hidden application after switching filters.
    if (!selectedId) return filteredApplications[0] ?? null;
    return (
      filteredApplications.find((a) => a.id === selectedId) ??
      filteredApplications[0] ??
      null
    );
  }, [filteredApplications, selectedId]);

  const notesDraft =
    selectedApplication && notesEdit?.id === selectedApplication.id
      ? notesEdit.text
      : (selectedApplication?.notes ?? "");
  const notesDirty = Boolean(
    selectedApplication &&
      notesEdit?.id === selectedApplication.id &&
      notesEdit.text !== (selectedApplication.notes ?? "")
  );

  const upsertApplicationInState = React.useCallback(
    (updated: ApplicationRecord) => {
      setApplications((prev) => {
        const exists = prev.some((a) => a.id === updated.id);
        if (!exists) return [updated, ...prev];
        return prev.map((a) => (a.id === updated.id ? updated : a));
      });
      setSelectedId(updated.id);
    },
    []
  );

  const handleStatusSelect = async (nextStatus: ApplicationStatus) => {
    if (!selectedApplication || nextStatus === selectedApplication.status) {
      return;
    }
    if (nextStatus === "applied") {
      setConfirmAppliedOpen(true);
      return;
    }

    setTransitioningStatus(true);
    try {
      const updated = await transitionApplicationStatus(selectedApplication.id, {
        status: nextStatus,
      });
      upsertApplicationInState(updated);
      toast({
        title: `Moved to ${APPLICATION_STATUS_META[nextStatus].label}`,
        tone: "accent",
      });
    } catch (err) {
      toast({
        title: "Could not change status",
        description: err instanceof Error ? err.message : "Update failed.",
        tone: "danger",
      });
    } finally {
      setTransitioningStatus(false);
    }
  };

  const handleAttachResumeVersion = async (versionId: string) => {
    if (!selectedApplication) return;
    setSavingMeta(true);
    try {
      const updated = await updateApplication(selectedApplication.id, {
        resumeVersionId: versionId === "__none__" ? null : versionId,
      });
      upsertApplicationInState(updated);
      toast({
        title: "Attached resume version updated",
        tone: "accent",
      });
    } catch (err) {
      toast({
        title: "Could not update attached resume version",
        description: err instanceof Error ? err.message : "Update failed.",
        tone: "danger",
      });
    } finally {
      setSavingMeta(false);
    }
  };

  const handleSaveNotes = async () => {
    if (!selectedApplication) return;
    setSavingMeta(true);
    try {
      const updated = await updateApplication(selectedApplication.id, {
        notes: notesDraft.trim() || null,
      });
      upsertApplicationInState(updated);
      setNotesEdit(null);
      toast({
        title: "Application notes saved",
        tone: "accent",
      });
    } catch (err) {
      toast({
        title: "Could not save notes",
        description: err instanceof Error ? err.message : "Save failed.",
        tone: "danger",
      });
    } finally {
      setSavingMeta(false);
    }
  };

  const safeApplyUrl = selectedApplication
    ? isSafeExternalHttpUrl(selectedApplication.originalApplyUrl)
    : null;

  const selectedApplicationId = selectedApplication?.id ?? null;

  React.useEffect(() => {
    if (!selectedApplicationId || window.location.hash !== "#cover-letter") {
      return;
    }
    const timer = window.setTimeout(() => {
      document
        .getElementById("cover-letter")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 200);
    return () => window.clearTimeout(timer);
  }, [selectedApplicationId]);

  React.useEffect(() => {
    if (!selectedApplicationId) return;
    let active = true;
    void getApplication(selectedApplicationId)
      .then((detail) => {
        if (!active) return;
        setApplications((prev) =>
          prev.map((a) => (a.id === detail.id ? detail : a))
        );
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [detailRefreshNonce, selectedApplicationId]);

  React.useEffect(() => {
    if (!selectedApplicationId) return;
    let active = true;
    void listApplicationFollowups(selectedApplicationId)
      .then((items) => {
        if (!active) return;
        setFollowupsState({ appId: selectedApplicationId, items });
      })
      .catch(() => {
        if (!active) return;
        setFollowupsState({ appId: selectedApplicationId, items: [] });
      });
    return () => {
      active = false;
    };
  }, [selectedApplicationId]);

  const followupsLoading = Boolean(
    selectedApplicationId && followupsState.appId !== selectedApplicationId
  );
  const followups = React.useMemo(
    () =>
      selectedApplicationId && followupsState.appId === selectedApplicationId
        ? followupsState.items
        : [],
    [followupsState, selectedApplicationId]
  );

  const handleExportPacket = async () => {
    if (!selectedApplication) return;
    setExportingPacket(true);
    try {
      const { blob, filename } = await exportApplicationPacket(
        selectedApplication.id,
        {
          resumeVersionId: selectedApplication.resumeVersionId ?? undefined,
          coverLetterId: selectedApplication.coverLetter?.id ?? undefined,
        }
      );
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast({
        title: "Application packet exported",
        description: `Downloaded ${filename}`,
        tone: "accent",
      });
    } catch (err) {
      toast({
        title: "Could not export application packet",
        description: err instanceof Error ? err.message : "Export failed.",
        tone: "danger",
      });
    } finally {
      setExportingPacket(false);
    }
  };

  const handleScheduleFollowup = async (daysFromNow?: number) => {
    if (!selectedApplication) return;
    setCreatingFollowup(true);
    try {
      let dueIso: string;
      if (typeof daysFromNow === "number") {
        dueIso = new Date(Date.now() + daysFromNow * 86_400_000).toISOString();
      } else {
        if (!followupDate.trim()) {
          throw new Error("Select a valid follow-up date first.");
        }
        const parsed = new Date(`${followupDate}T09:00:00.000Z`);
        if (Number.isNaN(parsed.getTime())) {
          throw new Error("Invalid follow-up date.");
        }
        dueIso = parsed.toISOString();
      }
      const created = await createApplicationFollowup(selectedApplication.id, {
        dueAt: dueIso,
        reminderType: followupType,
        note: followupNote.trim() || null,
      });
      setFollowupsState((prev) => ({
        appId: selectedApplication.id,
        items:
          prev.appId === selectedApplication.id
            ? [created, ...prev.items]
            : [created],
      }));
      setFollowupNote("");
      toast({
        title: "Follow-up reminder scheduled",
        tone: "accent",
      });
    } catch (err) {
      toast({
        title: "Could not schedule follow-up",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setCreatingFollowup(false);
    }
  };

  const handleUpdateFollowupState = async (
    followupId: string,
    action: "complete" | "dismiss"
  ) => {
    if (!selectedApplication) return;
    setUpdatingFollowupId(followupId);
    const nowIso = new Date().toISOString();
    try {
      const updated = await updateApplicationFollowup(selectedApplication.id, {
        followupId,
        status: action === "complete" ? "completed" : "dismissed",
        ...(action === "complete"
          ? { completedAt: nowIso }
          : { dismissedAt: nowIso }),
      });
      setFollowupsState((prev) => ({
        appId: selectedApplication.id,
        items:
          prev.appId === selectedApplication.id
            ? prev.items.map((item) => (item.id === followupId ? updated : item))
            : [updated],
      }));
      toast({
        title:
          action === "complete"
            ? "Follow-up marked complete"
            : "Follow-up dismissed",
        tone: "accent",
      });
    } catch (err) {
      toast({
        title: "Could not update follow-up",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setUpdatingFollowupId(null);
    }
  };

  const handleQuickFollowupAction = async (
    item: ApplicationFollowupRecord,
    action: QuickFollowupAction
  ) => {
    if (!selectedApplication) return;
    setUpdatingFollowupId(item.id);
    const nowIso = new Date().toISOString();
    try {
      const updatedFollowup = await updateApplicationFollowup(
        selectedApplication.id,
        {
          followupId: item.id,
          status: "completed",
          completedAt: nowIso,
          applicationNote: action.note,
        }
      );
      if (updatedFollowup.application) {
        upsertApplicationInState(updatedFollowup.application);
      }

      let nextFollowup: ApplicationFollowupRecord | null = null;
      if (action.rescheduleDays) {
        nextFollowup = await createApplicationFollowup(
          selectedApplication.id,
          {
            dueAt: new Date(
              new Date(nowIso).getTime() +
                action.rescheduleDays * 86_400_000
            ).toISOString(),
            reminderType: "check_in",
            note: "Follow-up reminder rescheduled.",
          }
        );
      }

      setFollowupsState((prev) => {
        const currentItems =
          prev.appId === selectedApplication.id ? prev.items : [];
        const updatedItems = currentItems.map((followup) =>
          followup.id === item.id ? updatedFollowup : followup
        );
        return {
          appId: selectedApplication.id,
          items: nextFollowup
            ? [nextFollowup, ...updatedItems]
            : updatedItems,
        };
      });

      toast({
        title: action.note,
        description: action.rescheduleDays
          ? `Reminder completed and next check-in scheduled in ${action.rescheduleDays} days.`
          : "Reminder completed and logged to the application timeline.",
        tone: "accent",
      });
    } catch (err) {
      toast({
        title: "Could not log follow-up action",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setUpdatingFollowupId(null);
    }
  };

  return (
    <div className="space-y-5 pb-10">
      {/* Header */}
      <div className="flex flex-col justify-between gap-3 border-b border-[var(--border)] pb-4 sm:flex-row sm:items-end">
        <div>
          <h2 className="text-[20px] font-semibold tracking-tight text-[var(--text-primary)]">
            Applications
          </h2>
          <p className="mt-1 max-w-2xl text-[14px] text-[var(--text-secondary)]">
            Manual application pipeline with immutable resume snapshots, cover
            letters, and submission audit trails.{" "}
            <strong className="font-medium text-[var(--text-primary)]">
              Saved jobs stay separate in Discover
            </strong>{" "}
            until you begin preparation.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Link
            href="/discover?state=saved"
            className="inline-flex h-8 items-center gap-1 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]"
          >
            <span>Saved jobs in Discover</span>
            <ArrowRight className="h-3 w-3" aria-hidden="true" />
          </Link>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void loadApplications()}
            disabled={loading}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </div>

      {/* Pipeline Filter Tabs */}
      <div
        role="tablist"
        aria-label="Application pipeline stages"
        className="flex flex-wrap items-center gap-1.5"
      >
        <button
          type="button"
          role="tab"
          aria-selected={statusFilter === "all"}
          onClick={() => setStatusFilter("all")}
          className={cn(
            "inline-flex h-8 items-center gap-1.5 rounded-[4px] border px-3 text-[12px] font-medium transition-colors",
            statusFilter === "all"
              ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
              : "border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]"
          )}
        >
          <span>All</span>
          <span className="font-data text-[11px] opacity-85">
            {countsByStatus.all}
          </span>
        </button>

        {APPLICATION_STATUSES.map((status) => {
          const meta = APPLICATION_STATUS_META[status];
          const active = statusFilter === status;
          return (
            <button
              key={status}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setStatusFilter(status)}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-[4px] border px-3 text-[12px] font-medium transition-colors",
                active
                  ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
                  : "border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]"
              )}
            >
              <span>{meta.label}</span>
              <span className="font-data text-[11px] opacity-85">
                {countsByStatus[status]}
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-[var(--text-secondary)]">
        <span>
          <strong className="font-data font-medium text-[var(--text-primary)]">
            {countsByStatus.applied}
          </strong>{" "}
          applied
        </span>
        <span>
          <strong className="font-data font-medium text-[var(--text-primary)]">
            {countsByStatus.response_received}
          </strong>{" "}
          responded
        </span>
        <span>
          <strong className="font-data font-medium text-[var(--text-primary)]">
            {countsByStatus.interviewing}
          </strong>{" "}
          interviewing
        </span>
        <span>
          <strong className="font-data font-medium text-[var(--text-primary)]">
            {countsByStatus.offer}
          </strong>{" "}
          offers
        </span>
        <span>
          <strong className="font-data font-medium text-[var(--text-primary)]">
            {countsByStatus.accepted}
          </strong>{" "}
          accepted
        </span>
      </div>

      {error ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-[8px] border border-[#E4B8B4] bg-[#F8EAE8] px-4 py-3 text-[13px] text-[var(--danger)]"
        >
          <span>{error}</span>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void loadApplications()}
          >
            Retry
          </Button>
        </div>
      ) : null}

      {loading ? (
        <div className="grid gap-5 lg:grid-cols-12">
          <div className="space-y-2 lg:col-span-5">
            <Skeleton className="h-20 w-full rounded-[8px]" />
            <Skeleton className="h-20 w-full rounded-[8px]" />
            <Skeleton className="h-20 w-full rounded-[8px]" />
          </div>
          <div className="lg:col-span-7">
            <Skeleton className="h-[520px] w-full rounded-[8px]" />
          </div>
        </div>
      ) : applications.length === 0 ? (
        <div className="rounded-[8px] border border-[var(--border)] bg-[var(--surface)] px-5 py-12 text-center">
          <p className="text-[15px] font-medium text-[var(--text-primary)]">
            No active applications
          </p>
          <p className="mx-auto mt-1.5 max-w-md text-[13px] text-[var(--text-secondary)]">
            Choose{" "}
            <strong className="font-medium text-[var(--text-primary)]">
              Prepare application
            </strong>{" "}
            on any discovered job posting to start tracking materials, cover
            letters, and status transitions here.
          </p>
          <div className="mt-5">
            <Link
              href="/discover"
              className="inline-flex h-9 items-center gap-1.5 rounded-[4px] border border-[var(--accent)] bg-[var(--accent)] px-3.5 text-[13px] font-medium text-[var(--on-accent)] hover:bg-[#365545]"
            >
              <span>Discover jobs</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-12 lg:items-start">
          {/* Left Ledger / List */}
          <div className="lg:col-span-5">
            {filteredApplications.length === 0 ? (
              <div className="rounded-[8px] border border-[var(--border)] bg-[var(--surface)] p-6 text-center text-[13px] text-[var(--text-secondary)]">
                No applications in{" "}
                <strong className="text-[var(--text-primary)]">
                  {statusFilter === "all"
                    ? "this view"
                    : APPLICATION_STATUS_META[statusFilter].label}
                </strong>
                .
              </div>
            ) : (
              <div className="divide-y divide-[var(--border)] overflow-hidden rounded-[8px] border border-[var(--border)] bg-[var(--surface-raised)]">
                {filteredApplications.map((app, idx) => {
                  const meta = APPLICATION_STATUS_META[app.status];
                  const isSelected = selectedApplication?.id === app.id;
                  return (
                    <motion.button
                      key={app.id}
                      type="button"
                      initial={
                        shouldReduceMotion ? { opacity: 1 } : { opacity: 0, y: 3 }
                      }
                      animate={{ opacity: 1, y: 0 }}
                      transition={{
                        duration: shouldReduceMotion ? 0.01 : 0.14,
                        delay: shouldReduceMotion ? 0 : Math.min(idx * 0.02, 0.12),
                        ease: [0.22, 1, 0.36, 1],
                      }}
                      onClick={() => setSelectedId(app.id)}
                      className={cn(
                        "flex w-full flex-col gap-1.5 p-3.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-[var(--accent)]",
                        isSelected
                          ? "border-l-[3px] border-l-[var(--accent)] bg-[var(--accent-soft)]/45"
                          : "hover:bg-[var(--surface)]"
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                            {app.jobTitle}
                          </div>
                          <div className="truncate text-[12px] text-[var(--text-secondary)]">
                            {app.companyName}
                            {app.locationText ? ` · ${app.locationText}` : ""}
                          </div>
                        </div>
                        <Badge tone={meta.tone}>{meta.label}</Badge>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-data text-[11px] text-[var(--text-tertiary)]">
                        {app.resumeVersionNumber ? (
                          <span>Resume v{app.resumeVersionNumber}</span>
                        ) : app.resumeVersionId ? (
                          <span>Resume attached</span>
                        ) : (
                          <span>No resume version</span>
                        )}
                        {app.submittedMaterialsSnapshot ? (
                          <span className="inline-flex items-center gap-1 text-[var(--accent)]">
                            <Lock className="h-3 w-3" aria-hidden="true" />
                            Snapshot frozen
                          </span>
                        ) : null}
                        <span>
                          {app.appliedAt
                            ? `Applied ${formatShortDate(app.appliedAt)}`
                            : `Updated ${formatShortDate(app.updatedAt)}`}
                        </span>
                      </div>
                    </motion.button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right Application Inspector */}
          <div className="space-y-5 lg:col-span-7">
            {selectedApplication ? (
              <div className="space-y-5 rounded-[8px] border border-[var(--border)] bg-[var(--surface-raised)] p-5">
                {/* Inspector Header */}
                <div className="space-y-3 border-b border-[var(--border)] pb-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge
                          tone={
                            APPLICATION_STATUS_META[selectedApplication.status]
                              .tone
                          }
                        >
                          {
                            APPLICATION_STATUS_META[selectedApplication.status]
                              .label
                          }
                        </Badge>
                        {selectedApplication.searchProfileName ? (
                          <Badge tone="neutral">
                            {selectedApplication.searchProfileName}
                          </Badge>
                        ) : null}
                        {selectedApplication.submittedMaterialsSnapshot ? (
                          <Badge tone="accent" className="font-data">
                            <Lock className="h-3 w-3" aria-hidden="true" />
                            Submitted snapshot frozen
                          </Badge>
                        ) : null}
                      </div>

                      <h3 className="text-[18px] font-semibold tracking-tight text-[var(--text-primary)]">
                        {selectedApplication.jobTitle}
                      </h3>
                      <p className="text-[13px] text-[var(--text-secondary)]">
                        {selectedApplication.companyName}
                        {selectedApplication.locationText
                          ? ` · ${selectedApplication.locationText}`
                          : ""}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href="#cover-letter"
                        className="inline-flex h-8 items-center gap-1 rounded-[4px] border border-[var(--control-border)] bg-[var(--surface-raised)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-muted)]"
                      >
                        Cover letter
                      </a>
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={exportingPacket}
                        onClick={() => void handleExportPacket()}
                      >
                        <FileArchive className="h-3.5 w-3.5 text-[#416653]" aria-hidden="true" />
                        <span>Export Packet (.zip)</span>
                      </Button>
                      <a
                        href={`/api/applications/${encodeURIComponent(selectedApplication.id)}/calendar.ics`}
                        download
                        className="inline-flex h-8 items-center gap-1 rounded-[4px] border border-[var(--control-border)] bg-[var(--surface)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-muted)]"
                      >
                        <CalendarDays className="h-3.5 w-3.5 text-[#416653]" aria-hidden="true" />
                        <span>This calendar (.ics)</span>
                      </a>
                      <a
                        href="/api/calendar.ics"
                        download
                        className="inline-flex h-8 items-center gap-1 rounded-[4px] border border-[var(--control-border)] bg-[var(--surface)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-muted)]"
                      >
                        <CalendarDays className="h-3.5 w-3.5 text-[#416653]" aria-hidden="true" />
                        <span>All applications (.ics)</span>
                      </a>
                      <Link
                        href={`/jobs/${encodeURIComponent(selectedApplication.jobId)}`}
                        className="inline-flex h-8 items-center gap-1 rounded-[4px] border border-[var(--control-border)] bg-[var(--surface)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-muted)]"
                      >
                        <span>Job detail</span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </Link>
                      {safeApplyUrl ? (
                        <a
                          href={safeApplyUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex h-8 items-center gap-1 rounded-[4px] border border-[var(--control-border)] bg-[var(--surface)] px-2.5 text-[12px] font-medium text-[var(--accent)] hover:bg-[var(--surface-muted)]"
                        >
                          <span>Apply URL</span>
                          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                        </a>
                      ) : null}
                    </div>
                  </div>

                  {/* Status transition bar */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[12px] font-medium text-[var(--text-secondary)]">
                        Stage:
                      </span>
                      <Select
                        value={selectedApplication.status}
                        onValueChange={(val) =>
                          void handleStatusSelect(val as ApplicationStatus)
                        }
                        disabled={transitioningStatus}
                      >
                        <SelectTrigger className="h-8 w-[180px] text-[12px]">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {APPLICATION_STATUSES.map((st) => (
                            <SelectItem key={st} value={st}>
                              {APPLICATION_STATUS_META[st].label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    {selectedApplication.status === "preparing" ||
                    selectedApplication.status === "ready_to_apply" ? (
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => setConfirmAppliedOpen(true)}
                      >
                        <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                        Mark as applied
                      </Button>
                    ) : null}
                  </div>
                </div>

                {/* Frozen Submission Snapshot Banner (once applied) */}
                {selectedApplication.submittedMaterialsSnapshot ? (
                  <section className="space-y-2 rounded-[8px] border border-[#C4D6CA] bg-[var(--accent-soft)]/50 p-3.5 text-[12px]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 font-semibold text-[var(--accent)]">
                        <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                        <span>Frozen submitted materials snapshot</span>
                      </div>
                      <span className="font-data text-[11px] text-[var(--text-secondary)]">
                        {selectedApplication.appliedAt
                          ? `Applied ${formatDateTime(selectedApplication.appliedAt)}`
                          : null}
                        {selectedApplication.submittedMaterialsHash
                          ? ` · sha256:${selectedApplication.submittedMaterialsHash.slice(0, 10)}`
                          : null}
                      </span>
                    </div>

                    <div className="grid gap-2 text-[12px] text-[var(--text-primary)] sm:grid-cols-3">
                      <div className="rounded-[4px] border border-[var(--border)] bg-[var(--surface-raised)] p-2">
                        <div className="text-[11px] text-[var(--text-tertiary)]">
                          Resume snapshot
                        </div>
                        <div className="mt-0.5 font-data font-medium">
                          {selectedApplication.submittedMaterialsSnapshot
                            .resumeVersionNumber
                            ? `v${selectedApplication.submittedMaterialsSnapshot.resumeVersionNumber}`
                            : selectedApplication.submittedMaterialsSnapshot
                                  .resumeVersionId
                              ? "Attached"
                              : "None"}
                          {selectedApplication.submittedMaterialsSnapshot
                            .resumeContentHash
                            ? ` (${selectedApplication.submittedMaterialsSnapshot.resumeContentHash.slice(0, 8)})`
                            : ""}
                        </div>
                      </div>
                      <div className="rounded-[4px] border border-[var(--border)] bg-[var(--surface-raised)] p-2">
                        <div className="text-[11px] text-[var(--text-tertiary)]">
                          Cover letter
                        </div>
                        <div className="mt-0.5 font-data font-medium">
                          {selectedApplication.submittedMaterialsSnapshot
                            .coverLetterId
                            ? `Frozen (${selectedApplication.submittedMaterialsSnapshot.coverLetterContentHash?.slice(0, 8) ?? "saved"})`
                            : "Not included"}
                        </div>
                      </div>
                      <div className="rounded-[4px] border border-[var(--border)] bg-[var(--surface-raised)] p-2">
                        <div className="text-[11px] text-[var(--text-tertiary)]">
                          Answers frozen
                        </div>
                        <div className="mt-0.5 font-data font-medium">
                          {
                            selectedApplication.submittedMaterialsSnapshot
                              .answers.length
                          }{" "}
                          responses
                        </div>
                      </div>
                    </div>
                  </section>
                ) : null}

                {/* Immutable Resume Version Selector & Notes */}
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label className="block text-[12px] font-medium text-[var(--text-primary)]">
                      Attached immutable ResumeVersion
                    </label>
                    {selectedApplication.resumeVersions.length > 0 ? (
                      <Select
                        value={
                          selectedApplication.resumeVersionId ?? "__none__"
                        }
                        onValueChange={(v) => void handleAttachResumeVersion(v)}
                        disabled={savingMeta}
                      >
                        <SelectTrigger className="h-9 text-[12px]">
                          <SelectValue placeholder="Select resume version..." />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__none__">
                            None attached
                          </SelectItem>
                          {selectedApplication.resumeVersions.map((ver) => (
                            <SelectItem key={ver.id} value={ver.id}>
                              v{ver.versionNumber} · {ver.contentHash.slice(0, 8)}{" "}
                              · {formatShortDate(ver.createdAt)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <div className="flex items-center justify-between gap-2 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[12px] text-[var(--text-secondary)]">
                        <span>No exported resume versions yet.</span>
                        <Link
                          href="/resumes"
                          className="inline-flex items-center gap-1 font-medium text-[var(--accent)] hover:underline"
                        >
                          <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                          Resumes
                        </Link>
                      </div>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-[12px] font-medium text-[var(--text-primary)]">
                      Application notes
                    </label>
                    <div className="flex gap-2">
                      <Textarea
                        value={notesDraft}
                        onChange={(e) => {
                          setNotesEdit({
                            id: selectedApplication.id,
                            text: e.target.value,
                          });
                        }}
                        placeholder="Recruiter contact, interview dates, portal reference..."
                        rows={2}
                        className="min-h-[60px] flex-1 text-[12px]"
                      />
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={!notesDirty || savingMeta}
                        loading={savingMeta}
                        onClick={() => void handleSaveNotes()}
                        className="self-end"
                      >
                        Save
                      </Button>
                    </div>
                  </div>
                </div>

                {/* Cover Letter & Application Answers Panel */}
                <CoverLetterAnswersPanel
                  key={`cover-letter-${selectedApplication.id}`}
                  jobId={selectedApplication.jobId}
                  searchProfileId={selectedApplication.searchProfileId}
                  applicationId={selectedApplication.id}
                  companyName={selectedApplication.companyName}
                  roleTitle={selectedApplication.jobTitle}
                  coverLetter={selectedApplication.coverLetter}
                  answers={selectedApplication.answers}
                  onCoverLetterUpdated={(nextLetter) =>
                    upsertApplicationInState({
                      ...selectedApplication,
                      coverLetter: nextLetter,
                    })
                  }
                  onAnswersUpdated={(nextAnswers) =>
                    upsertApplicationInState({
                      ...selectedApplication,
                      answers: nextAnswers,
                    })
                  }
                />

                <InterviewPanel
                  key={`interviews-${selectedApplication.id}`}
                  applicationId={selectedApplication.id}
                  onApplicationChanged={(updated) => {
                    if (updated) upsertApplicationInState(updated);
                  }}
                />

                <OfferPanel
                  key={`offers-${selectedApplication.id}`}
                  applicationId={selectedApplication.id}
                  onApplicationChanged={(updated) => {
                    if (updated) upsertApplicationInState(updated);
                  }}
                />

                <AnswerBankPanel
                  answers={selectedApplication.answers}
                  onAnswersUpdated={(nextAnswers) =>
                    upsertApplicationInState({
                      ...selectedApplication,
                      answers: nextAnswers,
                    })
                  }
                />

                {/* Follow-Up Cadence Reminders */}
                <section className="space-y-3 rounded-[8px] border border-[#DAD9D2] bg-[#FBFAF7] p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <Bell className="h-4 w-4 text-[#416653]" aria-hidden="true" />
                        <h4 className="text-[14px] font-semibold text-[#22231F]">
                          Follow-Up Cadence
                        </h4>
                      </div>
                      <p className="mt-0.5 text-[12px] text-[#55584F]">
                        Schedule post-submission check-ins and track active reminders.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-7 px-2 text-[11px]"
                        loading={creatingFollowup}
                        onClick={() => void handleScheduleFollowup(3)}
                      >
                        <CalendarPlus className="h-3 w-3" aria-hidden="true" />
                        <span>+3 days</span>
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-7 px-2 text-[11px]"
                        loading={creatingFollowup}
                        onClick={() => void handleScheduleFollowup(7)}
                      >
                        <CalendarPlus className="h-3 w-3" aria-hidden="true" />
                        <span>+7 days</span>
                      </Button>
                    </div>
                  </div>

                  <div className="grid gap-2 rounded-[6px] border border-[#DAD9D2] bg-[#F5F4F0] p-2.5 sm:grid-cols-[140px_140px_minmax(0,1fr)_auto]">
                    <Input
                      type="date"
                      value={followupDate}
                      onChange={(e) => setFollowupDate(e.target.value)}
                      aria-label="Follow-up due date"
                      className="h-8 bg-white font-mono text-[12px]"
                    />
                    <Select value={followupType} onValueChange={setFollowupType}>
                      <SelectTrigger className="h-8 bg-white text-[12px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="check_in">Recruiter check-in</SelectItem>
                        <SelectItem value="thank_you">Thank-you note</SelectItem>
                        <SelectItem value="status_ping">Status ping</SelectItem>
                      </SelectContent>
                    </Select>
                    <Input
                      value={followupNote}
                      onChange={(e) => setFollowupNote(e.target.value)}
                      placeholder="Optional note (e.g., Ping hiring manager on LinkedIn)..."
                      className="h-8 bg-white text-[12px]"
                    />
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={!followupDate.trim()}
                      loading={creatingFollowup}
                      onClick={() => void handleScheduleFollowup()}
                    >
                      Schedule
                    </Button>
                  </div>

                  {followupsLoading ? (
                    <Skeleton className="h-12 w-full rounded-[6px]" />
                  ) : followups.length === 0 ? (
                    <p className="text-[12px] text-[#55584F]">
                      No follow-up reminders scheduled for this application yet.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {followups.map((item) => {
                        const isDone = Boolean(item.completedAt);
                        const isDismissed = Boolean(item.dismissedAt);
                        const isClosed = isDone || isDismissed;
                        const isUpdating = updatingFollowupId === item.id;
                        return (
                          <div
                            key={item.id}
                            className={cn(
                              "flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-3 py-2 text-[12px]",
                              isClosed
                                ? "border-[#DAD9D2] bg-[#F5F4F0] opacity-70"
                                : "border-[#DAD9D2] bg-white"
                            )}
                          >
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <Badge
                                  tone={
                                    isDone
                                      ? "accent"
                                      : isDismissed
                                        ? "neutral"
                                        : "warning"
                                  }
                                >
                                  {isDone
                                    ? "Completed"
                                    : isDismissed
                                      ? "Dismissed"
                                      : item.reminderType.replaceAll("_", " ")}
                                </Badge>
                                <span className="font-mono text-[11px] tabular-nums text-[#22231F]">
                                  Due {formatShortDate(item.dueAt)}
                                </span>
                              </div>
                              {item.note ? (
                                <p className="text-[#55584F]">{item.note}</p>
                              ) : null}
                            </div>

                            {!isClosed ? (
                              <div className="flex w-full flex-wrap items-center justify-between gap-2 border-t border-[#DAD9D2] pt-2">
                                <span className="text-[11px] font-medium text-[#55584F]">
                                  Quick log:
                                </span>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {QUICK_FOLLOWUP_ACTIONS.map((quickAction) => (
                                    <Button
                                      key={quickAction.id}
                                      variant="outline"
                                      size="sm"
                                      className="h-7 px-2 text-[11px]"
                                      loading={isUpdating}
                                      onClick={() =>
                                        void handleQuickFollowupAction(
                                          item,
                                          quickAction
                                        )
                                      }
                                    >
                                      <span>{quickAction.label}</span>
                                    </Button>
                                  ))}
                                  <Button
                                    variant="secondary"
                                    size="sm"
                                    className="h-7 px-2 text-[11px]"
                                    loading={isUpdating}
                                    onClick={() =>
                                      void handleUpdateFollowupState(
                                        item.id,
                                        "complete"
                                      )
                                    }
                                  >
                                    <Check className="h-3 w-3" aria-hidden="true" />
                                    <span>Done</span>
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    className="h-7 px-2 text-[11px]"
                                    disabled={isUpdating}
                                    onClick={() =>
                                      void handleUpdateFollowupState(
                                        item.id,
                                        "dismiss"
                                      )
                                    }
                                  >
                                    <X className="h-3 w-3" aria-hidden="true" />
                                    <span>Dismiss</span>
                                  </Button>
                                </div>
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                {/* Status Event Timeline */}
                <section className="space-y-2.5 border-t border-[var(--border)] pt-4">
                  <h4 className="text-[12px] font-semibold tracking-wide text-[var(--text-tertiary)] uppercase">
                    Status timeline ({selectedApplication.events.length})
                  </h4>

                  {selectedApplication.events.length === 0 ? (
                    <p className="text-[12px] text-[var(--text-secondary)]">
                      Created on {formatDateTime(selectedApplication.createdAt)}.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {selectedApplication.events.map((ev) => (
                        <div
                          key={ev.id}
                          className="flex flex-col justify-between gap-1 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[12px] sm:flex-row sm:items-center"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <Clock
                              className="h-3.5 w-3.5 text-[var(--text-tertiary)]"
                              aria-hidden="true"
                            />
                            {ev.priorStatus ? (
                              <span className="text-[var(--text-secondary)]">
                                {APPLICATION_STATUS_META[ev.priorStatus]?.label ??
                                  ev.priorStatus}{" "}
                                →
                              </span>
                            ) : null}
                            <Badge
                              tone={
                                APPLICATION_STATUS_META[ev.newStatus]?.tone ??
                                "neutral"
                              }
                            >
                              {APPLICATION_STATUS_META[ev.newStatus]?.label ??
                                ev.newStatus}
                            </Badge>
                            {ev.note ? (
                              <span className="text-[var(--text-secondary)]">
                                {ev.note}
                              </span>
                            ) : null}
                          </div>
                          <span className="font-data text-[11px] text-[var(--text-tertiary)]">
                            {formatDateTime(ev.occurredAt)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            ) : null}
          </div>
        </div>
      )}

      <ConfirmAppliedDialog
        application={selectedApplication}
        open={confirmAppliedOpen}
        onOpenChange={setConfirmAppliedOpen}
        onConfirmed={(updated) => upsertApplicationInState(updated)}
      />
    </div>
  );
}
