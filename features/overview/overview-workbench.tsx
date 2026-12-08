"use client";

import * as React from "react";
import Link from "next/link";
import { motion, useReducedMotion } from "motion/react";
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  Bookmark,
  BookmarkCheck,
  CalendarClock,
  CheckCircle2,
  Circle,
  Link2,
  Radar,
  RefreshCw,
  SlidersHorizontal,
  XCircle,
} from "lucide-react";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { useSse } from "@/components/shell/sse-provider";
import { useWorkspace } from "@/components/shell/workspace-context";
import { updateJobDiscoveryState } from "@/features/job-discovery/api";
import { scanDueSources } from "@/features/job-sources/api";
import {
  computeFreshness,
  formatDateTime,
  formatShortDate,
  formatWorkplaceLabel,
  isSafeExternalHttpUrl,
  type LatestAtsSummary,
} from "@/features/job-discovery/types";
import {
  analyzeTopCandidates,
  createWeeklyDigest,
  getDiscoveryScanStatus,
  getOverview,
  startDiscoveryScan,
} from "./api";
import {
  getOverviewSalaryDisplay,
  type NeedsAttentionItem,
  type OverviewAnalyticsBreakdown,
  type OverviewAnalyticsSummary,
  type OverviewDiscoveryScanSummary,
  type OverviewDueFollowup,
  type OverviewNotificationSummary,
  type OverviewPayload,
  type OverviewRecommendationItem,
} from "./types";

const SETUP_STEPS = [
  {
    step: "01",
    title: "Build your verified career profile",
    description:
      "Import a baseline resume or add work experience, projects, achievements, and skills. Only verified facts count toward Documented Fit.",
    href: "/profile",
    actionLabel: "Open career profile",
  },
  {
    step: "02",
    title: "Create a search profile",
    description:
      "Define target job titles, hard filters, job-centric target skills, and ranking weights for a search strategy.",
    href: "/search-profiles",
    actionLabel: "Configure search profile",
  },
  {
    step: "03",
    title: "Verify local AI CLI & sources",
    description:
      "Configure job sources and choose a local AI CLI preset (or keep No-AI deterministic mode).",
    href: "/settings",
    actionLabel: "Open settings",
  },
  {
    step: "04",
    title: "Discover and inspect postings",
    description:
      "Import job URLs or run source scans to inspect evidence-backed rankings and start tailored applications.",
    href: "/discover",
    actionLabel: "Go to discover jobs",
  },
];

const WORKFLOW_STEPS = [
  {
    label: "Master profile",
    detail: "Your verified resume and skills",
    href: "/profile",
  },
  {
    label: "Search profile",
    detail: "Target roles, locations, and skills",
    href: "/search-profiles",
  },
  {
    label: "Find jobs",
    detail: "Profile-filtered postings",
    href: "/discover",
  },
  {
    label: "Tailor resume",
    detail: "Open a job, then Tailor resume",
    href: "/discover",
  },
  {
    label: "Apply + cover letter",
    detail: "Prepare application in Applications",
    href: "/applications",
  },
];

function attentionTone(severity: NeedsAttentionItem["severity"]): BadgeTone {
  switch (severity) {
    case "danger":
      return "danger";
    case "warning":
      return "warning";
    case "neutral":
      return "neutral";
  }
}

function atsStatusMeta(status: LatestAtsSummary["status"]): {
  label: string;
  tone: BadgeTone;
  met: boolean;
} {
  switch (status) {
    case "threshold_met":
      return { label: "ATS threshold met", tone: "accent", met: true };
    case "mismatch":
      return { label: "ATS mismatch", tone: "warning", met: false };
    case "below_threshold":
      return { label: "ATS below threshold", tone: "warning", met: false };
    case "pending":
    default:
      return { label: "ATS pending", tone: "neutral", met: false };
  }
}

function HorizontalEvidenceBar({
  item,
}: {
  item: OverviewRecommendationItem;
}) {
  const counts = item.requirementCounts;
  if (counts && counts.total > 0) {
    const denom =
      counts.supported + counts.partiallySupported + counts.notFoundInProfile;
    if (denom === 0) {
      return (
        <span className="text-[11px] text-[var(--text-tertiary)]">
          All {counts.ambiguous} requirements ambiguous
        </span>
      );
    }
    return (
      <div className="space-y-1">
        <div
          role="img"
          aria-label={`Evidence: ${counts.supported} supported, ${counts.partiallySupported} partial, ${counts.notFoundInProfile} not found`}
          className="flex h-1.5 w-32 overflow-hidden rounded-[2px] border border-[var(--border)] bg-[var(--surface-muted)]"
        >
          <div
            className="h-full bg-[var(--accent)]"
            style={{ width: `${(counts.supported / denom) * 100}%` }}
          />
          <div
            className="h-full bg-[var(--warning)]"
            style={{ width: `${(counts.partiallySupported / denom) * 100}%` }}
          />
          <div
            className="h-full bg-[#D1CFC7]"
            style={{ width: `${(counts.notFoundInProfile / denom) * 100}%` }}
          />
        </div>
        <div className="font-data text-[11px] text-[var(--text-tertiary)]">
          {counts.supported}/{denom} supported
          {counts.partiallySupported > 0
            ? ` · ${counts.partiallySupported} partial`
            : ""}
        </div>
      </div>
    );
  }

  if (typeof item.documentedFitScore === "number") {
    const pct = Math.max(0, Math.min(100, Math.round(item.documentedFitScore)));
    return (
      <div
        role="img"
        aria-label={`Documented fit ${pct}%`}
        className="h-1.5 w-32 overflow-hidden rounded-[2px] border border-[var(--border)] bg-[var(--surface-muted)]"
      >
        <div
          className="h-full bg-[var(--accent)]"
          style={{ width: `${pct}%` }}
        />
      </div>
    );
  }

  return null;
}

function buildFactorNote(item: OverviewRecommendationItem): string | null {
  const match = item.latestMatch;
  if (match && match.includedFactors.length > 0) {
    const includedParts = match.includedFactors
      .filter((f) => f.included)
      .map((f) => {
        const w = f.effectiveWeight ?? f.configuredWeight;
        return w !== null ? `${f.label} ${Math.round(w)}%` : f.label;
      });

    if (includedParts.length > 0) {
      if (match.renormalized && match.omittedFactors.length > 0) {
        return `Included: ${includedParts.join(" · ")} (renormalized; omitted: ${match.omittedFactors.join(", ")})`;
      }
      return `Factors: ${includedParts.join(" · ")}`;
    }
  }

  if (item.includedFactorNames.length > 0) {
    return item.weightsRenormalized
      ? `Included: ${item.includedFactorNames.join(" · ")} (weights renormalized)`
      : `Factors: ${item.includedFactorNames.join(" · ")}`;
  }

  if (item.rankingMode === "basic_relevance") {
    return "Ordered by basic relevance (AI/deterministic requirement analysis not run).";
  }
  return null;
}

function PipelineHealthCard({
  analytics,
}: {
  analytics: OverviewAnalyticsSummary;
}) {
  const { totals, conversionRates } = analytics;
  const stageCells = [
    { label: "Applied", value: totals.applied },
    { label: "Responses", value: totals.responses },
    { label: "Interviews", value: totals.interviews },
    { label: "Offers", value: totals.offers },
    { label: "Accepted", value: totals.accepted },
  ];
  const conversionRows = [
    {
      label: "Applied → response",
      value: conversionRates.appliedToResponse,
    },
    {
      label: "Response → interview",
      value: conversionRates.responseToInterview,
    },
    {
      label: "Interview → offer",
      value: conversionRates.interviewToOffer,
    },
    { label: "Offer → accepted", value: conversionRates.offerToAccepted },
  ];

  return (
    <section
      aria-labelledby="pipeline-health-heading"
      className="rounded-[8px] border border-[var(--border)] bg-[var(--surface)] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <BarChart3
            className="h-4 w-4 text-[var(--accent)]"
            aria-hidden="true"
          />
          <h3
            id="pipeline-health-heading"
            className="text-[14px] font-semibold text-[var(--text-primary)]"
          >
            Pipeline health
          </h3>
        </div>
        <Badge tone="neutral" className="font-data">
          Last {analytics.windowDays} days
        </Badge>
      </div>

      {totals.applications === 0 ? (
        <div className="mt-3 rounded-[6px] border border-dashed border-[var(--border)] bg-[var(--canvas)] px-4 py-5 text-center">
          <p className="text-[13px] font-medium text-[var(--text-primary)]">
            No applications in this window yet
          </p>
          <p className="mx-auto mt-1 max-w-sm text-[12px] text-[var(--text-secondary)]">
            Tailor a resume and submit an application to start tracking funnel
            conversion and timing here.
          </p>
          <div className="mt-3 flex flex-wrap justify-center gap-2">
            <Link
              href="/discover"
              className="inline-flex h-8 items-center gap-1.5 rounded-[4px] border border-[var(--accent)] bg-[var(--accent)] px-3 text-[12px] font-medium text-[var(--on-accent)] hover:bg-[#365545]"
            >
              Find jobs
            </Link>
            <Link
              href="/applications"
              className="inline-flex h-8 items-center gap-1.5 rounded-[4px] border border-[var(--control-border)] bg-[var(--surface-raised)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-muted)]"
            >
              Open applications
            </Link>
          </div>
        </div>
      ) : (
        <div className="mt-3 space-y-4">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {stageCells.map((cell) => (
              <div
                key={cell.label}
                className="rounded-[6px] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-2"
              >
                <div className="font-data text-[18px] font-semibold leading-tight text-[var(--text-primary)]">
                  {cell.value}
                </div>
                <div className="text-[11px] text-[var(--text-tertiary)]">
                  {cell.label}
                </div>
              </div>
            ))}
          </div>

          <div className="space-y-2">
            {conversionRows.map((row) => {
              const pct = Math.max(0, Math.min(100, row.value));
              return (
                <div key={row.label}>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-[var(--text-secondary)]">
                      {row.label}
                    </span>
                    <span className="font-data font-medium text-[var(--text-primary)]">
                      {pct.toFixed(1)}%
                    </span>
                  </div>
                  <div
                    role="img"
                    aria-label={`${row.label}: ${pct.toFixed(1)}%`}
                    className="mt-1 h-1.5 w-full overflow-hidden rounded-[2px] border border-[var(--border)] bg-[var(--surface-muted)]"
                  >
                    <div
                      className="h-full bg-[var(--accent)]"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {analytics.bestPersona || analytics.bestSource ? (
            <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-[var(--border)] pt-2 text-[11px] text-[var(--text-secondary)]">
              {analytics.bestPersona ? (
                <span>
                  Best persona:{" "}
                  <span className="font-medium text-[var(--text-primary)]">
                    {analytics.bestPersona.label}
                  </span>{" "}
                  <span className="font-data text-[var(--text-tertiary)]">
                    ({formatBreakdownRates(analytics.bestPersona)})
                  </span>
                </span>
              ) : null}
              {analytics.bestSource ? (
                <span>
                  Best source:{" "}
                  <span className="font-medium text-[var(--text-primary)]">
                    {analytics.bestSource.label}
                  </span>{" "}
                  <span className="font-data text-[var(--text-tertiary)]">
                    ({formatBreakdownRates(analytics.bestSource)})
                  </span>
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

function formatBreakdownRates(entry: OverviewAnalyticsBreakdown): string {
  return `${entry.applied} applied · ${entry.interviewRate.toFixed(0)}% interview · ${entry.offerRate.toFixed(0)}% offer`;
}

function WeekDigestCard({
  summary,
  onSave,
  saving,
}: {
  summary: OverviewNotificationSummary;
  onSave: () => void;
  saving: boolean;
}) {
  const tiles = [
    {
      label: "New matches",
      value: summary.week.newMatches,
      href: "/discover",
    },
    {
      label: "Follow-ups due",
      value: summary.week.dueFollowups,
      href: "/applications",
    },
    {
      label: "Interviews",
      value: summary.week.interviews,
      href: "/applications",
    },
    {
      label: "Offer deadlines",
      value: summary.week.offers,
      href: "/applications",
    },
  ];
  const total = tiles.reduce((sum, tile) => sum + tile.value, 0);

  return (
    <section
      aria-labelledby="week-digest-heading"
      className="rounded-[8px] border border-[var(--border)] bg-[var(--surface)] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <CalendarClock
            className="h-4 w-4 text-[var(--accent)]"
            aria-hidden="true"
          />
          <h3
            id="week-digest-heading"
            className="text-[14px] font-semibold text-[var(--text-primary)]"
          >
            This week
          </h3>
        </div>
        {summary.unreadTotal > 0 ? (
          <Badge tone="accent" className="font-data">
            {summary.unreadTotal} unread
          </Badge>
        ) : (
          <Badge tone="neutral">All caught up</Badge>
        )}
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2">
        {tiles.map((tile) => (
          <Link
            key={tile.label}
            href={tile.href}
            className="rounded-[6px] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-2 transition-colors hover:border-[var(--control-border)] hover:bg-[var(--surface-raised)]"
          >
            <div className="font-data text-[18px] font-semibold leading-tight text-[var(--text-primary)]">
              {tile.value}
            </div>
            <div className="text-[11px] text-[var(--text-tertiary)]">
              {tile.label}
            </div>
          </Link>
        ))}
      </div>

      <p className="mt-3 text-[12px] text-[var(--text-secondary)]">
        {total === 0
          ? "No matches, follow-ups, interviews, or offer deadlines this week."
          : "Scan new matches, clear due follow-ups, and confirm upcoming interviews from one place."}
      </p>

      <div className="mt-3 flex justify-end">
        <Button
          variant="secondary"
          size="sm"
          loading={saving}
          onClick={onSave}
          title="Save or update this week's digest notification"
        >
          Save weekly digest
        </Button>
      </div>
    </section>
  );
}

/**
 * Action-oriented Overview workspace showing the active search profile,
 * up to 10 ranked open recommendations with distinct Documented Fit / Skill Alignment /
 * Priority scores, Needs Attention links, and scan status.
 */
export function OverviewWorkbench() {
  const { toast } = useToast();
  const { subscribe } = useSse();
  const { searchProfiles, activeProfileId, setActiveProfileId } =
    useWorkspace();
  const shouldReduceMotion = useReducedMotion();

  const [overview, setOverview] = React.useState<OverviewPayload | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [analyzingBatch, setAnalyzingBatch] = React.useState(false);
  const [scanningNow, setScanningNow] = React.useState(false);
  const [activeScan, setActiveScan] =
    React.useState<OverviewDiscoveryScanSummary | null>(null);
  const [scanProgress, setScanProgress] = React.useState<{
    stage: string | null;
    percent: number | null;
  } | null>(null);
  const [pendingStateIds, setPendingStateIds] = React.useState<
    Record<string, boolean>
  >({});
  const [quickFollowupBusy, setQuickFollowupBusy] = React.useState<
    string | null
  >(null);
  const [digestSaving, setDigestSaving] = React.useState(false);

  const requestIdRef = React.useRef(0);
  const activeProfileIdRef = React.useRef(activeProfileId);
  React.useEffect(() => {
    activeProfileIdRef.current = activeProfileId;
  }, [activeProfileId]);

  const fetchOverview = React.useCallback(async (quiet = false) => {
    const requestId = ++requestIdRef.current;
    const profileId = activeProfileIdRef.current;
    if (!quiet) setLoading(true);
    setError(null);
    try {
      const data = await getOverview(profileId);
      if (
        requestId !== requestIdRef.current ||
        profileId !== activeProfileIdRef.current
      ) {
        return;
      }
      setOverview(data);
    } catch (err) {
      if (
        requestId !== requestIdRef.current ||
        profileId !== activeProfileIdRef.current
      ) {
        return;
      }
      setError(
        err instanceof Error ? err.message : "Could not load overview."
      );
    } finally {
      if (requestId === requestIdRef.current) setLoading(false);
    }
  }, []);

  const overviewRefreshTimerRef = React.useRef<number | null>(null);
  const scheduleOverviewRefresh = React.useCallback(() => {
    if (overviewRefreshTimerRef.current !== null) return;
    overviewRefreshTimerRef.current = window.setTimeout(() => {
      overviewRefreshTimerRef.current = null;
      void fetchOverview(true);
    }, 2500);
  }, [fetchOverview]);

  React.useEffect(() => {
    return () => {
      if (overviewRefreshTimerRef.current !== null) {
        window.clearTimeout(overviewRefreshTimerRef.current);
      }
    };
  }, []);

  // A pending debounced refresh was scheduled for the previous profile; drop it
  // and invalidate any in-flight response so stale data cannot land.
  React.useEffect(() => {
    if (overviewRefreshTimerRef.current !== null) {
      window.clearTimeout(overviewRefreshTimerRef.current);
      overviewRefreshTimerRef.current = null;
    }
    requestIdRef.current += 1;
  }, [activeProfileId]);

  const handleQuickFollowup = React.useCallback(
    async (followup: OverviewDueFollowup, note: string) => {
      setQuickFollowupBusy(followup.followupId);
      try {
        const response = await fetch(
          `/api/applications/${encodeURIComponent(followup.applicationId)}/followups`,
          {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify({
              followupId: followup.followupId,
              completedAt: new Date().toISOString(),
              applicationNote: note,
            }),
          }
        );
        if (!response.ok) {
          throw new Error(`Could not log follow-up (HTTP ${response.status}).`);
        }
        toast({
          title: "Follow-up logged",
          description: note,
          tone: "accent",
        });
        await fetchOverview(true);
      } catch (err) {
        toast({
          title: "Could not log follow-up",
          description: err instanceof Error ? err.message : "Request failed.",
          tone: "danger",
        });
      } finally {
        setQuickFollowupBusy(null);
      }
    },
    [fetchOverview, toast]
  );

  React.useEffect(() => {
    let active = true;
    getOverview(activeProfileId)
      .then((data) => {
        if (!active) return;
        setOverview(data);
        setError(null);
      })
      .catch((err) => {
        if (!active) return;
        setError(
          err instanceof Error ? err.message : "Could not load overview."
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeProfileId]);

  // On app open, catch up stale company sources so new roles are available in
  // recommendations without requiring a manual scan.
  React.useEffect(() => {
    const storageKey = "pjc:last-due-source-scan";
    try {
      const last = Number(sessionStorage.getItem(storageKey) ?? "0");
      if (Number.isFinite(last) && Date.now() - last < 10 * 60_000) {
        return;
      }
      sessionStorage.setItem(storageKey, String(Date.now()));
    } catch {
      // sessionStorage may be unavailable; still attempt the catch-up.
    }
    void scanDueSources().catch(() => {
      // A scan failure should not block the Overview workspace.
    });
  }, []);

  React.useEffect(() => {
    return subscribe((msg) => {
      if (msg.kind === "reset" || msg.kind === "poll") {
        void fetchOverview(true);
        return;
      }
      const ev = msg.event;
      if (
        String(ev.resourceType ?? "") === "discovery" ||
        ev.taskType === "discovery.scan"
      ) {
        if (ev.eventType === "task.progress" || ev.eventType === "task.started") {
          setScanningNow(true);
          setScanProgress({
            stage: ev.progressStage ?? "scanning",
            percent: ev.progressPercent ?? null,
          });
          if (ev.resourceId) {
            void getDiscoveryScanStatus(ev.resourceId).then((s) => {
              if (s) setActiveScan(s);
            });
          }
        } else if (
          ev.eventType === "task.succeeded" ||
          ev.eventType === "resource.updated"
        ) {
          setScanningNow(false);
          setScanProgress(null);
          if (ev.resourceId) {
            void getDiscoveryScanStatus(ev.resourceId).then((s) => {
              if (s) setActiveScan(s);
            });
          }
          void fetchOverview(true);
        } else if (
          ev.eventType === "task.failed" ||
          ev.eventType === "task.cancelled"
        ) {
          setScanningNow(false);
          setScanProgress(null);
          if (ev.resourceId) {
            void getDiscoveryScanStatus(ev.resourceId).then((s) => {
              if (s) setActiveScan(s);
            });
          }
          void fetchOverview(true);
        }
      }
      if (
        ev.resourceType === "job" ||
        ev.resourceType === "source" ||
        ev.resourceType === "resume" ||
        ev.resourceType === "application" ||
        ev.taskType.includes("job") ||
        ev.taskType.includes("source")
      ) {
        if (
          ev.eventType === "task.succeeded" ||
          ev.eventType === "resource.updated"
        ) {
          if (ev.taskType === "job.analyze" || ev.taskType === "job.match") {
            setAnalyzingBatch(false);
          }
          scheduleOverviewRefresh();
        } else if (
          ev.eventType === "task.failed" &&
          (ev.taskType === "job.analyze" || ev.taskType === "job.match")
        ) {
          setAnalyzingBatch(false);
        }
      }
    });
  }, [fetchOverview, scheduleOverviewRefresh, subscribe]);

  const handleScanNow = async () => {
    setScanningNow(true);
    setScanProgress({ stage: "queued", percent: 5 });
    try {
      const res = await startDiscoveryScan({
        searchProfileId: activeProfileId ?? overview?.activeProfileId,
      });
      if (res.scan) {
        setActiveScan(res.scan);
      }
      toast({
        title: res.deduplicated
          ? "Discovery scan already running"
          : "Discovery scan started",
        description:
          "Scanning safe public job feeds and resolving company career portals.",
        tone: "accent",
      });
    } catch (err) {
      setScanningNow(false);
      setScanProgress(null);
      toast({
        title: "Could not start discovery scan",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    }
  };

  const handleSaveWeeklyDigest = async () => {
    setDigestSaving(true);
    try {
      const result = await createWeeklyDigest();
      toast({
        title: "Weekly digest saved",
        description:
          result.body || "Digest notification updated for this week.",
        tone: "accent",
      });
      await fetchOverview(true);
    } catch (err) {
      toast({
        title: "Could not save weekly digest",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setDigestSaving(false);
    }
  };

  const handleAnalyzeTopCandidates = async () => {
    if (!overview) return;
    const unanalyzedIds = overview.recommendations
      .filter((r) => r.analysisStatus === "pending")
      .map((r) => r.jobId);
    const targetIds =
      unanalyzedIds.length > 0
        ? unanalyzedIds
        : overview.recommendations.map((r) => r.jobId);

    if (targetIds.length === 0) {
      toast({
        title: "No open candidate jobs to analyze",
        tone: "neutral",
      });
      return;
    }

    setAnalyzingBatch(true);
    try {
      const cap = Math.min(overview.actionAnalysisCap || 10, 10);
      const res = await analyzeTopCandidates({
        searchProfileId: activeProfileId ?? overview.activeProfileId,
        candidateJobIds: targetIds,
        cap,
      });
      toast({
        title: `Analysis queued for ${res.queuedCount} candidate${res.queuedCount === 1 ? "" : "s"}`,
        description: `Capped at ${cap} jobs per action. Scores update live as tasks finish.`,
        tone: "accent",
      });
      if (res.taskIds.length === 0) {
        setAnalyzingBatch(false);
        await fetchOverview(true);
      }
    } catch (err) {
      setAnalyzingBatch(false);
      toast({
        title: "Could not queue candidate analysis",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    }
  };

  const handleRowState = async (
    item: OverviewRecommendationItem,
    nextState: "saved" | "dismissed" | "active"
  ) => {
    const previousUserState = item.userState;
    const previousIndex =
      overview?.recommendations.findIndex((r) => r.jobId === item.jobId) ?? -1;
    setPendingStateIds((prev) => ({ ...prev, [item.jobId]: true }));

    setOverview((prev) => {
      if (!prev) return prev;
      const nextRecs =
        nextState === "dismissed"
          ? prev.recommendations.filter((r) => r.jobId !== item.jobId)
          : prev.recommendations.map((r) =>
              r.jobId === item.jobId
                ? { ...r, userState: nextState === "active" ? null : nextState }
                : r
            );
      return { ...prev, recommendations: nextRecs };
    });

    if (nextState === "dismissed") {
      toast({
        title: "Job dismissed",
        description: item.title,
        tone: "neutral",
        actionLabel: "Undo",
        onAction: () => {
          void updateJobDiscoveryState(item.jobId, item.userState ?? "active", {
            searchProfileId: activeProfileId ?? overview?.activeProfileId,
          })
            .then(() => fetchOverview(true))
            .catch(() => undefined);
        },
      });
    }

    try {
      await updateJobDiscoveryState(item.jobId, nextState, {
        searchProfileId: activeProfileId ?? overview?.activeProfileId,
      });
    } catch (err) {
      // Roll back only this row; concurrent successful updates and SSE
      // refreshes for other rows must not be clobbered.
      setOverview((prev) => {
        if (!prev) return prev;
        const existingIndex = prev.recommendations.findIndex(
          (r) => r.jobId === item.jobId
        );
        if (existingIndex >= 0) {
          return {
            ...prev,
            recommendations: prev.recommendations.map((r) =>
              r.jobId === item.jobId
                ? { ...r, userState: previousUserState }
                : r
            ),
          };
        }
        if (nextState !== "dismissed") return prev;
        const restored = { ...item, userState: previousUserState };
        const insertAt =
          previousIndex >= 0
            ? Math.min(previousIndex, prev.recommendations.length)
            : prev.recommendations.length;
        const recommendations = [...prev.recommendations];
        recommendations.splice(insertAt, 0, restored);
        return { ...prev, recommendations };
      });
      toast({
        title: "Could not update job state",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setPendingStateIds((prev) => {
        const copy = { ...prev };
        delete copy[item.jobId];
        return copy;
      });
    }
  };

  const showSetupChecklist =
    overview !== null && (!overview.hasSearchProfiles || !overview.hasAnyJobs);

  const selectedProfileValue =
    activeProfileId ?? overview?.activeProfileId ?? "__none";

  const capLimit = Math.min(overview?.actionAnalysisCap ?? 10, 10);

  return (
    <div className="space-y-6">
      {/* Header with active profile selector and scan status */}
      <div className="flex flex-col justify-between gap-4 border-b border-[var(--border)] pb-4 lg:flex-row lg:items-end">
        <div>
          <h2 className="text-[20px] font-semibold tracking-tight text-[var(--text-primary)]">
            Overview
          </h2>
          <p className="mt-1 max-w-2xl text-[14px] text-[var(--text-secondary)]">
            Up to 10 ranked open postings for your active search strategy, plus items awaiting your review.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {searchProfiles.length > 0 ? (
            <div className="flex items-center gap-2">
              <label
                htmlFor="overview-profile-select"
                className="text-[12px] font-medium text-[var(--text-secondary)]"
              >
                Strategy:
              </label>
              <Select
                value={selectedProfileValue}
                onValueChange={(val) => {
                  if (val !== "__none") {
                    setActiveProfileId(val);
                  }
                }}
              >
                <SelectTrigger
                  id="overview-profile-select"
                  className="h-8 w-[210px] text-[13px]"
                >
                  <SelectValue placeholder="Select search profile" />
                </SelectTrigger>
                <SelectContent>
                  {searchProfiles.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : (
            <Link
              href="/search-profiles"
              className="inline-flex h-8 items-center gap-1.5 rounded-[4px] border border-[var(--control-border)] bg-[var(--surface-raised)] px-3 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-muted)]"
            >
              Create search profile
            </Link>
          )}

          <div className="flex flex-wrap items-center gap-2 font-data text-[12px] text-[var(--text-tertiary)]">
            <span>
              Last scan:{" "}
              {overview?.scanStatus.lastSuccessfulScanAt
                ? formatDateTime(overview.scanStatus.lastSuccessfulScanAt)
                : "Not run"}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Next scheduled:{" "}
              {overview?.scanStatus.nextScheduledScanAt
                ? formatDateTime(overview.scanStatus.nextScheduledScanAt)
                : "Manual"}
            </span>
          </div>

          <Link
            href="/discover?import=1"
            className="inline-flex h-8 items-center gap-1.5 rounded-[4px] border border-[var(--control-border)] bg-[var(--surface-raised)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-muted)]"
          >
            <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Paste job link</span>
          </Link>

          <Button
            variant="primary"
            size="sm"
            loading={
              scanningNow ||
              overview?.scanStatus.latestDiscoveryScan?.status === "queued" ||
              overview?.scanStatus.latestDiscoveryScan?.status === "running"
            }
            onClick={() => void handleScanNow()}
          >
            <Radar className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Scan Now</span>
          </Button>
        </div>
      </div>

      {/* Persistent end-to-end workflow guide */}
      <section
        aria-labelledby="workflow-heading"
        className="rounded-[8px] border border-[var(--border)] bg-[var(--surface)] px-4 py-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3
            id="workflow-heading"
            className="text-[12px] font-semibold tracking-wide text-[var(--text-tertiary)] uppercase"
          >
            Your workflow
          </h3>
          <span className="text-[11px] text-[var(--text-tertiary)]">
            Start with a target role, then work left to right.
          </span>
        </div>
        <ol className="mt-2 flex flex-wrap items-stretch gap-1.5">
          {WORKFLOW_STEPS.map((step, index) => (
            <li key={step.label} className="flex items-center gap-1.5">
              <Link
                href={step.href}
                className="group flex min-w-[145px] flex-col rounded-[5px] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 transition-colors hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]"
              >
                <span className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-primary)] group-hover:text-[var(--accent)]">
                  <span className="font-data text-[10px] text-[var(--text-tertiary)]">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  {step.label}
                </span>
                <span className="text-[10px] leading-snug text-[var(--text-tertiary)]">
                  {step.detail}
                </span>
              </Link>
              {index < WORKFLOW_STEPS.length - 1 ? (
                <ArrowRight
                  className="h-3.5 w-3.5 shrink-0 text-[var(--text-tertiary)]"
                  aria-hidden="true"
                />
              ) : null}
            </li>
          ))}
        </ol>
      </section>

      {/* Active or latest discovery scan status bar */}
      {(() => {
        const displayScan =
          activeScan ?? overview?.scanStatus.latestDiscoveryScan ?? null;
        const isRunning =
          scanningNow ||
          displayScan?.status === "queued" ||
          displayScan?.status === "running";
        if (!displayScan && !isRunning) return null;

        return (
          <div
            role="status"
            aria-live="polite"
            className="flex flex-wrap items-center justify-between gap-3 rounded-[8px] border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-[12px]"
          >
            <div className="flex flex-wrap items-center gap-2.5">
              <Badge tone={isRunning ? "accent" : displayScan?.status === "failed" ? "danger" : "neutral"}>
                {isRunning
                  ? "Scanning"
                  : displayScan?.status === "succeeded"
                    ? "Latest scan"
                    : displayScan?.status ?? "Scan"}
              </Badge>
              {isRunning ? (
                <span className="text-[var(--text-primary)]">
                  {scanProgress?.stage
                    ? `Stage: ${scanProgress.stage.replace(/_/g, " ")}`
                    : "Discovering roles and resolving original company career portals..."}
                  {typeof scanProgress?.percent === "number"
                    ? ` (${scanProgress.percent}%)`
                    : ""}
                </span>
              ) : displayScan?.status === "succeeded" ? (
                <span className="text-[var(--text-secondary)]">
                  Found{" "}
                  <span className="font-data font-medium text-[var(--text-primary)]">
                    {displayScan.jobsDiscoveredCount}
                  </span>{" "}
                  new job{displayScan.jobsDiscoveredCount === 1 ? "" : "s"} ·{" "}
                  <span className="font-data font-medium text-[var(--text-primary)]">
                    {displayScan.sourcesPromotedCount}
                  </span>{" "}
                  career portal{displayScan.sourcesPromotedCount === 1 ? "" : "s"} promoted (24h cadence)
                </span>
              ) : displayScan?.errorMessage ? (
                <span className="text-[var(--danger)]">
                  {displayScan.errorMessage}
                </span>
              ) : null}
            </div>
            <Link
              href="/settings?tab=sources"
              className="font-medium text-[var(--accent)] hover:underline"
            >
              View promoted sources
            </Link>
          </div>
        );
      })()}

      {overview ? (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
          <PipelineHealthCard analytics={overview.analyticsSummary} />
          <WeekDigestCard
            summary={overview.notificationSummary}
            onSave={() => void handleSaveWeeklyDigest()}
            saving={digestSaving}
          />
        </div>
      ) : null}

      {/* Main Actionable Grid */}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        {/* Left: Ranked Recommendations */}
        <section aria-labelledby="recommended-jobs-heading" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3
                id="recommended-jobs-heading"
                className="text-[14px] font-semibold text-[var(--text-primary)]"
              >
                Recommended open jobs
              </h3>
              {overview ? (
                overview.rankingMode === "basic_relevance" ? (
                  <Badge tone="neutral">
                    Basic relevance (AI analysis unavailable/not run)
                  </Badge>
                ) : (
                  <Badge tone="accent" className="font-data">
                    Top {overview.recommendations.length} of{" "}
                    {overview.totalEligible} eligible
                  </Badge>
                )
              ) : null}
              {overview && overview.withheldPendingSkillFilterCount > 0 ? (
                <Badge tone="warning" className="font-data">
                  {overview.withheldPendingSkillFilterCount} pending hard-skill analysis
                </Badge>
              ) : null}
            </div>

            <div className="flex items-center gap-2">
              {overview && overview.recommendations.length > 0 ? (
                <Button
                  variant="secondary"
                  size="sm"
                  loading={analyzingBatch}
                  onClick={() => void handleAnalyzeTopCandidates()}
                  title={`Queue requirement analysis for up to ${capLimit} top open postings`}
                >
                  <SlidersHorizontal
                    className="h-3.5 w-3.5"
                    aria-hidden="true"
                  />
                  <span>
                    Analyze top candidates (cap {capLimit})
                  </span>
                </Button>
              ) : null}
              <Button
                variant="ghost"
                size="icon"
                aria-label="Refresh overview"
                onClick={() => void fetchOverview(false)}
              >
                <RefreshCw
                  className={cn("h-4 w-4", loading && "animate-spin")}
                  aria-hidden="true"
                />
              </Button>
            </div>
          </div>

          {loading && !overview ? (
            <div className="divide-y divide-[var(--border)] overflow-hidden rounded-[8px] border border-[var(--border)] bg-[var(--surface)]">
              <div className="p-4">
                <Skeleton className="h-14 w-full" />
              </div>
              <div className="p-4">
                <Skeleton className="h-14 w-full" />
              </div>
              <div className="p-4">
                <Skeleton className="h-14 w-full" />
              </div>
            </div>
          ) : error ? (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-[8px] border border-[#E4B8B4] bg-[#F8EAE8] px-4 py-3 text-[13px]"
            >
              <div className="flex items-center gap-2 text-[var(--text-primary)]">
                <AlertTriangle
                  className="h-4 w-4 shrink-0 text-[var(--danger)]"
                  aria-hidden="true"
                />
                <span>{error}</span>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void fetchOverview(false)}
              >
                Retry
              </Button>
            </div>
          ) : !overview || overview.recommendations.length === 0 ? (
            <div className="rounded-[8px] border border-[var(--border)] bg-[var(--surface)] px-5 py-8 text-center">
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                No ranked open jobs yet
              </p>
              <p className="mx-auto mt-1 max-w-md text-[13px] text-[var(--text-secondary)]">
                Import a posting or run a source scan in Discover jobs, then use your active search profile to rank open roles here.
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <Link
                  href="/discover"
                  className="inline-flex h-8 items-center gap-1.5 rounded-[4px] border border-[var(--accent)] bg-[var(--accent)] px-3 text-[13px] font-medium text-[var(--on-accent)] hover:bg-[#365545]"
                >
                  Open Discover jobs
                </Link>
                <Link
                  href="/search-profiles"
                  className="inline-flex h-8 items-center gap-1.5 rounded-[4px] border border-[var(--control-border)] bg-[var(--surface-raised)] px-3 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-muted)]"
                >
                  Edit search profiles
                </Link>
              </div>
            </div>
          ) : (
            <motion.div
              key={selectedProfileValue}
              initial={shouldReduceMotion ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: shouldReduceMotion ? 0 : 0.16 }}
              className="divide-y divide-[var(--border)] overflow-hidden rounded-[8px] border border-[var(--border)] bg-[var(--surface)]"
            >
              {overview.recommendations.map((item, idx) => {
                const freshness = computeFreshness(item.employerPostedAt);
                const salaryInfo = getOverviewSalaryDisplay(item);
                const safeUrl =
                  isSafeExternalHttpUrl(item.applyUrl) ??
                  isSafeExternalHttpUrl(item.canonicalUrl);
                const isSaved = item.userState === "saved";
                const isBusy = Boolean(pendingStateIds[item.jobId]);
                const factorNote = buildFactorNote(item);

                return (
                  <div
                    key={item.jobId}
                    className="flex flex-col justify-between gap-3 px-4 py-3.5 hover:bg-[var(--surface-raised)] sm:flex-row sm:items-start"
                  >
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      <span className="mt-0.5 w-6 shrink-0 font-data text-[12px] font-semibold text-[var(--text-tertiary)]">
                        #{String(idx + 1).padStart(2, "0")}
                      </span>

                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                          <Link
                            href={`/jobs/${encodeURIComponent(item.jobId)}`}
                            className="text-[14px] font-semibold text-[var(--text-primary)] hover:text-[var(--accent)] hover:underline"
                          >
                            {item.title}
                          </Link>
                          <span className="text-[13px] font-medium text-[var(--text-secondary)]">
                            {item.companyName}
                          </span>
                          {isSaved ? <Badge tone="accent">Saved</Badge> : null}
                        </div>

                        {/* Metadata line: location, work mode, source, posted vs discovered, salary */}
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-[var(--text-secondary)]">
                          <span>{item.locationText || "Location unknown"}</span>
                          <span>{formatWorkplaceLabel(item.workplaceType)}</span>
                          {item.primarySourceName ? (
                            <span className="font-data text-[var(--text-tertiary)]">
                              {item.primarySourceName}
                            </span>
                          ) : null}
                          <span className="font-data text-[var(--text-tertiary)]">
                            {item.employerPostedAt
                              ? `Posted ${formatShortDate(item.employerPostedAt)} (${freshness.label})`
                              : "Posted date unknown"}
                          </span>
                          <span className="font-data text-[var(--text-tertiary)]">
                            Discovered {formatShortDate(item.firstSeenAt)}
                          </span>
                          {salaryInfo ? (
                            <span className="font-data font-medium text-[var(--text-primary)]">
                              {salaryInfo.text} ({salaryInfo.provenanceLabel})
                            </span>
                          ) : null}
                        </div>

                        {item.matchedSearchSkills.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="text-[11px] font-medium text-[var(--text-tertiary)]">
                              Matched skills:
                            </span>
                            {item.matchedSearchSkills.map((skill) => (
                              <span
                                key={skill}
                                className="rounded-[3px] border border-[#C4D6CA] bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent)]"
                              >
                                {skill}
                              </span>
                            ))}
                          </div>
                        ) : null}

                        {item.matchReason ? (
                          <p className="text-[12px] text-[var(--text-secondary)]">
                            {item.matchReason}
                          </p>
                        ) : null}

                        {factorNote ? (
                          <p className="font-data text-[11px] text-[var(--text-tertiary)]">
                            {factorNote}
                          </p>
                        ) : null}

                        {item.latestAts && item.latestAts.status !== "pending"
                          ? (() => {
                              const ats = item.latestAts;
                              const meta = atsStatusMeta(ats.status);
                              const scoreText =
                                typeof ats.score === "number"
                                  ? typeof ats.thresholdTarget === "number"
                                    ? `${Math.round(ats.score)}/${Math.round(ats.thresholdTarget)}`
                                    : `${Math.round(ats.score)}`
                                  : null;
                              const reason = ats.diagnosis?.primaryReason
                                ? ats.diagnosis.primaryReason.replace(/_/g, " ")
                                : null;
                              return (
                                <div
                                  className={cn(
                                    "flex flex-wrap items-center gap-x-2 gap-y-1 rounded-[4px] border px-2 py-1 text-[11px]",
                                    meta.met
                                      ? "border-[#C4D6CA] bg-[var(--accent-soft)]"
                                      : "border-[#DFC99B] bg-[#F5EFE2]"
                                  )}
                                >
                                  {scoreText ? (
                                    <span className="font-data font-semibold text-[var(--text-primary)]">
                                      ATS {scoreText}
                                    </span>
                                  ) : null}
                                  <Badge tone={meta.tone}>{meta.label}</Badge>
                                  {!meta.met && reason ? (
                                    <span className="text-[var(--text-secondary)]">
                                      {reason}
                                    </span>
                                  ) : null}
                                  <Link
                                    href={`/resumes/${encodeURIComponent(ats.draftId)}`}
                                    className="font-medium text-[var(--accent)] hover:underline"
                                  >
                                    Open draft
                                  </Link>
                                </div>
                              );
                            })()
                          : null}
                      </div>
                    </div>

                    {/* Distinct scores + horizontal evidence bar + actions */}
                    <div className="flex shrink-0 flex-col items-start gap-2 sm:items-end">
                      <div className="flex flex-wrap items-center gap-1.5 font-data text-[12px]">
                        <span
                          title="Documented candidate evidence fit (not an ATS score)"
                          className="rounded-[4px] border border-[var(--border)] bg-[var(--canvas)] px-2 py-0.5 text-[var(--text-primary)]"
                        >
                          Fit{" "}
                          {typeof item.documentedFitScore === "number"
                            ? `${Math.round(item.documentedFitScore)}%`
                            : item.analysisStatus === "pending"
                              ? "Not analyzed"
                              : "N/A"}
                        </span>

                        <span
                          title="Search-profile skill alignment"
                          className="rounded-[4px] border border-[var(--border)] bg-[var(--canvas)] px-2 py-0.5 text-[var(--text-secondary)]"
                        >
                          Skill{" "}
                          {typeof item.searchSkillAlignmentScore === "number"
                            ? `${Math.round(item.searchSkillAlignmentScore)}%`
                            : item.analysisStatus === "pending"
                              ? "Pending"
                              : "N/A"}
                        </span>

                        {item.rankingMode === "priority" &&
                        typeof item.priorityScore === "number" ? (
                          <span
                            title="Combined weighted priority score"
                            className="rounded-[4px] border border-[#C4D6CA] bg-[var(--accent-soft)] px-2 py-0.5 font-semibold text-[var(--accent)]"
                          >
                            Priority {Math.round(item.priorityScore)}
                          </span>
                        ) : (
                          <Badge tone="neutral">Basic relevance</Badge>
                        )}
                      </div>

                      <HorizontalEvidenceBar item={item} />

                      <div className="flex items-center gap-1">
                        {safeUrl ? (
                          <a
                            href={safeUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Open original posting for ${item.title}`}
                            title="Open original posting"
                            className="inline-flex h-8 items-center gap-1 rounded-[4px] border border-[var(--control-border)] bg-[var(--surface-raised)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-muted)]"
                          >
                            <span>Posting</span>
                            <ArrowUpRight
                              className="h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                          </a>
                        ) : null}

                        <Button
                          variant="ghost"
                          size="icon"
                          disabled={isBusy}
                          aria-label={
                            isSaved
                              ? `Unsave ${item.title}`
                              : `Save ${item.title}`
                          }
                          aria-pressed={isSaved}
                          onClick={() =>
                            void handleRowState(
                              item,
                              isSaved ? "active" : "saved"
                            )
                          }
                        >
                          {isSaved ? (
                            <BookmarkCheck
                              className="h-4 w-4 text-[var(--accent)]"
                              aria-hidden="true"
                            />
                          ) : (
                            <Bookmark
                              className="h-4 w-4 text-[var(--text-secondary)]"
                              aria-hidden="true"
                            />
                          )}
                        </Button>

                        <Button
                          variant="ghost"
                          size="icon"
                          disabled={isBusy}
                          aria-label={`Dismiss ${item.title}`}
                          onClick={() => void handleRowState(item, "dismissed")}
                        >
                          <XCircle
                            className="h-4 w-4 text-[var(--text-secondary)]"
                            aria-hidden="true"
                          />
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </motion.div>
          )}
        </section>

        {/* Right: Needs Attention */}
        <aside aria-labelledby="needs-attention-heading" className="space-y-3">
          <h3
            id="needs-attention-heading"
            className="text-[14px] font-semibold text-[var(--text-primary)]"
          >
            Needs attention
          </h3>

          {!overview || overview.needsAttention.length === 0 ? (
            <div className="rounded-[8px] border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="flex items-start gap-2.5 text-[13px] text-[var(--text-secondary)]">
                <CheckCircle2
                  className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]"
                  aria-hidden="true"
                />
                <div>
                  <p className="font-medium text-[var(--text-primary)]">
                    Nothing awaiting action
                  </p>
                  <p className="mt-0.5">
                    Drafts needing review, ready applications, duplicate candidates, and source failures will appear here.
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <div className="divide-y divide-[var(--border)] overflow-hidden rounded-[8px] border border-[var(--border)] bg-[var(--surface)]">
              {overview.needsAttention.map((att) => (
                <Link
                  key={att.id}
                  href={att.href}
                  className="flex items-start justify-between gap-3 px-4 py-3 transition-colors hover:bg-[var(--surface-raised)]"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-medium text-[var(--text-primary)]">
                        {att.title}
                      </span>
                      <Badge tone={attentionTone(att.severity)}>Action</Badge>
                    </div>
                    {att.detail ? (
                      <p className="text-[12px] text-[var(--text-secondary)]">
                        {att.detail}
                      </p>
                    ) : null}
                  </div>
                  <ArrowRight
                    className="mt-1 h-4 w-4 shrink-0 text-[var(--text-tertiary)]"
                    aria-hidden="true"
                  />
                </Link>
              ))}
            </div>
          )}

          {overview && overview.dueFollowups.length > 0 ? (
            <div className="space-y-2 rounded-[8px] border border-[#DFC99B] bg-[#F5EFE2] p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[12px] font-semibold text-[var(--warning)]">
                  Due follow-ups
                </span>
                <Badge tone="warning" className="text-[10px]">
                  {overview.dueFollowups.length}
                </Badge>
              </div>
              {overview.dueFollowups.slice(0, 3).map((followup) => (
                <div
                  key={followup.followupId}
                  className="rounded-[6px] border border-[#DFC99B] bg-[#FBFAF7] p-2.5"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-[12px] font-medium text-[#22231F]">
                      {followup.jobTitle}
                      {followup.companyName ? ` · ${followup.companyName}` : ""}
                    </span>
                    <span className="font-data text-[10px] text-[#6B5A35]">
                      {followup.dueAt ? formatShortDate(followup.dueAt) : ""}
                    </span>
                  </div>
                  {followup.note ? (
                    <p className="mt-0.5 text-[11px] text-[#6B5A35]">
                      {followup.note}
                    </p>
                  ) : null}
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    <Button
                      variant="secondary"
                      size="sm"
                      className="h-7 px-2 text-[11px]"
                      loading={
                        quickFollowupBusy === followup.followupId
                      }
                      onClick={() =>
                        void handleQuickFollowup(
                          followup,
                          "Sent LinkedIn/recruiter follow-up"
                        )
                      }
                    >
                      Sent LinkedIn/recruiter follow-up
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      className="h-7 px-2 text-[11px]"
                      loading={
                        quickFollowupBusy === followup.followupId
                      }
                      onClick={() =>
                        void handleQuickFollowup(
                          followup,
                          "Recruiter screen scheduled"
                        )
                      }
                    >
                      Recruiter screen scheduled
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          {/* Compact Source Summary */}
          {overview ? (
            <div className="rounded-[8px] border border-[var(--border)] bg-[var(--surface)] p-4 text-[12px]">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold tracking-wide text-[var(--text-tertiary)] uppercase">
                  Source health
                </span>
                <Link
                  href="/settings?tab=sources"
                  className="font-medium text-[var(--accent)] hover:underline"
                >
                  Manage sources
                </Link>
              </div>
              <dl className="mt-2 space-y-1 text-[var(--text-secondary)]">
                <div className="flex items-center justify-between">
                  <dt>Active sources</dt>
                  <dd className="font-data text-[var(--text-primary)]">
                    {overview.scanStatus.activeSourcesCount}
                  </dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt>Failing sources</dt>
                  <dd
                    className={cn(
                      "font-data",
                      overview.scanStatus.failingSourcesCount > 0
                        ? "font-semibold text-[var(--danger)]"
                        : "text-[var(--text-primary)]"
                    )}
                  >
                    {overview.scanStatus.failingSourcesCount}
                  </dd>
                </div>
                {overview.scanStatus.pendingApprovalSourcesCount > 0 ? (
                  <div className="flex items-center justify-between">
                    <dt>Pending approval</dt>
                    <dd className="font-data font-semibold text-[var(--warning)]">
                      {overview.scanStatus.pendingApprovalSourcesCount}
                    </dd>
                  </div>
                ) : null}
              </dl>
            </div>
          ) : null}
        </aside>
      </div>

      {/* First-run setup checklist shown only when workspace is not yet populated */}
      {showSetupChecklist ? (
        <section
          aria-labelledby="setup-checklist-heading"
          className="space-y-3 border-t border-[var(--border)] pt-6"
        >
          <div className="flex items-center justify-between gap-2">
            <h3
              id="setup-checklist-heading"
              className="text-[14px] font-semibold text-[var(--text-primary)]"
            >
              Setup checklist
            </h3>
            <Badge tone="neutral">4 steps</Badge>
          </div>

          <div className="divide-y divide-[var(--border)] overflow-hidden rounded-[8px] border border-[var(--border)] bg-[var(--surface)]">
            {SETUP_STEPS.map((item) => (
              <div
                key={item.step}
                className="flex flex-col justify-between gap-3 px-4 py-3.5 sm:flex-row sm:items-center"
              >
                <div className="flex min-w-0 items-start gap-3">
                  <Circle
                    className="mt-0.5 h-4 w-4 shrink-0 text-[var(--control-border)]"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-data text-[12px] text-[var(--text-tertiary)]">
                        {item.step}
                      </span>
                      <span className="text-[14px] font-medium text-[var(--text-primary)]">
                        {item.title}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[13px] text-[var(--text-secondary)]">
                      {item.description}
                    </p>
                  </div>
                </div>

                <Link
                  href={item.href}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 self-start rounded-[4px] border border-[var(--control-border)] bg-[var(--surface-raised)] px-3 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-muted)] sm:self-center"
                >
                  <span>{item.actionLabel}</span>
                  <ArrowRight
                    className="h-3.5 w-3.5 text-[var(--text-secondary)]"
                    aria-hidden="true"
                  />
                </Link>
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
