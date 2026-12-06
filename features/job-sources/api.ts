import {
  asRecord,
  extractApiErrorMessage,
  normalizeAdzunaStatus,
  normalizeJobSource,
  normalizeSourceRun,
  type AdzunaCredentialStatus,
  type AdzunaTestResult,
  type DiscoveryScanSummary,
  type JobSourceApprovalStatus,
  type JobSourceItem,
  type SourceFormInput,
  type SourceRunItem,
  type SourceRunTaskResponse,
  type SourceTaskProgress,
  type SourceTestResult,
} from "./types";

async function parseJsonSafe(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export async function listSources(): Promise<JobSourceItem[]> {
  const response = await fetch("/api/sources", {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(data, `Failed to load sources (HTTP ${response.status}).`)
    );
  }

  const root = asRecord(data);
  const rawList = Array.isArray(data)
    ? data
    : Array.isArray(root?.sources)
      ? root.sources
      : Array.isArray(root?.items)
        ? root.items
        : [];

  return rawList
    .map(normalizeJobSource)
    .filter((item): item is JobSourceItem => item !== null);
}

export async function createSource(input: SourceFormInput): Promise<JobSourceItem> {
  const response = await fetch("/api/sources", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      sourceType: input.sourceType,
      displayName: input.displayName.trim(),
      sourceIdentifier: input.sourceIdentifier?.trim() || null,
      baseUrl: input.baseUrl?.trim() || null,
      refreshIntervalMinutes: input.refreshIntervalMinutes,
      enabled: input.enabled,
    }),
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(data, `Failed to create source (HTTP ${response.status}).`)
    );
  }

  const root = asRecord(data);
  const candidate = root?.source ?? root?.item ?? data;
  const normalized = normalizeJobSource(candidate);
  if (!normalized) {
    throw new Error("Server returned an unexpected source payload.");
  }
  return normalized;
}

export async function updateSource(
  id: string,
  patch: Partial<SourceFormInput>
): Promise<JobSourceItem> {
  const body: Record<string, unknown> = {};
  if (patch.displayName !== undefined) body.displayName = patch.displayName.trim();
  if (patch.sourceIdentifier !== undefined) {
    body.sourceIdentifier = patch.sourceIdentifier?.trim() || null;
  }
  if (patch.baseUrl !== undefined) {
    body.baseUrl = patch.baseUrl?.trim() || null;
  }
  if (patch.refreshIntervalMinutes !== undefined) {
    body.refreshIntervalMinutes = patch.refreshIntervalMinutes;
  }
  if (patch.enabled !== undefined) {
    body.enabled = patch.enabled;
  }

  const response = await fetch(`/api/sources/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(data, `Failed to update source (HTTP ${response.status}).`)
    );
  }

  const root = asRecord(data);
  const candidate = root?.source ?? root?.item ?? data;
  const normalized = normalizeJobSource(candidate);
  if (!normalized) {
    throw new Error("Server returned an unexpected source payload.");
  }
  return normalized;
}

export async function deleteSource(id: string): Promise<void> {
  const response = await fetch(`/api/sources/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: { Accept: "application/json" },
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(data, `Failed to remove source (HTTP ${response.status}).`)
    );
  }
}

export async function testSource(id: string): Promise<SourceTestResult> {
  const response = await fetch(`/api/sources/${encodeURIComponent(id)}/test`, {
    method: "POST",
    headers: { Accept: "application/json" },
  });
  const data = await parseJsonSafe(response);
  const root = asRecord(data);
  const result = asRecord(root?.result) ?? root;

  if (!response.ok) {
    const errRec = asRecord(root?.error);
    return {
      ok: false,
      sourceId: id,
      message: extractApiErrorMessage(
        data,
        `Source validation failed (HTTP ${response.status}).`
      ),
      sampleCount: null,
      detectedFormat: null,
      errorCode: typeof errRec?.code === "string" ? errRec.code : null,
    };
  }

  const valid =
    typeof result?.valid === "boolean"
      ? result.valid
      : typeof result?.ok === "boolean"
        ? result.ok
        : true;
  const sampleCount =
    typeof result?.sampleCount === "number"
      ? result.sampleCount
      : typeof result?.jobCount === "number"
        ? result.jobCount
        : typeof result?.fetchedCount === "number"
          ? result.fetchedCount
          : null;

  return {
    ok: valid,
    sourceId: id,
    message:
      typeof result?.message === "string" && result.message
        ? result.message
        : valid
          ? "Source responded with valid public job listings."
          : "Source validation did not return supported job listings.",
    sampleCount,
    detectedFormat:
      typeof result?.detectedFormat === "string"
        ? result.detectedFormat
        : typeof result?.format === "string"
          ? result.format
          : null,
    errorCode:
      typeof result?.errorCode === "string" ? result.errorCode : null,
  };
}

export async function runSourceScan(id: string): Promise<SourceRunTaskResponse> {
  const response = await fetch(`/api/sources/${encodeURIComponent(id)}/run`, {
    method: "POST",
    headers: { Accept: "application/json" },
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(data, `Failed to queue source scan (HTTP ${response.status}).`)
    );
  }

  const root = asRecord(data);
  const taskRec = asRecord(root?.task);
  const taskId =
    (typeof root?.taskId === "string" && root.taskId) ||
    (typeof taskRec?.id === "string" && taskRec.id) ||
    (typeof root?.id === "string" && root.id) ||
    "";
  const statusRaw =
    (typeof root?.status === "string" && root.status) ||
    (typeof taskRec?.status === "string" && taskRec.status) ||
    "queued";

  return {
    taskId,
    status: statusRaw as SourceRunTaskResponse["status"],
    sourceId: id,
    message: typeof root?.message === "string" ? root.message : null,
  };
}

export async function listSourceRuns(id: string): Promise<SourceRunItem[]> {
  const response = await fetch(`/api/sources/${encodeURIComponent(id)}/runs`, {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(
        data,
        `Failed to load source runs (HTTP ${response.status}).`
      )
    );
  }

  const root = asRecord(data);
  const rawList = Array.isArray(data)
    ? data
    : Array.isArray(root?.runs)
      ? root.runs
      : Array.isArray(root?.items)
        ? root.items
        : [];

  return rawList
    .map(normalizeSourceRun)
    .filter((item): item is SourceRunItem => item !== null);
}

export async function getTaskProgress(
  taskId: string,
  sourceId: string
): Promise<SourceTaskProgress | null> {
  try {
    const response = await fetch(`/api/tasks/${encodeURIComponent(taskId)}`, {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
    if (!response.ok) return null;
    const data = await parseJsonSafe(response);
    const root = asRecord(data);
    const task = asRecord(root?.task) ?? root;
    if (!task || typeof task.status !== "string") return null;

    return {
      taskId,
      sourceId,
      status: task.status as SourceTaskProgress["status"],
      progressStage:
        typeof task.progressStage === "string" ? task.progressStage : null,
      progressPercent:
        typeof task.progressPercent === "number" ? task.progressPercent : null,
      errorMessage:
        typeof task.errorMessage === "string" ? task.errorMessage : null,
    };
  } catch {
    return null;
  }
}

export async function updateSourceApproval(
  id: string,
  input: { approvalStatus: JobSourceApprovalStatus; enabled?: boolean }
): Promise<JobSourceItem> {
  const response = await fetch(
    `/api/sources/${encodeURIComponent(id)}/approval`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(input),
    }
  );
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(
        data,
        `Failed to update source approval (HTTP ${response.status}).`
      )
    );
  }
  const root = asRecord(data);
  const candidate = root?.source ?? data;
  const normalized = normalizeJobSource(candidate);
  if (!normalized) {
    throw new Error("Server returned an unexpected source payload.");
  }
  return normalized;
}

function normalizeDiscoveryScan(raw: unknown): DiscoveryScanSummary | null {
  const rec = asRecord(raw);
  if (!rec || typeof rec.id !== "string") return null;
  const statusRaw = typeof rec.status === "string" ? rec.status : "queued";
  const status: DiscoveryScanSummary["status"] =
    statusRaw === "running" ||
    statusRaw === "succeeded" ||
    statusRaw === "failed" ||
    statusRaw === "cancelled"
      ? statusRaw
      : "queued";
  return {
    id: rec.id,
    status,
    regionFilter: typeof rec.regionFilter === "string" ? rec.regionFilter : null,
    jobsDiscoveredCount:
      typeof rec.jobsDiscoveredCount === "number" ? rec.jobsDiscoveredCount : 0,
    sourcesDiscoveredCount:
      typeof rec.sourcesDiscoveredCount === "number"
        ? rec.sourcesDiscoveredCount
        : 0,
    sourcesPromotedCount:
      typeof rec.sourcesPromotedCount === "number"
        ? rec.sourcesPromotedCount
        : 0,
    startedAt: typeof rec.startedAt === "string" ? rec.startedAt : null,
    completedAt: typeof rec.completedAt === "string" ? rec.completedAt : null,
    createdAt: typeof rec.createdAt === "string" ? rec.createdAt : "",
    errorMessage: typeof rec.errorMessage === "string" ? rec.errorMessage : null,
  };
}

export async function startDiscoveryScan(options?: {
  searchProfileId?: string | null;
  regionFilter?: string;
}): Promise<{
  scanId: string;
  taskId: string;
  deduplicated: boolean;
  scan: DiscoveryScanSummary | null;
}> {
  const response = await fetch("/api/discovery/scan", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(options ?? {}),
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(
        data,
        `Failed to start discovery scan (HTTP ${response.status}).`
      )
    );
  }
  const root = asRecord(data);
  const scan = normalizeDiscoveryScan(root?.scan);
  return {
    scanId:
      typeof root?.scanId === "string" ? root.scanId : scan?.id ?? "",
    taskId: typeof root?.taskId === "string" ? root.taskId : "",
    deduplicated: Boolean(root?.deduplicated),
    scan,
  };
}

export async function getDiscoveryScanStatus(
  scanId: string
): Promise<DiscoveryScanSummary | null> {
  try {
    const response = await fetch(
      `/api/discovery/scans/${encodeURIComponent(scanId)}`,
      {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
      }
    );
    if (!response.ok) return null;
    const data = await parseJsonSafe(response);
    const root = asRecord(data);
    return normalizeDiscoveryScan(root?.scan);
  } catch {
    return null;
  }
}

export async function getAdzunaStatus(): Promise<AdzunaCredentialStatus> {
  const response = await fetch("/api/integrations/adzuna", {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(
        data,
        `Failed to load Adzuna status (HTTP ${response.status}).`
      )
    );
  }
  const root = asRecord(data);
  return normalizeAdzunaStatus(root?.status ?? root);
}

export async function saveAdzunaCredentials(input: {
  appId: string;
  appKey: string;
  country: string;
}): Promise<AdzunaCredentialStatus> {
  const response = await fetch("/api/integrations/adzuna", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      appId: input.appId.trim(),
      appKey: input.appKey.trim(),
      country: input.country.trim().toLowerCase(),
    }),
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(
        data,
        `Failed to save Adzuna credentials (HTTP ${response.status}).`
      )
    );
  }
  const root = asRecord(data);
  return normalizeAdzunaStatus(root?.status ?? root);
}

export async function clearAdzunaCredentials(): Promise<AdzunaCredentialStatus> {
  const response = await fetch("/api/integrations/adzuna", {
    method: "DELETE",
    headers: { Accept: "application/json" },
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(
        data,
        `Failed to clear Adzuna credentials (HTTP ${response.status}).`
      )
    );
  }
  const root = asRecord(data);
  return normalizeAdzunaStatus(root?.status ?? root);
}

export async function testAdzunaCredentials(input?: {
  appId?: string;
  appKey?: string;
  country?: string;
}): Promise<AdzunaTestResult> {
  const body =
    input && input.appId?.trim() && input.appKey?.trim()
      ? {
          appId: input.appId.trim(),
          appKey: input.appKey.trim(),
          country: input.country?.trim().toLowerCase() || "in",
        }
      : {};
  const response = await fetch("/api/integrations/adzuna", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(
        data,
        `Adzuna test failed (HTTP ${response.status}).`
      )
    );
  }
  const root = asRecord(data);
  const result = asRecord(root?.result) ?? root;
  return {
    ok: Boolean(result?.ok),
    message:
      typeof result?.message === "string"
        ? result.message
        : "Adzuna connection test finished.",
    sampleCount:
      typeof result?.sampleCount === "number" ? result.sampleCount : 0,
    country: typeof result?.country === "string" ? result.country : "in",
  };
}

export async function getLatestDiscoveryScan(): Promise<DiscoveryScanSummary | null> {
  try {
    const response = await fetch("/api/discovery/scan?limit=1", {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
    if (!response.ok) return null;
    const data = await parseJsonSafe(response);
    const root = asRecord(data);
    const items = Array.isArray(root?.items) ? root.items : [];
    return items.length > 0 ? normalizeDiscoveryScan(items[0]) : null;
  } catch {
    return null;
  }
}
