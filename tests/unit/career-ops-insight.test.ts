import { afterEach, describe, expect, it } from "vitest";
import { createTestDatabase, type AppDatabase, type SqliteDatabase } from "@/server/db/client";
import { getAnalyticsData } from "@/server/services/analytics";
import {
  createWeeklyDigest,
  dismissNotification,
  getNotificationSummary,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  refreshNotifications,
} from "@/server/services/notifications";
import { getOverviewData } from "@/server/services/overview";

const DAY_MS = 86_400_000;
const NOW = new Date("2026-06-15T12:00:00.000Z"); // Monday

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    cleanup?.();
  }
});

function daysAgo(days: number): string {
  return new Date(NOW.getTime() - days * DAY_MS).toISOString();
}

function daysFromNow(days: number): string {
  return new Date(NOW.getTime() + days * DAY_MS).toISOString();
}

function newDb(): { db: AppDatabase; sqlite: SqliteDatabase } {
  const { db, sqlite, cleanup } = createTestDatabase();
  cleanups.push(cleanup);
  return { db, sqlite };
}

function insertPersona(
  sqlite: SqliteDatabase,
  id: string,
  name: string
): void {
  const ts = daysAgo(60);
  sqlite
    .prepare(
      `INSERT INTO career_personas (id, slug, name, is_default, created_at, updated_at)
       VALUES (?, ?, ?, 0, ?, ?)`
    )
    .run(id, id, name, ts, ts);
}

function insertSearchProfile(
  sqlite: SqliteDatabase,
  input: {
    id: string;
    name: string;
    personaId?: string | null;
    targetTitles?: string[];
  }
): void {
  const ts = daysAgo(60);
  sqlite
    .prepare(
      `INSERT INTO search_profiles
         (id, name, persona_id, target_titles_json, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?)`
    )
    .run(
      input.id,
      input.name,
      input.personaId ?? null,
      JSON.stringify(input.targetTitles ?? ["Backend Engineer"]),
      ts,
      ts
    );
}

function insertSource(
  sqlite: SqliteDatabase,
  input: {
    id: string;
    name: string;
    healthState?: string;
    consecutiveFailures?: number;
  }
): void {
  const ts = daysAgo(60);
  sqlite
    .prepare(
      `INSERT INTO job_sources
         (id, source_type, display_name, health_state, consecutive_failures,
          last_attempt_at, last_error_code, config_json, enabled, created_at, updated_at)
       VALUES (?, 'greenhouse', ?, ?, ?, ?, ?, '{}', 1, ?, ?)`
    )
    .run(
      input.id,
      input.name,
      input.healthState ?? "healthy",
      input.consecutiveFailures ?? 0,
      input.healthState === "failing" ? daysAgo(1) : null,
      input.healthState === "failing" ? "HTTP_500" : null,
      ts,
      ts
    );
}

function insertJob(
  sqlite: SqliteDatabase,
  input: {
    id: string;
    company: string;
    title?: string;
    sourceId?: string | null;
    firstSeen?: string;
  }
): void {
  const firstSeen = input.firstSeen ?? daysAgo(30);
  sqlite
    .prepare(
      `INSERT INTO jobs
         (id, company_name, primary_source_id, title, description_text, description_hash,
          first_seen_at, last_seen_at, last_verified_at, status, discovery_scan_id,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, ?, ?)`
    )
    .run(
      input.id,
      input.company,
      input.sourceId ?? null,
      input.title ?? "Backend Engineer",
      "Build reliable backend services.",
      `hash-${input.id}`,
      firstSeen,
      firstSeen,
      firstSeen,
      firstSeen,
      firstSeen
    );
}

function insertApplication(
  sqlite: SqliteDatabase,
  input: {
    id: string;
    jobId: string;
    profileId: string;
    status: string;
    appliedAt: string | null;
    resumeVersionId?: string | null;
    createdAt?: string;
  }
): void {
  const created = input.createdAt ?? input.appliedAt ?? daysAgo(5);
  sqlite
    .prepare(
      `INSERT INTO applications
         (id, job_id, search_profile_id, status, applied_at, resume_version_id,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.id,
      input.jobId,
      input.profileId,
      input.status,
      input.appliedAt,
      input.resumeVersionId ?? null,
      created,
      input.appliedAt ?? created
    );
}

function insertEvent(
  sqlite: SqliteDatabase,
  applicationId: string,
  newStatus: string,
  occurredAt: string
): void {
  sqlite
    .prepare(
      `INSERT INTO application_events (id, application_id, prior_status, new_status, occurred_at)
       VALUES (?, ?, NULL, ?, ?)`
    )
    .run(crypto.randomUUID(), applicationId, newStatus, occurredAt);
}

function insertResume(
  sqlite: SqliteDatabase,
  input: {
    draftId: string;
    versionId: string;
    jobId: string;
    profileId: string;
    atsScore: number;
  }
): void {
  const ts = daysAgo(20);
  sqlite
    .prepare(
      `INSERT INTO resume_drafts
         (id, job_id, search_profile_id, career_profile_snapshot_json, career_profile_hash,
          job_snapshot_json, job_description_hash, structured_content_json, created_at, updated_at)
       VALUES (?, ?, ?, '{}', 'h', '{}', 'h', '{}', ?, ?)`
    )
    .run(input.draftId, input.jobId, input.profileId, ts, ts);
  sqlite
    .prepare(
      `INSERT INTO resume_versions
         (id, resume_draft_id, version_number, job_id, search_profile_id,
          job_description_snapshot_json, job_description_hash, career_profile_snapshot_json,
          career_profile_hash, structured_content_json, claim_evidence_snapshot_json,
          content_hash, created_at)
       VALUES (?, ?, 1, ?, ?, '{}', 'h', '{}', 'h', '{}', '{}', ?, ?)`
    )
    .run(
      input.versionId,
      input.draftId,
      input.jobId,
      input.profileId,
      `content-${input.versionId}`,
      ts
    );
  sqlite
    .prepare(
      `INSERT INTO ats_evaluations
         (id, resume_draft_id, resume_version_id, job_id, pass_number, composite_score,
          threshold_target, status, parse_integrity_score, lexical_bm25_score,
          semantic_seniority_score, preferred_skills_score, engineering_quality_score, created_at)
       VALUES (?, ?, ?, ?, 1, ?, 78, 'threshold_met', 60, 60, 60, 60, 60, ?)`
    )
    .run(
      crypto.randomUUID(),
      input.draftId,
      input.versionId,
      input.jobId,
      input.atsScore,
      ts
    );
}

function insertMatchRun(
  sqlite: SqliteDatabase,
  input: {
    id: string;
    jobId: string;
    profileId: string;
    priorityScore: number;
  }
): void {
  sqlite
    .prepare(
      `INSERT INTO match_runs
         (id, job_id, search_profile_id, priority_score, documented_fit_score,
          weight_version, calculation_version, analysis_version, created_at)
       VALUES (?, ?, ?, ?, ?, 'v1', 'v1', 'v1', ?)`
    )
    .run(
      input.id,
      input.jobId,
      input.profileId,
      input.priorityScore,
      input.priorityScore,
      daysAgo(2)
    );
}

function insertFollowup(
  sqlite: SqliteDatabase,
  input: { id: string; applicationId: string; dueAt: string }
): void {
  const ts = daysAgo(3);
  sqlite
    .prepare(
      `INSERT INTO application_followups
         (id, application_id, due_at, reminder_type, note, created_at, updated_at)
       VALUES (?, ?, ?, 'nudge', 'Check in with the recruiter', ?, ?)`
    )
    .run(input.id, input.applicationId, input.dueAt, ts, ts);
}

function insertInterview(
  sqlite: SqliteDatabase,
  input: {
    id: string;
    applicationId: string;
    scheduledAt: string;
    outcome?: string;
  }
): void {
  const ts = daysAgo(2);
  sqlite
    .prepare(
      `INSERT INTO interview_rounds
         (id, application_id, round_number, round_type, scheduled_at, outcome, created_at, updated_at)
       VALUES (?, ?, 1, 'technical', ?, ?, ?, ?)`
    )
    .run(input.id, input.applicationId, input.scheduledAt, input.outcome ?? "scheduled", ts, ts);
}

function insertOffer(
  sqlite: SqliteDatabase,
  input: {
    id: string;
    applicationId: string;
    deadline: string;
    status?: string;
  }
): void {
  const ts = daysAgo(2);
  sqlite
    .prepare(
      `INSERT INTO application_offers
         (id, application_id, status, base_amount, currency, period, decision_deadline,
          created_at, updated_at)
       VALUES (?, ?, ?, 120000, 'USD', 'year', ?, ?, ?)`
    )
    .run(input.id, input.applicationId, input.status ?? "received", input.deadline, ts, ts);
}

/**
 * Seeds a realistic mixed pipeline plus every notification source:
 * 7 windowed applications across 2 personas/profiles, interviews, offers,
 * follow-ups, a failing source, and one recent high-match job.
 */
function seedPipeline(): {
  db: AppDatabase;
  sqlite: SqliteDatabase;
  sourceId: string;
  profileA: string;
} {
  const { db, sqlite } = newDb();

  insertPersona(sqlite, "persona-a", "Backend");
  insertPersona(sqlite, "persona-b", "Frontend");
  insertSearchProfile(sqlite, {
    id: "sp-a",
    name: "Backend Search",
    personaId: "persona-a",
    targetTitles: ["Backend Engineer"],
  });
  insertSearchProfile(sqlite, {
    id: "sp-b",
    name: "Frontend Search",
    personaId: "persona-b",
    targetTitles: ["Frontend Engineer"],
  });

  insertSource(sqlite, {
    id: "src-1",
    name: "Acme ATS",
    healthState: "failing",
    consecutiveFailures: 2,
  });

  for (let i = 1; i <= 7; i++) {
    insertJob(sqlite, {
      id: `job-${i}`,
      company: `Company ${i}`,
      sourceId: "src-1",
      firstSeen: daysAgo(30),
    });
  }

  // app-1: offer after response + interview.
  insertApplication(sqlite, {
    id: "app-1",
    jobId: "job-1",
    profileId: "sp-a",
    status: "offer",
    appliedAt: daysAgo(40),
  });
  insertEvent(sqlite, "app-1", "applied", daysAgo(40));
  insertEvent(sqlite, "app-1", "response_received", daysAgo(36));
  insertEvent(sqlite, "app-1", "interviewing", daysAgo(30));
  insertEvent(sqlite, "app-1", "offer", daysAgo(25));

  // app-2: interviewing.
  insertApplication(sqlite, {
    id: "app-2",
    jobId: "job-2",
    profileId: "sp-a",
    status: "interviewing",
    appliedAt: daysAgo(35),
  });
  insertEvent(sqlite, "app-2", "applied", daysAgo(35));
  insertEvent(sqlite, "app-2", "response_received", daysAgo(32));
  insertEvent(sqlite, "app-2", "interviewing", daysAgo(28));

  // app-3: accepted.
  insertApplication(sqlite, {
    id: "app-3",
    jobId: "job-3",
    profileId: "sp-b",
    status: "accepted",
    appliedAt: daysAgo(50),
  });
  insertEvent(sqlite, "app-3", "applied", daysAgo(50));
  insertEvent(sqlite, "app-3", "response_received", daysAgo(47));
  insertEvent(sqlite, "app-3", "interviewing", daysAgo(40));
  insertEvent(sqlite, "app-3", "offer", daysAgo(33));
  insertEvent(sqlite, "app-3", "accepted", daysAgo(30));

  // app-4: applied only.
  insertApplication(sqlite, {
    id: "app-4",
    jobId: "job-4",
    profileId: "sp-b",
    status: "applied",
    appliedAt: daysAgo(20),
  });
  insertEvent(sqlite, "app-4", "applied", daysAgo(20));

  // app-5: rejected after a response.
  insertApplication(sqlite, {
    id: "app-5",
    jobId: "job-5",
    profileId: "sp-a",
    status: "rejected",
    appliedAt: daysAgo(45),
  });
  insertEvent(sqlite, "app-5", "applied", daysAgo(45));
  insertEvent(sqlite, "app-5", "response_received", daysAgo(42));

  // app-6: in preparation (not applied).
  insertApplication(sqlite, {
    id: "app-6",
    jobId: "job-6",
    profileId: "sp-b",
    status: "ready_to_apply",
    appliedAt: null,
    createdAt: daysAgo(5),
  });

  // app-7: response received only.
  insertApplication(sqlite, {
    id: "app-7",
    jobId: "job-7",
    profileId: "sp-a",
    status: "response_received",
    appliedAt: daysAgo(10),
  });
  insertEvent(sqlite, "app-7", "applied", daysAgo(10));
  insertEvent(sqlite, "app-7", "response_received", daysAgo(8));

  // ATS bands: 90+, 80-89, <80, and the rest unknown.
  insertResume(sqlite, {
    draftId: "rd-1",
    versionId: "rv-1",
    jobId: "job-1",
    profileId: "sp-a",
    atsScore: 92,
  });
  insertResume(sqlite, {
    draftId: "rd-2",
    versionId: "rv-2",
    jobId: "job-2",
    profileId: "sp-a",
    atsScore: 85,
  });
  insertResume(sqlite, {
    draftId: "rd-3",
    versionId: "rv-3",
    jobId: "job-4",
    profileId: "sp-b",
    atsScore: 70,
  });
  sqlite
    .prepare(`UPDATE applications SET resume_version_id = 'rv-1' WHERE id = 'app-1'`)
    .run();
  sqlite
    .prepare(`UPDATE applications SET resume_version_id = 'rv-2' WHERE id = 'app-2'`)
    .run();
  sqlite
    .prepare(`UPDATE applications SET resume_version_id = 'rv-3' WHERE id = 'app-4'`)
    .run();

  // Notification sources.
  insertJob(sqlite, {
    id: "job-high",
    company: "Fresh Co",
    title: "Senior Backend Engineer",
    sourceId: "src-1",
    firstSeen: daysAgo(1),
  });
  insertMatchRun(sqlite, {
    id: "mr-high",
    jobId: "job-high",
    profileId: "sp-a",
    priorityScore: 91,
  });
  insertFollowup(sqlite, {
    id: "fu-1",
    applicationId: "app-2",
    dueAt: daysAgo(1),
  });
  insertInterview(sqlite, {
    id: "ir-1",
    applicationId: "app-2",
    scheduledAt: daysFromNow(2),
  });
  insertInterview(sqlite, {
    id: "ir-outside",
    applicationId: "app-3",
    scheduledAt: daysFromNow(20),
  });
  insertOffer(sqlite, {
    id: "offer-1",
    applicationId: "app-1",
    deadline: daysFromNow(5),
  });
  insertOffer(sqlite, {
    id: "offer-outside",
    applicationId: "app-3",
    deadline: daysFromNow(20),
  });

  return { db, sqlite, sourceId: "src-1", profileA: "sp-a" };
}

describe("pipeline analytics", () => {
  it("computes funnel counts and conversion rates", () => {
    const { db, sqlite } = seedPipeline();
    const analytics = getAnalyticsData({ days: 90, db, sqlite, now: NOW });

    expect(analytics.windowDays).toBe(90);
    expect(analytics.totals).toEqual({
      applications: 7,
      applied: 6,
      responses: 5,
      interviews: 3,
      offers: 2,
      accepted: 1,
      active: 5,
    });

    expect(analytics.conversionRates).toEqual({
      appliedToResponse: 83.3,
      responseToInterview: 60,
      interviewToOffer: 66.7,
      offerToAccepted: 50,
    });

    const funnelByStatus = new Map(
      analytics.funnel.map((entry) => [entry.status, entry.count])
    );
    expect(funnelByStatus.get("preparing")).toBe(0);
    expect(funnelByStatus.get("ready_to_apply")).toBe(1);
    expect(funnelByStatus.get("applied")).toBe(1);
    expect(funnelByStatus.get("response_received")).toBe(1);
    expect(funnelByStatus.get("interviewing")).toBe(1);
    expect(funnelByStatus.get("offer")).toBe(1);
    expect(funnelByStatus.get("accepted")).toBe(1);
    expect(funnelByStatus.get("rejected")).toBe(1);
  });

  it("derives median timing from application events", () => {
    const { db, sqlite } = seedPipeline();
    const analytics = getAnalyticsData({ days: 90, db, sqlite, now: NOW });

    expect(analytics.timing.appliedToFirstResponseDays).toBe(3);
    expect(analytics.timing.appliedToFirstInterviewDays).toBe(10);
    expect(analytics.timing.appliedToFirstOfferDays).toBe(16);
  });

  it("builds an 8-week trend and grouped breakdowns", () => {
    const { db, sqlite } = seedPipeline();
    const analytics = getAnalyticsData({ days: 90, db, sqlite, now: NOW });

    expect(analytics.weeklyTrend).toHaveLength(8);
    expect(analytics.weeklyTrend[7].weekStart).toBe("2026-06-15");
    expect(
      analytics.weeklyTrend.reduce((sum, week) => sum + week.applied, 0)
    ).toBe(5);
    expect(
      analytics.weeklyTrend.reduce((sum, week) => sum + week.responses, 0)
    ).toBe(5);
    expect(
      analytics.weeklyTrend.reduce((sum, week) => sum + week.interviews, 0)
    ).toBe(3);
    expect(
      analytics.weeklyTrend.reduce((sum, week) => sum + week.offers, 0)
    ).toBe(2);

    expect(analytics.breakdowns.personas).toHaveLength(2);
    expect(analytics.bestPersona?.label).toBe("Frontend");
    expect(analytics.bestPersona?.offerRate).toBe(50);
    expect(analytics.breakdowns.sources).toHaveLength(1);
    expect(analytics.bestSource?.label).toBe("Acme ATS");
    expect(analytics.bestSource?.applied).toBe(6);

    const bands = new Map(
      analytics.breakdowns.atsBands.map((entry) => [entry.key, entry.total])
    );
    expect(bands.get("90+")).toBe(1);
    expect(bands.get("80-89")).toBe(1);
    expect(bands.get("<80")).toBe(1);
    expect(bands.get("unknown")).toBe(4);
  });

  it("returns a stable zero-safe shape for an empty database", () => {
    const { db, sqlite } = newDb();
    const analytics = getAnalyticsData({ days: 90, db, sqlite, now: NOW });

    expect(analytics.totals).toEqual({
      applications: 0,
      applied: 0,
      responses: 0,
      interviews: 0,
      offers: 0,
      accepted: 0,
      active: 0,
    });
    expect(analytics.funnel).toHaveLength(10);
    expect(analytics.funnel.every((entry) => entry.count === 0)).toBe(true);
    expect(analytics.conversionRates).toEqual({
      appliedToResponse: 0,
      responseToInterview: 0,
      interviewToOffer: 0,
      offerToAccepted: 0,
    });
    expect(analytics.timing).toEqual({
      appliedToFirstResponseDays: null,
      appliedToFirstInterviewDays: null,
      appliedToFirstOfferDays: null,
    });
    expect(analytics.weeklyTrend).toHaveLength(8);
    expect(analytics.breakdowns.personas).toHaveLength(0);
    expect(analytics.breakdowns.sources).toHaveLength(0);
    expect(analytics.bestPersona).toBeNull();
    expect(analytics.bestSource).toBeNull();
  });
});

describe("notifications", () => {
  it("generates actionable notifications and dedupes repeated refreshes", () => {
    const { db, sqlite } = seedPipeline();

    const first = refreshNotifications({ db, sqlite, now: NOW });
    expect(first.inserted).toBe(8);
    expect(first.updated).toBe(0);

    const afterFirst = listNotifications({ db, sqlite });
    expect(afterFirst.notifications).toHaveLength(8);
    expect(afterFirst.unreadTotal).toBe(8);
    expect(afterFirst.unreadCounts.new_job_match).toBe(1);
    expect(afterFirst.unreadCounts.due_followup).toBe(1);
    expect(afterFirst.unreadCounts.stale_application).toBe(3);
    expect(afterFirst.unreadCounts.interview_scheduled).toBe(1);
    expect(afterFirst.unreadCounts.offer_deadline).toBe(1);
    expect(afterFirst.unreadCounts.source_failure).toBe(1);

    const second = refreshNotifications({ db, sqlite, now: NOW });
    expect(second.inserted).toBe(0);
    expect(second.updated).toBe(8);
    expect(listNotifications({ db, sqlite }).notifications).toHaveLength(8);

    const summary = getNotificationSummary({ db, sqlite, now: NOW });
    expect(summary.week).toEqual({
      newMatches: 1,
      dueFollowups: 1,
      interviews: 1,
      offers: 1,
    });
  });

  it("respects read and dismissed state across refreshes", () => {
    const { db, sqlite } = seedPipeline();
    refreshNotifications({ db, sqlite, now: NOW });
    const initial = listNotifications({ db, sqlite });

    const match = initial.notifications.find(
      (item) => item.kind === "new_job_match"
    );
    const followup = initial.notifications.find(
      (item) => item.kind === "due_followup"
    );
    expect(match).toBeDefined();
    expect(followup).toBeDefined();

    markNotificationRead(match!.id, { db, sqlite, now: NOW });
    const afterRead = listNotifications({ db, sqlite });
    expect(afterRead.unreadTotal).toBe(7);

    dismissNotification(followup!.id, { db, sqlite, now: NOW });
    const afterDismiss = listNotifications({ db, sqlite });
    expect(afterDismiss.notifications).toHaveLength(7);
    expect(afterDismiss.unreadTotal).toBe(6);

    markAllNotificationsRead({ db, sqlite, now: NOW });
    expect(listNotifications({ db, sqlite }).unreadTotal).toBe(0);

    refreshNotifications({ db, sqlite, now: NOW });
    const afterRefresh = listNotifications({ db, sqlite });
    expect(afterRefresh.notifications).toHaveLength(7);
    expect(
      afterRefresh.notifications.some((item) => item.id === followup!.id)
    ).toBe(false);
    expect(afterRefresh.unreadTotal).toBe(0);
  });

  it("creates exactly one weekly digest per ISO week", () => {
    const { db, sqlite } = seedPipeline();
    refreshNotifications({ db, sqlite, now: NOW });

    const first = createWeeklyDigest({ db, sqlite, now: NOW });
    expect(first.notification.kind).toBe("digest");
    expect(first.counts).toEqual({
      newMatches: 1,
      dueFollowups: 1,
      interviews: 1,
      offers: 1,
      staleApplications: 3,
      sourceFailures: 1,
    });

    const second = createWeeklyDigest({ db, sqlite, now: NOW });
    expect(second.notification.id).toBe(first.notification.id);

    const digestCount = sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM notifications WHERE kind = 'digest'`)
      .get() as { cnt: number };
    expect(digestCount.cnt).toBe(1);
  });
});

describe("overview insight integration", () => {
  it("adds analytics and notification summaries without breaking existing fields", () => {
    const { db, sqlite, profileA } = seedPipeline();
    const overview = getOverviewData({
      searchProfileId: profileA,
      db,
      sqlite,
      now: NOW,
    });

    expect(overview.analyticsSummary.totals.applications).toBe(7);
    expect(overview.analyticsSummary.conversionRates.appliedToResponse).toBe(
      83.3
    );
    expect(overview.analyticsSummary.weeklyTrend).toHaveLength(8);
    expect(overview.analyticsSummary.bestPersona?.label).toBe("Frontend");
    expect(overview.notificationSummary.week.newMatches).toBe(1);
    expect(overview.notificationSummary.week.dueFollowups).toBe(1);
    expect(Array.isArray(overview.recommendations)).toBe(true);
    expect(overview.needsAttention).toBeDefined();
  });

  it("filters excluded jobs out of dashboard recommendations", () => {
    const { db, sqlite } = newDb();
    insertSearchProfile(sqlite, {
      id: "sp-x",
      name: "Backend Search",
      targetTitles: ["Backend Engineer"],
    });
    insertJob(sqlite, {
      id: "job-good",
      company: "GoodCo",
      title: "Backend Engineer",
      firstSeen: daysAgo(2),
    });
    insertJob(sqlite, {
      id: "job-excluded",
      company: "ExcludedCo",
      title: "Backend Engineer",
      firstSeen: daysAgo(2),
    });
    insertJob(sqlite, {
      id: "job-other",
      company: "OtherCo",
      title: "Backend Engineer",
      firstSeen: daysAgo(2),
    });

    const before = getOverviewData({
      searchProfileId: "sp-x",
      db,
      sqlite,
      now: NOW,
    });
    expect(before.recommendations).toHaveLength(3);

    const ts = daysAgo(1);
    sqlite
      .prepare(
        `INSERT INTO search_profile_exclusions
           (id, search_profile_id, kind, value, normalized_value, enabled, created_at)
         VALUES (?, 'sp-x', 'company', 'ExcludedCo', 'excludedco', 1, ?)`
      )
      .run(crypto.randomUUID(), ts);

    const after = getOverviewData({
      searchProfileId: "sp-x",
      db,
      sqlite,
      now: NOW,
    });
    expect(after.recommendations).toHaveLength(2);
    expect(
      after.recommendations.some(
        (item) => item.companyName === "ExcludedCo"
      )
    ).toBe(false);
    expect(after.totalEligible).toBe(2);
  });
});
