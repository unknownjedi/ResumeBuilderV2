import type { EvidenceTargetType, VerificationStatus } from "@/features/career-profile/types";
import {
  asRecord,
  normalizeAiUpdateProposal,
  normalizeAtsEvaluation,
  normalizeBulletVariantItem,
  normalizeDocumentExport,
  normalizePersonaSummary,
  normalizeResumeDraftDetail,
  normalizeResumeDraftSummary,
  normalizeResumeVersion,
  type AiUpdateProposalResult,
  type AiUpdateScope,
  type AtsEvaluationRecord,
  type BulletVariantItem,
  type DocumentExportRecord,
  type ExportFormat,
  type PaperSize,
  type PersonaSummary,
  type RefineResumeResult,
  type ResumeDraftDetail,
  type ResumeDraftState,
  type ResumeDraftSummary,
  type ResumeTemplateSettings,
  type ResumeVersionRecord,
  type StructuredResumeContent,
  type UserEditedState,
} from "./types";

export class ResumeApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly details: Record<string, unknown> | null;

  constructor(
    message: string,
    status: number,
    code: string | null = null,
    details: Record<string, unknown> | null = null
  ) {
    super(message);
    this.name = "ResumeApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function parseJsonSafe(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function buildApiError(data: unknown, status: number, fallback: string): ResumeApiError {
  if (typeof data === "string" && data.trim()) {
    return new ResumeApiError(data.trim(), status);
  }
  const obj = asRecord(data);
  if (!obj) {
    return new ResumeApiError(fallback, status);
  }
  const errObj = asRecord(obj.error);
  const code =
    (typeof errObj?.code === "string" ? errObj.code : null) ??
    (typeof obj.code === "string" ? obj.code : null);
  const message =
    (typeof errObj?.message === "string" ? errObj.message : null) ??
    (typeof obj.message === "string" ? obj.message : null) ??
    (typeof obj.error === "string" ? obj.error : null) ??
    fallback;
  const details = asRecord(errObj?.details) ?? asRecord(obj.details);
  return new ResumeApiError(message, status, code, details);
}

export async function tailorResumeForJob(
  jobId: string,
  input: {
    searchProfileId?: string;
    personaId?: string;
    regenerate?: boolean;
  } = {}
): Promise<ResumeDraftDetail> {
  const response = await fetch(
    `/api/jobs/${encodeURIComponent(jobId)}/tailor-resume`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(input),
    }
  );
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildApiError(
      data,
      response.status,
      `Failed to generate tailored resume (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const draft = normalizeResumeDraftDetail(root?.draft ?? root);
  if (!draft) {
    throw new ResumeApiError(
      "Server returned an invalid resume draft payload.",
      response.status
    );
  }
  return draft;
}

export async function listResumes(params: {
  jobId?: string;
  searchProfileId?: string;
} = {}): Promise<ResumeDraftSummary[]> {
  const qs = new URLSearchParams();
  if (params.jobId) qs.set("jobId", params.jobId);
  if (params.searchProfileId) qs.set("searchProfileId", params.searchProfileId);
  const query = qs.toString();

  const response = await fetch(`/api/resumes${query ? `?${query}` : ""}`, {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildApiError(
      data,
      response.status,
      `Failed to load resume drafts (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const rawList = Array.isArray(root?.drafts)
    ? root.drafts
    : Array.isArray(root?.items)
      ? root.items
      : Array.isArray(data)
        ? data
        : [];
  return rawList
    .map(normalizeResumeDraftSummary)
    .filter((d): d is ResumeDraftSummary => d !== null);
}

export async function getResumeDraft(id: string): Promise<ResumeDraftDetail> {
  const response = await fetch(`/api/resumes/${encodeURIComponent(id)}`, {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildApiError(
      data,
      response.status,
      `Failed to load resume draft (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const draft = normalizeResumeDraftDetail(root?.draft ?? root);
  if (!draft) {
    throw new ResumeApiError(
      "Resume draft response could not be parsed.",
      response.status
    );
  }
  return draft;
}

export async function updateResumeDraft(
  id: string,
  patch: {
    structuredContent?: StructuredResumeContent;
    templateSettings?: ResumeTemplateSettings;
    state?: ResumeDraftState;
  }
): Promise<ResumeDraftDetail> {
  const response = await fetch(`/api/resumes/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(patch),
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildApiError(
      data,
      response.status,
      `Failed to save resume draft (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const draft = normalizeResumeDraftDetail(root?.draft ?? root);
  if (!draft) {
    throw new ResumeApiError(
      "Updated resume draft response could not be parsed.",
      response.status
    );
  }
  return draft;
}

export async function deleteResumeDraft(id: string): Promise<void> {
  const response = await fetch(`/api/resumes/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: { Accept: "application/json" },
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildApiError(
      data,
      response.status,
      `Failed to delete resume draft (HTTP ${response.status}).`
    );
  }
}

export async function updateResumeClaim(
  draftId: string,
  claimId: string,
  patch: {
    text?: string;
    verificationStatus?: VerificationStatus;
    userEditedState?: UserEditedState;
    evidenceRefs?: Array<{
      factType: EvidenceTargetType;
      factId: string;
      excerpt?: string | null;
      evidenceLinkId?: string | null;
    }>;
  }
): Promise<ResumeDraftDetail> {
  const response = await fetch(
    `/api/resumes/${encodeURIComponent(draftId)}/claims/${encodeURIComponent(claimId)}`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(patch),
    }
  );
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildApiError(
      data,
      response.status,
      `Failed to update resume claim (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const draft = normalizeResumeDraftDetail(root?.draft ?? root);
  if (!draft) {
    throw new ResumeApiError(
      "Updated resume claim response could not be parsed.",
      response.status
    );
  }
  return draft;
}

export async function createResumeVersion(draftId: string): Promise<{
  version: ResumeVersionRecord | null;
  versions: ResumeVersionRecord[];
}> {
  const response = await fetch(
    `/api/resumes/${encodeURIComponent(draftId)}/versions`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({}),
    }
  );
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildApiError(
      data,
      response.status,
      `Failed to create resume version (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const version = normalizeResumeVersion(root?.version);
  const versions = Array.isArray(root?.versions)
    ? root.versions
        .map(normalizeResumeVersion)
        .filter((v): v is ResumeVersionRecord => v !== null)
    : version
      ? [version]
      : [];
  return { version, versions };
}

export interface ExportResumeResult {
  exportRecord: DocumentExportRecord | null;
  version: ResumeVersionRecord | null;
  downloadUrl: string | null;
}

export async function exportResumeDraft(
  draftId: string,
  format: ExportFormat
): Promise<ExportResumeResult> {
  const response = await fetch(
    `/api/resumes/${encodeURIComponent(draftId)}/export`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ format }),
    }
  );
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildApiError(
      data,
      response.status,
      `Failed to export resume as ${format.toUpperCase()} (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const exportRecord = normalizeDocumentExport(root?.exportRecord ?? root?.export);
  const version = normalizeResumeVersion(root?.version);
  const downloadUrl =
    (typeof root?.downloadUrl === "string" ? root.downloadUrl : null) ??
    exportRecord?.downloadUrl ??
    null;
  return { exportRecord, version, downloadUrl };
}

export async function getPersonaExcludedItemKeys(
  personaId: string
): Promise<string[]> {
  if (!personaId) return [];
  const response = await fetch(
    `/api/personas/${encodeURIComponent(personaId)}`,
    {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
    }
  );
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildApiError(
      data,
      response.status,
      `Failed to load persona exclusions (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const persona = asRecord(root?.persona);
  const items = Array.isArray(persona?.items) ? persona.items : [];
  const excluded: string[] = [];
  for (const item of items) {
    const rec = asRecord(item);
    if (!rec || rec.included !== false) continue;
    const itemType = typeof rec.itemType === "string" ? rec.itemType : "";
    const itemId = typeof rec.itemId === "string" ? rec.itemId : "";
    if (itemType && itemId) excluded.push(`${itemType}:${itemId}`);
  }
  return excluded;
}

export async function listPersonas(): Promise<PersonaSummary[]> {
  const response = await fetch("/api/personas", {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildApiError(
      data,
      response.status,
      `Failed to load role personas (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const itemsRaw = Array.isArray(root?.items)
    ? root.items
    : Array.isArray(data)
      ? data
      : [];
  return itemsRaw
    .map(normalizePersonaSummary)
    .filter((p): p is PersonaSummary => p !== null);
}

export async function listBulletVariants(): Promise<BulletVariantItem[]> {
  const response = await fetch("/api/profile/bullet-variants", {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildApiError(
      data,
      response.status,
      `Failed to load bullet variants (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const itemsRaw = Array.isArray(root?.items)
    ? root.items
    : Array.isArray(data)
      ? data
      : [];
  return itemsRaw
    .map(normalizeBulletVariantItem)
    .filter((v): v is BulletVariantItem => v !== null);
}

export async function evaluateResumeAts(
  draftId: string,
  body: { includePdfCheck?: boolean } = {}
): Promise<{
  evaluation: AtsEvaluationRecord;
  draft: ResumeDraftDetail | null;
}> {
  const response = await fetch(
    `/api/resumes/${encodeURIComponent(draftId)}/ats-evaluate`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
    }
  );
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildApiError(
      data,
      response.status,
      `Failed to evaluate ATS score (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const evaluation = normalizeAtsEvaluation(root?.evaluation ?? root);
  if (!evaluation) {
    throw new ResumeApiError(
      "Server returned an invalid ATS evaluation payload.",
      response.status
    );
  }
  const draft = root?.draft ? normalizeResumeDraftDetail(root.draft) : null;
  return { evaluation, draft };
}

export async function refineResumeToThreshold(
  draftId: string,
  body: {
    targetThreshold?: number;
    maxPasses?: number;
    instruction?: string;
    mode?: "auto_or_ai" | "ai_required" | "deterministic";
  } = {}
): Promise<RefineResumeResult> {
  const response = await fetch(
    `/api/resumes/${encodeURIComponent(draftId)}/refine`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
    }
  );
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildApiError(
      data,
      response.status,
      `Failed to refine resume (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const draft = normalizeResumeDraftDetail(root?.draft);
  if (!draft) {
    throw new ResumeApiError(
      "Server returned an invalid refined draft payload.",
      response.status
    );
  }
  const evaluations = Array.isArray(root?.evaluations)
    ? root.evaluations
        .map(normalizeAtsEvaluation)
        .filter((e): e is AtsEvaluationRecord => e !== null)
    : [];
  const latestEvaluation =
    normalizeAtsEvaluation(root?.latestEvaluation) ??
    (evaluations.length > 0 ? evaluations[evaluations.length - 1] : null);
  return {
    draft,
    evaluations,
    latestEvaluation,
    improved: Boolean(root?.improved),
    passesRun: typeof root?.passesRun === "number" ? root.passesRun : evaluations.length,
  };
}

export async function proposeAiResumeUpdate(
  draftId: string,
  body: {
    scope: AiUpdateScope;
    targetEntryId?: string;
    instruction: string;
    focusKeywords?: string[];
    apply?: boolean;
  }
): Promise<AiUpdateProposalResult> {
  const response = await fetch(
    `/api/resumes/${encodeURIComponent(draftId)}/ai-update`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
    }
  );
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildApiError(
      data,
      response.status,
      `Failed to generate AI resume update (HTTP ${response.status}).`
    );
  }
  const proposal = normalizeAiUpdateProposal(data);
  if (!proposal) {
    throw new ResumeApiError(
      "Server returned an invalid AI update proposal.",
      response.status
    );
  }
  return proposal;
}

export async function applyGroundedAiResumeUpdate(
  draftId: string,
  structuredContent: StructuredResumeContent,
  templateSettings?: ResumeTemplateSettings
): Promise<ResumeDraftDetail> {
  const response = await fetch(
    `/api/resumes/${encodeURIComponent(draftId)}/ai-update/apply`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ structuredContent, templateSettings }),
    }
  );
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildApiError(
      data,
      response.status,
      `Failed to apply grounded AI update (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const draft = normalizeResumeDraftDetail(root?.draft);
  if (!draft) {
    throw new ResumeApiError(
      "Server returned an invalid applied draft payload.",
      response.status
    );
  }
  return draft;
}

export interface PdfPreviewFetchResult {
  pdfBytes: Uint8Array;
  pageCount?: number;
  charCount?: number;
  warnings: string[];
}

export function parsePreviewWarningsHeader(rawHeader: string | null): string[] {
  if (!rawHeader) return [];
  const trimmed = rawHeader.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
      }
    } catch {
      return [trimmed];
    }
  }
  return [trimmed];
}

export async function fetchResumePdfPreview(
  draftId: string,
  body: {
    structuredContent?: StructuredResumeContent;
    templateSettings?: Partial<ResumeTemplateSettings>;
    paperSize?: PaperSize;
    versionId?: string;
  } = {},
  signal?: AbortSignal
): Promise<PdfPreviewFetchResult> {
  const response = await fetch(
    `/api/resumes/${encodeURIComponent(draftId)}/preview-pdf`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/pdf, application/json",
      },
      body: JSON.stringify(body),
      signal,
    }
  );
  if (!response.ok) {
    const data = await parseJsonSafe(response);
    const root = asRecord(data);
    const errObj = asRecord(root?.error);
    const installCommand =
      typeof errObj?.installCommand === "string"
        ? errObj.installCommand
        : typeof root?.installCommand === "string"
          ? root.installCommand
          : undefined;
    const baseErr = buildApiError(
      data,
      response.status,
      `Failed to render PDF preview (HTTP ${response.status}).`
    );
    throw new ResumeApiError(
      baseErr.message,
      baseErr.status,
      baseErr.code,
      installCommand
        ? { ...(baseErr.details ?? {}), installCommand }
        : baseErr.details
    );
  }

  const buffer = await response.arrayBuffer();
  const pageCountRaw = response.headers.get("X-Preview-Page-Count");
  const charCountRaw = response.headers.get("X-Preview-Char-Count");
  const pageCount = pageCountRaw ? Number.parseInt(pageCountRaw, 10) : undefined;
  const charCount = charCountRaw ? Number.parseInt(charCountRaw, 10) : undefined;
  const warnings = parsePreviewWarningsHeader(
    response.headers.get("X-Preview-Warnings")
  );
  return {
    pdfBytes: new Uint8Array(buffer),
    pageCount: Number.isFinite(pageCount) ? pageCount : undefined,
    charCount: Number.isFinite(charCount) ? charCount : undefined,
    warnings,
  };
}
