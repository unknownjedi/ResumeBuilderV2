export type ConnectorSourceType =
  | "greenhouse"
  | "lever"
  | "ashby"
  | "smartrecruiters"
  | "workday"
  | "workable"
  | "bamboohr"
  | "breezy"
  | "phenom"
  | "scrape_recipe"
  | "generic_career_page"
  | "rss_feed"
  | "json_feed";

export type JobSourceType =
  | ConnectorSourceType
  | "adzuna"
  | "manual"
  | "gmail";

export type SourceHealthState =
  | "healthy"
  | "degraded"
  | "failing"
  | "paused"
  | "untested";

export type SourceRunOutcome =
  | "running"
  | "succeeded"
  | "partial"
  | "failed"
  | "skipped_not_modified";

export type JobSourceOrigin = "manual" | "discovery_scan";

export type JobSourceApprovalStatus = "approved" | "pending" | "rejected";

export interface JobSourceItem {
  id: string;
  sourceType: JobSourceType;
  displayName: string;
  companyId: string | null;
  sourceIdentifier: string | null;
  baseUrl: string | null;
  config: Record<string, unknown>;
  enabled: boolean;
  refreshIntervalMinutes: number;
  minRefreshIntervalMinutes: number;
  healthState: SourceHealthState;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastSuccessfulFullScanAt: string | null;
  consecutiveFailures: number;
  lastErrorCode: string | null;
  lastErrorDetail: string | null;
  origin: JobSourceOrigin;
  discoveredViaScanId: string | null;
  approvalStatus: JobSourceApprovalStatus;
  createdAt: string;
  updatedAt: string;
}

export interface SourceCsvImportRow {
  companyName: string;
  careersPage: string;
  sourceType: string;
  sourceId: string | null;
  status: "imported" | "updated" | "skipped" | "invalid";
  reason: string | null;
}

export interface SourceCsvImportSummary {
  importBatchId: string;
  totalRows: number;
  imported: number;
  updated: number;
  skipped: number;
  invalid: number;
  enabled: number;
  disabled: number;
  bySourceType: Record<string, number>;
  errors: SourceCsvImportRow[];
  sample: SourceCsvImportRow[];
}

export interface BulkSourceScanResult {
  enqueued: number;
  deduplicated: number;
  skipped: number;
  failed: Array<{ sourceId: string; error: string }>;
}

export interface DiscoveryScanSummary {
  id: string;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  regionFilter: string | null;
  jobsDiscoveredCount: number;
  sourcesDiscoveredCount: number;
  sourcesPromotedCount: number;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  errorMessage: string | null;
}

export interface AdzunaCredentialStatus {
  configured: boolean;
  appIdMasked: string | null;
  appKeyMasked: string | null;
  country: string;
  updatedAt: string | null;
}

export interface AdzunaTestResult {
  ok: boolean;
  message: string;
  sampleCount: number;
  country: string;
}

export function normalizeAdzunaStatus(raw: unknown): AdzunaCredentialStatus {
  const rec = asRecord(raw);
  return {
    configured: rec ? pickBoolean(rec, ["configured"]) ?? false : false,
    appIdMasked: rec ? pickString(rec, ["appIdMasked", "app_id_masked"]) : null,
    appKeyMasked: rec ? pickString(rec, ["appKeyMasked", "app_key_masked"]) : null,
    country: rec ? pickString(rec, ["country"]) ?? "in" : "in",
    updatedAt: rec ? pickString(rec, ["updatedAt", "updated_at"]) : null,
  };
}

export interface SourceRunItem {
  id: string;
  sourceId: string;
  taskId: string | null;
  startedAt: string;
  completedAt: string | null;
  fetchedCount: number;
  newCount: number;
  updatedCount: number;
  closedCount: number;
  isCompleteSnapshot: boolean;
  outcome: SourceRunOutcome;
  errorCode: string | null;
  errorDetail: string | null;
  createdAt: string;
}

export interface SourceTestResult {
  ok: boolean;
  sourceId: string;
  message: string;
  sampleCount: number | null;
  detectedFormat: string | null;
  errorCode: string | null;
}

export interface SourceRunTaskResponse {
  taskId: string;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  sourceId: string;
  message: string | null;
}

export interface SourceFormInput {
  sourceType: ConnectorSourceType;
  displayName: string;
  sourceIdentifier?: string | null;
  baseUrl?: string | null;
  refreshIntervalMinutes: number;
  enabled: boolean;
}

export interface SourceTaskProgress {
  taskId: string;
  sourceId: string;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  progressStage: string | null;
  progressPercent: number | null;
  errorMessage: string | null;
}

export const SOURCE_TYPE_META: Record<
  ConnectorSourceType,
  {
    label: string;
    shortLabel: string;
    defaultIntervalMinutes: number;
    minIntervalMinutes: number;
    identifierLabel: string;
    identifierPlaceholder: string;
    urlPlaceholder: string;
    helperText: string;
  }
> = {
  greenhouse: {
    label: "Greenhouse",
    shortLabel: "Greenhouse",
    defaultIntervalMinutes: 360,
    minIntervalMinutes: 60,
    identifierLabel: "Board token",
    identifierPlaceholder: "e.g. stripe or acme-corp",
    urlPlaceholder: "https://boards.greenhouse.io/acme-corp",
    helperText:
      "Uses the public Greenhouse job board API. Provide a board token or public Greenhouse board URL.",
  },
  lever: {
    label: "Lever",
    shortLabel: "Lever",
    defaultIntervalMinutes: 360,
    minIntervalMinutes: 60,
    identifierLabel: "Site identifier",
    identifierPlaceholder: "e.g. netflix or acme",
    urlPlaceholder: "https://jobs.lever.co/acme",
    helperText:
      "Uses the public Lever postings JSON feed. Provide the Lever site slug or public board URL.",
  },
  ashby: {
    label: "Ashby",
    shortLabel: "Ashby",
    defaultIntervalMinutes: 360,
    minIntervalMinutes: 60,
    identifierLabel: "Job board name",
    identifierPlaceholder: "e.g. linear or acme",
    urlPlaceholder: "https://jobs.ashbyhq.com/acme",
    helperText:
      "Uses the public Ashby job postings endpoint. Provide the board name or public Ashby URL.",
  },
  smartrecruiters: {
    label: "SmartRecruiters",
    shortLabel: "SmartRecruiters",
    defaultIntervalMinutes: 360,
    minIntervalMinutes: 60,
    identifierLabel: "Company slug",
    identifierPlaceholder: "e.g. armis or adyen",
    urlPlaceholder: "https://jobs.smartrecruiters.com/company",
    helperText:
      "Uses the public SmartRecruiters postings API. Provide the company slug or public SmartRecruiters board URL.",
  },
  workday: {
    label: "Workday",
    shortLabel: "Workday",
    defaultIntervalMinutes: 360,
    minIntervalMinutes: 60,
    identifierLabel: "Workday board reference",
    identifierPlaceholder:
      "e.g. tenant.wd1.myworkdayjobs.com/Site or the full board URL",
    urlPlaceholder: "https://tenant.wd1.myworkdayjobs.com/External",
    helperText:
      "Uses the public Workday CXS endpoint. Provide the full public Workday board URL or tenant/site reference.",
  },
  workable: {
    label: "Workable",
    shortLabel: "Workable",
    defaultIntervalMinutes: 360,
    minIntervalMinutes: 60,
    identifierLabel: "Workable account slug",
    identifierPlaceholder: "e.g. huggingface",
    urlPlaceholder: "https://apply.workable.com/company",
    helperText:
      "Uses the public Workable account/jobs API. Provide the account slug or public Workable board URL.",
  },
  bamboohr: {
    label: "BambooHR",
    shortLabel: "BambooHR",
    defaultIntervalMinutes: 360,
    minIntervalMinutes: 60,
    identifierLabel: "BambooHR company slug",
    identifierPlaceholder: "e.g. beehiiv",
    urlPlaceholder: "https://company.bamboohr.com/careers",
    helperText:
      "Uses the public BambooHR careers list/detail endpoints. Provide the company subdomain slug.",
  },
  breezy: {
    label: "Breezy HR",
    shortLabel: "Breezy",
    defaultIntervalMinutes: 360,
    minIntervalMinutes: 60,
    identifierLabel: "Breezy company slug",
    identifierPlaceholder: "e.g. hotelrunner",
    urlPlaceholder: "https://company.breezy.hr",
    helperText:
      "Uses the public Breezy JSON board and JobPosting JSON-LD detail pages. Provide the company subdomain slug.",
  },
  phenom: {
    label: "Phenom People",
    shortLabel: "Phenom",
    defaultIntervalMinutes: 360,
    minIntervalMinutes: 60,
    identifierLabel: "Careers host",
    identifierPlaceholder: "e.g. careers.rtx.com",
    urlPlaceholder: "https://careers.company.com/global/en",
    helperText:
      "Uses the public Phenom /widgets search API. Provide the careers host or final careers URL.",
  },
  scrape_recipe: {
    label: "Verified custom parser (internal API / embedded JSON / CSS)",
    shortLabel: "Custom parser",
    defaultIntervalMinutes: 720,
    minIntervalMinutes: 180,
    identifierLabel: "Optional label",
    identifierPlaceholder: "Optional label",
    urlPlaceholder: "https://company.com/api/jobs or https://company.com/careers",
    helperText:
      "Executes the verified scrape_config_json recipe from the CSV: internal_api, embedded_json, or html_selector.",
  },
  generic_career_page: {
    label: "Generic Career Page (JSON-LD / RSS / Atom)",
    shortLabel: "Career Page",
    defaultIntervalMinutes: 720,
    minIntervalMinutes: 180,
    identifierLabel: "Optional slug",
    identifierPlaceholder: "Optional label",
    urlPlaceholder: "https://company.com/careers or https://company.com/jobs.rss",
    helperText:
      "Supports public career pages with Schema.org JobPosting JSON-LD or RSS 2.0 / Atom feeds. JS-rendered portals without structured data are unsupported — use Manual Import instead.",
  },
  rss_feed: {
    label: "RSS / Atom job feed",
    shortLabel: "RSS Feed",
    defaultIntervalMinutes: 360,
    minIntervalMinutes: 60,
    identifierLabel: "Feed label (optional)",
    identifierPlaceholder: "Optional label",
    urlPlaceholder: "https://company.com/jobs.rss",
    helperText:
      "Reads an RSS 2.0 or Atom feed. The feed must contain job items with a title and link/description; arbitrary HTML or JSON is rejected during testing.",
  },
  json_feed: {
    label: "JSON job feed",
    shortLabel: "JSON Feed",
    defaultIntervalMinutes: 360,
    minIntervalMinutes: 60,
    identifierLabel: "Feed label (optional)",
    identifierPlaceholder: "Optional label",
    urlPlaceholder: "https://company.com/api/jobs.json",
    helperText:
      'Reads a JSON array or an object with a "jobs" array. Common keys: title, company/company_name, url/apply_url, description/content, location, posted_at/date, salary_min/max/currency.',
  },
};

export function getSourceTypeLabel(type: JobSourceType): string {
  switch (type) {
    case "greenhouse":
      return "Greenhouse";
    case "lever":
      return "Lever";
    case "ashby":
      return "Ashby";
    case "smartrecruiters":
      return "SmartRecruiters";
    case "workday":
      return "Workday";
    case "workable":
      return "Workable";
    case "bamboohr":
      return "BambooHR";
    case "breezy":
      return "Breezy HR";
    case "phenom":
      return "Phenom People";
    case "scrape_recipe":
      return "Custom Parser";
    case "generic_career_page":
      return "Generic Career Page";
    case "rss_feed":
      return "RSS / Atom Feed";
    case "json_feed":
      return "JSON Feed";
    case "adzuna":
      return "Adzuna (discovery)";
    case "manual":
      return "Manual Import";
    case "gmail":
      return "Gmail";
  }
}

export function getMinIntervalMinutes(type: JobSourceType): number {
  if (type in SOURCE_TYPE_META) {
    return SOURCE_TYPE_META[type as ConnectorSourceType].minIntervalMinutes;
  }
  return 60;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pickString(obj: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.length > 0) return val;
  }
  return null;
}

function pickNumber(obj: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "number" && Number.isFinite(val)) return val;
  }
  return null;
}

function pickBoolean(obj: Record<string, unknown>, keys: string[]): boolean | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "boolean") return val;
    if (val === 1) return true;
    if (val === 0) return false;
  }
  return null;
}

export function extractApiErrorMessage(payload: unknown, fallback: string): string {
  if (typeof payload === "string" && payload.trim()) {
    return payload.trim();
  }
  const root = asRecord(payload);
  if (!root) return fallback;

  const nestedError = asRecord(root.error);
  if (nestedError) {
    const msg = pickString(nestedError, ["message", "detail"]);
    const code = pickString(nestedError, ["code"]);
    if (msg && code) return `${msg} (${code})`;
    if (msg) return msg;
  }

  const directError = pickString(root, ["message", "error", "detail"]);
  return directError ?? fallback;
}

function isSourceType(val: string | null): val is JobSourceType {
  return (
    val === "greenhouse" ||
    val === "lever" ||
    val === "ashby" ||
    val === "smartrecruiters" ||
    val === "workday" ||
    val === "workable" ||
    val === "bamboohr" ||
    val === "breezy" ||
    val === "phenom" ||
    val === "scrape_recipe" ||
    val === "generic_career_page" ||
    val === "rss_feed" ||
    val === "json_feed" ||
    val === "adzuna" ||
    val === "manual" ||
    val === "gmail"
  );
}

function isHealthState(val: string | null): val is SourceHealthState {
  return (
    val === "healthy" ||
    val === "degraded" ||
    val === "failing" ||
    val === "paused" ||
    val === "untested"
  );
}

function isRunOutcome(val: string | null): val is SourceRunOutcome {
  return (
    val === "running" ||
    val === "succeeded" ||
    val === "partial" ||
    val === "failed" ||
    val === "skipped_not_modified"
  );
}

export function normalizeJobSource(raw: unknown): JobSourceItem | null {
  const rec = asRecord(raw);
  if (!rec) return null;

  const id = pickString(rec, ["id"]);
  if (!id) return null;

  const rawType = pickString(rec, ["sourceType", "source_type"]);
  const sourceType: JobSourceType = isSourceType(rawType)
    ? rawType
    : "generic_career_page";
  const defaultMin = getMinIntervalMinutes(sourceType);
  const rawHealth = pickString(rec, ["healthState", "health_state"]);
  const enabled = pickBoolean(rec, ["enabled"]) ?? true;

  return {
    id,
    sourceType,
    displayName:
      pickString(rec, ["displayName", "display_name", "name"]) ?? "Untitled source",
    companyId: pickString(rec, ["companyId", "company_id"]),
    sourceIdentifier: pickString(rec, ["sourceIdentifier", "source_identifier"]),
    baseUrl: pickString(rec, ["baseUrl", "base_url"]),
    config: asRecord(rec.config) ?? {},
    enabled,
    refreshIntervalMinutes:
      pickNumber(rec, ["refreshIntervalMinutes", "refresh_interval_minutes"]) ??
      (sourceType === "generic_career_page" ? 720 : 360),
    minRefreshIntervalMinutes:
      pickNumber(rec, [
        "minRefreshIntervalMinutes",
        "min_refresh_interval_minutes",
        "minimumIntervalMinutes",
      ]) ?? defaultMin,
    healthState: isHealthState(rawHealth)
      ? rawHealth
      : enabled
        ? "untested"
        : "paused",
    lastAttemptAt: pickString(rec, ["lastAttemptAt", "last_attempt_at"]),
    lastSuccessAt: pickString(rec, ["lastSuccessAt", "last_success_at"]),
    lastSuccessfulFullScanAt: pickString(rec, [
      "lastSuccessfulFullScanAt",
      "last_successful_full_scan_at",
    ]),
    consecutiveFailures:
      pickNumber(rec, ["consecutiveFailures", "consecutive_failures"]) ?? 0,
    lastErrorCode: pickString(rec, ["lastErrorCode", "last_error_code"]),
    lastErrorDetail: pickString(rec, ["lastErrorDetail", "last_error_detail"]),
    origin:
      pickString(rec, ["origin"]) === "discovery_scan"
        ? "discovery_scan"
        : "manual",
    discoveredViaScanId: pickString(rec, [
      "discoveredViaScanId",
      "discovered_via_scan_id",
    ]),
    approvalStatus: (() => {
      const raw = pickString(rec, ["approvalStatus", "approval_status"]);
      return raw === "pending" || raw === "rejected" ? raw : "approved";
    })(),
    createdAt: pickString(rec, ["createdAt", "created_at"]) ?? "",
    updatedAt: pickString(rec, ["updatedAt", "updated_at"]) ?? "",
  };
}

export function normalizeSourceRun(raw: unknown): SourceRunItem | null {
  const rec = asRecord(raw);
  if (!rec) return null;

  const id = pickString(rec, ["id"]);
  const sourceId = pickString(rec, ["sourceId", "source_id"]);
  if (!id || !sourceId) return null;

  const rawOutcome = pickString(rec, ["outcome", "status"]);
  return {
    id,
    sourceId,
    taskId: pickString(rec, ["taskId", "task_id"]),
    startedAt: pickString(rec, ["startedAt", "started_at"]) ?? "",
    completedAt: pickString(rec, ["completedAt", "completed_at"]),
    fetchedCount: pickNumber(rec, ["fetchedCount", "fetched_count"]) ?? 0,
    newCount: pickNumber(rec, ["newCount", "new_count"]) ?? 0,
    updatedCount: pickNumber(rec, ["updatedCount", "updated_count"]) ?? 0,
    closedCount: pickNumber(rec, ["closedCount", "closed_count"]) ?? 0,
    isCompleteSnapshot:
      pickBoolean(rec, ["isCompleteSnapshot", "is_complete_snapshot"]) ?? false,
    outcome: isRunOutcome(rawOutcome) ? rawOutcome : "running",
    errorCode: pickString(rec, ["errorCode", "error_code"]),
    errorDetail: pickString(rec, ["errorDetail", "error_detail"]),
    createdAt: pickString(rec, ["createdAt", "created_at"]) ?? "",
  };
}
