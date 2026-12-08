"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Edit3,
  ExternalLink,
  FlaskConical,
  Pause,
  Play,
  Plus,
  Radar,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  Wrench,
  X,
  XCircle,
} from "lucide-react";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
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
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/toast";
import { useSse } from "@/components/shell/sse-provider";
import {
  createSource,
  deleteSource,
  getDiscoveryScanStatus,
  getLatestDiscoveryScan,
  getTaskProgress,
  listSourceRuns,
  listSources,
  repairSource,
  runSourceScan,
  scanAllSources,
  startDiscoveryScan,
  testSource,
  updateSource,
  updateSourceApproval,
} from "./api";
import { CsvImportDialog } from "./csv-import-dialog";
import {
  SOURCE_TYPE_META,
  getMinIntervalMinutes,
  getSourceTypeLabel,
  type ConnectorSourceType,
  type DiscoveryScanSummary,
  type JobSourceApprovalStatus,
  type JobSourceItem,
  type SourceFormInput,
  type SourceHealthState,
  type SourceRunItem,
  type SourceRunOutcome,
  type SourceTaskProgress,
  type SourceTestResult,
} from "./types";

const INTERVAL_PRESETS = [
  { label: "Every 1 hour (60 min)", value: 60 },
  { label: "Every 3 hours (180 min)", value: 180 },
  { label: "Every 6 hours (360 min — ATS default)", value: 360 },
  { label: "Every 12 hours (720 min — Career page default)", value: 720 },
  { label: "Every 24 hours (1440 min)", value: 1440 },
];

function healthTone(health: SourceHealthState, enabled: boolean): BadgeTone {
  if (!enabled || health === "paused") return "neutral";
  switch (health) {
    case "healthy":
      return "accent";
    case "degraded":
      return "warning";
    case "failing":
      return "danger";
    default:
      return "neutral";
  }
}

function healthLabel(health: SourceHealthState, enabled: boolean): string {
  if (!enabled) return "Paused";
  switch (health) {
    case "healthy":
      return "Healthy";
    case "degraded":
      return "Degraded";
    case "failing":
      return "Failing";
    case "paused":
      return "Paused";
    case "untested":
      return "Untested";
  }
}

function runOutcomeTone(outcome: SourceRunOutcome): BadgeTone {
  switch (outcome) {
    case "succeeded":
    case "skipped_not_modified":
      return "accent";
    case "partial":
      return "warning";
    case "failed":
      return "danger";
    case "running":
      return "neutral";
  }
}

function formatShortTimestamp(iso: string | null): string {
  if (!iso) return "Never";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatIntervalLabel(minutes: number): string {
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours}h (${minutes}m)`;
  }
  return `${minutes}m`;
}

function createEmptyForm(type: ConnectorSourceType = "greenhouse"): SourceFormInput {
  return {
    sourceType: type,
    displayName: "",
    sourceIdentifier: "",
    baseUrl: "",
    refreshIntervalMinutes: SOURCE_TYPE_META[type].defaultIntervalMinutes,
    enabled: false,
  };
}

function sourceToForm(source: JobSourceItem): SourceFormInput {
  const sourceType: ConnectorSourceType =
    source.sourceType === "greenhouse" ||
    source.sourceType === "lever" ||
    source.sourceType === "ashby" ||
    source.sourceType === "smartrecruiters" ||
    source.sourceType === "workday" ||
    source.sourceType === "workable" ||
    source.sourceType === "bamboohr" ||
    source.sourceType === "breezy" ||
    source.sourceType === "phenom" ||
    source.sourceType === "scrape_recipe" ||
    source.sourceType === "generic_career_page" ||
    source.sourceType === "rss_feed" ||
    source.sourceType === "json_feed"
      ? source.sourceType
      : "generic_career_page";
  return {
    sourceType,
    displayName: source.displayName,
    sourceIdentifier: source.sourceIdentifier ?? "",
    baseUrl: source.baseUrl ?? "",
    refreshIntervalMinutes: source.refreshIntervalMinutes,
    enabled: source.enabled,
  };
}

/**
 * Controlled job sources registry manager rendered in Settings -> Job Sources.
 * Supports Greenhouse, Lever, Ashby, and structured Generic Career Pages,
 * plus test-before-enable, manual scans with live SSE progress, and run history.
 */
export function SourcesManager() {
  const { toast } = useToast();
  const { subscribe } = useSse();

  const [sources, setSources] = React.useState<JobSourceItem[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [sourceFilterTab, setSourceFilterTab] = React.useState<
    "all" | "auto_discovered" | "pending_approval"
  >("all");
  const [approvingId, setApprovingId] = React.useState<string | null>(null);
  const [scanningNow, setScanningNow] = React.useState(false);
  const [scanningAllSources, setScanningAllSources] = React.useState(false);
  const [latestDiscoveryScan, setLatestDiscoveryScan] =
    React.useState<DiscoveryScanSummary | null>(null);
  const [discoveryProgress, setDiscoveryProgress] = React.useState<{
    stage: string | null;
    percent: number | null;
  } | null>(null);
  const [sourceQuery, setSourceQuery] = React.useState("");
  const [sourcePage, setSourcePage] = React.useState(0);
  const [sourcePageSize, setSourcePageSize] = React.useState(25);
  const [csvDialogOpen, setCsvDialogOpen] = React.useState(false);

  // Add/Edit dialog state
  const [dialogOpen, setDialogOpen] = React.useState(false);
  const [editingSource, setEditingSource] = React.useState<JobSourceItem | null>(null);
  const [form, setForm] = React.useState<SourceFormInput>(() => createEmptyForm());
  const [formError, setFormError] = React.useState<string | null>(null);
  const [submittingForm, setSubmittingForm] = React.useState(false);

  // Per-source interactive state
  const [testingId, setTestingId] = React.useState<string | null>(null);
  const [testResults, setTestResults] = React.useState<Record<string, SourceTestResult>>(
    {}
  );
  const [togglingId, setTogglingId] = React.useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = React.useState<string | null>(null);
  const [deletingId, setDeletingId] = React.useState<string | null>(null);
  const [queueingRunId, setQueueingRunId] = React.useState<string | null>(null);
  const [repairingId, setRepairingId] = React.useState<string | null>(null);

  // Active SSE task progress keyed by sourceId
  const [activeTasks, setActiveTasks] = React.useState<
    Record<string, SourceTaskProgress>
  >({});

  // Expandable source_runs history
  const [expandedRuns, setExpandedRuns] = React.useState<Record<string, boolean>>({});
  const [runsBySource, setRunsBySource] = React.useState<
    Record<string, SourceRunItem[]>
  >({});
  const [runsLoading, setRunsLoading] = React.useState<Record<string, boolean>>({});
  const [runsError, setRunsError] = React.useState<Record<string, string | null>>({});

  const expandedRunsRef = React.useRef(expandedRuns);
  const activeTasksRef = React.useRef(activeTasks);

  React.useEffect(() => {
    expandedRunsRef.current = expandedRuns;
    activeTasksRef.current = activeTasks;
  }, [activeTasks, expandedRuns]);

  const refreshSources = React.useCallback(async (quiet = false) => {
    if (!quiet) {
      setLoading(true);
    }
    setLoadError(null);
    try {
      const list = await listSources();
      setSources(list);
    } catch (error) {
      setLoadError(
        error instanceof Error ? error.message : "Could not load job sources."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  const loadRunsForSource = React.useCallback(async (sourceId: string) => {
    setRunsLoading((prev) => ({ ...prev, [sourceId]: true }));
    setRunsError((prev) => ({ ...prev, [sourceId]: null }));
    try {
      const runs = await listSourceRuns(sourceId);
      setRunsBySource((prev) => ({ ...prev, [sourceId]: runs }));
    } catch (error) {
      setRunsError((prev) => ({
        ...prev,
        [sourceId]:
          error instanceof Error ? error.message : "Could not load run history.",
      }));
    } finally {
      setRunsLoading((prev) => ({ ...prev, [sourceId]: false }));
    }
  }, []);

  React.useEffect(() => {
    let active = true;
    Promise.all([listSources(), getLatestDiscoveryScan()])
      .then(([list, scan]) => {
        if (!active) return;
        setSources(list);
        if (scan) setLatestDiscoveryScan(scan);
        setLoadError(null);
      })
      .catch((error) => {
        if (!active) return;
        setLoadError(
          error instanceof Error ? error.message : "Could not load job sources."
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  // Subscribe to SSE for live source scan progress, completion, and reset/poll recovery.
  React.useEffect(() => {
    const syncExpandedRuns = () => {
      for (const [sourceId, open] of Object.entries(expandedRunsRef.current)) {
        if (open) {
          void loadRunsForSource(sourceId);
        }
      }
    };

    const recoverTrackedTasks = () => {
      for (const [sourceId, tracked] of Object.entries(activeTasksRef.current)) {
        if (tracked.status === "queued" || tracked.status === "running") {
          void getTaskProgress(tracked.taskId, sourceId).then((latest) => {
            if (!latest) return;
            setActiveTasks((prev) => ({ ...prev, [sourceId]: latest }));
            if (
              latest.status === "succeeded" ||
              latest.status === "failed" ||
              latest.status === "cancelled"
            ) {
              void refreshSources(true);
              if (expandedRunsRef.current[sourceId]) {
                void loadRunsForSource(sourceId);
              }
            }
          });
        }
      }
    };

    return subscribe((msg) => {
      if (msg.kind === "reset" || msg.kind === "poll") {
        void refreshSources(true);
        syncExpandedRuns();
        recoverTrackedTasks();
        return;
      }

      const ev = msg.event;
      if (
        String(ev.resourceType ?? "") === "discovery" ||
        ev.taskType === "discovery.scan"
      ) {
        if (ev.eventType === "task.progress" || ev.eventType === "task.started") {
          setScanningNow(true);
          setDiscoveryProgress({
            stage: ev.progressStage ?? "scanning",
            percent: ev.progressPercent ?? null,
          });
        } else if (
          ev.eventType === "task.succeeded" ||
          ev.eventType === "task.failed" ||
          ev.eventType === "task.cancelled" ||
          ev.eventType === "resource.updated"
        ) {
          setScanningNow(false);
          setDiscoveryProgress(null);
          if (ev.resourceId) {
            void getDiscoveryScanStatus(ev.resourceId).then((s) => {
              if (s) setLatestDiscoveryScan(s);
            });
          } else {
            void getLatestDiscoveryScan().then((s) => {
              if (s) setLatestDiscoveryScan(s);
            });
          }
          void refreshSources(true);
        }
      }

      const isSourceEvent =
        ev.resourceType === "source" || ev.taskType.includes("source");
      if (!isSourceEvent) return;

      // Match against tracked taskId or resourceId
      const matchedEntry = Object.entries(activeTasksRef.current).find(
        ([sourceId, t]) => t.taskId === ev.taskId || sourceId === ev.resourceId
      );
      const targetSourceId = ev.resourceId ?? matchedEntry?.[0];

      if (targetSourceId && ev.eventType.startsWith("task.")) {
        setActiveTasks((prev) => ({
          ...prev,
          [targetSourceId]: {
            taskId: ev.taskId,
            sourceId: targetSourceId,
            status: ev.status,
            progressStage: ev.progressStage ?? prev[targetSourceId]?.progressStage ?? null,
            progressPercent:
              typeof ev.progressPercent === "number"
                ? ev.progressPercent
                : (prev[targetSourceId]?.progressPercent ?? null),
            errorMessage: null,
          },
        }));
      }

      if (
        ev.eventType === "resource.updated" ||
        ev.eventType === "task.succeeded" ||
        ev.eventType === "task.failed" ||
        ev.eventType === "task.cancelled"
      ) {
        void refreshSources(true);
        if (targetSourceId && expandedRunsRef.current[targetSourceId]) {
          void loadRunsForSource(targetSourceId);
        } else {
          syncExpandedRuns();
        }
      }
    });
  }, [loadRunsForSource, refreshSources, subscribe]);

  const openAddDialog = () => {
    setEditingSource(null);
    setForm(createEmptyForm("greenhouse"));
    setFormError(null);
    setDialogOpen(true);
  };

  const openEditDialog = (source: JobSourceItem) => {
    setEditingSource(source);
    setForm(sourceToForm(source));
    setFormError(null);
    setDialogOpen(true);
  };

  const minAllowedMinutes = Math.max(
    getMinIntervalMinutes(form.sourceType),
    editingSource?.minRefreshIntervalMinutes ?? 0
  );

  const handleSourceTypeChange = (nextType: ConnectorSourceType) => {
    const nextMeta = SOURCE_TYPE_META[nextType];
    setForm((prev) => ({
      ...prev,
      sourceType: nextType,
      refreshIntervalMinutes: editingSource
        ? Math.max(prev.refreshIntervalMinutes, nextMeta.minIntervalMinutes)
        : nextMeta.defaultIntervalMinutes,
    }));
  };

  const handleSaveSourceForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!form.displayName.trim()) {
      setFormError("Display name is required.");
      return;
    }

    const identifier = form.sourceIdentifier?.trim() || "";
    const baseUrl = form.baseUrl?.trim() || "";

    const requiresBaseUrl =
      form.sourceType === "generic_career_page" ||
      form.sourceType === "scrape_recipe" ||
      form.sourceType === "rss_feed" ||
      form.sourceType === "json_feed";

    if (requiresBaseUrl && !baseUrl) {
      setFormError(
        form.sourceType === "rss_feed"
          ? "A public RSS or Atom feed URL is required."
          : form.sourceType === "json_feed"
            ? "A public JSON feed URL is required."
            : "A public career page or RSS/Atom feed URL is required."
      );
      return;
    }

    if (!requiresBaseUrl && !identifier && !baseUrl) {
      setFormError(
        `Provide either a ${SOURCE_TYPE_META[form.sourceType].identifierLabel.toLowerCase()} or a public board URL.`
      );
      return;
    }

    if (
      !Number.isFinite(form.refreshIntervalMinutes) ||
      form.refreshIntervalMinutes < minAllowedMinutes
    ) {
      setFormError(
        `Refresh interval must be at least ${minAllowedMinutes} minutes for ${getSourceTypeLabel(form.sourceType)}.`
      );
      return;
    }

    setSubmittingForm(true);
    try {
      if (editingSource) {
        const updated = await updateSource(editingSource.id, form);
        setSources((prev) =>
          prev.map((item) => (item.id === updated.id ? updated : item))
        );
        toast({
          title: "Source updated",
          description: updated.displayName,
          tone: "accent",
        });
      } else {
        const created = await createSource(form);
        setSources((prev) => [created, ...prev]);
        toast({
          title: "Source added",
          description: `${created.displayName} — run "Test source" to validate before enabling scheduled scans.`,
          tone: "accent",
        });
      }
      setDialogOpen(false);
    } catch (error) {
      setFormError(
        error instanceof Error ? error.message : "Could not save job source."
      );
    } finally {
      setSubmittingForm(false);
    }
  };

  const handleToggleEnabled = async (source: JobSourceItem) => {
    setTogglingId(source.id);
    try {
      const updated = await updateSource(source.id, { enabled: !source.enabled });
      setSources((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item))
      );
      toast({
        title: updated.enabled ? "Source resumed" : "Source paused",
        description: updated.displayName,
        tone: "neutral",
      });
    } catch (error) {
      toast({
        title: "Could not update source state",
        description: error instanceof Error ? error.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setTogglingId(null);
    }
  };

  const handleRepairSource = async (source: JobSourceItem) => {
    setRepairingId(source.id);
    try {
      const result = await repairSource(source.id);
      toast({
        title: result.repaired ? "Parser repaired" : "No repair found",
        description: result.repaired
          ? `${result.method ?? "recipe"} · ${result.itemCount ?? 0} item(s) found. Refresh to see the updated source.`
          : result.message,
        tone: result.repaired ? "accent" : "warning",
      });
      if (result.repaired) {
        await refreshSources(true);
      }
    } catch (error) {
      toast({
        title: "Could not repair source",
        description: error instanceof Error ? error.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setRepairingId(null);
    }
  };

  const handleTestSource = async (source: JobSourceItem) => {
    setTestingId(source.id);
    try {
      const result = await testSource(source.id);
      setTestResults((prev) => ({ ...prev, [source.id]: result }));
      toast({
        title: result.ok ? "Source test passed" : "Source test failed",
        description: result.message,
        tone: result.ok ? "accent" : "warning",
      });
      void refreshSources(true);
    } catch (error) {
      toast({
        title: "Source test failed",
        description: error instanceof Error ? error.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setTestingId(null);
    }
  };

  const handleRunScanNow = async (source: JobSourceItem) => {
    setQueueingRunId(source.id);
    try {
      const res = await runSourceScan(source.id);
      if (res.taskId) {
        setActiveTasks((prev) => ({
          ...prev,
          [source.id]: {
            taskId: res.taskId,
            sourceId: source.id,
            status: res.status,
            progressStage: "Queued for worker scan",
            progressPercent: null,
            errorMessage: null,
          },
        }));
      }
      toast({
        title: "Source scan queued",
        description: `${source.displayName} scan is running in the background.`,
        tone: "accent",
      });
      if (expandedRuns[source.id]) {
        void loadRunsForSource(source.id);
      }
    } catch (error) {
      toast({
        title: "Could not start source scan",
        description: error instanceof Error ? error.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setQueueingRunId(null);
    }
  };

  const handleConfirmDelete = async (source: JobSourceItem) => {
    setDeletingId(source.id);
    try {
      await deleteSource(source.id);
      setSources((prev) => prev.filter((item) => item.id !== source.id));
      setConfirmDeleteId(null);
      toast({
        title: "Source removed",
        description: source.displayName,
        tone: "neutral",
      });
    } catch (error) {
      toast({
        title: "Could not remove source",
        description: error instanceof Error ? error.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setDeletingId(null);
    }
  };

  const toggleRunsExpanded = (sourceId: string) => {
    const nextOpen = !expandedRuns[sourceId];
    setExpandedRuns((prev) => ({ ...prev, [sourceId]: nextOpen }));
    if (nextOpen && !runsBySource[sourceId]) {
      void loadRunsForSource(sourceId);
    }
  };

  const handleScanNow = async () => {
    setScanningNow(true);
    setDiscoveryProgress({ stage: "queued", percent: 5 });
    try {
      const res = await startDiscoveryScan();
      if (res.scan) {
        setLatestDiscoveryScan(res.scan);
      }
      toast({
        title: res.deduplicated
          ? "Discovery scan already running"
          : "Discovery scan started",
        description:
          "Discovering matching roles and resolving company career portals for daily 24h scans.",
        tone: "accent",
      });
    } catch (error) {
      setScanningNow(false);
      setDiscoveryProgress(null);
      toast({
        title: "Could not start discovery scan",
        description: error instanceof Error ? error.message : "Request failed.",
        tone: "danger",
      });
    }
  };

  const handleScanAllSources = async () => {
    setScanningAllSources(true);
    try {
      const result = await scanAllSources();
      toast({
        title: "Source scans queued",
        description: `${result.enqueued} queued${
          result.deduplicated > 0
            ? `, ${result.deduplicated} already running`
            : ""
        }${result.skipped > 0 ? `, ${result.skipped} skipped` : ""}.`,
        tone: result.failed.length > 0 ? "warning" : "accent",
      });
      void refreshSources(true);
    } catch (error) {
      toast({
        title: "Could not queue source scans",
        description: error instanceof Error ? error.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setScanningAllSources(false);
    }
  };

  const handleUpdateApproval = async (
    source: JobSourceItem,
    approvalStatus: JobSourceApprovalStatus
  ) => {
    setApprovingId(source.id);
    try {
      const updated = await updateSourceApproval(source.id, {
        approvalStatus,
        enabled: approvalStatus === "approved",
      });
      setSources((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item))
      );
      toast({
        title:
          approvalStatus === "approved"
            ? "Portal approved & enabled"
            : "Portal rejected",
        description: updated.displayName,
        tone: approvalStatus === "approved" ? "accent" : "neutral",
      });
    } catch (error) {
      toast({
        title: "Could not update approval status",
        description: error instanceof Error ? error.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setApprovingId(null);
    }
  };

  const autoDiscoveredCount = React.useMemo(
    () => sources.filter((s) => s.origin === "discovery_scan").length,
    [sources]
  );
  const pendingApprovalCount = React.useMemo(
    () => sources.filter((s) => s.approvalStatus === "pending").length,
    [sources]
  );
  const filteredSources = React.useMemo(() => {
    let list = sources;
    if (sourceFilterTab === "auto_discovered") {
      list = list.filter((s) => s.origin === "discovery_scan");
    } else if (sourceFilterTab === "pending_approval") {
      list = list.filter((s) => s.approvalStatus === "pending");
    }

    const query = sourceQuery.trim().toLowerCase();
    if (query) {
      list = list.filter((source) =>
        [
          source.displayName,
          source.sourceIdentifier ?? "",
          source.baseUrl ?? "",
          source.sourceType,
          source.healthState,
        ]
          .join(" ")
          .toLowerCase()
          .includes(query)
      );
    }
    return list;
  }, [sourceFilterTab, sourceQuery, sources]);

  const sourcePageCount = Math.max(
    1,
    Math.ceil(filteredSources.length / sourcePageSize)
  );
  // Keep the page index in range when filters/deletes shrink the list, so a
  // later refresh cannot jump back to a stale out-of-range page.
  React.useEffect(() => {
    setSourcePage((prev) => Math.min(prev, sourcePageCount - 1));
  }, [sourcePageCount]);
  const boundedSourcePage = Math.min(sourcePage, sourcePageCount - 1);
  const pagedSources = React.useMemo(() => {
    const start = boundedSourcePage * sourcePageSize;
    return filteredSources.slice(start, start + sourcePageSize);
  }, [boundedSourcePage, filteredSources, sourcePageSize]);

  const activeFormMeta = SOURCE_TYPE_META[form.sourceType];

  return (
    <div className="space-y-6">
      {/* Header & policy notice */}
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
        <div>
          <h3 className="text-[16px] font-semibold text-[var(--text-primary)]">
            Job source registry
          </h3>
          <p className="mt-0.5 max-w-2xl text-[13px] text-[var(--text-secondary)]">
            Configure public Greenhouse, Lever, Ashby boards, and structured Generic Career Pages (Schema.org JobPosting JSON-LD or RSS/Atom). Test a source before enabling scheduled scans.
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            loading={
              scanningNow ||
              latestDiscoveryScan?.status === "queued" ||
              latestDiscoveryScan?.status === "running"
            }
            onClick={() => void handleScanNow()}
          >
            <Radar className="h-3.5 w-3.5" aria-hidden="true" />
            Discovery scan
          </Button>
          <Button
            variant="secondary"
            size="sm"
            loading={scanningAllSources}
            onClick={() => void handleScanAllSources()}
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            Scan all sources
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setCsvDialogOpen(true)}
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            Import CSV
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void refreshSources(false)}
            loading={loading}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </Button>
          <Button variant="primary" size="sm" onClick={openAddDialog}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add source
          </Button>
        </div>
      </div>

      {/* Discovery scan progress / summary bar */}
      {(() => {
        const isScanRunning =
          scanningNow ||
          latestDiscoveryScan?.status === "queued" ||
          latestDiscoveryScan?.status === "running";
        if (!latestDiscoveryScan && !isScanRunning) return null;

        return (
          <div
            role="status"
            aria-live="polite"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-[12px]"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                tone={
                  isScanRunning
                    ? "accent"
                    : latestDiscoveryScan?.status === "failed"
                      ? "danger"
                      : "neutral"
                }
              >
                {isScanRunning
                  ? "Discovering"
                  : latestDiscoveryScan?.status === "succeeded"
                    ? "Discovery scan complete"
                    : latestDiscoveryScan?.status ?? "Scan"}
              </Badge>
              {isScanRunning ? (
                <span className="text-[var(--text-primary)]">
                  {discoveryProgress?.stage
                    ? `Stage: ${discoveryProgress.stage.replace(/_/g, " ")}`
                    : "Querying public feeds and resolving original company career portals..."}
                  {typeof discoveryProgress?.percent === "number"
                    ? ` (${discoveryProgress.percent}%)`
                    : ""}
                </span>
              ) : latestDiscoveryScan?.status === "succeeded" ? (
                <span className="text-[var(--text-secondary)]">
                  Discovered{" "}
                  <span className="font-data font-medium text-[var(--text-primary)]">
                    {latestDiscoveryScan.jobsDiscoveredCount}
                  </span>{" "}
                  jobs · promoted{" "}
                  <span className="font-data font-medium text-[var(--text-primary)]">
                    {latestDiscoveryScan.sourcesPromotedCount}
                  </span>{" "}
                  original career portal{latestDiscoveryScan.sourcesPromotedCount === 1 ? "" : "s"} (24h cadence)
                </span>
              ) : latestDiscoveryScan?.errorMessage ? (
                <span className="text-[var(--danger)]">
                  {latestDiscoveryScan.errorMessage}
                </span>
              ) : null}
            </div>
            {latestDiscoveryScan?.completedAt ? (
              <span className="font-data text-[var(--text-tertiary)]">
                {formatShortTimestamp(latestDiscoveryScan.completedAt)}
              </span>
            ) : null}
          </div>
        );
      })()}

      {/* Explicit LinkedIn / Naukri manual import policy callout */}
      <div className="flex flex-col justify-between gap-2 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-[13px] text-[var(--text-secondary)] sm:flex-row sm:items-center">
        <div className="space-y-0.5">
          <p className="font-medium text-[var(--text-primary)]">
            LinkedIn and Naukri use manual import only
          </p>
          <p>
            Restricted or login-gated portals are never scraped automatically. Paste the job description and store the reference URL using Manual Import in Discover Jobs.
          </p>
        </div>
        <Link
          href="/discover?import=1"
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[4px] border border-[var(--control-border)] bg-[var(--surface-raised)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-muted)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
        >
          <span>Open manual import</span>
          <ExternalLink className="h-3.5 w-3.5 text-[var(--text-secondary)]" aria-hidden="true" />
        </Link>
      </div>

      {/* Filter tabs: All / Auto-Discovered / Pending Approval */}
      {!loading && sources.length > 0 ? (
        <Tabs
          value={sourceFilterTab}
          onValueChange={(val) => {
            setSourceFilterTab(
              val as "all" | "auto_discovered" | "pending_approval"
            );
            setSourcePage(0);
          }}
          indicatorId="sources-origin-tabs"
        >
          <TabsList aria-label="Filter sources by origin or approval">
            <TabsTrigger value="all">
              All ({sources.length})
            </TabsTrigger>
            <TabsTrigger value="auto_discovered">
              Auto-Discovered ({autoDiscoveredCount})
            </TabsTrigger>
            <TabsTrigger value="pending_approval">
              Pending Approval ({pendingApprovalCount})
            </TabsTrigger>
          </TabsList>
        </Tabs>
      ) : null}

      {!loading && sources.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="relative w-full max-w-md">
            <Search
              className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-[var(--text-tertiary)]"
              aria-hidden="true"
            />
            <Input
              value={sourceQuery}
              onChange={(event) => {
                setSourceQuery(event.target.value);
                setSourcePage(0);
              }}
              placeholder="Search company, URL, type, or health..."
              aria-label="Search job sources"
              className="pl-9"
            />
          </div>
          <span className="font-data text-[12px] text-[var(--text-secondary)]">
            {filteredSources.length} source
            {filteredSources.length === 1 ? "" : "s"} · page{" "}
            {boundedSourcePage + 1} of {sourcePageCount}
          </span>
        </div>
      ) : null}

      {/* Source list */}
      {loading ? (
        <div className="space-y-2">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      ) : loadError ? (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-[6px] border border-[#E4B8B4] bg-[#F8EAE8] px-4 py-3 text-[13px] text-[var(--text-primary)]"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-[var(--danger)]"
              aria-hidden="true"
            />
            <span>{loadError}</span>
          </div>
          <Button variant="secondary" size="sm" onClick={() => void refreshSources(false)}>
            Retry
          </Button>
        </div>
      ) : sources.length === 0 ? (
        <div className="rounded-[8px] border border-[var(--border)] bg-[var(--surface)] px-5 py-10 text-center">
          <p className="text-[14px] font-medium text-[var(--text-primary)]">
            No job sources configured yet
          </p>
          <p className="mx-auto mt-1 max-w-md text-[13px] text-[var(--text-secondary)]">
            Add a public Greenhouse, Lever, Ashby board, or structured career page, or click Scan Now to auto-discover company portals.
          </p>
          <div className="mt-4 flex justify-center gap-2">
            <Button variant="secondary" size="sm" onClick={() => void handleScanNow()}>
              <Radar className="h-4 w-4" aria-hidden="true" />
              Scan Now
            </Button>
            <Button variant="primary" size="sm" onClick={openAddDialog}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add first source
            </Button>
          </div>
        </div>
      ) : filteredSources.length === 0 ? (
        <div className="rounded-[8px] border border-[var(--border)] bg-[var(--surface)] px-5 py-8 text-center">
          <p className="text-[14px] font-medium text-[var(--text-primary)]">
            No sources match this filter
          </p>
          <p className="mt-1 text-[13px] text-[var(--text-secondary)]">
            Switch tabs or run Scan Now to discover new company career portals.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-[var(--border)] overflow-hidden rounded-[8px] border border-[var(--border)] bg-[var(--surface)]">
          {pagedSources.map((source) => {
            const isManualSynthetic = source.sourceType === "manual";
            const detectedPlatform =
              typeof source.config.detectedPlatform === "string"
                ? source.config.detectedPlatform
                : null;
            const verificationStatus =
              typeof source.config.verificationStatus === "string"
                ? source.config.verificationStatus
                : null;
            const activeTask = activeTasks[source.id];
            const isTaskActive =
              activeTask?.status === "queued" || activeTask?.status === "running";
            const testResult = testResults[source.id];
            const runsOpen = Boolean(expandedRuns[source.id]);
            const runs = runsBySource[source.id] ?? [];
            const isRunsLoading = Boolean(runsLoading[source.id]);
            const runError = runsError[source.id];
            const confirmingDelete = confirmDeleteId === source.id;

            return (
              <div key={source.id} className="bg-[var(--surface)]">
                <div className="flex flex-col gap-3 px-4 py-3.5 lg:flex-row lg:items-start lg:justify-between">
                  {/* Left metadata */}
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[14px] font-semibold text-[var(--text-primary)]">
                        {source.displayName}
                      </span>
                      <Badge tone="neutral">{getSourceTypeLabel(source.sourceType)}</Badge>
                      <Badge tone={healthTone(source.healthState, source.enabled)}>
                        {healthLabel(source.healthState, source.enabled)}
                      </Badge>
                      {detectedPlatform &&
                      detectedPlatform !== source.sourceType ? (
                        <Badge tone="neutral">
                          Detected: {detectedPlatform}
                        </Badge>
                      ) : null}
                      {source.sourceType === "manual" ? (
                        <Badge tone="neutral">Manual apply</Badge>
                      ) : null}
                      {verificationStatus ? (
                        <span className="font-data text-[10px] text-[var(--text-tertiary)]">
                          {verificationStatus}
                        </span>
                      ) : null}
                      {source.origin === "discovery_scan" ? (
                        <Badge tone="neutral">Auto-discovered</Badge>
                      ) : null}
                      {source.approvalStatus === "pending" ? (
                        <Badge tone="warning">Pending approval</Badge>
                      ) : source.approvalStatus === "rejected" ? (
                        <Badge tone="danger">Rejected</Badge>
                      ) : null}
                      {source.consecutiveFailures > 0 ? (
                        <span className="font-data text-[11px] text-[var(--warning)]">
                          {source.consecutiveFailures} consecutive failure
                          {source.consecutiveFailures === 1 ? "" : "s"}
                        </span>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-[var(--text-secondary)]">
                      {source.sourceIdentifier ? (
                        <span className="font-data">
                          id: {source.sourceIdentifier}
                        </span>
                      ) : null}
                      {source.baseUrl &&
                      (source.baseUrl.startsWith("https://") ||
                        source.baseUrl.startsWith("http://")) ? (
                        <a
                          href={source.baseUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex max-w-[320px] items-center gap-1 truncate font-data text-[var(--accent)] hover:underline"
                        >
                          <span className="truncate">{source.baseUrl}</span>
                          <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                        </a>
                      ) : null}
                      <span className="font-data text-[var(--text-tertiary)]">
                        Interval: {formatIntervalLabel(source.refreshIntervalMinutes)}
                      </span>
                      <span className="font-data text-[var(--text-tertiary)]">
                        Last success: {formatShortTimestamp(source.lastSuccessAt)}
                      </span>
                    </div>

                    {/* Live SSE scan progress */}
                    {activeTask && isTaskActive ? (
                      <div
                        role="status"
                        aria-live="polite"
                        className="mt-2 flex items-center gap-3 rounded-[6px] border border-[#C4D6CA] bg-[var(--accent-soft)] px-3 py-2 text-[12px]"
                      >
                        <div className="h-1.5 w-28 overflow-hidden rounded-full bg-[var(--surface-raised)]">
                          {typeof activeTask.progressPercent === "number" ? (
                            <div
                              className="h-full bg-[var(--accent)] transition-[width] duration-150"
                              style={{
                                width: `${Math.max(
                                  0,
                                  Math.min(100, activeTask.progressPercent)
                                )}%`,
                              }}
                            />
                          ) : (
                            <div className="workbench-indeterminate h-full w-1/3 bg-[var(--accent)]" />
                          )}
                        </div>
                        <span className="font-medium text-[var(--text-primary)]">
                          {activeTask.progressStage ?? `Scan ${activeTask.status}`}
                        </span>
                        {typeof activeTask.progressPercent === "number" ? (
                          <span className="font-data text-[var(--text-secondary)]">
                            {activeTask.progressPercent}%
                          </span>
                        ) : null}
                      </div>
                    ) : null}

                    {/* Test source output */}
                    {testResult ? (
                      <div
                        role="status"
                        className={cn(
                          "mt-2 flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[12px]",
                          testResult.ok
                            ? "border-[#C4D6CA] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                            : "border-[#DFC99B] bg-[#F5EFE2] text-[var(--text-primary)]"
                        )}
                      >
                        {testResult.ok ? (
                          <CheckCircle2
                            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
                            aria-hidden="true"
                          />
                        ) : (
                          <XCircle
                            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--warning)]"
                            aria-hidden="true"
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          <span>{testResult.message}</span>
                          {testResult.sampleCount !== null || testResult.detectedFormat ? (
                            <span className="ml-2 font-data text-[11px] text-[var(--text-secondary)]">
                              {[
                                testResult.detectedFormat,
                                testResult.sampleCount !== null
                                  ? `${testResult.sampleCount} listing${testResult.sampleCount === 1 ? "" : "s"}`
                                  : null,
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </span>
                          ) : null}
                        </div>
                      </div>
                    ) : null}

                    {/* Last error detail */}
                    {source.lastErrorCode || source.lastErrorDetail ? (
                      <div className="mt-2 flex items-start gap-2 rounded-[6px] border border-[#E4B8B4] bg-[#F8EAE8] px-3 py-2 text-[12px] text-[var(--text-primary)]">
                        <AlertTriangle
                          className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--danger)]"
                          aria-hidden="true"
                        />
                        <span className="break-words">
                          <span className="font-data font-medium text-[var(--danger)]">
                            {source.lastErrorCode ?? "SOURCE_ERROR"}
                          </span>
                          {source.lastErrorDetail ? `: ${source.lastErrorDetail}` : ""}
                        </span>
                      </div>
                    ) : null}
                  </div>

                  {/* Right action controls */}
                  <div className="flex flex-wrap items-center gap-1.5 lg:shrink-0">
                    {!isManualSynthetic && source.approvalStatus !== "approved" ? (
                      <Button
                        variant="primary"
                        size="sm"
                        loading={approvingId === source.id}
                        onClick={() => void handleUpdateApproval(source, "approved")}
                      >
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        Approve
                      </Button>
                    ) : null}
                    {!isManualSynthetic &&
                    (source.approvalStatus === "pending" ||
                      (source.origin === "discovery_scan" &&
                        source.approvalStatus !== "rejected")) ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        loading={approvingId === source.id}
                        onClick={() => void handleUpdateApproval(source, "rejected")}
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                        Reject
                      </Button>
                    ) : null}
                    {!isManualSynthetic ? (
                      <>
                        <Button
                          variant="secondary"
                          size="sm"
                          loading={testingId === source.id}
                          onClick={() => void handleTestSource(source)}
                        >
                          <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />
                          Test source
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          loading={repairingId === source.id}
                          onClick={() => void handleRepairSource(source)}
                          title="Re-run the deep probe and update this source's parser recipe"
                        >
                          <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                          Repair parser
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          loading={queueingRunId === source.id}
                          disabled={isTaskActive}
                          onClick={() => void handleRunScanNow(source)}
                        >
                          <Play className="h-3.5 w-3.5" aria-hidden="true" />
                          {isTaskActive ? "Scanning…" : "Run scan now"}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          loading={togglingId === source.id}
                          onClick={() => void handleToggleEnabled(source)}
                          title={
                            source.enabled
                              ? "Pause scheduled scans"
                              : "Resume scheduled scans"
                          }
                        >
                          {source.enabled ? (
                            <>
                              <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                              Pause
                            </>
                          ) : (
                            <>
                              <Play className="h-3.5 w-3.5" aria-hidden="true" />
                              Enable
                            </>
                          )}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => openEditDialog(source)}
                        >
                          <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                          Edit
                        </Button>
                      </>
                    ) : null}

                    <Button
                      variant="ghost"
                      size="sm"
                      aria-expanded={runsOpen}
                      onClick={() => toggleRunsExpanded(source.id)}
                    >
                      {runsOpen ? (
                        <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      Runs
                    </Button>

                    {!isManualSynthetic ? (
                      confirmingDelete ? (
                        <div className="flex items-center gap-1 rounded-[4px] border border-[#E4B8B4] bg-[#F8EAE8] px-2 py-1">
                          <span className="text-[12px] text-[var(--text-primary)]">
                            Remove?
                          </span>
                          <Button
                            variant="danger"
                            size="sm"
                            loading={deletingId === source.id}
                            onClick={() => void handleConfirmDelete(source)}
                            className="h-7 px-2 text-[12px]"
                          >
                            Yes
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={deletingId === source.id}
                            onClick={() => setConfirmDeleteId(null)}
                            className="h-7 px-2 text-[12px]"
                          >
                            No
                          </Button>
                        </div>
                      ) : (
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Remove ${source.displayName}`}
                          onClick={() => setConfirmDeleteId(source.id)}
                        >
                          <Trash2
                            className="h-3.5 w-3.5 text-[var(--text-secondary)]"
                            aria-hidden="true"
                          />
                        </Button>
                      )
                    ) : null}
                  </div>
                </div>

                {/* Expandable source_runs history table */}
                {runsOpen ? (
                  <div className="border-t border-[var(--border)] bg-[var(--canvas)] px-4 py-3">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                        Recent scan runs
                      </span>
                      <Button
                        variant="ghost"
                        size="sm"
                        loading={isRunsLoading}
                        onClick={() => void loadRunsForSource(source.id)}
                        className="h-7 px-2 text-[12px]"
                      >
                        <RefreshCw className="h-3 w-3" aria-hidden="true" />
                        Reload runs
                      </Button>
                    </div>

                    {isRunsLoading && runs.length === 0 ? (
                      <Skeleton className="h-16 w-full" />
                    ) : runError ? (
                      <p className="text-[12px] text-[var(--danger)]">{runError}</p>
                    ) : runs.length === 0 ? (
                      <p className="text-[12px] text-[var(--text-secondary)]">
                        No scan runs recorded yet for this source.
                      </p>
                    ) : (
                      <div className="overflow-x-auto rounded-[6px] border border-[var(--border)] bg-[var(--surface-raised)]">
                        <table className="w-full border-collapse text-left text-[12px]">
                          <thead>
                            <tr className="border-b border-[var(--border)] bg-[var(--surface)] text-[11px] font-medium text-[var(--text-secondary)]">
                              <th className="px-3 py-2">Started</th>
                              <th className="px-3 py-2">Outcome</th>
                              <th className="px-3 py-2">Snapshot</th>
                              <th className="px-3 py-2 text-right">Fetched</th>
                              <th className="px-3 py-2 text-right">New</th>
                              <th className="px-3 py-2 text-right">Updated</th>
                              <th className="px-3 py-2 text-right">Closed</th>
                              <th className="px-3 py-2">Error / Notes</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border)]">
                            {runs.map((run) => (
                              <tr key={run.id} className="align-top">
                                <td className="px-3 py-2 font-data whitespace-nowrap text-[var(--text-secondary)]">
                                  {formatShortTimestamp(run.startedAt)}
                                </td>
                                <td className="px-3 py-2 whitespace-nowrap">
                                  <Badge tone={runOutcomeTone(run.outcome)}>
                                    {run.outcome}
                                  </Badge>
                                </td>
                                <td className="px-3 py-2 font-data whitespace-nowrap text-[var(--text-secondary)]">
                                  {run.isCompleteSnapshot ? "Complete" : "Partial"}
                                </td>
                                <td className="px-3 py-2 text-right font-data text-[var(--text-primary)]">
                                  {run.fetchedCount}
                                </td>
                                <td className="px-3 py-2 text-right font-data text-[var(--text-primary)]">
                                  {run.newCount}
                                </td>
                                <td className="px-3 py-2 text-right font-data text-[var(--text-primary)]">
                                  {run.updatedCount}
                                </td>
                                <td className="px-3 py-2 text-right font-data text-[var(--text-primary)]">
                                  {run.closedCount}
                                </td>
                                <td className="px-3 py-2 text-[var(--text-secondary)]">
                                  {run.errorCode || run.errorDetail ? (
                                    <span className="text-[var(--danger)]">
                                      {[run.errorCode, run.errorDetail]
                                        .filter(Boolean)
                                        .join(": ")}
                                    </span>
                                  ) : (
                                    <span className="text-[var(--text-tertiary)]">—</span>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                ) : null}
              </div>
            );
          })}

          <div className="flex flex-wrap items-center justify-between gap-2 bg-[var(--surface-muted)] px-4 py-2.5 text-[12px] text-[var(--text-secondary)]">
            <span className="font-data">
              {filteredSources.length === 0
                ? "0 sources"
                : `${boundedSourcePage * sourcePageSize + 1}–${Math.min(
                    filteredSources.length,
                    (boundedSourcePage + 1) * sourcePageSize
                  )} of ${filteredSources.length}`}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1.5">
                <span>Rows</span>
                <select
                  value={String(sourcePageSize)}
                  onChange={(event) => {
                    setSourcePageSize(Number(event.target.value));
                    setSourcePage(0);
                  }}
                  className="h-7 rounded-[4px] border border-[var(--control-border)] bg-[var(--surface)] px-1.5 font-data text-[12px]"
                >
                  {[25, 50, 100].map((size) => (
                    <option key={size} value={size}>
                      {size}
                    </option>
                  ))}
                </select>
              </label>
              <Button
                variant="secondary"
                size="sm"
                disabled={boundedSourcePage <= 0}
                onClick={() =>
                  setSourcePage((page) => Math.max(0, page - 1))
                }
              >
                Previous
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={boundedSourcePage >= sourcePageCount - 1}
                onClick={() =>
                  setSourcePage((page) =>
                    Math.min(sourcePageCount - 1, page + 1)
                  )
                }
              >
                Next
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Add / Edit Source Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {editingSource ? "Edit job source" : "Add job source"}
            </DialogTitle>
            <DialogDescription>
              Connect a public ATS board or structured career page. Restricted sites like LinkedIn and Naukri are never scraped — use Manual Import in Discover Jobs.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveSourceForm} className="mt-4 space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor="source-type"
                className="block text-[13px] font-medium text-[var(--text-primary)]"
              >
                Connector type
              </label>
              <Select
                value={form.sourceType}
                disabled={Boolean(editingSource)}
                onValueChange={(val) =>
                  handleSourceTypeChange(val as ConnectorSourceType)
                }
              >
                <SelectTrigger id="source-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="greenhouse">Greenhouse</SelectItem>
                  <SelectItem value="lever">Lever</SelectItem>
                  <SelectItem value="ashby">Ashby</SelectItem>
                  <SelectItem value="smartrecruiters">
                    SmartRecruiters
                  </SelectItem>
                  <SelectItem value="workday">Workday</SelectItem>
                  <SelectItem value="workable">Workable</SelectItem>
                  <SelectItem value="bamboohr">BambooHR</SelectItem>
                  <SelectItem value="breezy">Breezy HR</SelectItem>
                  <SelectItem value="phenom">Phenom People</SelectItem>
                  <SelectItem value="scrape_recipe">
                    Custom Parser (CSV recipe)
                  </SelectItem>
                  <SelectItem value="generic_career_page">
                    Generic Career Page (JSON-LD / RSS / Atom)
                  </SelectItem>
                  <SelectItem value="rss_feed">RSS / Atom job feed</SelectItem>
                  <SelectItem value="json_feed">JSON job feed</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-[12px] text-[var(--text-tertiary)]">
                {activeFormMeta.helperText}
              </p>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="source-display-name"
                className="block text-[13px] font-medium text-[var(--text-primary)]"
              >
                Display name
              </label>
              <Input
                id="source-display-name"
                value={form.displayName}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, displayName: e.target.value }))
                }
                placeholder="e.g. Acme Corp Engineering"
              />
            </div>

            {form.sourceType !== "generic_career_page" &&
            form.sourceType !== "scrape_recipe" &&
            form.sourceType !== "rss_feed" &&
            form.sourceType !== "json_feed" ? (
              <div className="space-y-1.5">
                <label
                  htmlFor="source-identifier"
                  className="block text-[13px] font-medium text-[var(--text-primary)]"
                >
                  {activeFormMeta.identifierLabel}
                </label>
                <Input
                  id="source-identifier"
                  className="font-data"
                  value={form.sourceIdentifier ?? ""}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      sourceIdentifier: e.target.value,
                    }))
                  }
                  placeholder={activeFormMeta.identifierPlaceholder}
                />
              </div>
            ) : null}

            <div className="space-y-1.5">
              <label
                htmlFor="source-base-url"
                className="block text-[13px] font-medium text-[var(--text-primary)]"
              >
                {form.sourceType === "generic_career_page"
                  ? "Career page or feed URL"
                  : form.sourceType === "rss_feed"
                    ? "RSS / Atom feed URL"
                    : form.sourceType === "json_feed"
                      ? "JSON feed URL"
                      : "Public board URL (optional if token provided)"}
              </label>
              <Input
                id="source-base-url"
                type="url"
                className="font-data"
                value={form.baseUrl ?? ""}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, baseUrl: e.target.value }))
                }
                placeholder={activeFormMeta.urlPlaceholder}
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label
                  htmlFor="source-interval-preset"
                  className="block text-[13px] font-medium text-[var(--text-primary)]"
                >
                  Refresh schedule
                </label>
                <Select
                  value={
                    INTERVAL_PRESETS.some(
                      (p) => p.value === form.refreshIntervalMinutes
                    )
                      ? String(form.refreshIntervalMinutes)
                      : "custom"
                  }
                  onValueChange={(val) => {
                    if (val !== "custom") {
                      setForm((prev) => ({
                        ...prev,
                        refreshIntervalMinutes: Number.parseInt(val, 10),
                      }));
                    }
                  }}
                >
                  <SelectTrigger id="source-interval-preset">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {INTERVAL_PRESETS.filter(
                      (p) => p.value >= minAllowedMinutes
                    ).map((preset) => (
                      <SelectItem key={preset.value} value={String(preset.value)}>
                        {preset.label}
                      </SelectItem>
                    ))}
                    <SelectItem value="custom">Custom interval</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="source-interval-minutes"
                  className="block text-[13px] font-medium text-[var(--text-primary)]"
                >
                  Interval (minutes)
                </label>
                <Input
                  id="source-interval-minutes"
                  type="number"
                  min={minAllowedMinutes}
                  max={10080}
                  className="font-data"
                  value={form.refreshIntervalMinutes}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      refreshIntervalMinutes:
                        Number.parseInt(e.target.value, 10) || minAllowedMinutes,
                    }))
                  }
                />
                <p className="text-[11px] text-[var(--text-tertiary)]">
                  Minimum allowed: <span className="font-data">{minAllowedMinutes}m</span>
                </p>
              </div>
            </div>

            <div className="flex items-start justify-between gap-4 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5">
              <div>
                <label
                  htmlFor="source-enabled"
                  className="text-[13px] font-medium text-[var(--text-primary)]"
                >
                  Enable scheduled scans
                </label>
                <p className="text-[12px] text-[var(--text-secondary)]">
                  Leave off until you click “Test source” to verify public access.
                </p>
              </div>
              <Switch
                id="source-enabled"
                checked={form.enabled}
                onCheckedChange={(checked) =>
                  setForm((prev) => ({ ...prev, enabled: checked }))
                }
              />
            </div>

            {formError ? (
              <div
                role="alert"
                className="rounded-[6px] border border-[#E4B8B4] bg-[#F8EAE8] px-3 py-2 text-[12px] text-[var(--danger)]"
              >
                {formError}
              </div>
            ) : null}

            <DialogFooter>
              <Button
                type="button"
                variant="secondary"
                disabled={submittingForm}
                onClick={() => setDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" loading={submittingForm}>
                {editingSource ? "Save changes" : "Add source"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <CsvImportDialog
        open={csvDialogOpen}
        onOpenChange={setCsvDialogOpen}
        onImported={() => {
          setSourcePage(0);
          setSourceQuery("");
          void refreshSources(true);
        }}
      />
    </div>
  );
}
