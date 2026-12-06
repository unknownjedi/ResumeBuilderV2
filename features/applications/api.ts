import {
  parsePreviewWarningsHeader,
  ResumeApiError,
  type PdfPreviewFetchResult,
} from "@/features/resume-builder/api";
import {
  asRecord,
  normalizeDocumentExport,
  type DocumentExportRecord,
  type ExportFormat,
  type PaperSize,
  type ResumeTemplateSettings,
  type UserEditedState,
} from "@/features/resume-builder/types";
import {
  normalizeAnswerBankEntry,
  normalizeApplicationAnswer,
  normalizeApplicationFollowup,
  normalizeApplicationRecord,
  normalizeCoverLetter,
  normalizeInterviewRound,
  normalizeOffer,
  normalizeOfferComparison,
  type AnswerBankEntryRecord,
  type ApplicationAnswerRecord,
  type ApplicationFollowupRecord,
  type ApplicationOfferRecord,
  type ApplicationRecord,
  type ApplicationStatus,
  type CoverLetterLength,
  type CoverLetterRecord,
  type CoverLetterStructuredContent,
  type CoverLetterTone,
  type InterviewOutcome,
  type InterviewRoundRecord,
  type InterviewRoundType,
  type OfferComparisonGroup,
  type OfferSalaryPeriod,
  type OfferStatus,
  type OfferWorkplaceType,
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

function buildError(data: unknown, status: number, fallback: string): ResumeApiError {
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

export async function listApplications(params: {
  status?: ApplicationStatus | "all";
  searchProfileId?: string;
} = {}): Promise<ApplicationRecord[]> {
  const qs = new URLSearchParams();
  if (params.status && params.status !== "all") {
    qs.set("status", params.status);
  }
  if (params.searchProfileId) {
    qs.set("searchProfileId", params.searchProfileId);
  }
  const query = qs.toString();

  const response = await fetch(`/api/applications${query ? `?${query}` : ""}`, {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildError(
      data,
      response.status,
      `Failed to load applications (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const rawList = Array.isArray(root?.applications)
    ? root.applications
    : Array.isArray(root?.items)
      ? root.items
      : Array.isArray(data)
        ? data
        : [];
  return rawList
    .map(normalizeApplicationRecord)
    .filter((a): a is ApplicationRecord => a !== null);
}

export async function getApplication(id: string): Promise<ApplicationRecord> {
  const response = await fetch(
    `/api/applications/${encodeURIComponent(id)}`,
    {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
    }
  );
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildError(
      data,
      response.status,
      `Failed to load application details (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const app = normalizeApplicationRecord(root?.application ?? root);
  if (!app) {
    throw new ResumeApiError(
      "Server returned an invalid application detail payload.",
      response.status
    );
  }
  return app;
}

export async function createOrEnsureApplication(input: {
  jobId: string;
  searchProfileId?: string | null;
  resumeVersionId?: string | null;
  originalApplyUrl?: string | null;
  notes?: string | null;
}): Promise<ApplicationRecord> {
  const response = await fetch("/api/applications", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(input),
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildError(
      data,
      response.status,
      `Failed to prepare application (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const app = normalizeApplicationRecord(root?.application ?? root);
  if (!app) {
    throw new ResumeApiError(
      "Server returned an invalid application record.",
      response.status
    );
  }
  return app;
}

export async function updateApplication(
  id: string,
  patch: {
    resumeVersionId?: string | null;
    originalApplyUrl?: string | null;
    notes?: string | null;
  }
): Promise<ApplicationRecord> {
  const response = await fetch(`/api/applications/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(patch),
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildError(
      data,
      response.status,
      `Failed to update application (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const app = normalizeApplicationRecord(root?.application ?? root);
  if (!app) {
    throw new ResumeApiError(
      "Updated application response could not be parsed.",
      response.status
    );
  }
  return app;
}

export async function transitionApplicationStatus(
  id: string,
  body: {
    status: ApplicationStatus;
    note?: string | null;
    appliedAt?: string;
    confirmSubmission?: boolean;
    resumeVersionId?: string | null;
    coverLetterId?: string | null;
    answerIds?: string[];
  }
): Promise<ApplicationRecord> {
  const response = await fetch(
    `/api/applications/${encodeURIComponent(id)}/status`,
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
    throw buildError(
      data,
      response.status,
      `Failed to update application status (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const app = normalizeApplicationRecord(root?.application ?? root);
  if (!app) {
    throw new ResumeApiError(
      "Application status response could not be parsed.",
      response.status
    );
  }
  return app;
}

export async function generateCoverLetter(
  jobId: string,
  body: {
    searchProfileId?: string | null;
    applicationId?: string | null;
    tone?: CoverLetterTone;
    length?: CoverLetterLength;
    regenerate?: boolean;
    storyFactIds?: string[];
  } = {}
): Promise<CoverLetterRecord> {
  const response = await fetch(
    `/api/jobs/${encodeURIComponent(jobId)}/cover-letter`,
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
    throw buildError(
      data,
      response.status,
      `Failed to generate cover letter (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const coverLetter = normalizeCoverLetter(root?.coverLetter ?? root);
  if (!coverLetter) {
    throw new ResumeApiError(
      "Server returned an invalid cover letter payload.",
      response.status
    );
  }
  return coverLetter;
}

export async function updateCoverLetter(
  id: string,
  patch: {
    structuredContent?: CoverLetterStructuredContent;
    text?: string;
    userEditedState?: UserEditedState;
  }
): Promise<CoverLetterRecord> {
  const response = await fetch(
    `/api/cover-letters/${encodeURIComponent(id)}`,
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
    throw buildError(
      data,
      response.status,
      `Failed to save cover letter (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const coverLetter = normalizeCoverLetter(root?.coverLetter ?? root);
  if (!coverLetter) {
    throw new ResumeApiError(
      "Updated cover letter payload could not be parsed.",
      response.status
    );
  }
  return coverLetter;
}

export async function exportCoverLetter(
  id: string,
  format: ExportFormat
): Promise<{
  exportRecord: DocumentExportRecord | null;
  downloadUrl: string | null;
}> {
  const response = await fetch(
    `/api/cover-letters/${encodeURIComponent(id)}/export`,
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
    throw buildError(
      data,
      response.status,
      `Failed to export cover letter as ${format.toUpperCase()} (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const exportRecord = normalizeDocumentExport(root?.exportRecord ?? root?.export);
  const downloadUrl =
    (typeof root?.downloadUrl === "string" ? root.downloadUrl : null) ??
    exportRecord?.downloadUrl ??
    null;
  return { exportRecord, downloadUrl };
}

export async function generateApplicationAnswers(
  jobId: string,
  body: {
    searchProfileId?: string | null;
    applicationId?: string | null;
    promptKeys?: string[];
    customPrompt?: string;
  }
): Promise<ApplicationAnswerRecord[]> {
  const response = await fetch(
    `/api/jobs/${encodeURIComponent(jobId)}/application-answers`,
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
    throw buildError(
      data,
      response.status,
      `Failed to generate application answers (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const rawList = Array.isArray(root?.answers)
    ? root.answers
    : root?.answer
      ? [root.answer]
      : Array.isArray(data)
        ? data
        : [];
  return rawList
    .map(normalizeApplicationAnswer)
    .filter((a): a is ApplicationAnswerRecord => a !== null);
}

export async function updateApplicationAnswer(
  id: string,
  patch: {
    answerText?: string;
    promptText?: string;
    userEditedState?: UserEditedState;
  }
): Promise<ApplicationAnswerRecord> {
  const response = await fetch(
    `/api/application-answers/${encodeURIComponent(id)}`,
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
    throw buildError(
      data,
      response.status,
      `Failed to save application answer (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const answer = normalizeApplicationAnswer(root?.answer ?? root);
  if (!answer) {
    throw new ResumeApiError(
      "Updated application answer response could not be parsed.",
      response.status
    );
  }
  return answer;
}

export async function exportApplicationAnswers(body: {
  answerIds: string[];
  format: "txt" | "md";
}): Promise<{
  exportRecord: DocumentExportRecord | null;
  downloadUrl: string | null;
}> {
  const response = await fetch("/api/application-answers/export", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildError(
      data,
      response.status,
      `Failed to export application answers (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const exportRecord = normalizeDocumentExport(root?.exportRecord ?? root?.export);
  const downloadUrl =
    (typeof root?.downloadUrl === "string" ? root.downloadUrl : null) ??
    exportRecord?.downloadUrl ??
    null;
  return { exportRecord, downloadUrl };
}

export async function fetchCoverLetterPdfPreview(
  id: string,
  body: {
    structuredContent?: CoverLetterStructuredContent;
    text?: string;
    templateSettings?: Partial<ResumeTemplateSettings>;
    paperSize?: PaperSize;
  } = {},
  signal?: AbortSignal
): Promise<PdfPreviewFetchResult> {
  const response = await fetch(
    `/api/cover-letters/${encodeURIComponent(id)}/preview-pdf`,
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
    const baseErr = buildError(
      data,
      response.status,
      `Failed to render cover letter PDF preview (HTTP ${response.status}).`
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

export async function exportApplicationPacket(
  applicationId: string,
  body: {
    resumeVersionId?: string;
    coverLetterId?: string;
  } = {}
): Promise<{ blob: Blob; filename: string }> {
  const response = await fetch(
    `/api/applications/${encodeURIComponent(applicationId)}/packet`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/zip, application/json",
      },
      body: JSON.stringify(body),
    }
  );
  if (!response.ok) {
    const data = await parseJsonSafe(response);
    throw buildError(
      data,
      response.status,
      `Failed to export application packet (HTTP ${response.status}).`
    );
  }
  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename="?([^";]+)"?/i.exec(disposition);
  const filename = match?.[1] ?? `application-packet-${applicationId.slice(0, 8)}.zip`;
  return { blob, filename };
}

export async function listApplicationFollowups(
  applicationId: string
): Promise<ApplicationFollowupRecord[]> {
  const response = await fetch(
    `/api/applications/${encodeURIComponent(applicationId)}/followups`,
    {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
    }
  );
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildError(
      data,
      response.status,
      `Failed to load follow-up reminders (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const rawList = Array.isArray(root?.items)
    ? root.items
    : Array.isArray(data)
      ? data
      : [];
  return rawList
    .map(normalizeApplicationFollowup)
    .filter((f): f is ApplicationFollowupRecord => f !== null);
}

export async function createApplicationFollowup(
  applicationId: string,
  body: {
    dueAt: string;
    reminderType: string;
    note?: string | null;
  }
): Promise<ApplicationFollowupRecord> {
  const response = await fetch(
    `/api/applications/${encodeURIComponent(applicationId)}/followups`,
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
    throw buildError(
      data,
      response.status,
      `Failed to schedule follow-up (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const followup = normalizeApplicationFollowup(root?.followup ?? root);
  if (!followup) {
    throw new ResumeApiError(
      "Server returned an invalid follow-up record.",
      response.status
    );
  }
  return followup;
}

export async function updateApplicationFollowup(
  applicationId: string,
  body: {
    followupId: string;
    completedAt?: string | null;
    dismissedAt?: string | null;
    dueAt?: string;
    note?: string | null;
    applicationNote?: string | null;
    status?: "completed" | "dismissed" | "pending";
  }
): Promise<ApplicationFollowupRecord & { application?: ApplicationRecord | null }> {
  const response = await fetch(
    `/api/applications/${encodeURIComponent(applicationId)}/followups`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
    }
  );
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildError(
      data,
      response.status,
      `Failed to update follow-up (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const followup = normalizeApplicationFollowup(root?.followup ?? root);
  if (!followup) {
    throw new ResumeApiError(
      "Updated follow-up response could not be parsed.",
      response.status
    );
  }
  const application = root?.application
    ? normalizeApplicationRecord(root.application)
    : null;
  return {
    ...followup,
    ...(application ? { application } : {}),
  };
}

export async function listInterviewRounds(
  applicationId: string
): Promise<InterviewRoundRecord[]> {
  const response = await fetch(
    `/api/applications/${encodeURIComponent(applicationId)}/interviews`,
    {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
    }
  );
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildError(
      data,
      response.status,
      `Failed to load interview rounds (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const rawList = Array.isArray(root?.items)
    ? root.items
    : Array.isArray(root?.interviews)
      ? root.interviews
      : Array.isArray(data)
        ? data
        : [];
  return rawList
    .map(normalizeInterviewRound)
    .filter((round): round is InterviewRoundRecord => round !== null);
}

export interface InterviewRoundInput {
  roundType?: InterviewRoundType;
  scheduledAt?: string | null;
  durationMinutes?: number | null;
  interviewer?: string | null;
  location?: string | null;
  notes?: string | null;
  outcome?: InterviewOutcome;
  completedAt?: string | null;
}

export async function createInterviewRound(
  applicationId: string,
  body: InterviewRoundInput
): Promise<{
  interview: InterviewRoundRecord;
  application: ApplicationRecord | null;
}> {
  const response = await fetch(
    `/api/applications/${encodeURIComponent(applicationId)}/interviews`,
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
    throw buildError(
      data,
      response.status,
      `Failed to create interview round (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const interview = normalizeInterviewRound(root?.interview ?? root);
  if (!interview) {
    throw new ResumeApiError(
      "Server returned an invalid interview round record.",
      response.status
    );
  }
  return {
    interview,
    application: root?.application
      ? normalizeApplicationRecord(root.application)
      : null,
  };
}

export async function updateInterviewRound(
  applicationId: string,
  roundId: string,
  patch: InterviewRoundInput & { roundNumber?: number }
): Promise<InterviewRoundRecord> {
  const response = await fetch(
    `/api/applications/${encodeURIComponent(applicationId)}/interviews/${encodeURIComponent(roundId)}`,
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
    throw buildError(
      data,
      response.status,
      `Failed to update interview round (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const interview = normalizeInterviewRound(root?.interview ?? root);
  if (!interview) {
    throw new ResumeApiError(
      "Updated interview round response could not be parsed.",
      response.status
    );
  }
  return interview;
}

export async function deleteInterviewRound(
  applicationId: string,
  roundId: string
): Promise<void> {
  const response = await fetch(
    `/api/applications/${encodeURIComponent(applicationId)}/interviews/${encodeURIComponent(roundId)}`,
    {
      method: "DELETE",
      headers: { Accept: "application/json" },
    }
  );
  if (!response.ok) {
    const data = await parseJsonSafe(response);
    throw buildError(
      data,
      response.status,
      `Failed to delete interview round (HTTP ${response.status}).`
    );
  }
}

export interface OfferInput {
  status?: OfferStatus;
  baseAmount?: number | null;
  bonusAmount?: number | null;
  equityAmount?: number | null;
  equityVesting?: string | null;
  currency?: string | null;
  period?: OfferSalaryPeriod | null;
  location?: string | null;
  workplaceType?: OfferWorkplaceType | null;
  startDate?: string | null;
  decisionDeadline?: string | null;
  notes?: string | null;
}

export async function listOffers(applicationId: string): Promise<{
  offers: ApplicationOfferRecord[];
  comparison: OfferComparisonGroup[];
}> {
  const response = await fetch(
    `/api/applications/${encodeURIComponent(applicationId)}/offers`,
    {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
    }
  );
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildError(
      data,
      response.status,
      `Failed to load offers (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const rawList = Array.isArray(root?.items)
    ? root.items
    : Array.isArray(root?.offers)
      ? root.offers
      : [];
  return {
    offers: rawList
      .map(normalizeOffer)
      .filter((offer): offer is ApplicationOfferRecord => offer !== null),
    comparison: normalizeOfferComparison(root?.comparison),
  };
}

export async function createOffer(
  applicationId: string,
  body: OfferInput
): Promise<{
  offer: ApplicationOfferRecord;
  offers: ApplicationOfferRecord[];
  comparison: OfferComparisonGroup[];
  application: ApplicationRecord | null;
}> {
  const response = await fetch(
    `/api/applications/${encodeURIComponent(applicationId)}/offers`,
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
    throw buildError(
      data,
      response.status,
      `Failed to save offer (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const offer = normalizeOffer(root?.offer ?? root);
  if (!offer) {
    throw new ResumeApiError(
      "Server returned an invalid offer record.",
      response.status
    );
  }
  const rawList = Array.isArray(root?.items) ? root.items : [root?.offer];
  return {
    offer,
    offers: rawList
      .map(normalizeOffer)
      .filter((item): item is ApplicationOfferRecord => item !== null),
    comparison: normalizeOfferComparison(root?.comparison),
    application: root?.application
      ? normalizeApplicationRecord(root.application)
      : null,
  };
}

export async function updateOffer(
  applicationId: string,
  offerId: string,
  patch: OfferInput
): Promise<{
  offer: ApplicationOfferRecord;
  offers: ApplicationOfferRecord[];
  comparison: OfferComparisonGroup[];
}> {
  const response = await fetch(
    `/api/applications/${encodeURIComponent(applicationId)}/offers/${encodeURIComponent(offerId)}`,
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
    throw buildError(
      data,
      response.status,
      `Failed to update offer (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const offer = normalizeOffer(root?.offer ?? root);
  if (!offer) {
    throw new ResumeApiError(
      "Updated offer response could not be parsed.",
      response.status
    );
  }
  const rawList = Array.isArray(root?.items) ? root.items : [root?.offer];
  return {
    offer,
    offers: rawList
      .map(normalizeOffer)
      .filter((item): item is ApplicationOfferRecord => item !== null),
    comparison: normalizeOfferComparison(root?.comparison),
  };
}

export async function deleteOffer(
  applicationId: string,
  offerId: string
): Promise<{
  offers: ApplicationOfferRecord[];
  comparison: OfferComparisonGroup[];
}> {
  const response = await fetch(
    `/api/applications/${encodeURIComponent(applicationId)}/offers/${encodeURIComponent(offerId)}`,
    {
      method: "DELETE",
      headers: { Accept: "application/json" },
    }
  );
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildError(
      data,
      response.status,
      `Failed to delete offer (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const rawList = Array.isArray(root?.items) ? root.items : [];
  return {
    offers: rawList
      .map(normalizeOffer)
      .filter((item): item is ApplicationOfferRecord => item !== null),
    comparison: normalizeOfferComparison(root?.comparison),
  };
}

export async function listAnswerBankEntries(
  params: { query?: string; tag?: string; limit?: number } = {}
): Promise<AnswerBankEntryRecord[]> {
  const qs = new URLSearchParams();
  if (params.query?.trim()) qs.set("q", params.query.trim());
  if (params.tag?.trim()) qs.set("tag", params.tag.trim());
  if (params.limit) qs.set("limit", String(params.limit));
  const query = qs.toString();
  const response = await fetch(`/api/answer-bank${query ? `?${query}` : ""}`, {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildError(
      data,
      response.status,
      `Failed to load the answer bank (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const rawList = Array.isArray(root?.items)
    ? root.items
    : Array.isArray(root?.entries)
      ? root.entries
      : [];
  return rawList
    .map(normalizeAnswerBankEntry)
    .filter((entry): entry is AnswerBankEntryRecord => entry !== null);
}

export async function saveAnswerToAnswerBank(body: {
  applicationAnswerId?: string;
  question?: string;
  answerText?: string;
  tags?: string[];
  sourceApplicationId?: string | null;
}): Promise<{ entry: AnswerBankEntryRecord; created: boolean }> {
  const response = await fetch("/api/answer-bank", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildError(
      data,
      response.status,
      `Failed to save answer to the bank (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const entry = normalizeAnswerBankEntry(root?.entry ?? root);
  if (!entry) {
    throw new ResumeApiError(
      "Server returned an invalid answer bank entry.",
      response.status
    );
  }
  return { entry, created: Boolean(root?.created) };
}

export async function updateAnswerBankEntry(
  id: string,
  patch: { question?: string; answerText?: string; tags?: string[] }
): Promise<AnswerBankEntryRecord> {
  const response = await fetch(
    `/api/answer-bank/${encodeURIComponent(id)}`,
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
    throw buildError(
      data,
      response.status,
      `Failed to update answer bank entry (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const entry = normalizeAnswerBankEntry(root?.entry ?? root);
  if (!entry) {
    throw new ResumeApiError(
      "Updated answer bank entry could not be parsed.",
      response.status
    );
  }
  return entry;
}

export async function deleteAnswerBankEntry(id: string): Promise<void> {
  const response = await fetch(`/api/answer-bank/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    const data = await parseJsonSafe(response);
    throw buildError(
      data,
      response.status,
      `Failed to delete answer bank entry (HTTP ${response.status}).`
    );
  }
}

export async function applyAnswerBankEntry(
  entryId: string,
  applicationAnswerId: string
): Promise<{
  entry: AnswerBankEntryRecord;
  answer: ApplicationAnswerRecord;
}> {
  const response = await fetch(
    `/api/answer-bank/${encodeURIComponent(entryId)}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ applicationAnswerId }),
    }
  );
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildError(
      data,
      response.status,
      `Failed to insert answer from the bank (HTTP ${response.status}).`
    );
  }
  const root = asRecord(data);
  const entry = normalizeAnswerBankEntry(root?.entry ?? root);
  const answer = normalizeApplicationAnswer(root?.answer);
  if (!entry || !answer) {
    throw new ResumeApiError(
      "Inserted answer bank response could not be parsed.",
      response.status
    );
  }
  return { entry, answer };
}
