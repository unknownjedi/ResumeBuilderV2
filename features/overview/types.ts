import {
  asRecord,
  formatSalaryRange,
  normalizeCompensationOverride,
  normalizeLatestAts,
  normalizeLatestMatch,
  type AnalysisStatus,
  type CompensationOverrideItem,
  type LatestAtsSummary,
  type LatestMatchDetail,
  type SalaryPeriod,
  type SalaryProvenance,
  type UserJobDiscoveryState,
  type WorkplaceType,
} from "@/features/job-discovery/types";

export interface OverviewRequirementCounts {
  supported: number;
  partiallySupported: number;
  notFoundInProfile: number;
  ambiguous: number;
  total: number;
}

export interface OverviewRecommendationItem {
  jobId: string;
  title: string;
  companyName: string;
  locationText: string | null;
  workplaceType: WorkplaceType;
  employmentType: string | null;
  primarySourceName: string | null;
  applyUrl: string | null;
  canonicalUrl: string | null;
  employerPostedAt: string | null;
  firstSeenAt: string;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: SalaryPeriod | null;
  salarySourceType: SalaryProvenance;
  compensationOverride: CompensationOverrideItem | null;
  analysisStatus: AnalysisStatus;
  documentedFitScore: number | null;
  documentedFitLabel: string | null;
  searchSkillAlignmentScore: number | null;
  priorityScore: number | null;
  rankingMode: "priority" | "basic_relevance";
  matchReason: string | null;
  matchedSearchSkills: string[];
  includedFactorNames: string[];
  weightsRenormalized: boolean;
  requirementCounts: OverviewRequirementCounts | null;
  latestMatch: LatestMatchDetail | null;
  latestAts: LatestAtsSummary | null;
  userState: UserJobDiscoveryState | null;
}

export interface NeedsAttentionItem {
  id: string;
  kind:
    | "draft_review"
    | "ready_application"
    | "source_failure"
    | "duplicate_candidate"
    | "profile_review"
    | "due_followup"
    | "stale_application"
    | "ats_mismatch";
  title: string;
  detail: string;
  href: string;
  severity: "warning" | "danger" | "neutral";
  count?: number;
}

export interface OverviewDiscoveryScanSummary {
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

export interface OverviewScanStatus {
  lastSuccessfulScanAt: string | null;
  nextScheduledScanAt: string | null;
  activeSourcesCount: number;
  failingSourcesCount: number;
  pendingApprovalSourcesCount: number;
  latestDiscoveryScan: OverviewDiscoveryScanSummary | null;
}

export interface OverviewDueFollowup {
  followupId: string;
  applicationId: string;
  jobTitle: string;
  companyName: string;
  dueAt: string;
  note: string | null;
}

export interface OverviewFunnelCount {
  status: string;
  count: number;
}

export interface OverviewAnalyticsTotals {
  applications: number;
  applied: number;
  responses: number;
  interviews: number;
  offers: number;
  accepted: number;
  active: number;
}

export interface OverviewConversionRates {
  appliedToResponse: number;
  responseToInterview: number;
  interviewToOffer: number;
  offerToAccepted: number;
}

export interface OverviewAnalyticsBreakdown {
  key: string;
  label: string;
  total: number;
  applied: number;
  responses: number;
  interviews: number;
  offers: number;
  accepted: number;
  interviewRate: number;
  offerRate: number;
}

export interface OverviewWeeklyTrendPoint {
  weekStart: string;
  weekLabel: string;
  applied: number;
  responses: number;
  interviews: number;
  offers: number;
}

export interface OverviewAnalyticsSummary {
  windowDays: number;
  funnel: OverviewFunnelCount[];
  totals: OverviewAnalyticsTotals;
  conversionRates: OverviewConversionRates;
  weeklyTrend: OverviewWeeklyTrendPoint[];
  bestPersona: OverviewAnalyticsBreakdown | null;
  bestSource: OverviewAnalyticsBreakdown | null;
}

export interface OverviewNotificationSummary {
  unreadTotal: number;
  unreadCounts: Record<string, number>;
  week: {
    newMatches: number;
    dueFollowups: number;
    interviews: number;
    offers: number;
  };
}

export interface OverviewPayload {
  activeProfileId: string | null;
  activeProfileName: string | null;
  rankingMode: "priority" | "basic_relevance";
  orderingLabel: string | null;
  totalEligible: number;
  unanalyzedCount: number;
  withheldPendingSkillFilterCount: number;
  actionAnalysisCap: number;
  recommendations: OverviewRecommendationItem[];
  needsAttention: NeedsAttentionItem[];
  dueFollowups: OverviewDueFollowup[];
  scanStatus: OverviewScanStatus;
  analyticsSummary: OverviewAnalyticsSummary;
  notificationSummary: OverviewNotificationSummary;
  hasProfileFacts: boolean;
  hasSearchProfiles: boolean;
  hasAnyJobs: boolean;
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

function normalizeWorkplaceType(val: string | null): WorkplaceType {
  if (val === "remote" || val === "hybrid" || val === "onsite") return val;
  return "unspecified";
}

function normalizeSalaryPeriod(val: string | null): SalaryPeriod | null {
  if (val === "hour" || val === "month" || val === "year" || val === "unknown") {
    return val;
  }
  return null;
}

function normalizeRequirementCounts(
  raw: unknown
): OverviewRequirementCounts | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const supported = pickNumber(rec, ["supported"]) ?? 0;
  const partiallySupported =
    pickNumber(rec, ["partiallySupported", "partially_supported", "partial"]) ??
    0;
  const notFoundInProfile =
    pickNumber(rec, [
      "notFoundInProfile",
      "not_found_in_profile",
      "notFound",
      "missing",
    ]) ?? 0;
  const ambiguous = pickNumber(rec, ["ambiguous"]) ?? 0;
  const total =
    pickNumber(rec, ["total"]) ??
    supported + partiallySupported + notFoundInProfile + ambiguous;
  if (total === 0) return null;
  return {
    supported,
    partiallySupported,
    notFoundInProfile,
    ambiguous,
    total,
  };
}

export function normalizeRecommendationItem(
  raw: unknown
): OverviewRecommendationItem | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const jobRec = asRecord(rec.job) ?? rec;
  const jobId =
    pickString(rec, ["jobId", "job_id"]) ?? pickString(jobRec, ["id"]);
  if (!jobId) return null;

  const matchRec = asRecord(rec.match) ?? asRecord(rec.latestMatch);
  const latestMatch = normalizeLatestMatch(matchRec ?? rec);
  const salaryRec = asRecord(rec.salary);
  const sourceRec = asRecord(rec.source);

  const salaryMin =
    (salaryRec ? pickNumber(salaryRec, ["min", "minAmount"]) : null) ??
    pickNumber(jobRec, ["salaryMin", "salary_min"]);
  const salaryMax =
    (salaryRec ? pickNumber(salaryRec, ["max", "maxAmount"]) : null) ??
    pickNumber(jobRec, ["salaryMax", "salary_max"]);
  const salaryCurrency =
    (salaryRec ? pickString(salaryRec, ["currency"]) : null) ??
    pickString(jobRec, ["salaryCurrency", "salary_currency"]);
  const salaryPeriod = normalizeSalaryPeriod(
    (salaryRec ? pickString(salaryRec, ["period"]) : null) ??
      pickString(jobRec, ["salaryPeriod", "salary_period"])
  );
  const rawSalarySource =
    (salaryRec ? pickString(salaryRec, ["source"]) : null) ??
    pickString(jobRec, ["salarySourceType", "salary_source_type"]);

  const compensationOverride = normalizeCompensationOverride(
    rec.compensationOverride ??
      jobRec.compensationOverride ??
      jobRec.compensation_override
  );

  let salarySourceType: SalaryProvenance = "unknown";
  if (rawSalarySource === "employer_disclosed") {
    salarySourceType = "employer_disclosed";
  } else if (rawSalarySource === "user_supplied") {
    salarySourceType = "user_supplied";
  } else if (salaryMin !== null || salaryMax !== null) {
    salarySourceType = "employer_disclosed";
  } else if (compensationOverride) {
    salarySourceType = "user_supplied";
  }

  const documentedFitScore =
    pickNumber(rec, ["documentedFitScore", "documented_fit_score"]) ??
    latestMatch?.documentedFitScore ??
    null;
  const searchSkillAlignmentScore =
    pickNumber(rec, [
      "searchSkillAlignmentScore",
      "search_skill_alignment_score",
    ]) ??
    latestMatch?.searchSkillAlignmentScore ??
    null;
  const priorityScore =
    pickNumber(rec, ["priorityScore", "priority_score"]) ??
    latestMatch?.priorityScore ??
    null;

  const rawMode = pickString(rec, [
    "orderingBasis",
    "ordering_basis",
    "rankingMode",
    "ranking_mode",
  ]);
  const rankingMode: "priority" | "basic_relevance" =
    rawMode === "basic_relevance" || priorityScore === null
      ? "basic_relevance"
      : "priority";

  const rawAnalysisStatus = pickString(jobRec, [
    "analysisStatus",
    "analysis_status",
  ]);
  const analysisStatus: AnalysisStatus =
    rawAnalysisStatus === "deterministic" ||
    rawAnalysisStatus === "ai" ||
    rawAnalysisStatus === "failed"
      ? rawAnalysisStatus
      : "pending";

  const rawUserState = pickString(rec, [
    "userState",
    "user_state",
    "discoveryState",
    "discovery_state",
  ]);
  const userState: UserJobDiscoveryState | null =
    rawUserState === "saved" ||
    rawUserState === "dismissed" ||
    rawUserState === "hidden" ||
    rawUserState === "rejected_fit"
      ? rawUserState
      : null;

  const matchedSearchSkills = (
    Array.isArray(rec.matchedSearchSkills)
      ? rec.matchedSearchSkills
      : Array.isArray(rec.matched_search_skills)
        ? rec.matched_search_skills
        : []
  ).filter((value): value is string => typeof value === "string" && value.trim().length > 0);

  const includedFactorNames = Array.isArray(rec.includedFactors)
    ? rec.includedFactors.filter((f): f is string => typeof f === "string")
    : [];

  return {
    jobId,
    title: pickString(jobRec, ["title"]) ?? "Untitled role",
    companyName:
      pickString(jobRec, ["companyName", "company_name"]) ?? "Unknown company",
    locationText: pickString(jobRec, ["locationText", "location_text"]),
    workplaceType: normalizeWorkplaceType(
      pickString(jobRec, ["workplaceType", "workplace_type"])
    ),
    employmentType: pickString(jobRec, ["employmentType", "employment_type"]),
    primarySourceName:
      (sourceRec ? pickString(sourceRec, ["displayName", "name"]) : null) ??
      pickString(rec, [
        "primarySourceName",
        "sourceName",
        "primary_source_name",
      ]) ??
      pickString(jobRec, ["primarySourceName", "sourceName"]),
    applyUrl: pickString(jobRec, ["applyUrl", "apply_url"]),
    canonicalUrl: pickString(jobRec, ["canonicalUrl", "canonical_url"]),
    employerPostedAt: pickString(jobRec, [
      "employerPostedAt",
      "employer_posted_at",
    ]),
    firstSeenAt:
      pickString(jobRec, ["firstSeenAt", "first_seen_at"]) ?? "",
    salaryMin,
    salaryMax,
    salaryCurrency,
    salaryPeriod,
    salarySourceType,
    compensationOverride,
    analysisStatus,
    documentedFitScore,
    documentedFitLabel: pickString(rec, [
      "documentedFitLabel",
      "documented_fit_label",
    ]),
    searchSkillAlignmentScore,
    priorityScore,
    rankingMode,
    matchReason: pickString(rec, [
      "matchReason",
      "match_reason",
      "reason",
      "summary",
    ]),
    matchedSearchSkills,
    includedFactorNames,
    weightsRenormalized:
      Boolean(rec.weightsRenormalized) ||
      Boolean(latestMatch?.renormalized),
    requirementCounts: normalizeRequirementCounts(
      rec.requirementCounts ?? rec.requirement_counts ?? rec.evidenceCounts
    ),
    latestMatch,
    latestAts: normalizeLatestAts(rec.latestAts ?? rec.latest_ats),
    userState,
  };
}

export function getOverviewSalaryDisplay(
  item: OverviewRecommendationItem
): { text: string; provenanceLabel: string } | null {
  if (item.salarySourceType === "user_supplied") {
    const userSupplied = formatSalaryRange(
      item.compensationOverride?.minAmount ?? item.salaryMin,
      item.compensationOverride?.maxAmount ?? item.salaryMax,
      item.compensationOverride?.currency ?? item.salaryCurrency,
      item.compensationOverride?.period ?? item.salaryPeriod
    );
    if (userSupplied) {
      return { text: userSupplied, provenanceLabel: "User supplied" };
    }
  }

  const disclosed = formatSalaryRange(
    item.salaryMin,
    item.salaryMax,
    item.salaryCurrency,
    item.salaryPeriod
  );
  if (disclosed && item.salarySourceType === "employer_disclosed") {
    return { text: disclosed, provenanceLabel: "Employer disclosed" };
  }

  if (item.compensationOverride) {
    const userSupplied = formatSalaryRange(
      item.compensationOverride.minAmount,
      item.compensationOverride.maxAmount,
      item.compensationOverride.currency,
      item.compensationOverride.period
    );
    if (userSupplied) {
      return { text: userSupplied, provenanceLabel: "User supplied" };
    }
  }
  return null;
}

function normalizeBreakdownEntry(
  raw: unknown
): OverviewAnalyticsBreakdown | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const key = pickString(rec, ["key", "id"]) ?? "unknown";
  return {
    key,
    label: pickString(rec, ["label", "name"]) ?? key,
    total: pickNumber(rec, ["total", "count"]) ?? 0,
    applied: pickNumber(rec, ["applied"]) ?? 0,
    responses: pickNumber(rec, ["responses"]) ?? 0,
    interviews: pickNumber(rec, ["interviews"]) ?? 0,
    offers: pickNumber(rec, ["offers"]) ?? 0,
    accepted: pickNumber(rec, ["accepted"]) ?? 0,
    interviewRate: pickNumber(rec, ["interviewRate", "interview_rate"]) ?? 0,
    offerRate: pickNumber(rec, ["offerRate", "offer_rate"]) ?? 0,
  };
}

function emptyAnalyticsSummary(): OverviewAnalyticsSummary {
  return {
    windowDays: 90,
    funnel: [],
    totals: {
      applications: 0,
      applied: 0,
      responses: 0,
      interviews: 0,
      offers: 0,
      accepted: 0,
      active: 0,
    },
    conversionRates: {
      appliedToResponse: 0,
      responseToInterview: 0,
      interviewToOffer: 0,
      offerToAccepted: 0,
    },
    weeklyTrend: [],
    bestPersona: null,
    bestSource: null,
  };
}

function normalizeAnalyticsSummary(raw: unknown): OverviewAnalyticsSummary {
  const rec = asRecord(raw);
  if (!rec) return emptyAnalyticsSummary();

  const totalsRec = asRecord(rec.totals) ?? rec;
  const ratesRec = asRecord(rec.conversionRates) ?? {};
  const rawFunnel = Array.isArray(rec.funnel) ? rec.funnel : [];
  const funnel = rawFunnel
    .map((item): OverviewFunnelCount | null => {
      const entry = asRecord(item);
      if (!entry) return null;
      const status = pickString(entry, ["status"]);
      if (!status) return null;
      return { status, count: pickNumber(entry, ["count"]) ?? 0 };
    })
    .filter((item): item is OverviewFunnelCount => item !== null);

  const rawTrend = Array.isArray(rec.weeklyTrend) ? rec.weeklyTrend : [];
  const weeklyTrend = rawTrend
    .map((item): OverviewWeeklyTrendPoint | null => {
      const entry = asRecord(item);
      if (!entry) return null;
      const weekStart = pickString(entry, ["weekStart", "week_start"]);
      if (!weekStart) return null;
      return {
        weekStart,
        weekLabel: pickString(entry, ["weekLabel", "week_label"]) ?? weekStart,
        applied: pickNumber(entry, ["applied"]) ?? 0,
        responses: pickNumber(entry, ["responses"]) ?? 0,
        interviews: pickNumber(entry, ["interviews"]) ?? 0,
        offers: pickNumber(entry, ["offers"]) ?? 0,
      };
    })
    .filter((item): item is OverviewWeeklyTrendPoint => item !== null);

  return {
    windowDays: pickNumber(rec, ["windowDays", "window_days"]) ?? 90,
    funnel,
    totals: {
      applications:
        pickNumber(totalsRec, ["applications", "totalApplications"]) ?? 0,
      applied: pickNumber(totalsRec, ["applied"]) ?? 0,
      responses: pickNumber(totalsRec, ["responses"]) ?? 0,
      interviews: pickNumber(totalsRec, ["interviews"]) ?? 0,
      offers: pickNumber(totalsRec, ["offers"]) ?? 0,
      accepted: pickNumber(totalsRec, ["accepted"]) ?? 0,
      active: pickNumber(totalsRec, ["active"]) ?? 0,
    },
    conversionRates: {
      appliedToResponse:
        pickNumber(ratesRec, ["appliedToResponse", "applied_to_response"]) ?? 0,
      responseToInterview:
        pickNumber(ratesRec, ["responseToInterview", "response_to_interview"]) ??
        0,
      interviewToOffer:
        pickNumber(ratesRec, ["interviewToOffer", "interview_to_offer"]) ?? 0,
      offerToAccepted:
        pickNumber(ratesRec, ["offerToAccepted", "offer_to_accepted"]) ?? 0,
    },
    weeklyTrend,
    bestPersona: normalizeBreakdownEntry(rec.bestPersona ?? rec.best_persona),
    bestSource: normalizeBreakdownEntry(rec.bestSource ?? rec.best_source),
  };
}

function normalizeNotificationSummary(
  raw: unknown
): OverviewNotificationSummary {
  const rec = asRecord(raw);
  const rawCounts = asRecord(rec?.unreadCounts) ?? {};
  const unreadCounts: Record<string, number> = {};
  for (const [key, value] of Object.entries(rawCounts)) {
    if (typeof value === "number" && Number.isFinite(value)) {
      unreadCounts[key] = value;
    }
  }
  const weekRec = asRecord(rec?.week) ?? {};
  return {
    unreadTotal: pickNumber(rec ?? {}, ["unreadTotal", "unread_total"]) ?? 0,
    unreadCounts,
    week: {
      newMatches:
        pickNumber(weekRec, ["newMatches", "new_matches"]) ?? 0,
      dueFollowups:
        pickNumber(weekRec, ["dueFollowups", "due_followups"]) ?? 0,
      interviews: pickNumber(weekRec, ["interviews"]) ?? 0,
      offers: pickNumber(weekRec, ["offers"]) ?? 0,
    },
  };
}

export function normalizeOverviewPayload(raw: unknown): OverviewPayload {
  const root = asRecord(raw) ?? {};
  const rawRecs = Array.isArray(root.recommendations)
    ? root.recommendations
    : Array.isArray(root.items)
      ? root.items
      : [];
  const recommendations = rawRecs
    .map(normalizeRecommendationItem)
    .filter((r): r is OverviewRecommendationItem => r !== null)
    .slice(0, 10);

  const needsAttention: NeedsAttentionItem[] = [];
  const rawAttention = root.needsAttention;
  if (Array.isArray(rawAttention)) {
    for (const item of rawAttention) {
      const r = asRecord(item);
      if (!r) continue;
      const title = pickString(r, ["title", "label"]);
      const href = pickString(r, ["href", "url"]) ?? "/discover";
      if (!title) continue;
      const sev = pickString(r, ["severity"]);
      const kindRaw = pickString(r, ["kind", "type"]);
      const kind: NeedsAttentionItem["kind"] =
        kindRaw === "draft_review" ||
        kindRaw === "ready_application" ||
        kindRaw === "source_failure" ||
        kindRaw === "duplicate_candidate" ||
        kindRaw === "profile_review" ||
        kindRaw === "due_followup" ||
        kindRaw === "stale_application" ||
        kindRaw === "ats_mismatch"
          ? kindRaw
          : "draft_review";
      needsAttention.push({
        id: pickString(r, ["id"]) ?? `${kind}-${needsAttention.length}`,
        kind,
        title,
        detail: pickString(r, ["detail", "description"]) ?? "",
        href,
        severity:
          sev === "danger" || sev === "warning" ? sev : "neutral",
        count: pickNumber(r, ["count"]) ?? undefined,
      });
    }
  } else {
    const attRec = asRecord(rawAttention);
    if (attRec) {
      const countsRec = asRecord(attRec.counts);
      const draftsCount =
        (countsRec
          ? pickNumber(countsRec, ["draftsAwaitingReview"])
          : null) ??
        pickNumber(attRec, ["draftsAwaitingReviewCount", "draftsCount"]) ??
        (Array.isArray(attRec.draftsAwaitingReview)
          ? attRec.draftsAwaitingReview.length
          : 0);
      if (draftsCount > 0) {
        needsAttention.push({
          id: "drafts-review",
          kind: "draft_review",
          title: `${draftsCount} draft${draftsCount === 1 ? "" : "s"} awaiting review`,
          detail: "Verify edited claims before exporting.",
          href: "/resumes",
          severity: "warning",
          count: draftsCount,
        });
      }

      const readyCount =
        (countsRec
          ? pickNumber(countsRec, ["applicationsReadyToSubmit"])
          : null) ??
        pickNumber(attRec, ["applicationsReadyCount", "readyApplicationsCount"]) ??
        (Array.isArray(attRec.applicationsReadyToSubmit)
          ? attRec.applicationsReadyToSubmit.length
          : 0);
      if (readyCount > 0) {
        needsAttention.push({
          id: "ready-apps",
          kind: "ready_application",
          title: `${readyCount} application${readyCount === 1 ? "" : "s"} ready to submit`,
          detail: "Open employer links and confirm submitted materials.",
          href: "/applications",
          severity: "neutral",
          count: readyCount,
        });
      }

      const sourceFailures =
        (countsRec ? pickNumber(countsRec, ["sourceFailures"]) : null) ??
        pickNumber(attRec, ["sourceFailuresCount", "failingSourcesCount"]) ??
        (Array.isArray(attRec.sourceFailures)
          ? attRec.sourceFailures.length
          : 0);
      if (sourceFailures > 0) {
        needsAttention.push({
          id: "source-failures",
          kind: "source_failure",
          title: `${sourceFailures} source${sourceFailures === 1 ? "" : "s"} failing`,
          detail: "Check job source health and error details in Settings.",
          href: "/settings?tab=sources",
          severity: "danger",
          count: sourceFailures,
        });
      }

      const dupCount =
        (countsRec ? pickNumber(countsRec, ["pendingDuplicates"]) : null) ??
        pickNumber(attRec, ["duplicateCandidatesCount", "duplicatesCount"]) ??
        0;
      if (dupCount > 0) {
        needsAttention.push({
          id: "duplicate-candidates",
          kind: "duplicate_candidate",
          title: `${dupCount} duplicate candidate${dupCount === 1 ? "" : "s"} to review`,
          detail: "Merge or dismiss suggested duplicate job postings.",
          href: "/discover",
          severity: "warning",
          count: dupCount,
        });
      }

      const profileReviewCount =
        (countsRec
          ? pickNumber(countsRec, ["profileNeedsReviewCount"])
          : null) ??
        pickNumber(attRec, ["profileNeedsReviewCount"]) ??
        0;
      if (profileReviewCount > 0) {
        needsAttention.push({
          id: "profile-review",
          kind: "profile_review",
          title: `${profileReviewCount} career fact${profileReviewCount === 1 ? "" : "s"} need review`,
          detail: "Verify extracted facts so they count toward Documented Fit.",
          href: "/profile",
          severity: "neutral",
          count: profileReviewCount,
        });
      }

      const dueFollowupsCount =
        (countsRec ? pickNumber(countsRec, ["dueFollowups"]) : null) ??
        pickNumber(attRec, ["dueFollowupsCount"]) ??
        (Array.isArray(attRec.dueFollowups) ? attRec.dueFollowups.length : 0);
      if (dueFollowupsCount > 0) {
        needsAttention.push({
          id: "due-followups",
          kind: "due_followup",
          title: `${dueFollowupsCount} application follow-up${dueFollowupsCount === 1 ? "" : "s"} due`,
          detail: "Review scheduled outreach reminders on your pipeline.",
          href: "/applications",
          severity: "warning",
          count: dueFollowupsCount,
        });
      }

      const staleApplicationsCount =
        (countsRec ? pickNumber(countsRec, ["staleApplications"]) : null) ??
        pickNumber(attRec, ["staleApplicationsCount"]) ??
        (Array.isArray(attRec.staleApplications)
          ? attRec.staleApplications.length
          : 0);
      if (staleApplicationsCount > 0) {
        needsAttention.push({
          id: "stale-applications",
          kind: "stale_application",
          title: `${staleApplicationsCount} stale application${staleApplicationsCount === 1 ? "" : "s"}`,
          detail: "Applications waiting beyond your stale threshold.",
          href: "/applications",
          severity: "warning",
          count: staleApplicationsCount,
        });
      }
    }
  }

  // Surface ATS diagnosis for top recommendations as calm, actionable attention items.
  let addedAtsAttention = 0;
  for (const rec of recommendations) {
    if (addedAtsAttention >= 3) break;
    const ats = rec.latestAts;
    if (
      !ats ||
      (ats.status !== "below_threshold" && ats.status !== "mismatch")
    ) {
      continue;
    }
    const scoreText =
      typeof ats.score === "number" && typeof ats.thresholdTarget === "number"
        ? `${Math.round(ats.score)}/${Math.round(ats.thresholdTarget)}`
        : null;
    const reason = ats.diagnosis?.primaryReason
      ? ats.diagnosis.primaryReason.replace(/_/g, " ")
      : null;
    needsAttention.push({
      id: `ats-${ats.draftId}`,
      kind: "ats_mismatch",
      title:
        ats.status === "mismatch"
          ? `ATS mismatch on ${rec.title}`
          : `ATS below threshold on ${rec.title}`,
      detail:
        [scoreText ? `Score ${scoreText}` : null, reason]
          .filter(Boolean)
          .join(" · ") || "Review the tailored draft before exporting.",
      href: `/resumes/${encodeURIComponent(ats.draftId)}`,
      severity: "warning",
    });
    addedAtsAttention += 1;
  }

  const scanRec =
    asRecord(root.scanSummary) ?? asRecord(root.scanStatus) ?? root;
  const profileRec =
    asRecord(root.activeSearchProfile) ??
    asRecord(root.searchProfile) ??
    asRecord(root.activeProfile);
  const metaRec = asRecord(root.rankingMeta) ?? root;

  const rawRankingMode = pickString(metaRec, ["orderingMode", "rankingMode", "mode"]);
  const rankingMode: "priority" | "basic_relevance" =
    rawRankingMode === "basic_relevance" ||
    (recommendations.length > 0 &&
      recommendations.every((r) => r.rankingMode === "basic_relevance"))
      ? "basic_relevance"
      : "priority";

  const rawProfiles = Array.isArray(root.searchProfiles)
    ? root.searchProfiles
    : [];

  const totalEligible =
    pickNumber(metaRec, [
      "totalEligibleOpenJobs",
      "totalEligible",
      "total",
    ]) ?? recommendations.length;

  const rawLatestScan = asRecord(scanRec.latestDiscoveryScan);
  const rawScanStatus = rawLatestScan
    ? pickString(rawLatestScan, ["status"])
    : null;
  const attentionRec = asRecord(root.needsAttention);
  const rawDueFollowups = Array.isArray(attentionRec?.dueFollowups)
    ? attentionRec.dueFollowups
    : [];
  const dueFollowups: OverviewDueFollowup[] = rawDueFollowups
    .map((raw): OverviewDueFollowup | null => {
      const rec = asRecord(raw);
      if (!rec) return null;
      const followupId = pickString(rec, ["followupId", "id"]);
      const applicationId = pickString(rec, ["applicationId"]);
      if (!followupId || !applicationId) return null;
      return {
        followupId,
        applicationId,
        jobTitle: pickString(rec, ["jobTitle", "title"]) ?? "",
        companyName: pickString(rec, ["companyName", "company"]) ?? "",
        dueAt: pickString(rec, ["dueAt", "due_at"]) ?? "",
        note: pickString(rec, ["note"]),
      };
    })
    .filter((item): item is OverviewDueFollowup => item !== null);
  const latestDiscoveryScan: OverviewDiscoveryScanSummary | null =
    rawLatestScan && pickString(rawLatestScan, ["id"])
      ? {
          id: pickString(rawLatestScan, ["id"])!,
          status:
            rawScanStatus === "queued" ||
            rawScanStatus === "running" ||
            rawScanStatus === "succeeded" ||
            rawScanStatus === "failed" ||
            rawScanStatus === "cancelled"
              ? rawScanStatus
              : "queued",
          regionFilter: pickString(rawLatestScan, ["regionFilter", "region_filter"]),
          jobsDiscoveredCount:
            pickNumber(rawLatestScan, [
              "jobsDiscoveredCount",
              "jobs_discovered_count",
            ]) ?? 0,
          sourcesDiscoveredCount:
            pickNumber(rawLatestScan, [
              "sourcesDiscoveredCount",
              "sources_discovered_count",
            ]) ?? 0,
          sourcesPromotedCount:
            pickNumber(rawLatestScan, [
              "sourcesPromotedCount",
              "sources_promoted_count",
            ]) ?? 0,
          startedAt: pickString(rawLatestScan, ["startedAt", "started_at"]),
          completedAt: pickString(rawLatestScan, ["completedAt", "completed_at"]),
          createdAt: pickString(rawLatestScan, ["createdAt", "created_at"]) ?? "",
          errorMessage: pickString(rawLatestScan, [
            "errorMessage",
            "error_message",
          ]),
        }
      : null;

  return {
    activeProfileId:
      pickString(root, ["activeProfileId", "searchProfileId"]) ??
      (profileRec ? pickString(profileRec, ["id"]) : null),
    activeProfileName:
      pickString(root, ["activeProfileName", "searchProfileName"]) ??
      (profileRec ? pickString(profileRec, ["name"]) : null),
    rankingMode,
    orderingLabel: pickString(root, ["orderingLabel"]),
    totalEligible,
    unanalyzedCount:
      pickNumber(metaRec, ["unanalyzedCount", "pendingAnalysisCount"]) ??
      recommendations.filter((r) => r.analysisStatus === "pending").length,
    withheldPendingSkillFilterCount:
      pickNumber(metaRec, [
        "withheldPendingSkillFilterCount",
        "pendingSkillFilterCount",
      ]) ?? 0,
    actionAnalysisCap:
      pickNumber(root, ["actionAnalysisCap", "maxJobsPerAnalysisAction"]) ?? 10,
    recommendations,
    needsAttention,
    dueFollowups,
    scanStatus: {
      lastSuccessfulScanAt: pickString(scanRec, [
        "lastSuccessfulScanAt",
        "lastScanAt",
        "lastSuccessAt",
      ]),
      nextScheduledScanAt: pickString(scanRec, [
        "nextScheduledScanAt",
        "nextScanAt",
      ]),
      activeSourcesCount:
        pickNumber(scanRec, ["enabledSourcesCount", "activeSourcesCount"]) ?? 0,
      failingSourcesCount:
        pickNumber(scanRec, ["failingSourcesCount"]) ?? 0,
      pendingApprovalSourcesCount:
        pickNumber(scanRec, ["pendingApprovalSourcesCount"]) ?? 0,
      latestDiscoveryScan,
    },
    analyticsSummary: normalizeAnalyticsSummary(root.analyticsSummary),
    notificationSummary: normalizeNotificationSummary(root.notificationSummary),
    hasProfileFacts:
      typeof root.hasProfileFacts === "boolean" ? root.hasProfileFacts : true,
    hasSearchProfiles:
      typeof root.hasSearchProfiles === "boolean"
        ? root.hasSearchProfiles
        : rawProfiles.length > 0 || Boolean(profileRec || root.activeProfileId),
    hasAnyJobs:
      typeof root.hasAnyJobs === "boolean"
        ? root.hasAnyJobs
        : totalEligible > 0 || recommendations.length > 0,
  };
}
