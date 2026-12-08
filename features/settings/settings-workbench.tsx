"use client";

import * as React from "react";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  ClipboardCopy,
  Download,
  KeyRound,
  RefreshCw,
  Terminal,
  XCircle,
} from "lucide-react";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/components/ui/cn";
import { useSse } from "@/components/shell/sse-provider";
import {
  clearAdzunaCredentials,
  getAdzunaStatus,
  saveAdzunaCredentials,
  testAdzunaCredentials,
} from "@/features/job-sources/api";
import { SourcesManager } from "@/features/job-sources/sources-manager";
import type { AdzunaCredentialStatus } from "@/features/job-sources/types";
import { BackupRestorePanel } from "@/features/settings/backup-restore-panel";

export type AiProviderPreset =
  | "none"
  | "claude"
  | "codex"
  | "opencode"
  | "agy"
  | "gemini"
  | "custom"
  | "openai-compatible";

export type PaperSize = "A4" | "Letter";

interface CliAvailabilityEntry {
  available: boolean;
  command?: string;
  version?: string;
}

type WorkplaceOption = "remote" | "hybrid" | "onsite" | "unspecified";

interface SettingsFormState {
  aiProvider: AiProviderPreset;
  aiModel: string;
  aiCliCommand: string;
  aiCliArgsTemplate: string;
  aiBaseUrl: string;
  aiTemperature: number;
  dataSharingConsent: boolean;
  maxJobsPerAnalysisAction: number;
  dailyAnalysisBudget: number;
  defaultPaperSize: PaperSize;
  scheduledBackupsEnabled: boolean;
  backupRetentionCount: number;
  // V2 ATS settings
  atsThreshold: number;
  atsMaxRefinementPasses: number;
  atsMinImprovementDelta: number;
  atsAutoRefineOnTailor: boolean;
  atsEnableLocalEmbeddings: boolean;
  atsLocalEmbeddingModelDownloaded: boolean;
  atsEnableHiringAgentRubric: boolean;
  atsHiringAgentCommand: string;
  // V2 Discovery settings
  discoveryDefaultRegion: string;
  discoveryWorkplaceTypes: WorkplaceOption[];
  discoveryPromotionMode: "auto_enable" | "review_queue";
  discoveryDefaultIntervalMinutes: number;
  discoveryMaxNewSourcesPerScan: number;
  discoveryMaxAutoSourcesTotal: number;
  discoveryResolveOriginalCareerPage: boolean;
  // V2 MCP settings
  mcpHttpEnabled: boolean;
  mcpHttpPort: number;
  // V2 follow-up rules
  followupAppliedStaleDays: number;
  followupReadyStaleDays: number;
}

interface McpStatusInfo {
  serverName: string;
  serverVersion: string;
  httpEnabled: boolean;
  httpPort: number;
  httpEndpoint: string;
  tokenConfigured: boolean;
  tokenPreview: string | null;
  tokenPathRedacted: string;
  tokenUpdatedAt: string | null;
  stdioSnippet: unknown;
}

interface McpToolRunItem {
  id: string;
  toolName: string;
  transport: "stdio" | "http";
  status: "succeeded" | "failed" | "rejected";
  errorCode: string | null;
  durationMs: number | null;
  createdAt: string;
}

interface BackgroundTaskItem {
  id: string;
  taskType: string;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  progressStage?: string | null;
  progressPercent?: number | null;
  cancelRequestedAt?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  createdAt?: string;
  updatedAt?: string;
  completedAt?: string | null;
}

interface AiTestResult {
  ok: boolean;
  provider?: string;
  model?: string;
  latencyMs?: number;
  message: string;
}

type LocalEmbeddingState = "ready" | "not_downloaded" | "tfidf_fallback";

interface LocalEmbeddingStatusInfo {
  state: LocalEmbeddingState;
  enabled: boolean;
  downloaded: boolean;
  modelPresent: boolean;
  packageInstalled: boolean;
  modelId: string;
  modelDirLabel: string;
}

interface HiringAgentProbeResult {
  ok: boolean;
  command?: string;
  executable?: string;
  message: string;
  probe?: {
    flag: string;
    exitCode: number | null;
    signal: string | null;
    timedOut: boolean;
    stdoutPreview: string;
    stderrPreview: string;
  };
}

const DEFAULT_FORM: SettingsFormState = {
  aiProvider: "none",
  aiModel: "",
  aiCliCommand: "",
  aiCliArgsTemplate: "",
  aiBaseUrl: "",
  aiTemperature: 0.2,
  dataSharingConsent: false,
  maxJobsPerAnalysisAction: 10,
  dailyAnalysisBudget: 25,
  defaultPaperSize: "A4",
  scheduledBackupsEnabled: false,
  backupRetentionCount: 10,
  atsThreshold: 78,
  atsMaxRefinementPasses: 3,
  atsMinImprovementDelta: 2,
  atsAutoRefineOnTailor: true,
  atsEnableLocalEmbeddings: true,
  atsLocalEmbeddingModelDownloaded: false,
  atsEnableHiringAgentRubric: true,
  atsHiringAgentCommand: "",
  discoveryDefaultRegion: "India + Remote",
  discoveryWorkplaceTypes: ["remote", "hybrid", "onsite"],
  discoveryPromotionMode: "auto_enable",
  discoveryDefaultIntervalMinutes: 1440,
  discoveryMaxNewSourcesPerScan: 15,
  discoveryMaxAutoSourcesTotal: 100,
  discoveryResolveOriginalCareerPage: true,
  mcpHttpEnabled: false,
  mcpHttpPort: 3105,
  followupAppliedStaleDays: 7,
  followupReadyStaleDays: 3,
};

const AI_PRESETS: Array<{
  value: AiProviderPreset;
  label: string;
  binary?: string;
  description: string;
  modelPlaceholder: string;
}> = [
  {
    value: "none",
    label: "None / No-AI Mode",
    description:
      "Deterministic parsing, matching, resume editing, and DOCX/PDF exports without invoking any LLM.",
    modelPlaceholder: "Not used in No-AI mode",
  },
  {
    value: "claude",
    label: "Claude Code (claude)",
    binary: "claude",
    description: "Uses your local authenticated `claude` CLI binary.",
    modelPlaceholder: "sonnet, opus, or full model ID",
  },
  {
    value: "codex",
    label: "Codex (codex)",
    binary: "codex",
    description: "Uses your local authenticated `codex` CLI binary.",
    modelPlaceholder: "gpt-5.4 or preferred Codex model",
  },
  {
    value: "opencode",
    label: "OpenCode (opencode)",
    binary: "opencode",
    description: "Runs your local `opencode` CLI headlessly in the background.",
    modelPlaceholder: "opencode-go/deepseek-v4.1-flash or provider/model",
  },
  {
    value: "agy",
    label: "Antigravity CLI (agy)",
    binary: "agy",
    description:
      "Runs a standalone headless `agy` CLI binary in the background (never launches desktop apps).",
    modelPlaceholder: "Standalone headless CLI model ID",
  },
  {
    value: "gemini",
    label: "Gemini CLI (gemini)",
    binary: "gemini",
    description: "Uses your local authenticated `gemini` CLI binary.",
    modelPlaceholder: "gemini-2.5-pro or gemini-2.5-flash",
  },
  {
    value: "custom",
    label: "Custom CLI",
    description:
      "Invoke any local CLI executable with an explicit argument template.",
    modelPlaceholder: "Optional model name passed to template",
  },
  {
    value: "openai-compatible",
    label: "Local OpenAI-compatible HTTP",
    description:
      "Connect to a local model server (Ollama, LM Studio, vLLM, llama.cpp) over HTTP.",
    modelPlaceholder: "qwen2.5:14b or local model identifier",
  },
];

function isValidPreset(value: unknown): value is AiProviderPreset {
  return (
    typeof value === "string" &&
    AI_PRESETS.some((preset) => preset.value === value)
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pickString(obj: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string") return val;
  }
  return undefined;
}

function pickNumber(obj: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "number" && Number.isFinite(val)) return val;
  }
  return undefined;
}

function pickBoolean(obj: Record<string, unknown>, keys: string[]): boolean | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "boolean") return val;
  }
  return undefined;
}

function parseSettingsPayload(payload: unknown): {
  form: SettingsFormState;
  cliAvailability: Record<string, CliAvailabilityEntry>;
} {
  const root = asRecord(payload) ?? {};
  const settings = asRecord(root.settings) ?? root;
  const ai = asRecord(settings.ai) ?? settings;
  const resume = asRecord(settings.resume) ?? settings;
  const backup = asRecord(settings.backup) ?? settings;
  const ats = asRecord(settings.ats) ?? {};
  const discovery = asRecord(settings.discovery) ?? {};
  const mcp = asRecord(settings.mcp) ?? {};
  const followup = asRecord(settings.followup) ?? {};

  const rawProvider = pickString(ai, ["provider", "aiProvider", "ai_provider"]);
  const rawPaper = pickString(resume, [
    "defaultPaperSize",
    "paperSize",
    "default_paper_size",
  ]);
  const rawWorkplaces = Array.isArray(discovery.defaultWorkplaceTypes)
    ? discovery.defaultWorkplaceTypes.filter(
        (w): w is WorkplaceOption =>
          w === "remote" ||
          w === "hybrid" ||
          w === "onsite" ||
          w === "unspecified"
      )
    : [];
  const rawPromotion = pickString(discovery, ["promotionMode"]);

  const form: SettingsFormState = {
    aiProvider: isValidPreset(rawProvider) ? rawProvider : "none",
    aiModel: pickString(ai, ["model", "aiModel", "ai_model"]) ?? "",
    aiCliCommand:
      pickString(ai, ["cliCommand", "aiCliCommand", "ai_cli_command"]) ?? "",
    aiCliArgsTemplate:
      pickString(ai, [
        "cliArgsTemplate",
        "aiCliArgsTemplate",
        "ai_cli_args_template",
      ]) ?? "",
    aiBaseUrl: pickString(ai, ["baseUrl", "aiBaseUrl", "ai_base_url"]) ?? "",
    aiTemperature:
      pickNumber(ai, ["temperature", "aiTemperature", "ai_temperature"]) ?? 0.2,
    dataSharingConsent:
      pickBoolean(ai, [
        "dataSharingAccepted",
        "dataSharingConsent",
        "data_sharing_consent",
      ]) ?? false,
    maxJobsPerAnalysisAction:
      pickNumber(ai, [
        "actionAnalysisCap",
        "maxJobsPerAction",
        "maxJobsPerAnalysisAction",
        "max_jobs_per_analysis_action",
      ]) ?? 10,
    dailyAnalysisBudget:
      pickNumber(ai, [
        "dailyAnalysisCap",
        "dailyAnalysisBudget",
        "dailyBudget",
        "daily_analysis_budget",
      ]) ?? 25,
    defaultPaperSize: rawPaper === "Letter" ? "Letter" : "A4",
    scheduledBackupsEnabled:
      pickBoolean(settings, [
        "scheduledBackupsEnabled",
        "scheduledEnabled",
        "scheduled_backups_enabled",
      ]) ??
      pickBoolean(backup, [
        "scheduledEnabled",
        "scheduledBackupsEnabled",
        "scheduled_backups_enabled",
      ]) ??
      false,
    backupRetentionCount:
      pickNumber(settings, [
        "backupRetentionCount",
        "retentionCount",
        "backup_retention_count",
      ]) ??
      pickNumber(backup, [
        "retentionCount",
        "backupRetentionCount",
        "backup_retention_count",
      ]) ??
      10,
    atsThreshold: pickNumber(ats, ["threshold"]) ?? 78,
    atsMaxRefinementPasses: pickNumber(ats, ["maxRefinementPasses"]) ?? 3,
    atsMinImprovementDelta: pickNumber(ats, ["minImprovementDelta"]) ?? 2,
    atsAutoRefineOnTailor: pickBoolean(ats, ["autoRefineOnTailor"]) ?? true,
    atsEnableLocalEmbeddings: pickBoolean(ats, ["enableLocalEmbeddings"]) ?? true,
    atsLocalEmbeddingModelDownloaded:
      pickBoolean(ats, ["localEmbeddingModelDownloaded"]) ?? false,
    atsEnableHiringAgentRubric:
      pickBoolean(ats, ["enableHiringAgentRubric"]) ?? true,
    atsHiringAgentCommand: pickString(ats, ["hiringAgentCommand"]) ?? "",
    discoveryDefaultRegion:
      pickString(discovery, ["defaultRegion"]) ?? "India + Remote",
    discoveryWorkplaceTypes:
      rawWorkplaces.length > 0 ? rawWorkplaces : ["remote", "hybrid", "onsite"],
    discoveryPromotionMode:
      rawPromotion === "review_queue" ? "review_queue" : "auto_enable",
    discoveryDefaultIntervalMinutes:
      pickNumber(discovery, ["defaultIntervalMinutes"]) ?? 1440,
    discoveryMaxNewSourcesPerScan:
      pickNumber(discovery, ["maxNewSourcesPerScan"]) ?? 15,
    discoveryMaxAutoSourcesTotal:
      pickNumber(discovery, ["maxAutoSourcesTotal"]) ?? 100,
    discoveryResolveOriginalCareerPage:
      pickBoolean(discovery, ["resolveOriginalCareerPage"]) ?? true,
    mcpHttpEnabled: pickBoolean(mcp, ["httpEnabled"]) ?? false,
    mcpHttpPort: pickNumber(mcp, ["httpPort"]) ?? 3105,
    followupAppliedStaleDays:
      pickNumber(followup, ["appliedStaleDays"]) ?? 7,
    followupReadyStaleDays: pickNumber(followup, ["readyStaleDays"]) ?? 3,
  };

  const cliAvailability: Record<string, CliAvailabilityEntry> = {};
  if (Array.isArray(root.detectedClis)) {
    for (const entry of root.detectedClis) {
      const rec = asRecord(entry);
      const provider = rec
        ? pickString(rec, ["id", "provider"]) ?? null
        : null;
      if (provider && typeof rec?.available === "boolean") {
        cliAvailability[provider] = {
          available: rec.available,
          command: typeof rec.command === "string" ? rec.command : undefined,
          version: typeof rec.resolvedPath === "string" ? rec.resolvedPath : undefined,
        };
      }
    }
  } else {
    const rawAvailability =
      asRecord(root.cliAvailability) ??
      asRecord(root.detectedClis) ??
      asRecord(root.cliDetection) ??
      asRecord(ai.cliAvailability);

    if (rawAvailability) {
      for (const [key, val] of Object.entries(rawAvailability)) {
        if (typeof val === "boolean") {
          cliAvailability[key] = { available: val };
        } else {
          const entry = asRecord(val);
          if (entry && typeof entry.available === "boolean") {
            cliAvailability[key] = {
              available: entry.available,
              command: typeof entry.command === "string" ? entry.command : undefined,
              version: typeof entry.version === "string" ? entry.version : undefined,
            };
          }
        }
      }
    }
  }

  return { form, cliAvailability };
}

function taskStatusTone(
  status: BackgroundTaskItem["status"]
): "neutral" | "accent" | "warning" | "danger" {
  switch (status) {
    case "succeeded":
      return "accent";
    case "running":
    case "queued":
      return "neutral";
    case "cancelled":
      return "warning";
    case "failed":
      return "danger";
  }
}

function formatDiagnosticValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number" || typeof value === "string") return String(value);
  return JSON.stringify(value);
}

/**
 * Settings workbench covering AI CLI configuration (zero API keys),
 * resume/backup defaults, redacted diagnostics, and live background task monitoring.
 */
const ADZUNA_COUNTRY_OPTIONS = [
  { value: "in", label: "India (in)" },
  { value: "us", label: "United States (us)" },
  { value: "gb", label: "United Kingdom (gb)" },
  { value: "de", label: "Germany (de)" },
  { value: "fr", label: "France (fr)" },
  { value: "nl", label: "Netherlands (nl)" },
  { value: "au", label: "Australia (au)" },
  { value: "ca", label: "Canada (ca)" },
  { value: "sg", label: "Singapore (sg)" },
  { value: "br", label: "Brazil (br)" },
] as const;

/**
 * Local Adzuna credential card. Keys stay in the local SQLite database and are
 * only ever returned masked. A free Adzuna developer app is required.
 */
function AdzunaIntegrationCard() {
  const { toast } = useToast();
  const [status, setStatus] = React.useState<AdzunaCredentialStatus | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [appId, setAppId] = React.useState("");
  const [appKey, setAppKey] = React.useState("");
  const [country, setCountry] = React.useState("in");
  const [saving, setSaving] = React.useState(false);
  const [testing, setTesting] = React.useState(false);
  const [testMessage, setTestMessage] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    getAdzunaStatus()
      .then((next) => {
        if (!active) return;
        setStatus(next);
        setCountry(next.country || "in");
      })
      .catch(() => {
        if (active) setStatus(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!appId.trim() || !appKey.trim()) {
      toast({
        title: "Adzuna credentials required",
        description: "Enter both the app ID and app key from your Adzuna app.",
        tone: "warning",
      });
      return;
    }
    setSaving(true);
    setTestMessage(null);
    try {
      const next = await saveAdzunaCredentials({ appId, appKey, country });
      setStatus(next);
      setAppId("");
      setAppKey("");
      toast({
        title: "Adzuna credentials saved",
        description: `Country: ${next.country.toUpperCase()}. Run a discovery scan to use Adzuna.`,
        tone: "accent",
      });
    } catch (err) {
      toast({
        title: "Could not save Adzuna credentials",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestMessage(null);
    try {
      const result = await testAdzunaCredentials({
        appId: appId.trim() || undefined,
        appKey: appKey.trim() || undefined,
        country,
      });
      setTestMessage(result.message);
      toast({
        title: result.ok ? "Adzuna connected" : "Adzuna test failed",
        description: result.message,
        tone: result.ok ? "accent" : "warning",
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Request failed.";
      setTestMessage(message);
      toast({
        title: "Adzuna test failed",
        description: message,
        tone: "danger",
      });
    } finally {
      setTesting(false);
    }
  };

  const handleClear = async () => {
    try {
      const next = await clearAdzunaCredentials();
      setStatus(next);
      setAppId("");
      setAppKey("");
      setTestMessage(null);
      toast({ title: "Adzuna credentials cleared", tone: "neutral" });
    } catch (err) {
      toast({
        title: "Could not clear Adzuna credentials",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    }
  };

  return (
    <section className="space-y-4 rounded-[8px] border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 text-[15px] font-semibold text-[var(--text-primary)]">
            <KeyRound className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
            Adzuna API (India &amp; remote coverage)
          </h3>
          <p className="mt-1 max-w-2xl text-[13px] text-[var(--text-secondary)]">
            Adzuna is a discovery provider, not a job source. Discovery scans use
            it only when credentials are configured. A free Adzuna developer API
            key is required — create one at{" "}
            <a
              href="https://developer.adzuna.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-[var(--accent)] hover:underline"
            >
              developer.adzuna.com
            </a>
            .
          </p>
        </div>
        {loading ? (
          <Skeleton className="h-6 w-24" />
        ) : status?.configured ? (
          <Badge tone="accent">Configured · {status.country.toUpperCase()}</Badge>
        ) : (
          <Badge tone="neutral">Not configured</Badge>
        )}
      </div>

      {status?.configured ? (
        <div className="flex flex-wrap items-center gap-3 rounded-[6px] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2 text-[12px] text-[var(--text-secondary)]">
          <span className="font-data">App ID: {status.appIdMasked}</span>
          <span className="font-data">App key: {status.appKeyMasked}</span>
          <Button
            variant="ghost"
            size="sm"
            className="text-[var(--danger)] hover:bg-[#F8EAE8] hover:text-[var(--danger)]"
            onClick={() => void handleClear()}
          >
            Remove credentials
          </Button>
        </div>
      ) : null}

      <form onSubmit={handleSave} className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label
            htmlFor="adzuna-app-id"
            className="block text-[12px] font-medium text-[var(--text-secondary)]"
          >
            App ID
          </label>
          <Input
            id="adzuna-app-id"
            value={appId}
            onChange={(event) => setAppId(event.target.value)}
            placeholder={status?.configured ? "Enter a new app ID to replace" : "Adzuna app ID"}
            autoComplete="off"
            className="font-data"
          />
        </div>
        <div className="space-y-1.5">
          <label
            htmlFor="adzuna-app-key"
            className="block text-[12px] font-medium text-[var(--text-secondary)]"
          >
            App key
          </label>
          <Input
            id="adzuna-app-key"
            type="password"
            value={appKey}
            onChange={(event) => setAppKey(event.target.value)}
            placeholder={status?.configured ? "Enter a new app key to replace" : "Adzuna app key"}
            autoComplete="off"
            className="font-data"
          />
        </div>
        <div className="space-y-1.5">
          <label
            htmlFor="adzuna-country"
            className="block text-[12px] font-medium text-[var(--text-secondary)]"
          >
            Search country
          </label>
          <Select value={country} onValueChange={setCountry}>
            <SelectTrigger id="adzuna-country">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ADZUNA_COUNTRY_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-end gap-2">
          <Button type="submit" variant="primary" size="md" loading={saving}>
            Save credentials
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="md"
            loading={testing}
            onClick={() => void handleTest()}
          >
            Test connection
          </Button>
        </div>
      </form>

      {testMessage ? (
        <p className="rounded-[6px] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2 text-[12px] text-[var(--text-secondary)]">
          {testMessage}
        </p>
      ) : null}
    </section>
  );
}

export function SettingsWorkbench({
  initialTab,
}: {
  initialTab?: string | null;
} = {}) {
  const { toast } = useToast();
  const { subscribe, broadcastUnavailable, connectionState } = useSse();

  const [activeTab, setActiveTab] = React.useState<string>(() => {
    const allowed = [
      "ai",
      "ats-discovery",
      "mcp",
      "sources",
      "defaults",
      "diagnostics",
    ];
    return initialTab && allowed.includes(initialTab) ? initialTab : "ai";
  });

  const [form, setForm] = React.useState<SettingsFormState>(DEFAULT_FORM);
  const [savedDailyBudget, setSavedDailyBudget] = React.useState<number>(25);
  const [budgetOverrideConfirmed, setBudgetOverrideConfirmed] = React.useState(false);
  const [cliAvailability, setCliAvailability] = React.useState<
    Record<string, CliAvailabilityEntry>
  >({});

  const [settingsLoading, setSettingsLoading] = React.useState(true);
  const [settingsLoaded, setSettingsLoaded] = React.useState(false);
  const [settingsUnavailable, setSettingsUnavailable] = React.useState<string | null>(
    null
  );
  const [savingSettings, setSavingSettings] = React.useState(false);
  const [workspaceReloadNonce, setWorkspaceReloadNonce] = React.useState(0);

  const [testingAi, setTestingAi] = React.useState(false);
  const [aiTestResult, setAiTestResult] = React.useState<AiTestResult | null>(null);

  const [embeddingStatus, setEmbeddingStatus] =
    React.useState<LocalEmbeddingStatusInfo | null>(null);
  const [embeddingStatusLoading, setEmbeddingStatusLoading] =
    React.useState(true);
  const [downloadingEmbeddings, setDownloadingEmbeddings] =
    React.useState(false);

  const [testingHiringAgent, setTestingHiringAgent] = React.useState(false);
  const [hiringAgentResult, setHiringAgentResult] =
    React.useState<HiringAgentProbeResult | null>(null);
  const [hiringAgentDrafts, setHiringAgentDrafts] = React.useState<
    Array<{ id: string; title: string; companyName: string }>
  >([]);
  const [hiringAgentDraftId, setHiringAgentDraftId] = React.useState("");
  const [runningHiringAgent, setRunningHiringAgent] = React.useState(false);
  const [hiringAgentRunResult, setHiringAgentRunResult] = React.useState<{
    ok: boolean;
    pdf?: {
      fileName: string;
      paperSize: string;
      bytes: number;
    };
    result?: {
      exitCode: number | null;
      signal: string | null;
      timedOut: boolean;
      stdout: string;
      stderr: string;
      errorCode: string | null;
    };
    error?: { code?: string; message?: string };
  } | null>(null);

  const [confirmingBackup, setConfirmingBackup] = React.useState(false);
  const [runningBackup, setRunningBackup] = React.useState(false);
  const [backupRefreshTrigger, setBackupRefreshTrigger] = React.useState(0);

  const [diagnostics, setDiagnostics] = React.useState<Record<string, unknown> | null>(
    null
  );
  const [diagnosticsLoading, setDiagnosticsLoading] = React.useState(true);
  const [diagnosticsError, setDiagnosticsError] = React.useState<string | null>(null);
  const [legacyCleanupPreview, setLegacyCleanupPreview] = React.useState<{
    searchProfileName: string;
    irrelevantDiscoveredJobCount: number;
    duplicateAnswerCount: number;
    irrelevantDiscoveredJobs: Array<{
      jobId: string;
      title: string;
      companyName: string;
    }>;
  } | null>(null);
  const [legacyCleanupLoading, setLegacyCleanupLoading] = React.useState(false);
  const [legacyCleanupResult, setLegacyCleanupResult] = React.useState<{
    dismissedJobCount: number;
    deletedAnswerCount: number;
  } | null>(null);

  const [tasks, setTasks] = React.useState<BackgroundTaskItem[]>([]);
  const [tasksLoading, setTasksLoading] = React.useState(true);
  const [tasksError, setTasksError] = React.useState<string | null>(null);
  const [cancellingTaskId, setCancellingTaskId] = React.useState<string | null>(null);

  const [mcpStatus, setMcpStatus] = React.useState<McpStatusInfo | null>(null);
  const [mcpLogs, setMcpLogs] = React.useState<McpToolRunItem[]>([]);
  const [mcpLoading, setMcpLoading] = React.useState(true);
  const [rotatingToken, setRotatingToken] = React.useState(false);
  const [freshRotatedToken, setFreshRotatedToken] = React.useState<string | null>(
    null
  );

  const fetchSettingsRequest = React.useCallback(async () => {
    try {
      const response = await fetch("/api/settings", {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if (!response.ok) {
        return {
          unavailable: `Settings API returned HTTP ${response.status}. Defaults shown below.`,
          parsed: null,
        };
      }
      const data: unknown = await response.json();
      return {
        unavailable: null,
        parsed: parseSettingsPayload(data),
      };
    } catch {
      return {
        unavailable: "Settings API is not reachable yet. Defaults shown below.",
        parsed: null,
      };
    }
  }, []);

  const fetchEmbeddingStatusRequest = React.useCallback(async () => {
    try {
      const response = await fetch("/api/settings/embeddings/status", {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      if (!response.ok) return null;
      const data = asRecord(await response.json().catch(() => null));
      const status = asRecord(data?.status);
      if (!status) return null;
      const state = pickString(status, ["state"]);
      return {
        state:
          state === "ready"
            ? "ready"
            : state === "tfidf_fallback"
              ? "tfidf_fallback"
              : "not_downloaded",
        enabled: pickBoolean(status, ["enabled"]) ?? false,
        downloaded: pickBoolean(status, ["downloaded"]) ?? false,
        modelPresent: pickBoolean(status, ["modelPresent"]) ?? false,
        packageInstalled: pickBoolean(status, ["packageInstalled"]) ?? false,
        modelId: pickString(status, ["modelId"]) ?? "Xenova/bge-small-en-v1.5",
        modelDirLabel:
          pickString(status, ["modelDirLabel"]) ?? "APP_DATA_DIR/runtime/models",
      } satisfies LocalEmbeddingStatusInfo;
    } catch {
      return null;
    }
  }, []);

  const loadEmbeddingStatus = React.useCallback(async () => {
    setEmbeddingStatusLoading(true);
    const status = await fetchEmbeddingStatusRequest();
    if (status) setEmbeddingStatus(status);
    setEmbeddingStatusLoading(false);
  }, [fetchEmbeddingStatusRequest]);

  const fetchDiagnosticsRequest = React.useCallback(async () => {
    try {
      const response = await fetch("/api/diagnostics", {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if (!response.ok) {
        return {
          error: `Diagnostics endpoint returned HTTP ${response.status}.`,
          data: null,
        };
      }
      const data: unknown = await response.json();
      const rec = asRecord(data);
      const diag = rec && asRecord(rec.diagnostics) ? asRecord(rec.diagnostics) : rec;
      return {
        error: null,
        data: diag ?? { report: data },
      };
    } catch {
      return {
        error: "Diagnostics endpoint is not reachable yet.",
        data: null,
      };
    }
  }, []);

  const fetchTasksRequest = React.useCallback(async () => {
    try {
      const response = await fetch("/api/tasks?limit=20", {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if (!response.ok) {
        return {
          error: `Tasks endpoint returned HTTP ${response.status}.`,
          items: null,
        };
      }
      const data: unknown = await response.json();
      const raw = Array.isArray(data)
        ? data
        : data &&
            typeof data === "object" &&
            Array.isArray((data as { items?: unknown }).items)
          ? (data as { items: unknown[] }).items
          : data &&
              typeof data === "object" &&
              Array.isArray((data as { tasks?: unknown }).tasks)
            ? (data as { tasks: unknown[] }).tasks
            : [];

      const parsed: BackgroundTaskItem[] = raw.filter(
        (item): item is BackgroundTaskItem =>
          Boolean(
            item &&
              typeof item === "object" &&
              typeof (item as { id?: unknown }).id === "string" &&
              typeof (item as { taskType?: unknown }).taskType === "string" &&
              typeof (item as { status?: unknown }).status === "string"
          )
      );
      return {
        error: null,
        items: parsed,
      };
    } catch {
      return {
        error: "Tasks endpoint is not reachable yet.",
        items: null,
      };
    }
  }, []);

  const applyDiagnosticsResult = React.useCallback(
    (result: { error: string | null; data: Record<string, unknown> | null }) => {
      setDiagnosticsError(result.error);
      setDiagnostics(result.data);
      setDiagnosticsLoading(false);
    },
    []
  );

  const applyTasksResult = React.useCallback(
    (result: { error: string | null; items: BackgroundTaskItem[] | null }) => {
      setTasksError(result.error);
      if (result.items !== null) {
        setTasks(result.items);
      }
      setTasksLoading(false);
    },
    []
  );

  const loadDiagnostics = React.useCallback(async () => {
    setDiagnosticsLoading(true);
    setDiagnosticsError(null);
    const result = await fetchDiagnosticsRequest();
    applyDiagnosticsResult(result);
  }, [applyDiagnosticsResult, fetchDiagnosticsRequest]);

  const loadLegacyCleanupPreview = React.useCallback(async () => {
    setLegacyCleanupLoading(true);
    try {
      const response = await fetch("/api/maintenance/cleanup-legacy", {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      const data = (await response.json().catch(() => null)) as
        | { ok?: boolean; preview?: typeof legacyCleanupPreview }
        | null;
      if (!response.ok || !data?.preview) {
        throw new Error(
          `Cleanup preview failed (HTTP ${response.status}).`
        );
      }
      setLegacyCleanupPreview(data.preview);
    } catch (err) {
      toast({
        title: "Could not preview legacy cleanup",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setLegacyCleanupLoading(false);
    }
  }, [toast]);

  const applyLegacyCleanupAction = React.useCallback(async () => {
    setLegacyCleanupLoading(true);
    try {
      const response = await fetch("/api/maintenance/cleanup-legacy", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({}),
      });
      const data = (await response.json().catch(() => null)) as
        | {
            ok?: boolean;
            result?: {
              dismissedJobCount: number;
              deletedAnswerCount: number;
            };
            error?: { message?: string };
          }
        | null;
      if (!response.ok || !data?.result) {
        throw new Error(
          data?.error?.message ??
            `Cleanup failed (HTTP ${response.status}).`
        );
      }
      setLegacyCleanupResult({
        dismissedJobCount: data.result.dismissedJobCount,
        deletedAnswerCount: data.result.deletedAnswerCount,
      });
      toast({
        title: "Legacy data cleaned",
        description: `${data.result.dismissedJobCount} discovered job(s) dismissed · ${data.result.deletedAnswerCount} duplicate answer(s) removed.`,
        tone: "accent",
      });
      await loadLegacyCleanupPreview();
    } catch (err) {
      toast({
        title: "Could not clean legacy data",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setLegacyCleanupLoading(false);
    }
  }, [loadLegacyCleanupPreview, toast]);

  const applySettingsResult = React.useCallback(
    (res: Awaited<ReturnType<typeof fetchSettingsRequest>>) => {
      setSettingsUnavailable(res.unavailable);
      if (res.parsed) {
        setForm(res.parsed.form);
        setSavedDailyBudget(res.parsed.form.dailyAnalysisBudget);
        setCliAvailability(res.parsed.cliAvailability);
        setBudgetOverrideConfirmed(res.parsed.form.dailyAnalysisBudget > 25);
        setSettingsLoaded(true);
      } else {
        // A failed load must not look like successfully loaded defaults: keep
        // saves disabled so defaults cannot overwrite persisted settings.
        setSettingsLoaded(false);
      }
      setSettingsLoading(false);
    },
    []
  );

  const loadTasks = React.useCallback(async () => {
    setTasksError(null);
    const result = await fetchTasksRequest();
    applyTasksResult(result);
  }, [applyTasksResult, fetchTasksRequest]);

  const fetchMcpDataRequest = React.useCallback(async () => {
    try {
      const [statusRes, logsRes] = await Promise.all([
        fetch("/api/mcp/status", { cache: "no-store" }),
        fetch("/api/mcp/logs?limit=30", { cache: "no-store" }),
      ]);
      let nextStatus: McpStatusInfo | null = null;
      let nextLogs: McpToolRunItem[] | null = null;
      if (statusRes.ok) {
        const statusJson = asRecord(await statusRes.json().catch(() => null));
        const st = asRecord(statusJson?.status);
        if (st) {
          nextStatus = {
            serverName: String(st.serverName ?? "personal-job-copilot"),
            serverVersion: String(st.serverVersion ?? "2.0.0"),
            httpEnabled: Boolean(st.httpEnabled),
            httpPort: typeof st.httpPort === "number" ? st.httpPort : 3105,
            httpEndpoint: String(st.httpEndpoint ?? "http://127.0.0.1:3105/mcp"),
            tokenConfigured: Boolean(st.tokenConfigured),
            tokenPreview:
              typeof st.tokenPreview === "string" ? st.tokenPreview : null,
            tokenPathRedacted: String(
              st.tokenPathRedacted ?? "APP_DATA_DIR/secrets/mcp.token"
            ),
            tokenUpdatedAt:
              typeof st.tokenUpdatedAt === "string" ? st.tokenUpdatedAt : null,
            stdioSnippet: st.stdioSnippet ?? {},
          };
        }
      }
      if (logsRes.ok) {
        const logsJson = asRecord(await logsRes.json().catch(() => null));
        const items = Array.isArray(logsJson?.items) ? logsJson.items : [];
        nextLogs = items.filter(
          (item): item is McpToolRunItem =>
            Boolean(
              item &&
                typeof item === "object" &&
                typeof (item as { id?: unknown }).id === "string" &&
                typeof (item as { toolName?: unknown }).toolName === "string"
            )
        );
      }
      return { status: nextStatus, logs: nextLogs };
    } catch {
      return { status: null, logs: null };
    }
  }, []);

  const applyMcpDataResult = React.useCallback(
    (res: Awaited<ReturnType<typeof fetchMcpDataRequest>>) => {
      if (res.status) setMcpStatus(res.status);
      if (res.logs) setMcpLogs(res.logs);
      setMcpLoading(false);
    },
    []
  );

  const loadMcpData = React.useCallback(async () => {
    setMcpLoading(true);
    const res = await fetchMcpDataRequest();
    applyMcpDataResult(res);
  }, [applyMcpDataResult, fetchMcpDataRequest]);

  React.useEffect(() => {
    let active = true;

    void fetchSettingsRequest().then((res) => {
      if (!active) return;
      applySettingsResult(res);
    });

    void fetchEmbeddingStatusRequest().then((status) => {
      if (!active) return;
      if (status) setEmbeddingStatus(status);
      setEmbeddingStatusLoading(false);
    });

    void fetchDiagnosticsRequest().then((res) => {
      if (!active) return;
      applyDiagnosticsResult(res);
    });

    void fetchTasksRequest().then((res) => {
      if (!active) return;
      applyTasksResult(res);
    });

    void fetchMcpDataRequest().then((res) => {
      if (!active) return;
      applyMcpDataResult(res);
    });

    return () => {
      active = false;
    };
  }, [
    applyDiagnosticsResult,
    applyMcpDataResult,
    applySettingsResult,
    applyTasksResult,
    fetchDiagnosticsRequest,
    fetchEmbeddingStatusRequest,
    fetchMcpDataRequest,
    fetchSettingsRequest,
    fetchTasksRequest,
  ]);

  // Refresh recent tasks when SSE delivers task events, reset, or 30s paused fallback poll.
  React.useEffect(() => {
    return subscribe((msg) => {
      if (
        msg.kind === "reset" ||
        msg.kind === "poll" ||
        (msg.kind === "event" && msg.event.eventType.startsWith("task."))
      ) {
        void loadTasks();
      }
    });
  }, [loadTasks, subscribe]);

  const requiresBudgetConfirmation =
    form.dailyAnalysisBudget > 25 &&
    form.dailyAnalysisBudget !== savedDailyBudget &&
    !budgetOverrideConfirmed;

  const handleSaveSettings = async (
    section: "ai" | "defaults" | "ats" | "discovery" | "mcp" | "followup"
  ) => {
    if (!settingsLoaded) {
      toast({
        title: "Settings not loaded",
        description:
          "Wait for the current settings to load before saving so defaults cannot overwrite them.",
        tone: "warning",
      });
      return;
    }
    if (section === "ai") {
      if (
        !Number.isFinite(form.dailyAnalysisBudget) ||
        form.dailyAnalysisBudget < 1
      ) {
        toast({
          title: "Invalid daily analysis budget",
          description: "Daily analysis cap must be at least 1.",
          tone: "warning",
        });
        return;
      }
      if (requiresBudgetConfirmation) {
        toast({
          title: "Confirmation required",
          description:
            "Acknowledge the daily analysis budget warning before raising the cap above 25.",
          tone: "warning",
        });
        return;
      }
    }

    setSavingSettings(true);
    try {
      let payload: Record<string, unknown>;
      let savedAiDailyCap: number | null = null;

      switch (section) {
        case "ai": {
          const dailyCap = Math.round(form.dailyAnalysisBudget);
          const actionCap = Math.max(
            1,
            Math.round(
              Number.isFinite(form.maxJobsPerAnalysisAction) &&
                form.maxJobsPerAnalysisAction >= 1
                ? form.maxJobsPerAnalysisAction
                : 10
            )
          );
          savedAiDailyCap = dailyCap;
          payload = {
            ai: {
              provider: form.aiProvider,
              model: form.aiModel.trim(),
              cliCommand: form.aiCliCommand.trim(),
              cliArgsTemplate: form.aiCliArgsTemplate.trim(),
              baseUrl: form.aiBaseUrl.trim(),
              temperature: Number.isFinite(form.aiTemperature)
                ? form.aiTemperature
                : 0.2,
              dataSharingAccepted: form.dataSharingConsent,
              actionAnalysisCap: actionCap,
              dailyAnalysisCap: dailyCap,
            },
          };
          break;
        }
        case "defaults": {
          payload = {
            defaultPaperSize: form.defaultPaperSize,
            scheduledBackupsEnabled: form.scheduledBackupsEnabled,
            backupRetentionCount: Math.max(
              1,
              Math.round(form.backupRetentionCount || 10)
            ),
          };
          break;
        }
        case "ats": {
          payload = {
            ats: {
              threshold: Math.min(
                95,
                Math.max(50, Math.round(form.atsThreshold || 78))
              ),
              maxRefinementPasses: Math.min(
                5,
                Math.max(1, Math.round(form.atsMaxRefinementPasses || 3))
              ),
              minImprovementDelta: Math.min(
                10,
                Math.max(1, Math.round(form.atsMinImprovementDelta || 2))
              ),
              autoRefineOnTailor: form.atsAutoRefineOnTailor,
              enableLocalEmbeddings: form.atsEnableLocalEmbeddings,
              enableHiringAgentRubric: form.atsEnableHiringAgentRubric,
              hiringAgentCommand: form.atsHiringAgentCommand.trim(),
            },
          };
          break;
        }
        case "discovery": {
          payload = {
            discovery: {
              defaultRegion:
                form.discoveryDefaultRegion.trim() || "India + Remote",
              defaultWorkplaceTypes:
                form.discoveryWorkplaceTypes.length > 0
                  ? form.discoveryWorkplaceTypes
                  : ["remote"],
              promotionMode: form.discoveryPromotionMode,
              defaultIntervalMinutes: Math.min(
                43_200,
                Math.max(
                  15,
                  Math.round(form.discoveryDefaultIntervalMinutes || 1440)
                )
              ),
              maxNewSourcesPerScan: Math.min(
                50,
                Math.max(
                  1,
                  Math.round(form.discoveryMaxNewSourcesPerScan || 15)
                )
              ),
              maxAutoSourcesTotal: Math.min(
                500,
                Math.max(
                  1,
                  Math.round(form.discoveryMaxAutoSourcesTotal || 100)
                )
              ),
              resolveOriginalCareerPage: form.discoveryResolveOriginalCareerPage,
            },
          };
          break;
        }
        case "mcp": {
          payload = {
            mcp: {
              httpEnabled: form.mcpHttpEnabled,
              httpPort: Math.min(
                65535,
                Math.max(1024, Math.round(form.mcpHttpPort || 3105))
              ),
            },
          };
          break;
        }
        case "followup": {
          payload = {
            followup: {
              appliedStaleDays: Math.min(
                90,
                Math.max(
                  1,
                  Math.round(form.followupAppliedStaleDays || 7)
                )
              ),
              readyStaleDays: Math.min(
                90,
                Math.max(1, Math.round(form.followupReadyStaleDays || 3))
              ),
            },
          };
          break;
        }
      }

      const response = await fetch("/api/settings", {
        method: section === "followup" ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const errBody = asRecord(await response.json().catch(() => null));
        const nestedErr = errBody ? asRecord(errBody.error) : null;
        const msg =
          (nestedErr && typeof nestedErr.message === "string" && nestedErr.message) ||
          (errBody && typeof errBody.error === "string" && errBody.error) ||
          `Failed with HTTP ${response.status}`;
        throw new Error(msg);
      }

      if (savedAiDailyCap !== null) {
        setSavedDailyBudget(savedAiDailyCap);
      }
      const sectionLabel: Record<typeof section, string> = {
        ai: "AI provider settings saved",
        defaults: "Workspace defaults saved",
        ats: "ATS engine settings saved",
        discovery: "Discovery settings saved",
        mcp: "MCP server settings saved",
        followup: "Follow-up rules saved",
      };
      toast({
        title: sectionLabel[section],
        tone: "accent",
      });
      void loadDiagnostics();
      if (section === "mcp") {
        void loadMcpData();
      }
      if (section === "ats") {
        void loadEmbeddingStatus();
      }
    } catch (error) {
      toast({
        title: "Could not save settings",
        description:
          error instanceof Error ? error.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleRotateMcpToken = async () => {
    setRotatingToken(true);
    try {
      const response = await fetch("/api/mcp/token/rotate", {
        method: "POST",
        headers: { Accept: "application/json" },
      });
      const body = asRecord(await response.json().catch(() => null));
      if (!response.ok || !body || typeof body.token !== "string") {
        throw new Error(`HTTP ${response.status}`);
      }
      setFreshRotatedToken(body.token);
      toast({
        title: "MCP bearer token rotated",
        description: "Copy the new token below; previous tokens are now invalid.",
        tone: "accent",
      });
      void loadMcpData();
    } catch (err) {
      toast({
        title: "Could not rotate MCP token",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setRotatingToken(false);
    }
  };

  const handleCopyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast({ title: `${label} copied`, tone: "accent" });
    } catch {
      toast({
        title: "Copy failed",
        description: "Clipboard permission was denied.",
        tone: "warning",
      });
    }
  };

  const handleTestAiCli = async () => {
    setTestingAi(true);
    setAiTestResult(null);
    try {
      const response = await fetch("/api/settings/ai-test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: form.aiProvider,
          model: form.aiModel.trim(),
          cliCommand: form.aiCliCommand.trim(),
          cliArgsTemplate: form.aiCliArgsTemplate.trim(),
          baseUrl: form.aiBaseUrl.trim(),
          temperature: form.aiTemperature,
        }),
      });

      const body = asRecord(await response.json().catch(() => null));
      const resObj = (body && asRecord(body.result)) ?? body;

      if (!response.ok || (resObj && resObj.ok === false)) {
        const nestedErr = body ? asRecord(body.error) : null;
        const errorText =
          (resObj && typeof resObj.message === "string" && resObj.message) ||
          (nestedErr && typeof nestedErr.message === "string" && nestedErr.message) ||
          (body && typeof body.error === "string" && body.error) ||
          `AI CLI test failed (HTTP ${response.status}).`;
        setAiTestResult({
          ok: false,
          message: errorText,
        });
        return;
      }

      setAiTestResult({
        ok: true,
        provider:
          (resObj && typeof resObj.provider === "string" && resObj.provider) ||
          form.aiProvider,
        model:
          (resObj && typeof resObj.model === "string" && resObj.model) ||
          form.aiModel ||
          undefined,
        latencyMs:
          resObj && typeof resObj.latencyMs === "number" ? resObj.latencyMs : undefined,
        message:
          (resObj && typeof resObj.message === "string" && resObj.message) ||
          "Local AI CLI responded with valid structured output.",
      });
    } catch {
      setAiTestResult({
        ok: false,
        message:
          "Could not reach POST /api/settings/ai-test. Verify the local server is running.",
      });
    } finally {
      setTestingAi(false);
    }
  };

  const handleDownloadEmbeddings = async () => {
    setDownloadingEmbeddings(true);
    try {
      const response = await fetch("/api/settings/embeddings/download", {
        method: "POST",
        headers: { Accept: "application/json" },
      });
      const body = asRecord(await response.json().catch(() => null));
      if (!response.ok) {
        const nestedErr = body ? asRecord(body.error) : null;
        const msg =
          (nestedErr &&
            typeof nestedErr.message === "string" &&
            nestedErr.message) ||
          (body && typeof body.error === "string" && body.error) ||
          `Download failed with HTTP ${response.status}.`;
        throw new Error(msg);
      }

      setForm((prev) => ({
        ...prev,
        atsLocalEmbeddingModelDownloaded: true,
        atsEnableLocalEmbeddings: true,
      }));
      toast({
        title: "Local embeddings ready",
        description:
          "The ONNX model is downloaded and local semantic scoring is enabled.",
        tone: "accent",
      });
      void loadEmbeddingStatus();
      void loadDiagnostics();
    } catch (error) {
      toast({
        title: "Could not set up local embeddings",
        description:
          error instanceof Error ? error.message : "Request failed.",
        tone: "danger",
      });
      void loadEmbeddingStatus();
    } finally {
      setDownloadingEmbeddings(false);
    }
  };

  const handleTestHiringAgent = async () => {
    setTestingHiringAgent(true);
    setHiringAgentResult(null);
    try {
      const response = await fetch("/api/settings/hiring-agent/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          command: form.atsHiringAgentCommand.trim(),
        }),
      });
      const body = asRecord(await response.json().catch(() => null));
      const probe = body ? asRecord(body.probe) : null;
      const nestedErr = body ? asRecord(body.error) : null;
      const message =
        (body && typeof body.message === "string" && body.message) ||
        (nestedErr &&
          typeof nestedErr.message === "string" &&
          nestedErr.message) ||
        `Hiring-agent probe failed with HTTP ${response.status}.`;

      setHiringAgentResult({
        ok: Boolean(response.ok && body?.ok),
        command:
          body && typeof body.command === "string" ? body.command : undefined,
        executable:
          body && typeof body.executable === "string"
            ? body.executable
            : undefined,
        message,
        probe: probe
          ? {
              flag:
                typeof probe.flag === "string" ? probe.flag : "--version",
              exitCode:
                typeof probe.exitCode === "number" ? probe.exitCode : null,
              signal: typeof probe.signal === "string" ? probe.signal : null,
              timedOut: Boolean(probe.timedOut),
              stdoutPreview:
                typeof probe.stdoutPreview === "string"
                  ? probe.stdoutPreview
                  : "",
              stderrPreview:
                typeof probe.stderrPreview === "string"
                  ? probe.stderrPreview
                  : "",
            }
          : undefined,
      });
    } catch {
      setHiringAgentResult({
        ok: false,
        message:
          "Could not reach POST /api/settings/hiring-agent/test. Verify the local server is running.",
      });
    } finally {
      setTestingHiringAgent(false);
    }
  };

  React.useEffect(() => {
    let active = true;
    fetch("/api/resumes", {
      headers: { Accept: "application/json" },
      cache: "no-store",
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        const rawDrafts = Array.isArray(data.drafts) ? data.drafts : [];
        const drafts = rawDrafts
          .map((item: unknown) => {
            const rec = asRecord(item);
            const id = rec && typeof rec.id === "string" ? rec.id : "";
            const title =
              rec && typeof rec.jobTitle === "string" ? rec.jobTitle : "Resume";
            const companyName =
              rec && typeof rec.companyName === "string"
                ? rec.companyName
                : "";
            return id ? { id, title, companyName } : null;
          })
          .filter(
            (
              d: { id: string; title: string; companyName: string } | null
            ): d is { id: string; title: string; companyName: string } =>
              d !== null
          );
        setHiringAgentDrafts(drafts);
        setHiringAgentDraftId((current) => current || drafts[0]?.id || "");
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const handleRunHiringAgent = async () => {
    if (!hiringAgentDraftId) {
      toast({
        title: "No resume draft selected",
        description: "Create or tailor a resume first.",
        tone: "warning",
      });
      return;
    }
    setRunningHiringAgent(true);
    setHiringAgentRunResult(null);
    try {
      const response = await fetch("/api/settings/hiring-agent/run", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ resumeDraftId: hiringAgentDraftId }),
      });
      const body = asRecord(await response.json().catch(() => null));
      const result = body ? asRecord(body.result) : null;
      const pdf = body ? asRecord(body.pdf) : null;
      const error = body ? asRecord(body.error) : null;
      setHiringAgentRunResult({
        ok: Boolean(response.ok && body?.ok),
        pdf: pdf
          ? {
              fileName:
                typeof pdf.fileName === "string" ? pdf.fileName : "resume.pdf",
              paperSize:
                typeof pdf.paperSize === "string" ? pdf.paperSize : "A4",
              bytes: typeof pdf.bytes === "number" ? pdf.bytes : 0,
            }
          : undefined,
        result: result
          ? {
              exitCode:
                typeof result.exitCode === "number" ? result.exitCode : null,
              signal: typeof result.signal === "string" ? result.signal : null,
              timedOut: Boolean(result.timedOut),
              stdout: typeof result.stdout === "string" ? result.stdout : "",
              stderr: typeof result.stderr === "string" ? result.stderr : "",
              errorCode:
                typeof result.errorCode === "string"
                  ? result.errorCode
                  : null,
            }
          : undefined,
        error: error
          ? {
              code: typeof error.code === "string" ? error.code : undefined,
              message:
                typeof error.message === "string" ? error.message : undefined,
            }
          : undefined,
      });
    } catch (err) {
      setHiringAgentRunResult({
        ok: false,
        error: {
          message:
            err instanceof Error
              ? err.message
              : "Could not reach the hiring-agent runner.",
        },
      });
    } finally {
      setRunningHiringAgent(false);
    }
  };

  const handleCancelTask = async (taskId: string) => {
    setCancellingTaskId(taskId);
    try {
      const response = await fetch(
        `/api/tasks/${encodeURIComponent(taskId)}/cancel`,
        { method: "POST" }
      );
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      toast({
        title: "Cancellation requested",
        description: `Task ${taskId.slice(0, 8)} will stop at its next safe checkpoint.`,
        tone: "neutral",
      });
      void loadTasks();
    } catch (error) {
      toast({
        title: "Could not cancel task",
        description: error instanceof Error ? error.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setCancellingTaskId(null);
    }
  };

  const handleWorkspaceMutated = React.useCallback(() => {
    void fetchSettingsRequest().then(applySettingsResult);
    void loadDiagnostics();
    void loadTasks();
    void loadEmbeddingStatus();
    void loadMcpData();
    void loadLegacyCleanupPreview();
    setBackupRefreshTrigger((prev) => prev + 1);
    // Remount one-shot cards (Adzuna) so they reload from the restored DB.
    setWorkspaceReloadNonce((prev) => prev + 1);
  }, [
    applySettingsResult,
    fetchSettingsRequest,
    loadDiagnostics,
    loadEmbeddingStatus,
    loadLegacyCleanupPreview,
    loadMcpData,
    loadTasks,
  ]);

  const handleCreateBackup = async () => {
    setRunningBackup(true);
    try {
      const response = await fetch("/api/backup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trigger: "manual" }),
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const rec = asRecord(body);
        const nestedErr = rec ? asRecord(rec.error) : null;
        const msg =
          (nestedErr && typeof nestedErr.message === "string" && nestedErr.message) ||
          (rec && typeof rec.error === "string" && rec.error) ||
          `HTTP ${response.status}`;
        throw new Error(msg);
      }
      const rec = asRecord(body);
      const backup = rec ? asRecord(rec.backup) : null;
      if (backup && typeof backup.filename === "string") {
        toast({
          title: "Backup created",
          description: `Saved ${backup.filename}.`,
          tone: "accent",
        });
        setBackupRefreshTrigger((prev) => prev + 1);
        void loadDiagnostics();
      } else {
        toast({
          title: "Backup queued",
          description: "Check Diagnostics & Tasks for progress.",
          tone: "accent",
        });
        void loadTasks();
      }
      setConfirmingBackup(false);
    } catch (error) {
      toast({
        title: "Backup failed to start",
        description: error instanceof Error ? error.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setRunningBackup(false);
    }
  };

  const handleCopyDiagnostics = async () => {
    if (!diagnostics) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(diagnostics, null, 2));
      toast({
        title: "Diagnostics copied",
        description: "Redacted JSON report copied to clipboard.",
        tone: "accent",
      });
    } catch {
      toast({
        title: "Copy failed",
        description: "Clipboard permission was denied.",
        tone: "warning",
      });
    }
  };

  const activePresetMeta =
    AI_PRESETS.find((preset) => preset.value === form.aiProvider) ?? AI_PRESETS[0];
  const localEmbeddingState: LocalEmbeddingState =
    embeddingStatus?.state ??
    (form.atsLocalEmbeddingModelDownloaded && form.atsEnableLocalEmbeddings
      ? "ready"
      : form.atsEnableLocalEmbeddings
        ? "not_downloaded"
        : "tfidf_fallback");
  const isCliPreset =
    form.aiProvider === "claude" ||
    form.aiProvider === "codex" ||
    form.aiProvider === "opencode" ||
    form.aiProvider === "agy" ||
    form.aiProvider === "gemini" ||
    form.aiProvider === "custom";

  return (
    <div className="space-y-6">
      <div className="border-b border-[var(--border)] pb-4">
        <h2 className="text-[20px] font-semibold tracking-tight text-[var(--text-primary)]">
          Workspace settings
        </h2>
        <p className="mt-1 max-w-2xl text-[14px] text-[var(--text-secondary)]">
          Configure your local AI CLI provider without storing API keys, manage resume and backup defaults, and inspect runtime diagnostics.
        </p>
      </div>

      {settingsUnavailable ? (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-[13px] text-[var(--text-secondary)]"
        >
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warning)]"
            aria-hidden="true"
          />
          <span>{settingsUnavailable}</span>
        </div>
      ) : null}

      <Tabs
        value={activeTab}
        onValueChange={setActiveTab}
        indicatorId="settings-tabs"
      >
        <TabsList aria-label="Settings sections" className="overflow-x-auto">
          <TabsTrigger value="ai">AI Provider (CLI-first)</TabsTrigger>
          <TabsTrigger value="ats-discovery">ATS &amp; Discovery</TabsTrigger>
          <TabsTrigger value="mcp">MCP Server</TabsTrigger>
          <TabsTrigger value="sources">Job Sources</TabsTrigger>
          <TabsTrigger value="defaults">Resume Defaults &amp; Backups</TabsTrigger>
          <TabsTrigger value="diagnostics">Diagnostics &amp; Recent Tasks</TabsTrigger>
        </TabsList>

        {/* 1) AI Provider */}
        <TabsContent value="ai" className="space-y-6">
          {settingsLoading ? (
            <div className="space-y-4">
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-10 w-80" />
              <Skeleton className="h-32 w-full" />
            </div>
          ) : (
            <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
              <div className="space-y-6">
                <section className="space-y-3">
                  <div>
                    <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
                      Provider preset
                    </h3>
                    <p className="text-[13px] text-[var(--text-secondary)]">
                      Zero API keys are collected or stored. Select a locally authenticated CLI tool, a local OpenAI-compatible HTTP endpoint, or No-AI mode.
                    </p>
                  </div>

                  <div className="grid gap-2 sm:grid-cols-2">
                    {AI_PRESETS.map((preset) => {
                      const selected = form.aiProvider === preset.value;
                      const probe = preset.binary
                        ? cliAvailability[preset.value] ?? cliAvailability[preset.binary]
                        : undefined;

                      return (
                        <button
                          key={preset.value}
                          type="button"
                          onClick={() => {
                            setForm((prev) => ({
                              ...prev,
                              aiProvider: preset.value,
                            }));
                            setAiTestResult(null);
                          }}
                          aria-pressed={selected}
                          className={cn(
                            "flex flex-col items-start gap-1.5 rounded-[6px] border p-3 text-left transition-colors duration-150",
                            "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]",
                            selected
                              ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                              : "border-[var(--border)] bg-[var(--surface)] hover:border-[var(--control-border)] hover:bg-[var(--surface-raised)]"
                          )}
                        >
                          <div className="flex w-full items-center justify-between gap-2">
                            <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                              {preset.label}
                            </span>
                            {preset.binary ? (
                              probe ? (
                                <Badge tone={probe.available ? "accent" : "neutral"}>
                                  {probe.available ? "Detected" : "Not in PATH"}
                                </Badge>
                              ) : (
                                <Badge tone="neutral">CLI</Badge>
                              )
                            ) : null}
                          </div>
                          <span className="text-[12px] leading-4 text-[var(--text-secondary)]">
                            {preset.description}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section className="space-y-4 border-t border-[var(--border)] pt-5">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="ai-model"
                        className="block text-[13px] font-medium text-[var(--text-primary)]"
                      >
                        Model name
                      </label>
                      <Input
                        id="ai-model"
                        value={form.aiModel}
                        disabled={form.aiProvider === "none"}
                        onChange={(e) =>
                          setForm((prev) => ({ ...prev, aiModel: e.target.value }))
                        }
                        placeholder={activePresetMeta.modelPlaceholder}
                      />
                      <p className="text-[12px] text-[var(--text-tertiary)]">
                        Enter any model alias or identifier you own in your CLI or server.
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="ai-temperature"
                        className="block text-[13px] font-medium text-[var(--text-primary)]"
                      >
                        Temperature
                      </label>
                      <Input
                        id="ai-temperature"
                        type="number"
                        min={0}
                        max={2}
                        step={0.1}
                        disabled={form.aiProvider === "none"}
                        className="font-data"
                        value={form.aiTemperature}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            aiTemperature: Number.parseFloat(e.target.value) || 0,
                          }))
                        }
                      />
                      <p className="text-[12px] text-[var(--text-tertiary)]">
                        Lower values (0.0–0.3) keep structured extraction deterministic.
                      </p>
                    </div>
                  </div>

                  {form.aiProvider === "openai-compatible" ? (
                    <div className="space-y-1.5">
                      <label
                        htmlFor="ai-base-url"
                        className="block text-[13px] font-medium text-[var(--text-primary)]"
                      >
                        Local OpenAI-compatible Base URL
                      </label>
                      <Input
                        id="ai-base-url"
                        type="url"
                        className="font-data"
                        value={form.aiBaseUrl}
                        onChange={(e) =>
                          setForm((prev) => ({ ...prev, aiBaseUrl: e.target.value }))
                        }
                        placeholder="http://127.0.0.1:11434/v1"
                      />
                      <p className="text-[12px] text-[var(--text-tertiary)]">
                        Uses Chat Completions JSON output against your local server.
                      </p>
                    </div>
                  ) : null}

                  {isCliPreset ? (
                    form.aiProvider === "custom" ? (
                      <div className="grid gap-4 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] p-4 sm:grid-cols-2">
                        <div className="space-y-1.5">
                          <label
                            htmlFor="ai-cli-command"
                            className="block text-[13px] font-medium text-[var(--text-primary)]"
                          >
                            Custom CLI executable
                          </label>
                          <Input
                            id="ai-cli-command"
                            className="font-data"
                            value={form.aiCliCommand}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                aiCliCommand: e.target.value,
                              }))
                            }
                            placeholder="my-local-llm"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <label
                            htmlFor="ai-cli-args"
                            className="block text-[13px] font-medium text-[var(--text-primary)]"
                          >
                            Argument template
                          </label>
                          <Input
                            id="ai-cli-args"
                            className="font-data"
                            value={form.aiCliArgsTemplate}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                aiCliArgsTemplate: e.target.value,
                              }))
                            }
                            placeholder="--model {{model}} --prompt {{prompt}}"
                          />
                        </div>
                      </div>
                    ) : (
                      <Accordion type="single" collapsible>
                        <AccordionItem value="cli-override">
                          <AccordionTrigger>
                            Optional CLI binary &amp; argument override
                          </AccordionTrigger>
                          <AccordionContent>
                            <div className="grid gap-4 pt-1 sm:grid-cols-2">
                              <div className="space-y-1.5">
                                <label
                                  htmlFor="ai-cli-command"
                                  className="block text-[13px] font-medium text-[var(--text-primary)]"
                                >
                                  Override command
                                </label>
                                <Input
                                  id="ai-cli-command"
                                  className="font-data"
                                  value={form.aiCliCommand}
                                  onChange={(e) =>
                                    setForm((prev) => ({
                                      ...prev,
                                      aiCliCommand: e.target.value,
                                    }))
                                  }
                                  placeholder={activePresetMeta.binary ?? "claude"}
                                />
                              </div>
                              <div className="space-y-1.5">
                                <label
                                  htmlFor="ai-cli-args"
                                  className="block text-[13px] font-medium text-[var(--text-primary)]"
                                >
                                  Argument template
                                </label>
                                <Input
                                  id="ai-cli-args"
                                  className="font-data"
                                  value={form.aiCliArgsTemplate}
                                  onChange={(e) =>
                                    setForm((prev) => ({
                                      ...prev,
                                      aiCliArgsTemplate: e.target.value,
                                    }))
                                  }
                                  placeholder="Optional override args"
                                />
                              </div>
                            </div>
                          </AccordionContent>
                        </AccordionItem>
                      </Accordion>
                    )
                  ) : null}
                </section>

                <section className="space-y-4 border-t border-[var(--border)] pt-5">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <label
                        htmlFor="data-sharing-consent"
                        className="text-[14px] font-medium text-[var(--text-primary)]"
                      >
                        Data-sharing consent for AI tasks
                      </label>
                      <p className="mt-0.5 text-[13px] text-[var(--text-secondary)]">
                        Required before sending job descriptions or selected verified career facts to your configured CLI or model endpoint.
                      </p>
                    </div>
                    <Switch
                      id="data-sharing-consent"
                      checked={form.dataSharingConsent}
                      onCheckedChange={(checked) =>
                        setForm((prev) => ({ ...prev, dataSharingConsent: checked }))
                      }
                    />
                  </div>

                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="max-jobs-action"
                        className="block text-[13px] font-medium text-[var(--text-primary)]"
                      >
                        Per-action analysis cap
                      </label>
                      <Input
                        id="max-jobs-action"
                        type="number"
                        min={1}
                        max={50}
                        className="font-data"
                        value={form.maxJobsPerAnalysisAction}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            maxJobsPerAnalysisAction:
                              Number.parseInt(e.target.value, 10) || 1,
                          }))
                        }
                      />
                      <p className="text-[12px] text-[var(--text-tertiary)]">
                        Default: 10 unique job descriptions per manual action.
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="daily-analysis-budget"
                        className="block text-[13px] font-medium text-[var(--text-primary)]"
                      >
                        Daily analysis cap
                      </label>
                      <Input
                        id="daily-analysis-budget"
                        type="number"
                        min={0}
                        max={500}
                        className="font-data"
                        value={form.dailyAnalysisBudget}
                        onChange={(e) => {
                          const nextVal = Number.parseInt(e.target.value, 10);
                          setForm((prev) => ({
                            ...prev,
                            dailyAnalysisBudget: Number.isNaN(nextVal) ? 0 : nextVal,
                          }));
                        }}
                      />
                      <p className="text-[12px] text-[var(--text-tertiary)]">
                        Default: 25 job analyses per local calendar day.
                      </p>
                    </div>
                  </div>

                  {form.dailyAnalysisBudget > 25 ? (
                    <div className="rounded-[6px] border border-[#DFC99B] bg-[#F5EFE2] p-3.5 text-[13px] text-[var(--text-primary)]">
                      <div className="flex items-start gap-2">
                        <AlertTriangle
                          className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warning)]"
                          aria-hidden="true"
                        />
                        <div className="space-y-2">
                          <p className="font-medium text-[var(--warning)]">
                            Daily budget exceeds the default cap of 25
                          </p>
                          <p className="text-[var(--text-secondary)]">
                            Raising this limit allows more LLM CLI invocations per day and may increase provider usage or cost.
                          </p>
                          {form.dailyAnalysisBudget !== savedDailyBudget ? (
                            <label className="inline-flex cursor-pointer items-center gap-2 text-[13px] font-medium">
                              <input
                                type="checkbox"
                                checked={budgetOverrideConfirmed}
                                onChange={(e) =>
                                  setBudgetOverrideConfirmed(e.target.checked)
                                }
                                className="h-4 w-4 accent-[var(--accent)]"
                              />
                              <span>I understand and want to raise the daily cap</span>
                            </label>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  ) : null}
                </section>

                <div className="flex flex-wrap items-center gap-3 border-t border-[var(--border)] pt-5">
                  <Button
                    variant="primary"
                    loading={savingSettings}
                    disabled={!settingsLoaded}
                    onClick={() => void handleSaveSettings("ai")}
                  >
                    Save AI settings
                  </Button>
                  <Button
                    variant="secondary"
                    loading={testingAi}
                    onClick={() => void handleTestAiCli()}
                  >
                    <Terminal className="h-4 w-4" aria-hidden="true" />
                    Test AI CLI
                  </Button>
                </div>

                {aiTestResult ? (
                  <div
                    role="status"
                    className={cn(
                      "rounded-[6px] border p-3.5 text-[13px]",
                      aiTestResult.ok
                        ? "border-[#C4D6CA] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                        : "border-[#E4B8B4] bg-[#F8EAE8] text-[var(--text-primary)]"
                    )}
                  >
                    <div className="flex items-start gap-2.5">
                      {aiTestResult.ok ? (
                        <CheckCircle2
                          className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]"
                          aria-hidden="true"
                        />
                      ) : (
                        <XCircle
                          className="mt-0.5 h-4 w-4 shrink-0 text-[var(--danger)]"
                          aria-hidden="true"
                        />
                      )}
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold">
                            {aiTestResult.ok ? "AI CLI check passed" : "AI CLI check failed"}
                          </span>
                          {aiTestResult.model ? (
                            <span className="font-data text-[12px] text-[var(--text-secondary)]">
                              {aiTestResult.model}
                            </span>
                          ) : null}
                          {typeof aiTestResult.latencyMs === "number" ? (
                            <span className="font-data text-[12px] text-[var(--text-tertiary)]">
                              {aiTestResult.latencyMs} ms
                            </span>
                          ) : null}
                        </div>
                        <p className="text-[var(--text-secondary)]">{aiTestResult.message}</p>
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Right sidebar summary: detected CLI binaries */}
              <aside className="space-y-4 rounded-[8px] border border-[var(--border)] bg-[var(--surface)] p-4 self-start">
                <div>
                  <h4 className="text-[13px] font-semibold text-[var(--text-primary)]">
                    Local CLI binary detection
                  </h4>
                  <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                    Checked against your local PATH by the server.
                  </p>
                </div>

                <div className="divide-y divide-[var(--border)] border-t border-[var(--border)]">
                  {AI_PRESETS.filter((p) => p.binary).map((preset) => {
                    const probe = preset.binary
                      ? cliAvailability[preset.value] ?? cliAvailability[preset.binary]
                      : undefined;

                    return (
                      <div
                        key={preset.value}
                        className="flex items-center justify-between gap-2 py-2.5 text-[13px]"
                      >
                        <div className="min-w-0">
                          <div className="font-data font-medium text-[var(--text-primary)]">
                            {preset.binary}
                          </div>
                          {probe?.version ? (
                            <div className="truncate font-data text-[11px] text-[var(--text-tertiary)]">
                              {probe.version}
                            </div>
                          ) : null}
                        </div>
                        {probe ? (
                          <Badge tone={probe.available ? "accent" : "neutral"}>
                            {probe.available ? "Detected" : "Not found"}
                          </Badge>
                        ) : (
                          <Badge tone="neutral">Not probed</Badge>
                        )}
                      </div>
                    );
                  })}
                </div>
              </aside>
            </div>
          )}
        </TabsContent>

        {/* 2) Resume Defaults & Backups */}
        <TabsContent value="defaults" className="max-w-3xl space-y-6">
          <section className="space-y-3">
            <div>
              <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
                Resume page geometry
              </h3>
              <p className="text-[13px] text-[var(--text-secondary)]">
                Explicitly choose the default paper size for previews and DOCX/PDF exports. Never inferred from browser locale.
              </p>
            </div>

            <div className="max-w-xs space-y-1.5">
              <label
                htmlFor="default-paper-size"
                className="block text-[13px] font-medium text-[var(--text-primary)]"
              >
                Default paper size
              </label>
              <Select
                value={form.defaultPaperSize}
                onValueChange={(value) =>
                  setForm((prev) => ({
                    ...prev,
                    defaultPaperSize: value === "Letter" ? "Letter" : "A4",
                  }))
                }
              >
                <SelectTrigger id="default-paper-size">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="A4">A4 (210 × 297 mm)</SelectItem>
                  <SelectItem value="Letter">US Letter (8.5 × 11 in)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </section>

          <section className="space-y-4 border-t border-[var(--border)] pt-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <label
                  htmlFor="scheduled-backups"
                  className="text-[14px] font-medium text-[var(--text-primary)]"
                >
                  Scheduled local backups
                </label>
                <p className="mt-0.5 text-[13px] text-[var(--text-secondary)]">
                  Periodically archive SQLite snapshots, originals, and exports into your local backups directory.
                </p>
              </div>
              <Switch
                id="scheduled-backups"
                checked={form.scheduledBackupsEnabled}
                onCheckedChange={(checked) =>
                  setForm((prev) => ({ ...prev, scheduledBackupsEnabled: checked }))
                }
              />
            </div>

            <div className="max-w-xs space-y-1.5">
              <label
                htmlFor="backup-retention"
                className="block text-[13px] font-medium text-[var(--text-primary)]"
              >
                Retention count
              </label>
              <Input
                id="backup-retention"
                type="number"
                min={1}
                max={100}
                className="font-data"
                value={form.backupRetentionCount}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    backupRetentionCount: Number.parseInt(e.target.value, 10) || 1,
                  }))
                }
              />
              <p className="text-[12px] text-[var(--text-tertiary)]">
                Number of recent `.tar.gz` backup archives to keep on disk.
              </p>
            </div>
          </section>

          <div className="flex flex-wrap items-center gap-3 border-t border-[var(--border)] pt-5">
            <Button
              variant="primary"
              loading={savingSettings}
              disabled={!settingsLoaded}
              onClick={() => void handleSaveSettings("defaults")}
            >
              Save defaults
            </Button>
            {!confirmingBackup ? (
              <Button
                variant="secondary"
                onClick={() => setConfirmingBackup(true)}
              >
                <Archive className="h-4 w-4" aria-hidden="true" />
                Create backup now
              </Button>
            ) : (
              <div className="flex items-center gap-2 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5">
                <span className="text-[13px] text-[var(--text-primary)]">
                  Create `.tar.gz` snapshot?
                </span>
                <Button
                  variant="primary"
                  size="sm"
                  loading={runningBackup}
                  onClick={() => void handleCreateBackup()}
                >
                  Confirm
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={runningBackup}
                  onClick={() => setConfirmingBackup(false)}
                >
                  Cancel
                </Button>
              </div>
            )}
          </div>

          <BackupRestorePanel
            refreshTrigger={backupRefreshTrigger}
            showCreateButton={false}
            onWorkspaceMutated={handleWorkspaceMutated}
          />
        </TabsContent>

        {/* 3) Diagnostics & Recent Tasks */}
        <TabsContent value="diagnostics" className="space-y-8">
          {/* Live transport diagnostic note */}
          {broadcastUnavailable ? (
            <div
              role="status"
              className="rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-[13px] text-[var(--text-secondary)]"
            >
              BroadcastChannel is unavailable in this browser context. Using per-tab SSE fallback ({connectionState}).
            </div>
          ) : null}

          {/* Redacted Diagnostics Report */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
                  System diagnostics
                </h3>
                <p className="text-[13px] text-[var(--text-secondary)]">
                  Redacted runtime report from <span className="font-data">GET /api/diagnostics</span>. Secrets, document contents, and raw paths are excluded.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void loadDiagnostics()}
                  loading={diagnosticsLoading}
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  Refresh
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!diagnostics}
                  onClick={() => void handleCopyDiagnostics()}
                >
                  <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />
                  Copy JSON
                </Button>
              </div>
            </div>

            {diagnosticsLoading ? (
              <Skeleton className="h-44 w-full" />
            ) : diagnosticsError ? (
              <div className="rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-[13px] text-[var(--text-secondary)]">
                {diagnosticsError}
              </div>
            ) : diagnostics ? (
              <div className="overflow-hidden rounded-[6px] border border-[var(--border)] bg-[var(--surface)]">
                <dl className="divide-y divide-[var(--border)]">
                  {Object.entries(diagnostics).map(([key, val]) => (
                    <div
                      key={key}
                      className="grid gap-2 px-4 py-2.5 text-[13px] sm:grid-cols-[220px_minmax(0,1fr)]"
                    >
                      <dt className="font-data text-[12px] font-medium text-[var(--text-secondary)]">
                        {key}
                      </dt>
                      <dd className="break-words font-data text-[12px] text-[var(--text-primary)]">
                        {formatDiagnosticValue(val)}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            ) : null}
          </section>

          {/* Legacy Data Cleanup */}
          <section className="space-y-3 border-t border-[var(--border)] pt-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
                  Legacy data cleanup
                </h3>
                <p className="text-[13px] text-[var(--text-secondary)]">
                  Non-destructive cleanup for older discovery scans and duplicate
                  application answers. Saved, applied, and user-reviewed jobs are
                  never touched.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void loadLegacyCleanupPreview()}
                  loading={legacyCleanupLoading}
                >
                  Preview
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => void applyLegacyCleanupAction()}
                  loading={legacyCleanupLoading}
                  disabled={
                    !legacyCleanupPreview ||
                    (legacyCleanupPreview.irrelevantDiscoveredJobCount === 0 &&
                      legacyCleanupPreview.duplicateAnswerCount === 0)
                  }
                >
                  Clean now
                </Button>
              </div>
            </div>

            {legacyCleanupPreview ? (
              <div className="rounded-[6px] border border-[var(--border)] bg-[var(--surface)] p-3.5 text-[13px] text-[var(--text-secondary)]">
                <p>
                  <span className="font-medium text-[var(--text-primary)]">
                    {legacyCleanupPreview.searchProfileName}
                  </span>
                  {" · "}
                  {legacyCleanupPreview.irrelevantDiscoveredJobCount} irrelevant
                  discovered job(s) ·{" "}
                  {legacyCleanupPreview.duplicateAnswerCount} duplicate answer(s).
                </p>
                {legacyCleanupPreview.irrelevantDiscoveredJobs.length > 0 ? (
                  <ul className="mt-2 list-disc space-y-0.5 pl-4 text-[12px]">
                    {legacyCleanupPreview.irrelevantDiscoveredJobs
                      .slice(0, 8)
                      .map((job) => (
                        <li key={job.jobId}>
                          {job.title}
                          {job.companyName ? ` · ${job.companyName}` : ""}
                        </li>
                      ))}
                  </ul>
                ) : null}
                {legacyCleanupResult ? (
                  <p className="mt-2 text-[12px] text-[var(--accent)]">
                    Last cleanup: dismissed {legacyCleanupResult.dismissedJobCount}{" "}
                    job(s) and removed{" "}
                    {legacyCleanupResult.deletedAnswerCount} duplicate answer(s).
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="text-[12px] text-[var(--text-tertiary)]">
                Run Preview to see what would be cleaned.
              </p>
            )}
          </section>

          {/* Active & Recent Background Tasks */}
          <section className="space-y-3 border-t border-[var(--border)] pt-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
                  Recent background tasks
                </h3>
                <p className="text-[13px] text-[var(--text-secondary)]">
                  Persistent queue state updated via live SSE invalidation events.
                </p>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void loadTasks()}
                loading={tasksLoading}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Reload tasks
              </Button>
            </div>

            {tasksLoading ? (
              <div className="space-y-2">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            ) : tasksError ? (
              <div className="rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-[13px] text-[var(--text-secondary)]">
                {tasksError}
              </div>
            ) : tasks.length === 0 ? (
              <div className="rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-4 py-6 text-center text-[13px] text-[var(--text-secondary)]">
                No background tasks recorded yet.
              </div>
            ) : (
              <div className="divide-y divide-[var(--border)] overflow-hidden rounded-[6px] border border-[var(--border)] bg-[var(--surface)]">
                {tasks.map((task) => {
                  const canCancel =
                    (task.status === "queued" || task.status === "running") &&
                    !task.cancelRequestedAt;
                  const hasPercent = typeof task.progressPercent === "number";

                  return (
                    <div
                      key={task.id}
                      className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-data text-[13px] font-semibold text-[var(--text-primary)]">
                            {task.taskType}
                          </span>
                          <Badge tone={taskStatusTone(task.status)}>
                            {task.cancelRequestedAt &&
                            (task.status === "queued" || task.status === "running")
                              ? "Cancelling"
                              : task.status}
                          </Badge>
                          <span className="font-data text-[11px] text-[var(--text-tertiary)]">
                            {task.id.slice(0, 8)}
                          </span>
                          {task.progressStage ? (
                            <span className="text-[12px] text-[var(--text-secondary)]">
                              {task.progressStage}
                            </span>
                          ) : null}
                        </div>

                        {task.status === "running" ? (
                          <div className="flex items-center gap-2.5">
                            <div className="h-1.5 w-44 overflow-hidden rounded-full bg-[var(--surface-muted)]">
                              {hasPercent ? (
                                <div
                                  className="h-full bg-[var(--accent)] transition-[width] duration-150"
                                  style={{
                                    width: `${Math.max(0, Math.min(100, task.progressPercent ?? 0))}%`,
                                  }}
                                />
                              ) : (
                                <div className="workbench-indeterminate h-full w-1/3 bg-[var(--accent)]" />
                              )}
                            </div>
                            {hasPercent ? (
                              <span className="font-data text-[11px] text-[var(--text-secondary)]">
                                {task.progressPercent}%
                              </span>
                            ) : null}
                          </div>
                        ) : null}

                        {task.status === "failed" &&
                        (task.errorCode || task.errorMessage) ? (
                          <p className="text-[12px] text-[var(--danger)]">
                            {[task.errorCode, task.errorMessage]
                              .filter(Boolean)
                              .join(": ")}
                          </p>
                        ) : null}
                      </div>

                      <div className="flex shrink-0 items-center gap-3">
                        {task.updatedAt ? (
                          <span className="font-data text-[11px] text-[var(--text-tertiary)]">
                            {new Date(task.updatedAt).toLocaleTimeString()}
                          </span>
                        ) : null}
                        {canCancel ? (
                          <Button
                            variant="outline"
                            size="sm"
                            loading={cancellingTaskId === task.id}
                            onClick={() => void handleCancelTask(task.id)}
                          >
                            Cancel
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </TabsContent>
        {/* 4) Job Sources */}
        <TabsContent value="sources" className="space-y-6">
          <AdzunaIntegrationCard key={`adzuna-${workspaceReloadNonce}`} />
          <SourcesManager />
        </TabsContent>

        {/* 5) ATS Engine & Discovery V2 */}
        <TabsContent value="ats-discovery" className="max-w-3xl space-y-8">
          <section className="space-y-4">
            <div>
              <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
                ATS Engine &amp; Threshold Gate
              </h3>
              <p className="text-[13px] text-[var(--text-secondary)]">
                Configure the 4-stage ATS composite target, bounded refinement passes, local embeddings, and engineering rubric scoring.
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="ats-threshold"
                    className="text-[13px] font-medium text-[var(--text-primary)]"
                  >
                    Target ATS threshold score
                  </label>
                  <span className="font-data text-[13px] font-semibold tabular-nums text-[#416653]">
                    {form.atsThreshold} / 100
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <input
                    id="ats-threshold"
                    type="range"
                    min={50}
                    max={95}
                    value={form.atsThreshold}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        atsThreshold: Number.parseInt(e.target.value, 10) || 78,
                      }))
                    }
                    className="flex-1 accent-[#416653]"
                  />
                  <Input
                    type="number"
                    min={50}
                    max={95}
                    value={form.atsThreshold}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        atsThreshold: Number.parseInt(e.target.value, 10) || 78,
                      }))
                    }
                    className="w-20 font-data text-[12px]"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="ats-max-passes"
                  className="block text-[13px] font-medium text-[var(--text-primary)]"
                >
                  Max refinement passes (1–5)
                </label>
                <Input
                  id="ats-max-passes"
                  type="number"
                  min={1}
                  max={5}
                  className="font-data"
                  value={form.atsMaxRefinementPasses}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      atsMaxRefinementPasses:
                        Number.parseInt(e.target.value, 10) || 3,
                    }))
                  }
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="ats-min-delta"
                  className="block text-[13px] font-medium text-[var(--text-primary)]"
                >
                  Minimum improvement delta (1–10)
                </label>
                <Input
                  id="ats-min-delta"
                  type="number"
                  min={1}
                  max={10}
                  className="font-data"
                  value={form.atsMinImprovementDelta}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      atsMinImprovementDelta:
                        Number.parseInt(e.target.value, 10) || 2,
                    }))
                  }
                />
              </div>
            </div>

            <div className="space-y-3 rounded-[6px] border border-[#DAD9D2] bg-[#FBFAF7] p-3.5">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <label
                    htmlFor="ats-auto-refine"
                    className="text-[13px] font-medium text-[#22231F]"
                  >
                    Auto-refine on tailor
                  </label>
                  <p className="text-[12px] text-[#55584F]">
                    Automatically run bounded refinement when initial draft is below threshold.
                  </p>
                </div>
                <Switch
                  id="ats-auto-refine"
                  checked={form.atsAutoRefineOnTailor}
                  onCheckedChange={(checked) =>
                    setForm((prev) => ({ ...prev, atsAutoRefineOnTailor: checked }))
                  }
                />
              </div>

              <div className="border-t border-[#DAD9D2] pt-3">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <label
                        htmlFor="ats-local-embeddings"
                        className="text-[13px] font-medium text-[#22231F]"
                      >
                        Enable local semantic embeddings
                      </label>
                      <Badge
                        tone={
                          localEmbeddingState === "ready"
                            ? "accent"
                            : localEmbeddingState === "not_downloaded"
                              ? "warning"
                              : "neutral"
                        }
                        className="text-[10px]"
                      >
                        {embeddingStatusLoading
                          ? "Checking…"
                          : localEmbeddingState === "ready"
                            ? "Ready"
                            : localEmbeddingState === "tfidf_fallback"
                              ? "TF-IDF fallback"
                              : "Not downloaded"}
                      </Badge>
                      {!embeddingStatusLoading &&
                      embeddingStatus &&
                      !embeddingStatus.packageInstalled ? (
                        <Badge tone="warning" className="text-[10px]">
                          Optional package missing
                        </Badge>
                      ) : null}
                    </div>
                    <p className="mt-0.5 text-[12px] text-[#55584F]">
                      Uses local ONNX runtime when downloaded inside{" "}
                      <span className="font-mono">
                        {embeddingStatus?.modelDirLabel ??
                          "APP_DATA_DIR/runtime/models"}
                      </span>
                      . Optional — until then semantic scoring falls back
                      deterministically to TF-IDF bigram cosine.
                    </p>
                  </div>
                  <Switch
                    id="ats-local-embeddings"
                    checked={form.atsEnableLocalEmbeddings}
                    onCheckedChange={(checked) =>
                      setForm((prev) => ({
                        ...prev,
                        atsEnableLocalEmbeddings: checked,
                      }))
                    }
                  />
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={downloadingEmbeddings}
                    onClick={() => void handleDownloadEmbeddings()}
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Download &amp; enable local embeddings</span>
                  </Button>
                  <span className="font-data text-[11px] text-[#55584F]">
                    {embeddingStatus?.modelId ?? "Xenova/bge-small-en-v1.5"}
                  </span>
                </div>
                <p className="mt-2 text-[11px] text-[#55584F]">
                  Downloading requires the optional{" "}
                  <code className="font-mono">@huggingface/transformers</code>{" "}
                  package and network access. It only runs when you click the
                  button above; otherwise TF-IDF is used.
                </p>
              </div>

              <div className="flex items-start justify-between gap-4 border-t border-[#DAD9D2] pt-3">
                <div>
                  <label
                    htmlFor="ats-rubric"
                    className="text-[13px] font-medium text-[#22231F]"
                  >
                    Enable Hiring-Agent Engineering Rubric (120-point scale)
                  </label>
                  <p className="text-[12px] text-[#55584F]">
                    Scores production ownership, self-projects, open-source proof, quantified impact, and vagueness deductions.
                  </p>
                </div>
                <Switch
                  id="ats-rubric"
                  checked={form.atsEnableHiringAgentRubric}
                  onCheckedChange={(checked) =>
                    setForm((prev) => ({
                      ...prev,
                      atsEnableHiringAgentRubric: checked,
                    }))
                  }
                />
              </div>

              <div className="space-y-3 border-t border-[#DAD9D2] pt-3">
                <div>
                  <label
                    htmlFor="ats-hiring-agent-command"
                    className="text-[13px] font-medium text-[#22231F]"
                  >
                    Hiring-agent command (optional)
                  </label>
                  <p className="text-[12px] text-[#55584F]">
                    External executable used by the optional hiring-agent
                    diagnostic. Commands are tokenized and never run through a
                    shell. <strong>Test command</strong> only asks for{" "}
                    <code className="font-mono">--version</code> or{" "}
                    <code className="font-mono">--help</code>.{" "}
                    <strong>Run diagnostic</strong> renders a temporary PDF under{" "}
                    <code className="font-mono">APP_DATA_DIR/tmp</code>, deletes
                    it afterwards, and never modifies your resume or Master
                    Vault.
                  </p>
                </div>

                <div className="flex flex-wrap items-start gap-2">
                  <Input
                    id="ats-hiring-agent-command"
                    className="min-w-[220px] flex-1 font-data"
                    maxLength={512}
                    value={form.atsHiringAgentCommand}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        atsHiringAgentCommand: e.target.value,
                      }))
                    }
                    placeholder="/usr/local/bin/hiring-agent"
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={testingHiringAgent}
                    onClick={() => void handleTestHiringAgent()}
                  >
                    <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Test command</span>
                  </Button>
                </div>

                {hiringAgentResult ? (
                  <div
                    role="status"
                    className={cn(
                      "rounded-[6px] border p-3 text-[12px]",
                      hiringAgentResult.ok
                        ? "border-[#C4D6CA] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                        : "border-[#E4B8B4] bg-[#F8EAE8] text-[var(--text-primary)]"
                    )}
                  >
                    <div className="flex items-start gap-2">
                      {hiringAgentResult.ok ? (
                        <CheckCircle2
                          className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]"
                          aria-hidden="true"
                        />
                      ) : (
                        <XCircle
                          className="mt-0.5 h-4 w-4 shrink-0 text-[var(--danger)]"
                          aria-hidden="true"
                        />
                      )}
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold">
                            {hiringAgentResult.ok
                              ? "Hiring-agent probe passed"
                              : "Hiring-agent probe failed"}
                          </span>
                          {hiringAgentResult.probe ? (
                            <>
                              <span className="font-data text-[11px] text-[var(--text-secondary)]">
                                {hiringAgentResult.probe.flag}
                              </span>
                              {hiringAgentResult.probe.exitCode !== null ? (
                                <span className="font-data text-[11px] text-[var(--text-tertiary)]">
                                  exit {hiringAgentResult.probe.exitCode}
                                </span>
                              ) : null}
                              {hiringAgentResult.probe.timedOut ? (
                                <Badge tone="warning" className="text-[10px]">
                                  Timed out
                                </Badge>
                              ) : null}
                            </>
                          ) : null}
                        </div>
                        <p className="text-[var(--text-secondary)]">
                          {hiringAgentResult.message}
                        </p>
                        {hiringAgentResult.probe?.stdoutPreview ? (
                          <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-[4px] border border-[var(--border)] bg-white/70 p-2 font-mono text-[11px] text-[var(--text-primary)]">
                            {hiringAgentResult.probe.stdoutPreview}
                          </pre>
                        ) : null}
                        {hiringAgentResult.probe?.stderrPreview ? (
                          <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-[4px] border border-[var(--border)] bg-white/70 p-2 font-mono text-[11px] text-[var(--text-secondary)]">
                            {hiringAgentResult.probe.stderrPreview}
                          </pre>
                        ) : null}
                      </div>
                    </div>
                  </div>
                ) : null}

                <div className="space-y-2 border-t border-[#DAD9D2] pt-3">
                  <div>
                    <label className="text-[13px] font-medium text-[#22231F]">
                      Run diagnostic on exported PDF
                    </label>
                    <p className="text-[12px] text-[#55584F]">
                      Renders the selected resume draft to a temporary PDF and
                      runs your command with the PDF path. Use{" "}
                      <code className="font-mono">{"{pdf}"}</code> in the command
                      to control where the path is inserted; otherwise it is
                      appended as the last argument.
                    </p>
                  </div>
                  {hiringAgentDrafts.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Select
                        value={hiringAgentDraftId}
                        onValueChange={setHiringAgentDraftId}
                      >
                        <SelectTrigger className="h-8 min-w-[220px] flex-1 text-[12px]">
                          <SelectValue placeholder="Select a resume draft..." />
                        </SelectTrigger>
                        <SelectContent>
                          {hiringAgentDrafts.map((draft) => (
                            <SelectItem key={draft.id} value={draft.id}>
                              {draft.title}
                              {draft.companyName ? ` · ${draft.companyName}` : ""}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={runningHiringAgent}
                        onClick={() => void handleRunHiringAgent()}
                      >
                        <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Run diagnostic</span>
                      </Button>
                    </div>
                  ) : (
                    <p className="text-[12px] text-[var(--text-tertiary)]">
                      No resume drafts yet. Tailor a resume first.
                    </p>
                  )}

                  {hiringAgentRunResult ? (
                    <div
                      role="status"
                      className={cn(
                        "rounded-[6px] border p-3 text-[12px]",
                        hiringAgentRunResult.ok
                          ? "border-[#C4D6CA] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                          : "border-[#E4B8B4] bg-[#F8EAE8] text-[var(--text-primary)]"
                      )}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">
                          {hiringAgentRunResult.ok
                            ? "Hiring-agent diagnostic completed"
                            : "Hiring-agent diagnostic failed"}
                        </span>
                        {hiringAgentRunResult.pdf ? (
                          <span className="font-data text-[11px] text-[var(--text-secondary)]">
                            {hiringAgentRunResult.pdf.paperSize} ·{" "}
                            {hiringAgentRunResult.pdf.bytes} bytes
                          </span>
                        ) : null}
                        {hiringAgentRunResult.result?.exitCode !== null &&
                        hiringAgentRunResult.result?.exitCode !== undefined ? (
                          <span className="font-data text-[11px] text-[var(--text-tertiary)]">
                            exit {hiringAgentRunResult.result.exitCode}
                          </span>
                        ) : null}
                        {hiringAgentRunResult.result?.timedOut ? (
                          <Badge tone="warning" className="text-[10px]">
                            Timed out
                          </Badge>
                        ) : null}
                      </div>
                      {hiringAgentRunResult.error?.message ? (
                        <p className="mt-1 text-[var(--danger)]">
                          {hiringAgentRunResult.error.message}
                        </p>
                      ) : null}
                      {hiringAgentRunResult.result?.stdout ? (
                        <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap rounded-[4px] border border-[var(--border)] bg-white/70 p-2 font-mono text-[11px] text-[var(--text-primary)]">
                          {hiringAgentRunResult.result.stdout}
                        </pre>
                      ) : null}
                      {hiringAgentRunResult.result?.stderr ? (
                        <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded-[4px] border border-[var(--border)] bg-white/70 p-2 font-mono text-[11px] text-[var(--text-secondary)]">
                          {hiringAgentRunResult.result.stderr}
                        </pre>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
            </div>

            <div>
              <Button
                variant="primary"
                loading={savingSettings}
                disabled={!settingsLoaded}
                onClick={() => void handleSaveSettings("ats")}
              >
                Save ATS settings
              </Button>
            </div>
          </section>

          <section className="space-y-4 border-t border-[var(--border)] pt-6">
            <div>
              <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
                Discovery &amp; Daily Portals
              </h3>
              <p className="text-[13px] text-[var(--text-secondary)]">
                Control default region targeting, workplace filters, auto-promotion behavior, and daily portal scan caps.
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label
                  htmlFor="discovery-region"
                  className="block text-[13px] font-medium text-[var(--text-primary)]"
                >
                  Default discovery region
                </label>
                <Input
                  id="discovery-region"
                  value={form.discoveryDefaultRegion}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      discoveryDefaultRegion: e.target.value,
                    }))
                  }
                  placeholder="India + Remote"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="discovery-promotion"
                  className="block text-[13px] font-medium text-[var(--text-primary)]"
                >
                  Source promotion mode
                </label>
                <Select
                  value={form.discoveryPromotionMode}
                  onValueChange={(val) =>
                    setForm((prev) => ({
                      ...prev,
                      discoveryPromotionMode:
                        val === "review_queue" ? "review_queue" : "auto_enable",
                    }))
                  }
                >
                  <SelectTrigger id="discovery-promotion">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto_enable">
                      Auto-enable verified portals
                    </SelectItem>
                    <SelectItem value="review_queue">
                      Hold in review queue
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5 sm:col-span-2">
                <span className="block text-[13px] font-medium text-[var(--text-primary)]">
                  Default workplace modes
                </span>
                <div className="flex flex-wrap gap-2">
                  {(
                    [
                      ["remote", "Remote"],
                      ["hybrid", "Hybrid"],
                      ["onsite", "Onsite"],
                      ["unspecified", "Unspecified"],
                    ] as const
                  ).map(([val, label]) => {
                    const checked = form.discoveryWorkplaceTypes.includes(val);
                    return (
                      <label
                        key={val}
                        className={cn(
                          "inline-flex cursor-pointer items-center gap-2 rounded-[4px] border px-3 py-1.5 text-[12px] font-medium",
                          checked
                            ? "border-[#416653] bg-[#E9F0EC] text-[#22231F]"
                            : "border-[#DAD9D2] bg-[#FBFAF7] text-[#55584F]"
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            setForm((prev) => {
                              const next = checked
                                ? prev.discoveryWorkplaceTypes.filter(
                                    (w) => w !== val
                                  )
                                : [...prev.discoveryWorkplaceTypes, val];
                              return {
                                ...prev,
                                discoveryWorkplaceTypes:
                                  next.length > 0 ? next : [val],
                              };
                            });
                          }}
                          className="h-3.5 w-3.5 accent-[#416653]"
                        />
                        <span>{label}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="discovery-interval"
                  className="block text-[13px] font-medium text-[var(--text-primary)]"
                >
                  Daily scan interval (minutes)
                </label>
                <Input
                  id="discovery-interval"
                  type="number"
                  min={15}
                  max={43200}
                  className="font-data"
                  value={form.discoveryDefaultIntervalMinutes}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      discoveryDefaultIntervalMinutes:
                        Number.parseInt(e.target.value, 10) || 1440,
                    }))
                  }
                />
                <p className="text-[11px] text-[#55584F]">
                  Default: 1440 minutes (once daily).
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label
                    htmlFor="discovery-per-scan"
                    className="block text-[13px] font-medium text-[var(--text-primary)]"
                  >
                    Per-scan source cap
                  </label>
                  <Input
                    id="discovery-per-scan"
                    type="number"
                    min={1}
                    max={50}
                    className="font-data"
                    value={form.discoveryMaxNewSourcesPerScan}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        discoveryMaxNewSourcesPerScan:
                          Number.parseInt(e.target.value, 10) || 15,
                      }))
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <label
                    htmlFor="discovery-total-cap"
                    className="block text-[13px] font-medium text-[var(--text-primary)]"
                  >
                    Total auto sources cap
                  </label>
                  <Input
                    id="discovery-total-cap"
                    type="number"
                    min={1}
                    max={500}
                    className="font-data"
                    value={form.discoveryMaxAutoSourcesTotal}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        discoveryMaxAutoSourcesTotal:
                          Number.parseInt(e.target.value, 10) || 100,
                      }))
                    }
                  />
                </div>
              </div>
            </div>

            <div className="flex items-start justify-between gap-4 rounded-[6px] border border-[#DAD9D2] bg-[#FBFAF7] p-3.5">
              <div>
                <label
                  htmlFor="discovery-resolve-origin"
                  className="text-[13px] font-medium text-[#22231F]"
                >
                  Resolve original employer career pages
                </label>
                <p className="text-[12px] text-[#55584F]">
                  Follow safe public redirect links from aggregators to original Greenhouse, Lever, Ashby, or career pages.
                </p>
              </div>
              <Switch
                id="discovery-resolve-origin"
                checked={form.discoveryResolveOriginalCareerPage}
                onCheckedChange={(checked) =>
                  setForm((prev) => ({
                    ...prev,
                    discoveryResolveOriginalCareerPage: checked,
                  }))
                }
              />
            </div>

            <div>
              <Button
                variant="primary"
                loading={savingSettings}
                disabled={!settingsLoaded}
                onClick={() => void handleSaveSettings("discovery")}
              >
                Save discovery settings
              </Button>
            </div>
          </section>

          <section className="space-y-4 border-t border-[var(--border)] pt-6">
            <div>
              <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
                Pipeline freshness
              </h3>
              <p className="text-[13px] text-[var(--text-secondary)]">
                Follow-up rules flag stale applications so the pipeline stays
                current. Thresholds apply to rows in the Applied and
                Ready-to-apply stages.
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label
                  htmlFor="followup-applied-stale"
                  className="block text-[13px] font-medium text-[var(--text-primary)]"
                >
                  Applied rows stale after (days)
                </label>
                <Input
                  id="followup-applied-stale"
                  type="number"
                  min={1}
                  max={90}
                  className="font-data"
                  value={form.followupAppliedStaleDays}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      followupAppliedStaleDays:
                        Number.parseInt(e.target.value, 10) || 7,
                    }))
                  }
                />
                <p className="text-[12px] text-[var(--text-tertiary)]">
                  Default: 7 days. Range 1–90.
                </p>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="followup-ready-stale"
                  className="block text-[13px] font-medium text-[var(--text-primary)]"
                >
                  Ready-to-apply stale after (days)
                </label>
                <Input
                  id="followup-ready-stale"
                  type="number"
                  min={1}
                  max={90}
                  className="font-data"
                  value={form.followupReadyStaleDays}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      followupReadyStaleDays:
                        Number.parseInt(e.target.value, 10) || 3,
                    }))
                  }
                />
                <p className="text-[12px] text-[var(--text-tertiary)]">
                  Default: 3 days. Range 1–90.
                </p>
              </div>
            </div>

            <div>
              <Button
                variant="primary"
                loading={savingSettings}
                disabled={!settingsLoaded}
                onClick={() => void handleSaveSettings("followup")}
              >
                Save follow-up rules
              </Button>
            </div>
          </section>
        </TabsContent>

        {/* 6) MCP Server V2 */}
        <TabsContent value="mcp" className="max-w-4xl space-y-6">
          <section className="space-y-3 rounded-[8px] border border-[#DAD9D2] bg-[#FBFAF7] p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-[15px] font-semibold text-[#22231F]">
                  Stdio MCP Client Configuration
                </h3>
                <p className="text-[13px] text-[#55584F]">
                  Connect Claude Desktop, Cursor, Codex, or Gemini CLI directly via stdio. No bearer token is needed for stdio.
                </p>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  void handleCopyText(
                    JSON.stringify(
                      mcpStatus?.stdioSnippet ?? {
                        mcpServers: {
                          "personal-job-copilot": {
                            command: "npx",
                            args: ["tsx", "scripts/mcp-server.mjs", "--stdio"],
                          },
                        },
                      },
                      null,
                      2
                    ),
                    "Stdio config"
                  )
                }
              >
                <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Copy JSON snippet</span>
              </Button>
            </div>

            <pre className="overflow-x-auto rounded-[6px] border border-[#DAD9D2] bg-[#F5F4F0] p-3 font-mono text-[12px] text-[#22231F]">
              {JSON.stringify(
                mcpStatus?.stdioSnippet ?? {
                  mcpServers: {
                    "personal-job-copilot": {
                      command: "npx",
                      args: ["tsx", "scripts/mcp-server.mjs", "--stdio"],
                    },
                  },
                },
                null,
                2
              )}
            </pre>
          </section>

          <section className="space-y-4 rounded-[8px] border border-[#DAD9D2] bg-[#FBFAF7] p-4">
            <div>
              <h3 className="text-[15px] font-semibold text-[#22231F]">
                Loopback Streamable HTTP &amp; Bearer Token
              </h3>
              <p className="text-[13px] text-[#55584F]">
                Optional HTTP transport binds strictly to <code className="font-mono">127.0.0.1</code> and requires a Bearer token stored at <code className="font-mono">{mcpStatus?.tokenPathRedacted ?? "APP_DATA_DIR/secrets/mcp.token"}</code> (0600).
              </p>
            </div>

            <div className="flex items-start justify-between gap-4 rounded-[6px] border border-[#DAD9D2] bg-[#F5F4F0] p-3">
              <div>
                <label
                  htmlFor="mcp-http-enabled"
                  className="text-[13px] font-medium text-[#22231F]"
                >
                  Enable loopback HTTP server (--http)
                </label>
                <p className="text-[12px] text-[#55584F]">
                  Endpoint: <code className="font-mono">http://127.0.0.1:{form.mcpHttpPort}/mcp</code>
                </p>
              </div>
              <Switch
                id="mcp-http-enabled"
                checked={form.mcpHttpEnabled}
                onCheckedChange={(checked) =>
                  setForm((prev) => ({ ...prev, mcpHttpEnabled: checked }))
                }
              />
            </div>

            <div className="flex flex-wrap items-end gap-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="mcp-http-port"
                  className="block text-[13px] font-medium text-[#22231F]"
                >
                  Loopback HTTP port
                </label>
                <Input
                  id="mcp-http-port"
                  type="number"
                  min={1024}
                  max={65535}
                  className="w-36 font-data"
                  value={form.mcpHttpPort}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      mcpHttpPort: Number.parseInt(e.target.value, 10) || 3105,
                    }))
                  }
                />
              </div>

              <Button
                variant="primary"
                loading={savingSettings}
                disabled={!settingsLoaded}
                onClick={() => void handleSaveSettings("mcp")}
              >
                Save MCP settings
              </Button>

              <Button
                variant="secondary"
                loading={rotatingToken}
                onClick={() => void handleRotateMcpToken()}
              >
                <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Rotate Bearer Token</span>
              </Button>
            </div>

            {mcpStatus?.tokenPreview ? (
              <div className="flex flex-wrap items-center gap-2 text-[12px] text-[#55584F]">
                <Badge tone="accent">Token configured</Badge>
                <span className="font-mono">{mcpStatus.tokenPreview}</span>
              </div>
            ) : null}

            {freshRotatedToken ? (
              <div className="space-y-2 rounded-[6px] border border-[#C4D6CA] bg-[#E9F0EC] p-3 text-[12px]">
                <div className="font-semibold text-[#22231F]">
                  New MCP Bearer Token (shown once — copy now)
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[#DAD9D2] bg-white px-2.5 py-1.5">
                  <code className="overflow-x-auto font-mono text-[12px] text-[#22231F]">
                    {freshRotatedToken}
                  </code>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() =>
                      void handleCopyText(freshRotatedToken, "Bearer token")
                    }
                  >
                    <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Copy token</span>
                  </Button>
                </div>
              </div>
            ) : null}
          </section>

          {/* Recent MCP Tool Runs Audit Table */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-[15px] font-semibold text-[#22231F]">
                  Recent MCP Tool Runs
                </h3>
                <p className="text-[13px] text-[#55584F]">
                  Every MCP invocation is audited in <code className="font-mono">mcp_tool_runs</code> with redacted arguments.
                </p>
              </div>
              <Button
                variant="secondary"
                size="sm"
                loading={mcpLoading}
                onClick={() => void loadMcpData()}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Refresh logs</span>
              </Button>
            </div>

            {mcpLoading && mcpLogs.length === 0 ? (
              <Skeleton className="h-28 w-full rounded-[6px]" />
            ) : mcpLogs.length === 0 ? (
              <div className="rounded-[6px] border border-[#DAD9D2] bg-[#FBFAF7] p-5 text-center text-[13px] text-[#55584F]">
                No MCP tool runs recorded yet.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-[6px] border border-[#DAD9D2] bg-[#FBFAF7]">
                <table className="w-full border-collapse text-left text-[12px]">
                  <thead>
                    <tr className="border-b border-[#DAD9D2] bg-[#F5F4F0] text-[11px] font-semibold uppercase tracking-wide text-[#55584F]">
                      <th className="px-3 py-2">Tool</th>
                      <th className="px-3 py-2">Transport</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2">Duration</th>
                      <th className="px-3 py-2">Error</th>
                      <th className="px-3 py-2">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#DAD9D2]">
                    {mcpLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-[#F5F4F0]/60">
                        <td className="px-3 py-2 font-mono font-medium text-[#22231F]">
                          {log.toolName}
                        </td>
                        <td className="px-3 py-2 font-mono text-[#55584F]">
                          {log.transport}
                        </td>
                        <td className="px-3 py-2">
                          <Badge
                            tone={
                              log.status === "succeeded"
                                ? "accent"
                                : log.status === "rejected"
                                  ? "warning"
                                  : "danger"
                            }
                          >
                            {log.status}
                          </Badge>
                        </td>
                        <td className="px-3 py-2 font-mono tabular-nums text-[#55584F]">
                          {typeof log.durationMs === "number"
                            ? `${log.durationMs} ms`
                            : "—"}
                        </td>
                        <td className="px-3 py-2 font-mono text-[#A33B32]">
                          {log.errorCode ?? "—"}
                        </td>
                        <td className="px-3 py-2 font-mono tabular-nums text-[#55584F]">
                          {new Date(log.createdAt).toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </TabsContent>
      </Tabs>
    </div>
  );
}
