import type { BadgeTone } from "@/components/ui/badge";
import {
  asRecord,
  normalizeDocumentExport,
  normalizeEvidenceRef,
  type DocumentExportRecord,
  type ExportFormat,
  type ResumeEvidenceRef,
  type UserEditedState,
} from "@/features/resume-builder/types";

export const APPLICATION_STATUSES = [
  "preparing",
  "ready_to_apply",
  "applied",
  "response_received",
  "interviewing",
  "offer",
  "accepted",
  "rejected",
  "withdrawn",
  "archived",
] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

export const APPLICATION_STATUS_META: Record<
  ApplicationStatus,
  { label: string; tone: BadgeTone; description: string }
> = {
  preparing: {
    label: "Preparing",
    tone: "neutral",
    description: "Drafting tailored resume, cover letter, and answers.",
  },
  ready_to_apply: {
    label: "Ready to apply",
    tone: "warning",
    description: "Materials reviewed and ready for manual submission.",
  },
  applied: {
    label: "Applied",
    tone: "accent",
    description: "Submitted directly on the employer portal.",
  },
  response_received: {
    label: "Response received",
    tone: "accent",
    description: "Employer replied or scheduled next step.",
  },
  interviewing: {
    label: "Interviewing",
    tone: "accent",
    description: "Active interview rounds in progress.",
  },
  offer: {
    label: "Offer",
    tone: "accent",
    description: "Offer received and under review or negotiation.",
  },
  accepted: {
    label: "Accepted",
    tone: "accent",
    description: "Offer accepted — pipeline complete.",
  },
  rejected: {
    label: "Rejected",
    tone: "danger",
    description: "Application closed by employer.",
  },
  withdrawn: {
    label: "Withdrawn",
    tone: "neutral",
    description: "Withdrawn by candidate.",
  },
  archived: {
    label: "Archived",
    tone: "neutral",
    description: "Archived from active pipeline.",
  },
};

export const STANDARD_APPLICATION_PROMPTS = [
  {
    key: "why_this_role",
    label: "Why are you interested in this role?",
  },
  {
    key: "why_company",
    label: "Why this company?",
  },
  {
    key: "why_good_fit",
    label: "Why are you a strong fit for this position?",
  },
  {
    key: "relevant_experience",
    label: "Describe your most relevant experience for this role.",
  },
] as const;

export const COVER_LETTER_TONES = ["balanced", "concise", "direct"] as const;
export type CoverLetterTone = (typeof COVER_LETTER_TONES)[number];

export const COVER_LETTER_LENGTHS = ["short", "medium", "detailed"] as const;
export type CoverLetterLength = (typeof COVER_LETTER_LENGTHS)[number];

export interface ApplicationEventItem {
  id: string;
  applicationId: string;
  priorStatus: ApplicationStatus | null;
  newStatus: ApplicationStatus;
  note: string | null;
  occurredAt: string;
}

export interface ResumeVersionOption {
  id: string;
  resumeDraftId: string;
  versionNumber: number;
  contentHash: string;
  createdAt: string;
}

export interface CoverLetterParagraphItem {
  id: string;
  text: string;
  evidenceRefs: ResumeEvidenceRef[];
}

export interface CoverLetterStructuredContent {
  greeting: string;
  paragraphs: CoverLetterParagraphItem[];
  closing: string;
  signature: string;
}

export interface CoverLetterRecord {
  id: string;
  jobId: string;
  searchProfileId: string;
  applicationId: string | null;
  structuredContent: CoverLetterStructuredContent;
  text: string;
  evidenceRefs: ResumeEvidenceRef[];
  modelProvider: string | null;
  modelName: string | null;
  promptVersion: string | null;
  userEditedState: UserEditedState;
  contentHash: string;
  createdAt: string;
  updatedAt: string;
  exports: DocumentExportRecord[];
}

export interface ApplicationAnswerRecord {
  id: string;
  jobId: string;
  searchProfileId: string;
  applicationId: string | null;
  promptKey: string;
  promptText: string;
  answerText: string;
  evidenceRefs: ResumeEvidenceRef[];
  modelProvider: string | null;
  modelName: string | null;
  promptVersion: string | null;
  userEditedState: UserEditedState;
  requiresManualInput: boolean;
  contentHash: string;
  createdAt: string;
  updatedAt: string;
}

export interface ApplicationFollowupRecord {
  id: string;
  applicationId: string;
  dueAt: string;
  reminderType: string;
  note: string | null;
  completedAt: string | null;
  dismissedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const INTERVIEW_ROUND_TYPES = [
  "recruiter_screen",
  "phone_screen",
  "technical",
  "coding",
  "system_design",
  "behavioral",
  "hiring_manager",
  "onsite",
  "final",
  "other",
] as const;
export type InterviewRoundType = (typeof INTERVIEW_ROUND_TYPES)[number];

export const INTERVIEW_ROUND_TYPE_LABELS: Record<InterviewRoundType, string> = {
  recruiter_screen: "Recruiter screen",
  phone_screen: "Phone screen",
  technical: "Technical",
  coding: "Coding",
  system_design: "System design",
  behavioral: "Behavioral",
  hiring_manager: "Hiring manager",
  onsite: "Onsite",
  final: "Final round",
  other: "Other",
};

export const INTERVIEW_OUTCOMES = [
  "scheduled",
  "completed",
  "passed",
  "failed",
  "cancelled",
  "no_show",
] as const;
export type InterviewOutcome = (typeof INTERVIEW_OUTCOMES)[number];

export const INTERVIEW_OUTCOME_LABELS: Record<InterviewOutcome, string> = {
  scheduled: "Scheduled",
  completed: "Completed",
  passed: "Passed",
  failed: "Failed",
  cancelled: "Cancelled",
  no_show: "No show",
};

export interface InterviewRoundRecord {
  id: string;
  applicationId: string;
  roundNumber: number;
  roundType: InterviewRoundType;
  scheduledAt: string | null;
  durationMinutes: number | null;
  interviewer: string | null;
  location: string | null;
  notes: string | null;
  outcome: InterviewOutcome;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const OFFER_STATUSES = [
  "received",
  "negotiating",
  "accepted",
  "declined",
  "expired",
] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];

export const OFFER_STATUS_LABELS: Record<OfferStatus, string> = {
  received: "Received",
  negotiating: "Negotiating",
  accepted: "Accepted",
  declined: "Declined",
  expired: "Expired",
};

export const OFFER_SALARY_PERIODS = ["hour", "month", "year", "unknown"] as const;
export type OfferSalaryPeriod = (typeof OFFER_SALARY_PERIODS)[number];

export const OFFER_SALARY_PERIOD_LABELS: Record<OfferSalaryPeriod, string> = {
  hour: "per hour",
  month: "per month",
  year: "per year",
  unknown: "period unknown",
};

export const OFFER_WORKPLACE_TYPES = [
  "remote",
  "hybrid",
  "onsite",
  "unspecified",
] as const;
export type OfferWorkplaceType = (typeof OFFER_WORKPLACE_TYPES)[number];

export const OFFER_WORKPLACE_LABELS: Record<OfferWorkplaceType, string> = {
  remote: "Remote",
  hybrid: "Hybrid",
  onsite: "Onsite",
  unspecified: "Unspecified",
};

export interface ApplicationOfferRecord {
  id: string;
  applicationId: string;
  status: OfferStatus;
  baseAmount: number | null;
  bonusAmount: number | null;
  equityAmount: number | null;
  equityVesting: string | null;
  currency: string | null;
  period: OfferSalaryPeriod | null;
  location: string | null;
  workplaceType: OfferWorkplaceType | null;
  startDate: string | null;
  decisionDeadline: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OfferComparisonEntry {
  offerId: string;
  annualizedTotal: number | null;
  isBest: boolean;
}

export interface OfferComparisonGroup {
  currency: string | null;
  bestOfferId: string | null;
  bestAnnualizedTotal: number | null;
  offers: OfferComparisonEntry[];
}

export interface AnswerBankEntryRecord {
  id: string;
  question: string;
  normalizedQuestion: string;
  answerText: string;
  tags: string[];
  sourceApplicationId: string | null;
  timesUsed: number;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SubmittedMaterialsSnapshot {
  resumeVersionId: string | null;
  resumeVersionNumber: number | null;
  resumeContentHash: string | null;
  coverLetterId: string | null;
  coverLetterContentHash: string | null;
  coverLetterText: string | null;
  answerIds: string[];
  answers: Array<{
    id: string;
    promptKey: string;
    promptText: string;
    answerText: string;
    contentHash: string | null;
  }>;
  appliedAt: string | null;
  originalApplyUrl: string | null;
}

export interface ApplicationRecord {
  id: string;
  jobId: string;
  jobTitle: string;
  companyName: string;
  locationText: string | null;
  workplaceType: string | null;
  searchProfileId: string;
  searchProfileName: string | null;
  status: ApplicationStatus;
  appliedAt: string | null;
  resumeVersionId: string | null;
  resumeVersionNumber: number | null;
  originalApplyUrl: string | null;
  submittedMaterialsSnapshot: SubmittedMaterialsSnapshot | null;
  submittedMaterialsHash: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  events: ApplicationEventItem[];
  resumeVersions: ResumeVersionOption[];
  coverLetter: CoverLetterRecord | null;
  answers: ApplicationAnswerRecord[];
}

export type { ExportFormat };

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

const SENSITIVE_QUESTION_PATTERN =
  /\b(work\s*auth|authoriz|visa|sponsor|citizenship|citizen|resident|green\s*card|permit|demograph|gender|pronoun|race|ethnic|veteran|disability|eeo|equal\s*opportunity|criminal|felony|conviction|background\s*check|legal\s*declar|relocat|salary\s*expectation|compensation\s*expectation)\b/i;

/**
 * Identifies work-authorization, visa, legal, and demographic questions that must
 * always be flagged as requiring manual input and never auto-filled.
 */
export function isSensitiveApplicationPrompt(
  promptKey: string,
  promptText: string
): boolean {
  return (
    SENSITIVE_QUESTION_PATTERN.test(promptKey) ||
    SENSITIVE_QUESTION_PATTERN.test(promptText)
  );
}

export function coverLetterToPlainText(
  content: CoverLetterStructuredContent
): string {
  const parts: string[] = [];
  if (content.greeting?.trim()) parts.push(content.greeting.trim());
  for (const p of content.paragraphs) {
    if (p.text.trim()) parts.push(p.text.trim());
  }
  if (content.closing?.trim()) parts.push(content.closing.trim());
  if (content.signature?.trim()) parts.push(content.signature.trim());
  return parts.join("\n\n");
}

export function plainTextToCoverLetterContent(
  text: string,
  existing?: CoverLetterStructuredContent | null
): CoverLetterStructuredContent {
  const blocks = text
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);
  if (blocks.length === 0) {
    return {
      greeting: existing?.greeting ?? "Dear Hiring Team,",
      paragraphs: [{ id: "p-1", text: "", evidenceRefs: [] }],
      closing: existing?.closing ?? "Sincerely,",
      signature: existing?.signature ?? "Candidate",
    };
  }
  if (blocks.length === 1) {
    return {
      greeting: existing?.greeting ?? "Dear Hiring Team,",
      paragraphs: [
        {
          id: existing?.paragraphs[0]?.id ?? "p-1",
          text: blocks[0],
          evidenceRefs: existing?.paragraphs[0]?.evidenceRefs ?? [],
        },
      ],
      closing: existing?.closing ?? "Sincerely,",
      signature: existing?.signature ?? "Candidate",
    };
  }
  const first = blocks[0];
  const hasGreeting = /^(dear|hello|hi)\b/i.test(first);
  const last = blocks[blocks.length - 1];
  const prevLast = blocks.length >= 2 ? blocks[blocks.length - 2] : "";
  const hasClosing =
    /^(sincerely|regards|best|warmly|thank you|respectfully)/i.test(prevLast) ||
    /^(sincerely|regards|best|warmly|thank you|respectfully)/i.test(last);

  let start = 0;
  let greeting = existing?.greeting ?? "Dear Hiring Team,";
  if (hasGreeting) {
    greeting = first;
    start = 1;
  }
  let end = blocks.length;
  let closing = existing?.closing ?? "Sincerely,";
  let signature = existing?.signature ?? "Candidate";
  if (hasClosing && blocks.length - start >= 2) {
    if (
      /^(sincerely|regards|best|warmly|thank you|respectfully)/i.test(prevLast)
    ) {
      closing = prevLast;
      signature = last;
      end = blocks.length - 2;
    } else {
      closing = last;
      end = blocks.length - 1;
    }
  }
  const bodyBlocks = blocks.slice(start, end);
  return {
    greeting,
    paragraphs: bodyBlocks.map((pText, idx) => ({
      id: existing?.paragraphs[idx]?.id ?? `p-${idx + 1}`,
      text: pText,
      evidenceRefs: existing?.paragraphs[idx]?.evidenceRefs ?? [],
    })),
    closing,
    signature,
  };
}

export function normalizeCoverLetter(raw: unknown): CoverLetterRecord | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  const id = asString(obj.id);
  if (!id) return null;

  let scRaw: unknown = obj.structuredContent ?? obj.structuredContentJson;
  if (typeof scRaw === "string") {
    try {
      scRaw = JSON.parse(scRaw);
    } catch {
      scRaw = {};
    }
  }
  const scObj = asRecord(scRaw) ?? {};
  const contentObj = asRecord(obj.content);
  const rawParagraphs =
    Array.isArray(contentObj?.paragraphs) && contentObj.paragraphs.length > 0
      ? contentObj.paragraphs
      : Array.isArray(scObj.items) && scObj.items.length > 0
        ? scObj.items
        : Array.isArray(scObj.paragraphs)
          ? scObj.paragraphs
          : [];
  const paragraphs: CoverLetterParagraphItem[] = rawParagraphs
    .map((p, idx): CoverLetterParagraphItem | null => {
      if (typeof p === "string") {
        return { id: `p-${idx + 1}`, text: p, evidenceRefs: [] };
      }
      const pObj = asRecord(p);
      if (!pObj) return null;
      const pText = asString(pObj.text);
      if (!pText) return null;
      const pRefs = Array.isArray(pObj.evidenceRefs)
        ? pObj.evidenceRefs
            .map(normalizeEvidenceRef)
            .filter((r): r is ResumeEvidenceRef => r !== null)
        : [];
      return {
        id: asString(pObj.id, `p-${idx + 1}`),
        text: pText,
        evidenceRefs: pRefs,
      };
    })
    .filter((p): p is CoverLetterParagraphItem => p !== null);

  const structuredContent: CoverLetterStructuredContent = {
    greeting: asString(
      scObj.greeting ?? contentObj?.greeting,
      "Dear Hiring Team,"
    ),
    paragraphs,
    closing: asString(scObj.closing ?? contentObj?.closing, "Sincerely,"),
    signature: asString(
      scObj.signature ?? contentObj?.signature,
      "Candidate"
    ),
  };
  const explicitText =
    asNullableString(obj.text) ?? asNullableString(scObj.fullText);
  const text = explicitText ?? coverLetterToPlainText(structuredContent);
  if (structuredContent.paragraphs.length === 0 && text.trim().length > 0) {
    Object.assign(
      structuredContent,
      plainTextToCoverLetterContent(text, structuredContent)
    );
  }

  let refsRaw: unknown = obj.evidenceRefs ?? obj.evidenceRefsJson;
  if (typeof refsRaw === "string") {
    try {
      refsRaw = JSON.parse(refsRaw);
    } catch {
      refsRaw = [];
    }
  }
  const evidenceRefs = Array.isArray(refsRaw)
    ? refsRaw
        .map(normalizeEvidenceRef)
        .filter((r): r is ResumeEvidenceRef => r !== null)
    : [];

  const exportsRaw = Array.isArray(obj.exports) ? obj.exports : [];

  return {
    id,
    jobId: asString(obj.jobId),
    searchProfileId: asString(obj.searchProfileId),
    applicationId: asNullableString(obj.applicationId),
    structuredContent,
    text,
    evidenceRefs,
    modelProvider: asNullableString(obj.modelProvider),
    modelName: asNullableString(obj.modelName),
    promptVersion: asNullableString(obj.promptVersion),
    userEditedState: asString(obj.userEditedState, "generated") as UserEditedState,
    contentHash: asString(obj.contentHash),
    createdAt: asString(obj.createdAt),
    updatedAt: asString(obj.updatedAt),
    exports: exportsRaw
      .map(normalizeDocumentExport)
      .filter((e): e is DocumentExportRecord => e !== null),
  };
}

export function normalizeApplicationAnswer(
  raw: unknown
): ApplicationAnswerRecord | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  const id = asString(obj.id);
  if (!id) return null;

  let refsRaw: unknown = obj.evidenceRefs ?? obj.evidenceRefsJson;
  if (typeof refsRaw === "string") {
    try {
      refsRaw = JSON.parse(refsRaw);
    } catch {
      refsRaw = [];
    }
  }
  const evidenceRefs = Array.isArray(refsRaw)
    ? refsRaw
        .map(normalizeEvidenceRef)
        .filter((r): r is ResumeEvidenceRef => r !== null)
    : [];

  const promptKey = asString(obj.promptKey, "custom");
  const promptText = asString(obj.promptText);
  const sensitive =
    Boolean(obj.requiresHumanInput) ||
    Boolean(obj.requiresManualInput) ||
    Boolean(obj.isSensitive) ||
    isSensitiveApplicationPrompt(promptKey, promptText);

  return {
    id,
    jobId: asString(obj.jobId),
    searchProfileId: asString(obj.searchProfileId),
    applicationId: asNullableString(obj.applicationId),
    promptKey,
    promptText,
    answerText: sensitive && asString(obj.userEditedState) !== "user_edited" && asString(obj.userEditedState) !== "user_verified"
      ? ""
      : asString(obj.answerText),
    evidenceRefs,
    modelProvider: asNullableString(obj.modelProvider),
    modelName: asNullableString(obj.modelName),
    promptVersion: asNullableString(obj.promptVersion),
    userEditedState: asString(obj.userEditedState, "generated") as UserEditedState,
    requiresManualInput: sensitive,
    contentHash: asString(obj.contentHash),
    createdAt: asString(obj.createdAt),
    updatedAt: asString(obj.updatedAt),
  };
}

export function normalizeApplicationEvent(
  raw: unknown
): ApplicationEventItem | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  const id = asString(obj.id);
  if (!id) return null;
  return {
    id,
    applicationId: asString(obj.applicationId),
    priorStatus: asNullableString(obj.priorStatus) as ApplicationStatus | null,
    newStatus: asString(obj.newStatus, "preparing") as ApplicationStatus,
    note: asNullableString(obj.note),
    occurredAt: asString(obj.occurredAt),
  };
}

export function normalizeResumeVersionOption(
  raw: unknown
): ResumeVersionOption | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  const id = asString(obj.id);
  if (!id) return null;
  return {
    id,
    resumeDraftId: asString(obj.resumeDraftId),
    versionNumber: asNumber(obj.versionNumber, 1),
    contentHash: asString(obj.contentHash),
    createdAt: asString(obj.createdAt),
  };
}

export function normalizeSubmittedSnapshot(
  raw: unknown
): SubmittedMaterialsSnapshot | null {
  let target = raw;
  if (typeof target === "string") {
    try {
      target = JSON.parse(target);
    } catch {
      return null;
    }
  }
  const obj = asRecord(target);
  if (!obj) return null;
  const answersRaw = Array.isArray(obj.answers) ? obj.answers : [];
  return {
    resumeVersionId: asNullableString(obj.resumeVersionId),
    resumeVersionNumber:
      typeof obj.resumeVersionNumber === "number"
        ? obj.resumeVersionNumber
        : null,
    resumeContentHash: asNullableString(obj.resumeContentHash),
    coverLetterId: asNullableString(obj.coverLetterId),
    coverLetterContentHash: asNullableString(obj.coverLetterContentHash),
    coverLetterText: asNullableString(obj.coverLetterText),
    answerIds: Array.isArray(obj.answerIds)
      ? obj.answerIds.filter((x): x is string => typeof x === "string")
      : [],
    answers: answersRaw
      .map((a) => {
        const aObj = asRecord(a);
        if (!aObj) return null;
        return {
          id: asString(aObj.id),
          promptKey: asString(aObj.promptKey),
          promptText: asString(aObj.promptText),
          answerText: asString(aObj.answerText),
          contentHash: asNullableString(aObj.contentHash),
        };
      })
      .filter(
        (
          a
        ): a is {
          id: string;
          promptKey: string;
          promptText: string;
          answerText: string;
          contentHash: string | null;
        } => a !== null
      ),
    appliedAt: asNullableString(obj.appliedAt),
    originalApplyUrl: asNullableString(obj.originalApplyUrl),
  };
}

export function normalizeApplicationRecord(
  raw: unknown
): ApplicationRecord | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  const id = asString(obj.id);
  if (!id) return null;

  const jobObj = asRecord(obj.job);
  const eventsRaw = Array.isArray(obj.events) ? obj.events : [];
  const versionsRaw = Array.isArray(obj.resumeVersions)
    ? obj.resumeVersions
    : [];
  const answersRaw = Array.isArray(obj.answers) ? obj.answers : [];

  const coverLetterCandidate =
    obj.coverLetter ??
    (Array.isArray(obj.coverLetters) ? obj.coverLetters[0] : null);

  return {
    id,
    jobId: asString(obj.jobId),
    jobTitle: asString(obj.jobTitle || jobObj?.title, "Untitled role"),
    companyName: asString(
      obj.companyName || jobObj?.companyName,
      "Unknown company"
    ),
    locationText: asNullableString(obj.locationText ?? jobObj?.locationText),
    workplaceType: asNullableString(obj.workplaceType ?? jobObj?.workplaceType),
    searchProfileId: asString(obj.searchProfileId),
    searchProfileName: asNullableString(obj.searchProfileName),
    status: asString(obj.status, "preparing") as ApplicationStatus,
    appliedAt: asNullableString(obj.appliedAt),
    resumeVersionId: asNullableString(obj.resumeVersionId),
    resumeVersionNumber:
      typeof obj.resumeVersionNumber === "number"
        ? obj.resumeVersionNumber
        : null,
    originalApplyUrl: asNullableString(
      obj.originalApplyUrl ?? jobObj?.applyUrl ?? jobObj?.canonicalUrl
    ),
    submittedMaterialsSnapshot: normalizeSubmittedSnapshot(
      obj.submittedMaterialsSnapshot ?? obj.submittedMaterialsSnapshotJson
    ),
    submittedMaterialsHash: asNullableString(obj.submittedMaterialsHash),
    notes: asNullableString(obj.notes),
    createdAt: asString(obj.createdAt),
    updatedAt: asString(obj.updatedAt),
    events: eventsRaw
      .map(normalizeApplicationEvent)
      .filter((e): e is ApplicationEventItem => e !== null),
    resumeVersions: versionsRaw
      .map(normalizeResumeVersionOption)
      .filter((v): v is ResumeVersionOption => v !== null),
    coverLetter: normalizeCoverLetter(coverLetterCandidate),
    answers: answersRaw
      .map(normalizeApplicationAnswer)
      .filter((a): a is ApplicationAnswerRecord => a !== null),
  };
}

export function normalizeApplicationFollowup(
  raw: unknown
): ApplicationFollowupRecord | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  const id = asString(obj.id);
  const dueAt = asString(obj.dueAt);
  if (!id || !dueAt) return null;
  return {
    id,
    applicationId: asString(obj.applicationId),
    dueAt,
    reminderType: asString(obj.reminderType, "follow_up"),
    note: asNullableString(obj.note),
    completedAt: asNullableString(obj.completedAt),
    dismissedAt: asNullableString(obj.dismissedAt),
    createdAt: asString(obj.createdAt),
    updatedAt: asString(obj.updatedAt),
  };
}

export function normalizeInterviewRound(
  raw: unknown
): InterviewRoundRecord | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  const id = asString(obj.id);
  if (!id) return null;
  const roundType = asString(
    obj.roundType,
    "technical"
  ) as InterviewRoundType;
  const outcome = asString(obj.outcome, "scheduled") as InterviewOutcome;
  return {
    id,
    applicationId: asString(obj.applicationId),
    roundNumber: asNumber(obj.roundNumber, 1),
    roundType: INTERVIEW_ROUND_TYPES.includes(roundType)
      ? roundType
      : "technical",
    scheduledAt: asNullableString(obj.scheduledAt),
    durationMinutes: asNullableNumber(obj.durationMinutes),
    interviewer: asNullableString(obj.interviewer),
    location: asNullableString(obj.location),
    notes: asNullableString(obj.notes),
    outcome: INTERVIEW_OUTCOMES.includes(outcome) ? outcome : "scheduled",
    completedAt: asNullableString(obj.completedAt),
    createdAt: asString(obj.createdAt),
    updatedAt: asString(obj.updatedAt),
  };
}

export function normalizeOffer(raw: unknown): ApplicationOfferRecord | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  const id = asString(obj.id);
  if (!id) return null;
  const status = asString(obj.status, "received") as OfferStatus;
  const periodRaw = asNullableString(obj.period);
  const period = OFFER_SALARY_PERIODS.includes(
    periodRaw as OfferSalaryPeriod
  )
    ? (periodRaw as OfferSalaryPeriod)
    : null;
  const workplaceRaw = asNullableString(obj.workplaceType);
  const workplaceType = OFFER_WORKPLACE_TYPES.includes(
    workplaceRaw as OfferWorkplaceType
  )
    ? (workplaceRaw as OfferWorkplaceType)
    : null;
  return {
    id,
    applicationId: asString(obj.applicationId),
    status: OFFER_STATUSES.includes(status) ? status : "received",
    baseAmount: asNullableNumber(obj.baseAmount),
    bonusAmount: asNullableNumber(obj.bonusAmount),
    equityAmount: asNullableNumber(obj.equityAmount),
    equityVesting: asNullableString(obj.equityVesting),
    currency: asNullableString(obj.currency)?.toUpperCase() ?? null,
    period,
    location: asNullableString(obj.location),
    workplaceType,
    startDate: asNullableString(obj.startDate),
    decisionDeadline: asNullableString(obj.decisionDeadline),
    notes: asNullableString(obj.notes),
    createdAt: asString(obj.createdAt),
    updatedAt: asString(obj.updatedAt),
  };
}

export function normalizeOfferComparison(
  raw: unknown
): OfferComparisonGroup[] {
  if (!Array.isArray(raw)) return [];
  const groups: OfferComparisonGroup[] = [];
  for (const item of raw) {
    const obj = asRecord(item);
    if (!obj) continue;
    const currency = asNullableString(obj.currency);
    const entriesRaw = Array.isArray(obj.offers) ? obj.offers : [];
    groups.push({
      currency,
      bestOfferId: asNullableString(obj.bestOfferId),
      bestAnnualizedTotal: asNullableNumber(obj.bestAnnualizedTotal),
      offers: entriesRaw
        .map((entry) => {
          const entryObj = asRecord(entry);
          if (!entryObj) return null;
          const offerId = asString(entryObj.offerId);
          if (!offerId) return null;
          return {
            offerId,
            annualizedTotal: asNullableNumber(entryObj.annualizedTotal),
            isBest: Boolean(entryObj.isBest),
          };
        })
        .filter((entry): entry is OfferComparisonEntry => entry !== null),
    });
  }
  return groups;
}

export function normalizeAnswerBankEntry(
  raw: unknown
): AnswerBankEntryRecord | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  const id = asString(obj.id);
  const question = asString(obj.question);
  if (!id || !question) return null;
  const tags = Array.isArray(obj.tags)
    ? obj.tags.filter((tag): tag is string => typeof tag === "string")
    : [];
  return {
    id,
    question,
    normalizedQuestion: asString(obj.normalizedQuestion),
    answerText: asString(obj.answerText),
    tags,
    sourceApplicationId: asNullableString(obj.sourceApplicationId),
    timesUsed: asNumber(obj.timesUsed, 0),
    lastUsedAt: asNullableString(obj.lastUsedAt),
    createdAt: asString(obj.createdAt),
    updatedAt: asString(obj.updatedAt),
  };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Generates clean, ATS-safe HTML for the cover letter Fast HTML Preview iframe.
 */
export function buildClientCoverLetterPreviewHtml(
  content: CoverLetterStructuredContent,
  meta?: {
    senderName?: string | null;
    senderEmail?: string | null;
    senderPhone?: string | null;
    senderLocation?: string | null;
    dateText?: string | null;
    companyName?: string | null;
    roleTitle?: string | null;
  }
): string {
  const contactLine = [
    meta?.senderEmail,
    meta?.senderPhone,
    meta?.senderLocation,
  ]
    .filter((v): v is string => Boolean(v && v.trim()))
    .map((v) => escapeHtml(v.trim()))
    .join(" · ");

  const paragraphsHtml = content.paragraphs
    .filter((p) => p.text.trim().length > 0)
    .map((p) => `<p>${escapeHtml(p.text.trim())}</p>`)
    .join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: #FFFFFF;
    color: #22231F;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif;
    font-size: 10.5pt;
    line-height: 1.5;
  }
  .page { padding: 20mm 20mm; }
  header {
    border-bottom: 1.5px solid #416653;
    padding-bottom: 10px;
    margin-bottom: 18px;
  }
  .sender-name {
    font-size: 15pt;
    font-weight: 700;
    color: #111210;
  }
  .sender-contact {
    margin-top: 3px;
    font-size: 9pt;
    color: #55584F;
  }
  .meta {
    margin-bottom: 16px;
    font-size: 9.5pt;
    color: #55584F;
  }
  .role-line {
    font-weight: 600;
    color: #22231F;
    margin-top: 2px;
  }
  p { margin: 0 0 12px 0; }
  .closing { margin-top: 18px; }
  .signature { font-weight: 600; margin-top: 6px; }
</style>
</head>
<body>
  <div class="page">
    ${
      meta?.senderName || contactLine
        ? `<header>
            ${meta?.senderName ? `<div class="sender-name">${escapeHtml(meta.senderName)}</div>` : ""}
            ${contactLine ? `<div class="sender-contact">${contactLine}</div>` : ""}
          </header>`
        : ""
    }
    ${
      meta?.dateText || meta?.companyName || meta?.roleTitle
        ? `<div class="meta">
            ${meta?.dateText ? `<div>${escapeHtml(meta.dateText)}</div>` : ""}
            ${
              meta?.companyName || meta?.roleTitle
                ? `<div class="role-line">${escapeHtml(
                    [meta?.roleTitle, meta?.companyName].filter(Boolean).join(" — ")
                  )}</div>`
                : ""
            }
          </div>`
        : ""
    }
    <p>${escapeHtml(content.greeting)}</p>
    ${paragraphsHtml}
    <div class="closing">${escapeHtml(content.closing)}</div>
    <div class="signature">${escapeHtml(content.signature)}</div>
  </div>
</body>
</html>`;
}
