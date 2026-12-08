import type {
  ImportJobInput,
  ListJobsParams,
  SalaryPeriod,
} from "./types";

const POSTED_WINDOW_DAYS: Record<string, number> = {
  "24h": 1,
  "3d": 3,
  "7d": 7,
  "30d": 30,
};

/**
 * Builds the `/api/jobs` query string for the Discover ledger. `postedDate`
 * values are translated into the API contract the route understands; the route
 * maps `unknown_only` to its dedicated server filter.
 */
export function buildJobsSearchQuery(
  params: ListJobsParams,
  now: number = Date.now()
): URLSearchParams {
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
    const days = POSTED_WINDOW_DAYS[params.postedDate];
    if (days) {
      qs.set(
        "postedSince",
        new Date(now - days * 24 * 60 * 60 * 1000).toISOString()
      );
    } else if (params.postedDate === "known_only") {
      qs.set("postedSince", "1970-01-01T00:00:00.000Z");
    } else if (params.postedDate === "unknown_only") {
      // Sent explicitly so the route applies the `employer_posted_at IS NULL`
      // filter instead of silently returning every posting.
      qs.set("postedUnknown", "1");
    }
  }
  if (params.sort) qs.set("sort", params.sort);
  if (params.searchProfileId) {
    qs.set("searchProfileId", params.searchProfileId);
  }
  if (params.matchStatus) qs.set("matchStatus", params.matchStatus);
  if (typeof params.limit === "number") qs.set("limit", String(params.limit));
  if (typeof params.offset === "number") qs.set("offset", String(params.offset));
  return qs;
}

/**
 * Builds the manual-import request body. Fields captured by the URL preview
 * (posted date, salary, canonical/apply URL) must survive the preview-then-
 * import flow; otherwise the pasted-text branch of the server cannot restore
 * them because it never re-fetches the URL.
 */
export function buildManualImportPayload(
  input: ImportJobInput
): Record<string, unknown> {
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
  if (input.canonicalUrl?.trim()) payload.canonicalUrl = input.canonicalUrl.trim();
  if (input.applyUrl?.trim()) payload.applyUrl = input.applyUrl.trim();
  if (input.employerPostedAt?.trim()) {
    payload.employerPostedAt = input.employerPostedAt.trim();
  }
  if (typeof input.salaryMin === "number") payload.salaryMin = input.salaryMin;
  if (typeof input.salaryMax === "number") payload.salaryMax = input.salaryMax;
  if (input.salaryCurrency?.trim()) {
    payload.salaryCurrency = input.salaryCurrency.trim();
  }
  if (isSalaryPeriod(input.salaryPeriod)) {
    payload.salaryPeriod = input.salaryPeriod;
  }
  if (input.searchProfileId) {
    payload.searchProfileId = input.searchProfileId;
  }
  return payload;
}

export function isSalaryPeriod(value: unknown): value is SalaryPeriod {
  return (
    value === "hour" ||
    value === "day" ||
    value === "week" ||
    value === "month" ||
    value === "year" ||
    value === "unknown"
  );
}
