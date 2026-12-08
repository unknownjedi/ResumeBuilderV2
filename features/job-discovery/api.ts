import {
  asRecord,
  extractApiErrorMessage,
  normalizeCompensationOverride,
  normalizeDuplicateCandidate,
  normalizeJobDetailItem,
  normalizeJobListItem,
  normalizeWatchlistItem,
  type CandidateResponse,
  type CompensationOverrideItem,
  type DuplicateCandidateItem,
  type ImportJobInput,
  type ImportJobResponse,
  type JobDetailItem,
  type JobLinkPreview,
  type JobListItem,
  type JobsListResponse,
  type ListJobsParams,
  type RequirementPriority,
  type SalaryPeriod,
  type SourceFilterOption,
  type UserJobDiscoveryState,
  type WatchlistItem,
  type WorkplaceType,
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

export async function listJobs(params: ListJobsParams = {}): Promise<JobsListResponse> {
  const qs = new URLSearchParams();
  if (params.q && params.q.trim()) qs.set("q", params.q.trim());
  if (params.state) qs.set("discoveryState", params.state);
  if (params.sourceId && params.sourceId !== "all") {
    qs.set("sourceId", params.sourceId);
  }
  if (params.workplaceType && params.workplaceType !== "all") {
    qs.set("workplaceType", params.workplaceType);
  }
  if (params.postedDate && params.postedDate !== "any") {
    const windowDays: Record<string, number> = {
      "24h": 1,
      "3d": 3,
      "7d": 7,
      "30d": 30,
    };
    const days = windowDays[params.postedDate];
    if (days) {
      qs.set(
        "postedSince",
        new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
      );
    } else if (params.postedDate === "known_only") {
      qs.set("postedSince", "1970-01-01T00:00:00.000Z");
    }
  }
  if (params.sort) qs.set("sort", params.sort);
  if (params.searchProfileId) {
    qs.set("searchProfileId", params.searchProfileId);
  }
  if (params.matchStatus) qs.set("matchStatus", params.matchStatus);
  if (typeof params.limit === "number") qs.set("limit", String(params.limit));
  if (typeof params.offset === "number") qs.set("offset", String(params.offset));

  const query = qs.toString();
  const response = await fetch(`/api/jobs${query ? `?${query}` : ""}`, {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(data, `Failed to load jobs (HTTP ${response.status}).`)
    );
  }

  const root = asRecord(data);
  const rawItems = Array.isArray(data)
    ? data
    : Array.isArray(root?.items)
      ? root.items
      : Array.isArray(root?.jobs)
        ? root.jobs
        : [];

  const items = rawItems
    .map(normalizeJobListItem)
    .filter((item): item is JobListItem => item !== null);

  const rawSources = Array.isArray(root?.sources) ? root.sources : [];
  const sources: SourceFilterOption[] = rawSources
    .map((s) => {
      const r = asRecord(s);
      if (!r || typeof r.id !== "string") return null;
      return {
        id: r.id,
        displayName:
          typeof r.displayName === "string"
            ? r.displayName
            : typeof r.name === "string"
              ? r.name
              : r.id,
        sourceType: typeof r.sourceType === "string" ? r.sourceType : "manual",
      };
    })
    .filter((s): s is SourceFilterOption => s !== null);

  return {
    items,
    total: typeof root?.total === "number" ? root.total : items.length,
    pendingDuplicateCount:
      typeof root?.pendingDuplicateCount === "number"
        ? root.pendingDuplicateCount
        : items.filter((i) => i.hasDuplicateCandidates).length,
    sources,
  };
}

export async function getJobDetail(
  id: string,
  searchProfileId?: string | null
): Promise<JobDetailItem> {
  const qs = new URLSearchParams();
  if (searchProfileId) qs.set("searchProfileId", searchProfileId);
  const query = qs.toString();

  const response = await fetch(
    `/api/jobs/${encodeURIComponent(id)}${query ? `?${query}` : ""}`,
    {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
    }
  );
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(data, `Failed to load job details (HTTP ${response.status}).`)
    );
  }

  const normalized = normalizeJobDetailItem(data);
  if (!normalized) {
    throw new Error("Server returned an unexpected job detail payload.");
  }
  return normalized;
}

export async function importManualJob(
  input: ImportJobInput
): Promise<ImportJobResponse> {
  const payload: Record<string, unknown> = {};
  if (input.url?.trim()) payload.url = input.url.trim();
  if (input.descriptionText?.trim()) {
    payload.descriptionText = input.descriptionText.trim();
  }
  if (input.title?.trim()) payload.title = input.title.trim();
  if (input.companyName?.trim()) payload.companyName = input.companyName.trim();
  if (input.locationText?.trim()) payload.locationText = input.locationText.trim();
  if (input.workplaceType && input.workplaceType !== "unspecified") {
    payload.workplaceType = input.workplaceType;
  }
  if (input.employmentType?.trim()) {
    payload.employmentType = input.employmentType.trim();
  }
  if (input.searchProfileId) {
    payload.searchProfileId = input.searchProfileId;
  }

  const response = await fetch("/api/jobs/import", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(data, `Failed to import job (HTTP ${response.status}).`)
    );
  }

  const root = asRecord(data);
  const job = normalizeJobDetailItem(data);
  if (!job) {
    throw new Error("Server returned an unexpected job import payload.");
  }

  const rawDups = Array.isArray(root?.duplicateCandidates)
    ? root.duplicateCandidates
    : [];
  const duplicateCandidates = rawDups
    .map(normalizeDuplicateCandidate)
    .filter((d): d is DuplicateCandidateItem => d !== null);

  const rawExclusion = asRecord(root?.exclusion);
  const exclusion =
    rawExclusion && typeof rawExclusion.kind === "string"
      ? {
          searchProfileId:
            typeof rawExclusion.searchProfileId === "string"
              ? rawExclusion.searchProfileId
              : null,
          kind: rawExclusion.kind,
          value:
            typeof rawExclusion.value === "string" ? rawExclusion.value : "",
          reason:
            typeof rawExclusion.reason === "string" ? rawExclusion.reason : "",
        }
      : null;

  return {
    job,
    duplicateCandidates,
    created: typeof root?.created === "boolean" ? root.created : true,
    exclusion,
  };
}

export async function previewJobLink(url: string): Promise<JobLinkPreview> {
  const response = await fetch("/api/jobs/preview", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ url: url.trim() }),
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(
        data,
        `Failed to fetch job details (HTTP ${response.status}).`
      )
    );
  }

  const root = asRecord(data);
  const preview = asRecord(root?.preview);
  if (!preview) {
    throw new Error("Server returned an unexpected job preview payload.");
  }

  const workplaceTypeRaw =
    typeof preview.workplaceType === "string" ? preview.workplaceType : "";
  const workplaceType: WorkplaceType =
    workplaceTypeRaw === "remote" ||
    workplaceTypeRaw === "hybrid" ||
    workplaceTypeRaw === "onsite"
      ? workplaceTypeRaw
      : "unspecified";

  return {
    title: typeof preview.title === "string" ? preview.title : "",
    companyName:
      typeof preview.companyName === "string" ? preview.companyName : "",
    locationText:
      typeof preview.locationText === "string" ? preview.locationText : null,
    workplaceType,
    employmentType:
      typeof preview.employmentType === "string" ? preview.employmentType : null,
    descriptionText:
      typeof preview.descriptionText === "string"
        ? preview.descriptionText
        : "",
    descriptionHtmlSanitized:
      typeof preview.descriptionHtmlSanitized === "string"
        ? preview.descriptionHtmlSanitized
        : null,
    canonicalUrl:
      typeof preview.canonicalUrl === "string" ? preview.canonicalUrl : null,
    applyUrl: typeof preview.applyUrl === "string" ? preview.applyUrl : null,
    employerPostedAt:
      typeof preview.employerPostedAt === "string"
        ? preview.employerPostedAt
        : null,
    salaryMin:
      typeof preview.salaryMin === "number" ? preview.salaryMin : null,
    salaryMax:
      typeof preview.salaryMax === "number" ? preview.salaryMax : null,
    salaryCurrency:
      typeof preview.salaryCurrency === "string"
        ? preview.salaryCurrency
        : null,
    salaryPeriod:
      typeof preview.salaryPeriod === "string" ? preview.salaryPeriod : null,
  };
}

export async function updateJobDiscoveryState(
  id: string,
  state: UserJobDiscoveryState | "active" | null,
  options?: {
    searchProfileId?: string | null;
    notes?: string;
    mismatchReason?: string | null;
  }
): Promise<{ state: UserJobDiscoveryState | null }> {
  const nextState: UserJobDiscoveryState | "active" = state ?? "active";
  const body: Record<string, unknown> = { state: nextState };
  if (options?.searchProfileId) {
    body.searchProfileId = options.searchProfileId;
  }
  if (options?.notes !== undefined) {
    body.notes = options.notes;
  }
  if (options?.mismatchReason !== undefined) {
    body.mismatchReason = options.mismatchReason;
  }

  const response = await fetch(`/api/jobs/${encodeURIComponent(id)}/state`, {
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
      extractApiErrorMessage(data, `Failed to update job state (HTTP ${response.status}).`)
    );
  }

  const root = asRecord(data);
  const stateObj = asRecord(root?.state);
  const hasStateDiscoveryField =
    stateObj !== null && "discoveryState" in stateObj;
  const rawReturned = hasStateDiscoveryField
    ? (typeof stateObj.discoveryState === "string"
        ? stateObj.discoveryState
        : null)
    : (typeof root?.state === "string" ? root.state : null) ??
      (typeof root?.discoveryState === "string" ? root.discoveryState : null) ??
      nextState;

  return {
    state:
      rawReturned === null || rawReturned === "active"
        ? null
        : (rawReturned as UserJobDiscoveryState),
  };
}

export async function listDuplicateCandidates(
  state: "proposed" | "dismissed" | "merged" | "all" = "proposed"
): Promise<DuplicateCandidateItem[]> {
  const response = await fetch(
    `/api/duplicates?state=${encodeURIComponent(state)}`,
    {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
    }
  );
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(
        data,
        `Failed to load duplicate candidates (HTTP ${response.status}).`
      )
    );
  }

  const root = asRecord(data);
  const rawList = Array.isArray(data)
    ? data
    : Array.isArray(root?.candidates)
      ? root.candidates
      : Array.isArray(root?.duplicates)
        ? root.duplicates
        : Array.isArray(root?.items)
          ? root.items
          : [];

  return rawList
    .map(normalizeDuplicateCandidate)
    .filter((item): item is DuplicateCandidateItem => item !== null);
}

export async function mergeDuplicateCandidate(
  candidateId: string,
  keepJobId?: string
): Promise<{ canonicalJobId: string | null }> {
  const response = await fetch(
    `/api/duplicates/${encodeURIComponent(candidateId)}/merge`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(keepJobId ? { keepJobId } : {}),
    }
  );
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(
        data,
        `Failed to merge duplicate jobs (HTTP ${response.status}).`
      )
    );
  }

  const root = asRecord(data);
  return {
    canonicalJobId:
      typeof root?.canonicalJobId === "string" ? root.canonicalJobId : null,
  };
}

export interface AutoResolveDuplicatesResult {
  resolved: number;
  skipped: number;
  failed: number;
  results: Array<{
    id: string;
    status: "merged" | "skipped" | "failed";
    keepJobId: string | null;
    error?: string;
  }>;
}

export async function autoResolveDuplicates(): Promise<AutoResolveDuplicatesResult> {
  const response = await fetch("/api/duplicates/auto-resolve", {
    method: "POST",
    headers: { Accept: "application/json" },
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(
        data,
        `Failed to auto-resolve duplicates (HTTP ${response.status}).`
      )
    );
  }
  const root = asRecord(data);
  return {
    resolved: typeof root?.resolved === "number" ? root.resolved : 0,
    skipped: typeof root?.skipped === "number" ? root.skipped : 0,
    failed: typeof root?.failed === "number" ? root.failed : 0,
    results: Array.isArray(root?.results)
      ? root.results
          .map((item) => {
            const rec = asRecord(item);
            if (!rec || typeof rec.id !== "string") return null;
            const status = rec.status;
            if (status !== "merged" && status !== "skipped" && status !== "failed") {
              return null;
            }
            return {
              id: rec.id,
              status,
              keepJobId:
                typeof rec.keepJobId === "string" ? rec.keepJobId : null,
              ...(typeof rec.error === "string" ? { error: rec.error } : {}),
            };
          })
          .filter(
            (
              item
            ): item is AutoResolveDuplicatesResult["results"][number] =>
              item !== null
          )
      : [],
  };
}

export async function dismissDuplicateCandidate(
  candidateId: string
): Promise<void> {
  const response = await fetch(
    `/api/duplicates/${encodeURIComponent(candidateId)}/dismiss`,
    {
      method: "POST",
      headers: { Accept: "application/json" },
    }
  );
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(
        data,
        `Failed to dismiss duplicate suggestion (HTTP ${response.status}).`
      )
    );
  }
}

export async function analyzeJob(
  jobId: string,
  options?: {
    searchProfileId?: string | null;
    mode?: "auto_or_ai" | "ai_required" | "deterministic";
    recomputeMatches?: boolean;
  }
): Promise<{
  taskId: string | null;
  status: string | null;
  deduplicated: boolean;
}> {
  const body: Record<string, unknown> = {};
  if (options?.searchProfileId) body.searchProfileId = options.searchProfileId;
  if (options?.mode) body.mode = options.mode;
  if (options?.recomputeMatches !== undefined) {
    body.recomputeMatches = options.recomputeMatches;
  }

  const response = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/analyze`, {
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
      extractApiErrorMessage(data, `Failed to analyze job (HTTP ${response.status}).`)
    );
  }

  const root = asRecord(data);
  const taskRec = asRecord(root?.task);
  return {
    taskId:
      (typeof root?.taskId === "string" ? root.taskId : null) ??
      (typeof taskRec?.id === "string" ? taskRec.id : null),
    status:
      (typeof root?.status === "string" ? root.status : null) ??
      (typeof taskRec?.status === "string" ? taskRec.status : null),
    deduplicated: Boolean(root?.deduplicated),
  };
}

export async function recomputeJobMatch(
  jobId: string,
  searchProfileId: string
): Promise<Record<string, unknown>> {
  const response = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/match`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ searchProfileId }),
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(
        data,
        `Failed to recompute match (HTTP ${response.status}).`
      )
    );
  }
  return asRecord(data) ?? {};
}

export interface UpdateJobRequirementPayload {
  candidateResponse?: CandidateResponse;
  userPriorityOverride?: RequirementPriority | null;
  overrideState?: "active" | "orphaned";
  evidenceLinkIds?: string[];
  recomputeMatches?: boolean;
}

export async function updateJobRequirement(
  jobId: string,
  requirementId: string,
  payload: UpdateJobRequirementPayload
): Promise<Record<string, unknown>> {
  const cleanBody: Record<string, unknown> = {};
  if (payload.candidateResponse !== undefined) {
    cleanBody.candidateResponse = payload.candidateResponse;
  }
  if (payload.userPriorityOverride !== undefined) {
    cleanBody.userPriorityOverride = payload.userPriorityOverride;
  }
  if (payload.overrideState !== undefined) {
    cleanBody.overrideState = payload.overrideState;
  }
  if (payload.evidenceLinkIds && payload.evidenceLinkIds.length > 0) {
    cleanBody.evidenceLinkIds = payload.evidenceLinkIds;
  }
  if (payload.recomputeMatches !== undefined) {
    cleanBody.recomputeMatches = payload.recomputeMatches;
  }

  const response = await fetch(
    `/api/jobs/${encodeURIComponent(jobId)}/requirements/${encodeURIComponent(requirementId)}`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(cleanBody),
    }
  );
  const data = await parseJsonSafe(response);

  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(
        data,
        `Failed to update requirement (HTTP ${response.status}).`
      )
    );
  }
  return asRecord(data) ?? {};
}

export interface UpsertCompensationOverridePayload {
  minAmount: number | null;
  maxAmount: number | null;
  currency: string | null;
  period: SalaryPeriod | null;
  note?: string | null;
}

export async function upsertCompensationOverride(
  jobId: string,
  payload: UpsertCompensationOverridePayload
): Promise<CompensationOverrideItem | null> {
  const cleanBody: Record<string, unknown> = {
    minAmount: payload.minAmount,
    maxAmount: payload.maxAmount,
    currency: payload.currency,
    period: payload.period,
    note: payload.note ?? null,
  };
  const response = await fetch(
    `/api/jobs/${encodeURIComponent(jobId)}/compensation-override`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(cleanBody),
    }
  );
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(
        data,
        `Failed to save compensation override (HTTP ${response.status}).`
      )
    );
  }
  const root = asRecord(data);
  return normalizeCompensationOverride(
    root?.compensationOverride ?? root?.override ?? data
  );
}

export async function deleteCompensationOverride(jobId: string): Promise<void> {
  const response = await fetch(
    `/api/jobs/${encodeURIComponent(jobId)}/compensation-override`,
    {
      method: "DELETE",
      headers: { Accept: "application/json" },
    }
  );
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(
        data,
        `Failed to remove compensation override (HTTP ${response.status}).`
      )
    );
  }
}

export interface ExportJobPacketOptions {
  searchProfileId?: string | null;
  resumeVersionId?: string | null;
  coverLetterId?: string | null;
  includePdf?: boolean;
}

function filenameFromContentDisposition(header: string | null): string | null {
  if (!header) return null;
  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      return utf8Match[1];
    }
  }
  const quotedMatch = /filename="([^"]+)"/i.exec(header);
  if (quotedMatch?.[1]) return quotedMatch[1];
  const plainMatch = /filename=([^;]+)/i.exec(header);
  return plainMatch?.[1]?.trim() ?? null;
}

/**
 * Requests a bundled application packet ZIP for a job and triggers a browser download.
 */
export async function listWatchlist(): Promise<WatchlistItem[]> {
  const response = await fetch("/api/watchlist", {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(
        data,
        `Failed to load watchlist companies (HTTP ${response.status}).`
      )
    );
  }
  const root = asRecord(data);
  const rawList = Array.isArray(root?.items) ? root.items : [];
  return rawList
    .map(normalizeWatchlistItem)
    .filter((item): item is WatchlistItem => item !== null);
}

export async function createWatchlistCompany(input: {
  companyName: string;
  website?: string | null;
  autoScan?: boolean;
  notes?: string | null;
}): Promise<WatchlistItem> {
  const response = await fetch("/api/watchlist", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      companyName: input.companyName.trim(),
      website: input.website?.trim() || null,
      autoScan: input.autoScan ?? true,
      notes: input.notes ?? null,
    }),
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(
        data,
        `Failed to add watchlist company (HTTP ${response.status}).`
      )
    );
  }
  const root = asRecord(data);
  const normalized = normalizeWatchlistItem(root?.entry ?? root?.item ?? data);
  if (!normalized) {
    throw new Error("Server returned an unexpected watchlist payload.");
  }
  return normalized;
}

export async function updateWatchlistCompany(
  id: string,
  patch: { autoScan?: boolean; notes?: string | null; website?: string | null }
): Promise<WatchlistItem> {
  const body: Record<string, unknown> = {};
  if (patch.autoScan !== undefined) body.autoScan = patch.autoScan;
  if (patch.notes !== undefined) body.notes = patch.notes;
  if (patch.website !== undefined) body.website = patch.website?.trim() || null;

  const response = await fetch(`/api/watchlist/${encodeURIComponent(id)}`, {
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
      extractApiErrorMessage(
        data,
        `Failed to update watchlist company (HTTP ${response.status}).`
      )
    );
  }
  const root = asRecord(data);
  const normalized = normalizeWatchlistItem(root?.entry ?? root?.item ?? data);
  if (!normalized) {
    throw new Error("Server returned an unexpected watchlist payload.");
  }
  return normalized;
}

export async function deleteWatchlistCompany(id: string): Promise<void> {
  const response = await fetch(`/api/watchlist/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: { Accept: "application/json" },
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(
        data,
        `Failed to remove watchlist company (HTTP ${response.status}).`
      )
    );
  }
}

export async function resolveWatchlistCompany(id: string): Promise<{
  entry: WatchlistItem | null;
  resolved: boolean;
  message: string;
}> {
  const response = await fetch(
    `/api/watchlist/${encodeURIComponent(id)}/resolve`,
    {
      method: "POST",
      headers: { Accept: "application/json" },
    }
  );
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(
        data,
        `Failed to resolve watchlist company (HTTP ${response.status}).`
      )
    );
  }
  const root = asRecord(data);
  return {
    entry: normalizeWatchlistItem(root?.entry ?? root?.item ?? null),
    resolved: Boolean(root?.resolved),
    message:
      typeof root?.message === "string"
        ? root.message
        : "Career portal resolution finished.",
  };
}

export async function exportJobPacket(
  jobId: string,
  options: ExportJobPacketOptions = {}
): Promise<string> {
  const body: Record<string, unknown> = {};
  if (options.searchProfileId) body.searchProfileId = options.searchProfileId;
  if (options.resumeVersionId) body.resumeVersionId = options.resumeVersionId;
  if (options.coverLetterId) body.coverLetterId = options.coverLetterId;
  if (options.includePdf !== undefined) body.includePdf = options.includePdf;

  const response = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/packet`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/zip, application/json",
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const data = await parseJsonSafe(response);
    throw new Error(
      extractApiErrorMessage(
        data,
        `Failed to export application packet (HTTP ${response.status}).`
      )
    );
  }

  const blob = await response.blob();
  const filename =
    filenameFromContentDisposition(
      response.headers.get("content-disposition")
    ) ?? "application-packet.zip";

  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    URL.revokeObjectURL(objectUrl);
  }

  return filename;
}
