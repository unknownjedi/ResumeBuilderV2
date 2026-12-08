import { afterEach, describe, expect, it } from "vitest";
import { createTestDatabase, type AppDatabase, type SqliteDatabase } from "@/server/db/client";
import { getAnalyticsData } from "@/server/services/analytics";
import {
  listNotifications,
  markNotificationRead,
  refreshNotifications,
} from "@/server/services/notifications";
import { createOffer } from "@/server/services/offers";

const DAY_MS = 86_400_000;
const NOW = new Date("2026-06-15T12:00:00.000Z");

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

function daysAgo(days: number): string {
  return new Date(NOW.getTime() - days * DAY_MS).toISOString();
}

function newDb(): { db: AppDatabase; sqlite: SqliteDatabase } {
  const { db, sqlite, cleanup } = createTestDatabase();
  cleanups.push(cleanup);
  return { db, sqlite };
}

function insertProfile(sqlite: SqliteDatabase, id = "sp-1"): void {
  const ts = daysAgo(90);
  sqlite
    .prepare(
      `INSERT INTO search_profiles (id, name, created_at, updated_at)
       VALUES (?, ?, ?, ?)`
    )
    .run(id, "Engineering", ts, ts);
}

function insertJob(sqlite: SqliteDatabase, id = "job-1"): void {
  const ts = daysAgo(60);
  sqlite
    .prepare(
      `INSERT INTO jobs
         (id, company_name, title, description_text, description_hash,
          first_seen_at, last_seen_at, last_verified_at, status, created_at, updated_at)
       VALUES (?, 'Acme, Inc.', 'Platform Engineer', 'Build systems.', ?, ?, ?, ?, 'open', ?, ?)`
    )
    .run(id, `hash-${id}`, ts, ts, ts, ts, ts);
}

function insertApplication(
  sqlite: SqliteDatabase,
  input: {
    id: string;
    status: string;
    appliedAt: string | null;
    createdAt?: string;
    updatedAt?: string;
  }
): void {
  sqlite
    .prepare(
      `INSERT INTO applications
         (id, job_id, search_profile_id, status, applied_at, created_at, updated_at)
       VALUES (?, 'job-1', 'sp-1', ?, ?, ?, ?)`
    )
    .run(
      input.id,
      input.status,
      input.appliedAt,
      input.createdAt ?? input.appliedAt ?? daysAgo(30),
      input.updatedAt ?? input.appliedAt ?? daysAgo(30)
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

function insertOffer(
  sqlite: SqliteDatabase,
  input: { id: string; deadline: string; status?: string }
): void {
  const ts = daysAgo(2);
  sqlite
    .prepare(
      `INSERT INTO application_offers
         (id, application_id, status, base_amount, currency, period, decision_deadline,
          created_at, updated_at)
       VALUES (?, 'app-1', ?, 120000, 'USD', 'year', ?, ?, ?)`
    )
    .run(input.id, input.status ?? "received", input.deadline, ts, ts);
}

function insertFollowup(
  sqlite: SqliteDatabase,
  input: { id: string; dueAt: string }
): void {
  const ts = daysAgo(3);
  sqlite
    .prepare(
      `INSERT INTO application_followups
         (id, application_id, due_at, reminder_type, note, created_at, updated_at)
       VALUES (?, 'app-1', ?, 'nudge', 'Check in', ?, ?)`
    )
    .run(input.id, input.dueAt, ts, ts);
}

function insertSource(
  sqlite: SqliteDatabase,
  input: { id: string; failures: number; health: string }
): void {
  const ts = daysAgo(10);
  sqlite
    .prepare(
      `INSERT INTO job_sources
         (id, source_type, display_name, health_state, consecutive_failures,
          last_attempt_at, last_error_code, config_json, enabled, created_at, updated_at)
       VALUES (?, 'greenhouse', 'Acme ATS', ?, ?, ?, 'HTTP_500', '{}', 1, ?, ?)`
    )
    .run(input.id, input.health, input.failures, daysAgo(1), ts, ts);
}

describe("BUG-074 offer deadline notifications remain visible on the deadline day", () => {
  it("includes an offer whose decision deadline is today", () => {
    const { db, sqlite } = newDb();
    insertProfile(sqlite);
    insertJob(sqlite);
    insertApplication(sqlite, {
      id: "app-1",
      status: "offer",
      appliedAt: daysAgo(20),
    });
    insertOffer(sqlite, { id: "offer-today", deadline: "2026-06-15" });
    insertOffer(sqlite, { id: "offer-future", deadline: "2026-06-20" });
    insertOffer(sqlite, { id: "offer-past", deadline: "2026-06-14" });

    refreshNotifications({ db, sqlite, now: NOW });
    const deadlines = listNotifications({ db, sqlite }).notifications.filter(
      (item) => item.kind === "offer_deadline"
    );
    expect(deadlines.map((item) => item.resourceId).sort()).toEqual([
      "app-1",
      "app-1",
    ]);
    expect(deadlines).toHaveLength(2);
  });
});

describe("BUG-075 notification dedupe keys are stable and stale rows retract", () => {
  it("keeps one row per source while the failure count changes", () => {
    const { db, sqlite } = newDb();
    insertProfile(sqlite);
    insertJob(sqlite);
    insertSource(sqlite, { id: "src-1", failures: 1, health: "degraded" });

    refreshNotifications({ db, sqlite, now: NOW });
    const first = listNotifications({ db, sqlite }).notifications.filter(
      (item) => item.kind === "source_failure"
    );
    expect(first).toHaveLength(1);

    sqlite
      .prepare(
        `UPDATE job_sources SET consecutive_failures = 4, health_state = 'failing' WHERE id = 'src-1'`
      )
      .run();
    const second = refreshNotifications({ db, sqlite, now: NOW });
    const after = listNotifications({ db, sqlite }).notifications.filter(
      (item) => item.kind === "source_failure"
    );
    expect(second.retracted).toBe(0);
    expect(after).toHaveLength(1);
    expect(after[0].id).toBe(first[0].id);
    expect(after[0].body).toContain("4 consecutive failures");
  });

  it("keeps the same stale-application row across status changes", () => {
    const { db, sqlite } = newDb();
    insertProfile(sqlite);
    insertJob(sqlite);
    insertApplication(sqlite, {
      id: "app-1",
      status: "applied",
      appliedAt: daysAgo(40),
    });

    refreshNotifications({ db, sqlite, now: NOW });
    const first = listNotifications({ db, sqlite }).notifications.find(
      (item) => item.kind === "stale_application"
    );
    expect(first).toBeDefined();

    sqlite
      .prepare(`UPDATE applications SET status = 'interviewing' WHERE id = 'app-1'`)
      .run();
    refreshNotifications({ db, sqlite, now: NOW });
    const stale = listNotifications({ db, sqlite }).notifications.filter(
      (item) => item.kind === "stale_application"
    );
    expect(stale).toHaveLength(1);
    expect(stale[0].id).toBe(first!.id);
    expect(stale[0].body).toContain("interviewing");
  });

  it("retracts a notification once it no longer applies", () => {
    const { db, sqlite } = newDb();
    insertProfile(sqlite);
    insertJob(sqlite);
    insertApplication(sqlite, {
      id: "app-1",
      status: "applied",
      appliedAt: daysAgo(10),
    });
    insertFollowup(sqlite, { id: "fu-1", dueAt: daysAgo(1) });

    refreshNotifications({ db, sqlite, now: NOW });
    expect(
      listNotifications({ db, sqlite }).notifications.some(
        (item) => item.kind === "due_followup"
      )
    ).toBe(true);

    sqlite
      .prepare(
        `UPDATE application_followups SET completed_at = ? WHERE id = 'fu-1'`
      )
      .run(NOW.toISOString());
    const result = refreshNotifications({ db, sqlite, now: NOW });
    expect(result.retracted).toBe(1);
    expect(
      listNotifications({ db, sqlite }).notifications.some(
        (item) => item.kind === "due_followup"
      )
    ).toBe(false);
  });

  it("preserves read state when the underlying entity is updated", () => {
    const { db, sqlite } = newDb();
    insertProfile(sqlite);
    insertJob(sqlite);
    insertSource(sqlite, { id: "src-1", failures: 1, health: "degraded" });

    refreshNotifications({ db, sqlite, now: NOW });
    const first = listNotifications({ db, sqlite }).notifications.find(
      (item) => item.kind === "source_failure"
    )!;
    markNotificationRead(first.id, { db, sqlite, now: NOW });

    sqlite
      .prepare(`UPDATE job_sources SET consecutive_failures = 3 WHERE id = 'src-1'`)
      .run();
    refreshNotifications({ db, sqlite, now: NOW });
    const after = listNotifications({ db, sqlite }).notifications.find(
      (item) => item.kind === "source_failure"
    )!;
    expect(after.id).toBe(first.id);
    expect(after.readAt).not.toBeNull();
  });
});

describe("BUG-079 weekly trend buckets later stages without an applied timestamp", () => {
  it("counts response/interview/offer events when appliedAt is null", () => {
    const { db, sqlite } = newDb();
    insertProfile(sqlite);
    insertJob(sqlite);
    insertApplication(sqlite, {
      id: "app-1",
      status: "offer",
      appliedAt: null,
      createdAt: daysAgo(40),
      updatedAt: daysAgo(2),
    });
    insertEvent(sqlite, "app-1", "response_received", daysAgo(20));
    insertEvent(sqlite, "app-1", "interviewing", daysAgo(14));
    insertEvent(sqlite, "app-1", "offer", daysAgo(7));

    const analytics = getAnalyticsData({ days: 90, db, sqlite, now: NOW });
    const sums = analytics.weeklyTrend.reduce(
      (acc, week) => ({
        responses: acc.responses + week.responses,
        interviews: acc.interviews + week.interviews,
        offers: acc.offers + week.offers,
      }),
      { responses: 0, interviews: 0, offers: 0 }
    );
    expect(sums).toEqual({ responses: 1, interviews: 1, offers: 1 });
  });
});

describe("BUG-077 annualized offer totals are labeled per year", () => {
  it("does not label an annualized total with the original monthly period", () => {
    const { db, sqlite } = newDb();
    insertProfile(sqlite);
    insertJob(sqlite);
    insertApplication(sqlite, {
      id: "app-1",
      status: "applied",
      appliedAt: daysAgo(10),
    });

    createOffer(
      "app-1",
      { baseAmount: 10_000, period: "month", currency: "USD" },
      db,
      () => NOW
    );
    const note = sqlite
      .prepare(
        `SELECT note FROM application_events WHERE application_id = 'app-1' ORDER BY occurred_at DESC LIMIT 1`
      )
      .get() as { note: string | null };
    expect(note.note).toContain("120,000 USD");
    expect(note.note).toContain("per year");
    expect(note.note).not.toContain("per month");
  });
});
