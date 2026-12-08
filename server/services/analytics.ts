import {
  getDb,
  getSqlite,
  type AppDatabase,
  type SqliteDatabase,
} from "../db/client";
import {
  APPLICATION_STATUSES,
  type ApplicationStatus,
} from "../db/schema/applications";

/**
 * Application-pipeline analytics derived from applications and their status
 * history. All percentages are 0-100 with one decimal place. Every metric is
 * zero-safe so a brand-new database yields a stable JSON shape.
 */

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const DEFAULT_WINDOW_DAYS = 90;
const MAX_WINDOW_DAYS = 365;

const RESPONSE_STATUSES = new Set<ApplicationStatus>([
  "response_received",
  "interviewing",
  "offer",
  "accepted",
  "rejected",
]);
const INTERVIEW_STATUSES = new Set<ApplicationStatus>([
  "interviewing",
  "offer",
  "accepted",
]);
const OFFER_STATUSES = new Set<ApplicationStatus>(["offer", "accepted"]);

const STAGE_INDEX: Record<ApplicationStatus, number> = {
  preparing: 0,
  ready_to_apply: 1,
  applied: 2,
  response_received: 3,
  interviewing: 4,
  offer: 5,
  accepted: 6,
  // Terminal states without positive signal do not advance the funnel by
  // themselves; the events table tells us how far they actually got.
  rejected: 0,
  withdrawn: 0,
  archived: 0,
};

export interface AnalyticsFunnelCount {
  status: ApplicationStatus;
  count: number;
}

export interface AnalyticsTotals {
  applications: number;
  applied: number;
  responses: number;
  interviews: number;
  offers: number;
  accepted: number;
  active: number;
}

export interface AnalyticsConversionRates {
  appliedToResponse: number;
  responseToInterview: number;
  interviewToOffer: number;
  offerToAccepted: number;
}

export interface AnalyticsTimingMedians {
  appliedToFirstResponseDays: number | null;
  appliedToFirstInterviewDays: number | null;
  appliedToFirstOfferDays: number | null;
}

export interface AnalyticsWeeklyTrendPoint {
  weekStart: string;
  weekLabel: string;
  applied: number;
  responses: number;
  interviews: number;
  offers: number;
}

export interface AnalyticsBreakdownEntry {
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

export type AnalyticsAtsBand = "90+" | "80-89" | "<80" | "unknown";

export interface AnalyticsData {
  windowDays: number;
  generatedAt: string;
  searchProfileId: string | null;
  totals: AnalyticsTotals;
  funnel: AnalyticsFunnelCount[];
  conversionRates: AnalyticsConversionRates;
  timing: AnalyticsTimingMedians;
  weeklyTrend: AnalyticsWeeklyTrendPoint[];
  breakdowns: {
    personas: AnalyticsBreakdownEntry[];
    searchProfiles: AnalyticsBreakdownEntry[];
    sources: AnalyticsBreakdownEntry[];
    atsBands: AnalyticsBreakdownEntry[];
  };
  bestPersona: AnalyticsBreakdownEntry | null;
  bestSource: AnalyticsBreakdownEntry | null;
}

interface ApplicationRow {
  id: string;
  job_id: string;
  search_profile_id: string;
  status: ApplicationStatus;
  applied_at: string | null;
  created_at: string;
  updated_at: string;
  resume_version_id: string | null;
  primary_source_id: string | null;
  company_name: string;
  title: string;
}

interface EventRow {
  application_id: string;
  new_status: ApplicationStatus;
  occurred_at: string;
}

interface StageTimes {
  appliedAtMs: number | null;
  responseAtMs: number | null;
  interviewAtMs: number | null;
  offerAtMs: number | null;
  maxStage: number;
}

function resolveDbPair(
  dbArg?: AppDatabase,
  sqliteArg?: SqliteDatabase
): { db: AppDatabase; sqlite: SqliteDatabase } {
  if (sqliteArg && dbArg) {
    return { db: dbArg, sqlite: sqliteArg };
  }
  if (dbArg && !sqliteArg) {
    const internal = (dbArg as unknown as { $client?: SqliteDatabase }).$client;
    if (internal) {
      return { db: dbArg, sqlite: internal };
    }
    return { db: dbArg, sqlite: getSqlite() };
  }
  return { db: getDb(), sqlite: sqliteArg ?? getSqlite() };
}

function parseMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function roundPercent(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Math.round((numerator / denominator) * 1000) / 10;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const value =
    sorted.length % 2 === 0
      ? (sorted[mid - 1] + sorted[mid]) / 2
      : sorted[mid];
  return Math.round(value * 10) / 10;
}

function medianDays(values: number[]): number | null {
  const value = median(values);
  return value === null ? null : Math.round((value / DAY_MS) * 10) / 10;
}

/** UTC Monday 00:00 for the week containing `date`. */
export function startOfUtcWeek(date: Date): Date {
  const d = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
  );
  const day = d.getUTCDay(); // 0 = Sunday
  const diff = (day + 6) % 7; // Monday = 0
  return new Date(d.getTime() - diff * DAY_MS);
}

function formatWeekStart(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function formatWeekLabel(date: Date): string {
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function atsBandForScore(score: number | null): AnalyticsAtsBand {
  if (score === null) return "unknown";
  if (score >= 90) return "90+";
  if (score >= 80) return "80-89";
  return "<80";
}

function emptyBreakdown(key: string, label: string): AnalyticsBreakdownEntry {
  return {
    key,
    label,
    total: 0,
    applied: 0,
    responses: 0,
    interviews: 0,
    offers: 0,
    accepted: 0,
    interviewRate: 0,
    offerRate: 0,
  };
}

function finalizeBreakdowns(
  map: Map<string, AnalyticsBreakdownEntry>
): AnalyticsBreakdownEntry[] {
  return Array.from(map.values())
    .map((entry) => ({
      ...entry,
      interviewRate: roundPercent(entry.interviews, entry.applied),
      offerRate: roundPercent(entry.offers, entry.applied),
    }))
    .sort((a, b) => {
      if (b.total !== a.total) return b.total - a.total;
      return a.label.localeCompare(b.label);
    });
}

function pickBest(
  entries: AnalyticsBreakdownEntry[]
): AnalyticsBreakdownEntry | null {
  const candidates = entries.filter((entry) => entry.total > 0);
  if (candidates.length === 0) return null;
  return [...candidates].sort((a, b) => {
    if (b.offerRate !== a.offerRate) return b.offerRate - a.offerRate;
    if (b.interviewRate !== a.interviewRate) {
      return b.interviewRate - a.interviewRate;
    }
    if (b.offers !== a.offers) return b.offers - a.offers;
    if (b.applied !== a.applied) return b.applied - a.applied;
    return b.total - a.total;
  })[0];
}

function normalizeWindowDays(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_WINDOW_DAYS;
  }
  const rounded = Math.floor(raw);
  if (rounded < 1) return 1;
  if (rounded > MAX_WINDOW_DAYS) return MAX_WINDOW_DAYS;
  return rounded;
}

function buildStageTimes(
  row: ApplicationRow,
  events: EventRow[]
): StageTimes {
  let maxStage = STAGE_INDEX[row.status] ?? 0;
  let appliedAtMs = parseMs(row.applied_at);
  let responseAtMs: number | null = null;
  let interviewAtMs: number | null = null;
  let offerAtMs: number | null = null;

  for (const event of events) {
    const eventMs = parseMs(event.occurred_at);
    const stage = STAGE_INDEX[event.new_status] ?? 0;
    maxStage = Math.max(maxStage, stage);

    if (event.new_status === "applied" && eventMs !== null) {
      if (appliedAtMs === null || eventMs < appliedAtMs) {
        appliedAtMs = eventMs;
      }
    }
    if (RESPONSE_STATUSES.has(event.new_status) && eventMs !== null) {
      if (responseAtMs === null || eventMs < responseAtMs) {
        responseAtMs = eventMs;
      }
    }
    if (INTERVIEW_STATUSES.has(event.new_status) && eventMs !== null) {
      if (interviewAtMs === null || eventMs < interviewAtMs) {
        interviewAtMs = eventMs;
      }
    }
    if (OFFER_STATUSES.has(event.new_status) && eventMs !== null) {
      if (offerAtMs === null || eventMs < offerAtMs) {
        offerAtMs = eventMs;
      }
    }
  }

  // Fallbacks keep historically-migrated rows meaningful when events are sparse.
  const updatedMs = parseMs(row.updated_at);
  if (maxStage >= 3 && responseAtMs === null) responseAtMs = updatedMs;
  if (maxStage >= 4 && interviewAtMs === null) interviewAtMs = updatedMs;
  if (maxStage >= 5 && offerAtMs === null) offerAtMs = updatedMs;

  return { appliedAtMs, responseAtMs, interviewAtMs, offerAtMs, maxStage };
}

function loadApplications(
  sqlite: SqliteDatabase,
  cutoffIso: string,
  searchProfileId: string | null
): ApplicationRow[] {
  const params: unknown[] = [cutoffIso];
  let sql = `SELECT
      a.id,
      a.job_id,
      a.search_profile_id,
      a.status,
      a.applied_at,
      a.created_at,
      a.updated_at,
      a.resume_version_id,
      j.primary_source_id,
      j.company_name,
      j.title
    FROM applications a
    JOIN jobs j ON j.id = a.job_id
    WHERE j.merged_into_job_id IS NULL
      AND COALESCE(a.applied_at, a.created_at) >= ?`;

  if (searchProfileId) {
    sql += ` AND a.search_profile_id = ?`;
    params.push(searchProfileId);
  }

  sql += ` ORDER BY COALESCE(a.applied_at, a.created_at) DESC`;
  return sqlite.prepare(sql).all(...params) as ApplicationRow[];
}

function loadEvents(
  sqlite: SqliteDatabase,
  applicationIds: string[]
): Map<string, EventRow[]> {
  const map = new Map<string, EventRow[]>();
  if (applicationIds.length === 0) return map;
  const placeholders = applicationIds.map(() => "?").join(", ");
  const rows = sqlite
    .prepare(
      `SELECT application_id, new_status, occurred_at
       FROM application_events
       WHERE application_id IN (${placeholders})
       ORDER BY occurred_at ASC`
    )
    .all(...applicationIds) as EventRow[];
  for (const row of rows) {
    const list = map.get(row.application_id);
    if (list) {
      list.push(row);
    } else {
      map.set(row.application_id, [row]);
    }
  }
  return map;
}

function loadReferenceMaps(
  sqlite: SqliteDatabase,
  searchProfileIds: string[],
  sourceIds: string[],
  resumeVersionIds: string[]
): {
  profileNames: Map<string, { name: string; personaId: string | null }>;
  personaNames: Map<string, string>;
  sourceNames: Map<string, string>;
  atsScores: Map<string, number>;
} {
  const profileNames = new Map<string, { name: string; personaId: string | null }>();
  const personaNames = new Map<string, string>();
  const sourceNames = new Map<string, string>();
  const atsScores = new Map<string, number>();

  if (searchProfileIds.length > 0) {
    const placeholders = searchProfileIds.map(() => "?").join(", ");
    const profileRows = sqlite
      .prepare(
        `SELECT id, name, persona_id FROM search_profiles
         WHERE id IN (${placeholders})`
      )
      .all(...searchProfileIds) as Array<{
      id: string;
      name: string;
      persona_id: string | null;
    }>;
    for (const row of profileRows) {
      profileNames.set(row.id, { name: row.name, personaId: row.persona_id });
    }

    const personaIds = Array.from(
      new Set(
        profileRows
          .map((row) => row.persona_id)
          .filter((id): id is string => Boolean(id))
      )
    );
    if (personaIds.length > 0) {
      const personaPlaceholders = personaIds.map(() => "?").join(", ");
      const personaRows = sqlite
        .prepare(
          `SELECT id, name FROM career_personas WHERE id IN (${personaPlaceholders})`
        )
        .all(...personaIds) as Array<{ id: string; name: string }>;
      for (const row of personaRows) {
        personaNames.set(row.id, row.name);
      }
    }
  }

  if (sourceIds.length > 0) {
    const placeholders = sourceIds.map(() => "?").join(", ");
    const sourceRows = sqlite
      .prepare(
        `SELECT id, display_name FROM job_sources WHERE id IN (${placeholders})`
      )
      .all(...sourceIds) as Array<{ id: string; display_name: string }>;
    for (const row of sourceRows) {
      sourceNames.set(row.id, row.display_name);
    }
  }

  if (resumeVersionIds.length > 0) {
    const placeholders = resumeVersionIds.map(() => "?").join(", ");
    const draftRows = sqlite
      .prepare(
        `SELECT rv.id AS resume_version_id, rd.latest_ats_score
         FROM resume_versions rv
         JOIN resume_drafts rd ON rd.id = rv.resume_draft_id
         WHERE rv.id IN (${placeholders})`
      )
      .all(...resumeVersionIds) as Array<{
      resume_version_id: string;
      latest_ats_score: number | null;
    }>;
    for (const row of draftRows) {
      if (typeof row.latest_ats_score === "number") {
        atsScores.set(row.resume_version_id, row.latest_ats_score);
      }
    }

    const evaluationRows = sqlite
      .prepare(
        `SELECT resume_version_id, composite_score
         FROM ats_evaluations
         WHERE resume_version_id IN (${placeholders})
         ORDER BY created_at ASC, pass_number ASC`
      )
      .all(...resumeVersionIds) as Array<{
      resume_version_id: string;
      composite_score: number;
    }>;
    // Later rows (higher pass / newer) win, matching latest evaluation.
    for (const row of evaluationRows) {
      atsScores.set(row.resume_version_id, row.composite_score);
    }
  }

  return { profileNames, personaNames, sourceNames, atsScores };
}

/**
 * Computes funnel counts, conversion rates, median timing, an 8-week trend,
 * and grouped breakdowns over the trailing `days` window.
 */
export function getAnalyticsData(options?: {
  days?: number;
  searchProfileId?: string | null;
  db?: AppDatabase;
  sqlite?: SqliteDatabase;
  now?: Date;
}): AnalyticsData {
  const { sqlite } = resolveDbPair(options?.db, options?.sqlite);
  const now = options?.now ?? new Date();
  const windowDays = normalizeWindowDays(options?.days);
  const searchProfileId = options?.searchProfileId?.trim() || null;
  const cutoffIso = new Date(
    now.getTime() - windowDays * DAY_MS
  ).toISOString();

  const rows = loadApplications(sqlite, cutoffIso, searchProfileId);
  const eventsByApp = loadEvents(
    sqlite,
    rows.map((row) => row.id)
  );

  const funnelCounts = new Map<ApplicationStatus, number>();
  for (const status of APPLICATION_STATUSES) {
    funnelCounts.set(status, 0);
  }
  for (const row of rows) {
    funnelCounts.set(row.status, (funnelCounts.get(row.status) ?? 0) + 1);
  }

  const totals: AnalyticsTotals = {
    applications: rows.length,
    applied: 0,
    responses: 0,
    interviews: 0,
    offers: 0,
    accepted: 0,
    active: 0,
  };

  const responseDiffs: number[] = [];
  const interviewDiffs: number[] = [];
  const offerDiffs: number[] = [];

  const searchProfileIds = new Set<string>();
  const sourceIds = new Set<string>();
  const resumeVersionIds = new Set<string>();
  for (const row of rows) {
    searchProfileIds.add(row.search_profile_id);
    if (row.primary_source_id) sourceIds.add(row.primary_source_id);
    if (row.resume_version_id) resumeVersionIds.add(row.resume_version_id);
  }

  const { profileNames, personaNames, sourceNames, atsScores } =
    loadReferenceMaps(
      sqlite,
      Array.from(searchProfileIds),
      Array.from(sourceIds),
      Array.from(resumeVersionIds)
    );

  const personaBreakdowns = new Map<string, AnalyticsBreakdownEntry>();
  const profileBreakdowns = new Map<string, AnalyticsBreakdownEntry>();
  const sourceBreakdowns = new Map<string, AnalyticsBreakdownEntry>();
  const bandBreakdowns = new Map<string, AnalyticsBreakdownEntry>([
    ["90+", emptyBreakdown("90+", "ATS 90+")],
    ["80-89", emptyBreakdown("80-89", "ATS 80-89")],
    ["<80", emptyBreakdown("<80", "ATS <80")],
    ["unknown", emptyBreakdown("unknown", "ATS unknown")],
  ]);

  const weekStart = startOfUtcWeek(now);
  const weeks: Array<{
    start: Date;
    point: AnalyticsWeeklyTrendPoint;
  }> = [];
  for (let offset = 7; offset >= 0; offset--) {
    const start = new Date(weekStart.getTime() - offset * WEEK_MS);
    weeks.push({
      start,
      point: {
        weekStart: formatWeekStart(start),
        weekLabel: formatWeekLabel(start),
        applied: 0,
        responses: 0,
        interviews: 0,
        offers: 0,
      },
    });
  }
  const baseWeekMs = weekStart.getTime();
  const bucketFor = (ms: number | null): number | null => {
    if (ms === null) return null;
    const offsetWeeks = Math.floor((ms - baseWeekMs) / WEEK_MS);
    const index = 7 + offsetWeeks;
    if (index < 0 || index > 7) return null;
    return index;
  };

  for (const row of rows) {
    const events = eventsByApp.get(row.id) ?? [];
    const stage = buildStageTimes(row, events);
    const appliedReached = stage.maxStage >= 2 || Boolean(row.applied_at);
    const responseReached = stage.maxStage >= 3;
    const interviewReached = stage.maxStage >= 4;
    const offerReached = stage.maxStage >= 5;
    const acceptedReached = stage.maxStage >= 6;

    if (appliedReached) totals.applied += 1;
    if (responseReached) totals.responses += 1;
    if (interviewReached) totals.interviews += 1;
    if (offerReached) totals.offers += 1;
    if (acceptedReached) totals.accepted += 1;
    if (
      row.status !== "rejected" &&
      row.status !== "withdrawn" &&
      row.status !== "archived" &&
      row.status !== "accepted"
    ) {
      totals.active += 1;
    }

    if (stage.appliedAtMs !== null) {
      if (stage.responseAtMs !== null && stage.responseAtMs >= stage.appliedAtMs) {
        responseDiffs.push(stage.responseAtMs - stage.appliedAtMs);
      }
      if (
        stage.interviewAtMs !== null &&
        stage.interviewAtMs >= stage.appliedAtMs
      ) {
        interviewDiffs.push(stage.interviewAtMs - stage.appliedAtMs);
      }
      if (stage.offerAtMs !== null && stage.offerAtMs >= stage.appliedAtMs) {
        offerDiffs.push(stage.offerAtMs - stage.appliedAtMs);
      }

      const appliedIndex = bucketFor(stage.appliedAtMs);
      if (appliedIndex !== null) weeks[appliedIndex].point.applied += 1;
    }

    // Later-stage events are bucketed from their own timestamps so applications
    // without an applied timestamp still show up in the trend.
    const responseIndex = bucketFor(stage.responseAtMs);
    if (responseIndex !== null) weeks[responseIndex].point.responses += 1;

    const interviewIndex = bucketFor(stage.interviewAtMs);
    if (interviewIndex !== null) weeks[interviewIndex].point.interviews += 1;

    const offerIndex = bucketFor(stage.offerAtMs);
    if (offerIndex !== null) weeks[offerIndex].point.offers += 1;

    const profile = profileNames.get(row.search_profile_id) ?? null;
    const personaKey = profile?.personaId ?? "unassigned";
    const personaLabel = profile?.personaId
      ? personaNames.get(profile.personaId) ?? "Unassigned persona"
      : "Unassigned persona";
    const profileLabel = profile?.name ?? "Unknown search profile";
    const sourceKey = row.primary_source_id ?? "manual";
    const sourceLabel = row.primary_source_id
      ? sourceNames.get(row.primary_source_id) ?? "Unknown source"
      : "Manual / unknown source";

    const band = atsBandForScore(
      row.resume_version_id
        ? atsScores.get(row.resume_version_id) ?? null
        : null
    );

    const groups: Array<[Map<string, AnalyticsBreakdownEntry>, string, string]> = [
      [personaBreakdowns, personaKey, personaLabel],
      [profileBreakdowns, row.search_profile_id, profileLabel],
      [sourceBreakdowns, sourceKey, sourceLabel],
      [bandBreakdowns, band, band === "unknown" ? "ATS unknown" : `ATS ${band}`],
    ];

    for (const [map, key, label] of groups) {
      let entry = map.get(key);
      if (!entry) {
        entry = emptyBreakdown(key, label);
        map.set(key, entry);
      }
      entry.total += 1;
      if (appliedReached) entry.applied += 1;
      if (responseReached) entry.responses += 1;
      if (interviewReached) entry.interviews += 1;
      if (offerReached) entry.offers += 1;
      if (acceptedReached) entry.accepted += 1;
    }
  }

  const personas = finalizeBreakdowns(personaBreakdowns);
  const searchProfiles = finalizeBreakdowns(profileBreakdowns);
  const sources = finalizeBreakdowns(sourceBreakdowns);
  const atsBands = finalizeBreakdowns(bandBreakdowns);

  return {
    windowDays,
    generatedAt: now.toISOString(),
    searchProfileId,
    totals,
    funnel: APPLICATION_STATUSES.map((status) => ({
      status,
      count: funnelCounts.get(status) ?? 0,
    })),
    conversionRates: {
      appliedToResponse: roundPercent(totals.responses, totals.applied),
      responseToInterview: roundPercent(totals.interviews, totals.responses),
      interviewToOffer: roundPercent(totals.offers, totals.interviews),
      offerToAccepted: roundPercent(totals.accepted, totals.offers),
    },
    timing: {
      appliedToFirstResponseDays: medianDays(responseDiffs),
      appliedToFirstInterviewDays: medianDays(interviewDiffs),
      appliedToFirstOfferDays: medianDays(offerDiffs),
    },
    weeklyTrend: weeks.map((week) => week.point),
    breakdowns: {
      personas,
      searchProfiles,
      sources,
      atsBands,
    },
    bestPersona: pickBest(personas),
    bestSource: pickBest(sources),
  };
}

export { DEFAULT_WINDOW_DAYS, MAX_WINDOW_DAYS };
