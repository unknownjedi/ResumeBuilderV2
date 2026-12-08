import { desc, eq, isNull } from "drizzle-orm";
import {
  getDb,
  getSqlite,
  type AppDatabase,
  type SqliteDatabase,
} from "../db/client";
import {
  notifications,
  type NotificationKind,
  type NotificationSeverity,
} from "../db/schema/ops";
import { startOfUtcWeek } from "./analytics";
import { getSettings } from "./settings";

/**
 * Pipeline notifications: an idempotent refresh job materializes actionable
 * items from live data, plus list/read/dismiss helpers and a weekly digest.
 *
 * Dedupe keys are stable per persisted entity (`kind:entityId`) so repeated
 * refreshes update the same row instead of creating duplicates; mutable state
 * (status, dates, failure counts) only changes the row body. Read/dismissed
 * state is never reset by an upsert, and rows that stop applying are retracted.
 */

const DAY_MS = 86_400_000;
const NEW_MATCH_WINDOW_DAYS = 14;
const HIGH_MATCH_MIN_SCORE = 80;
const INTERVIEW_HORIZON_DAYS = 7;
const OFFER_HORIZON_DAYS = 14;
const LIST_LIMIT = 100;

export interface NotificationItem {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  severity: NotificationSeverity;
  resourceType: string | null;
  resourceId: string | null;
  dedupeKey: string;
  readAt: string | null;
  dismissedAt: string | null;
  createdAt: string;
}

export type NotificationUnreadCounts = Record<NotificationKind, number>;

export interface NotificationWeekSummary {
  newMatches: number;
  dueFollowups: number;
  interviews: number;
  offers: number;
}

export interface NotificationSummary {
  unreadTotal: number;
  unreadCounts: NotificationUnreadCounts;
  week: NotificationWeekSummary;
}

export interface RefreshNotificationsResult {
  scanned: number;
  inserted: number;
  updated: number;
  retracted: number;
  unreadTotal: number;
}

interface NotificationCandidate {
  kind: NotificationKind;
  title: string;
  body: string;
  severity: NotificationSeverity;
  resourceType: string | null;
  resourceId: string | null;
  dedupeKey: string;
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

function isoDate(value: string | null | undefined): string {
  if (!value) return "unknown";
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value.slice(0, 10);
  return new Date(ms).toISOString().slice(0, 10);
}

function truncate(text: string, max = 240): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

function supportsArchivedFilter(configJson: string): boolean {
  try {
    const cfg = JSON.parse(configJson || "{}") as Record<string, unknown>;
    return cfg.archived === true;
  } catch {
    return false;
  }
}

function collectNewMatches(
  sqlite: SqliteDatabase,
  now: Date
): NotificationCandidate[] {
  const sinceIso = new Date(
    now.getTime() - NEW_MATCH_WINDOW_DAYS * DAY_MS
  ).toISOString();
  const rows = sqlite
    .prepare(
      `SELECT
         j.id,
         j.title,
         j.company_name,
         j.first_seen_at,
         mr.priority_score,
         mr.documented_fit_score
       FROM jobs j
       LEFT JOIN match_runs mr ON mr.id = (
         SELECT mr2.id FROM match_runs mr2
         WHERE mr2.job_id = j.id
         ORDER BY (mr2.priority_score IS NULL), mr2.priority_score DESC, mr2.created_at DESC
         LIMIT 1
       )
       WHERE j.status = 'open'
         AND j.merged_into_job_id IS NULL
         AND j.first_seen_at >= ?
         AND (
           mr.priority_score >= ?
           OR mr.documented_fit_score >= ?
         )
         AND NOT EXISTS (
           SELECT 1 FROM applications a WHERE a.job_id = j.id
         )
       ORDER BY j.first_seen_at DESC
       LIMIT 50`
    )
    .all(sinceIso, HIGH_MATCH_MIN_SCORE, HIGH_MATCH_MIN_SCORE) as Array<{
    id: string;
    title: string;
    company_name: string;
    first_seen_at: string;
    priority_score: number | null;
    documented_fit_score: number | null;
  }>;

  return rows.map((row) => {
    const bestScore = Math.max(
      row.priority_score ?? 0,
      row.documented_fit_score ?? 0
    );
    return {
      kind: "new_job_match",
      title: `New high-match job: ${row.title}`,
      body: truncate(
        `${row.company_name} — ${Math.round(bestScore)}% match. Review it before the posting goes stale.`
      ),
      severity: "info",
      resourceType: "job",
      resourceId: row.id,
      dedupeKey: `new_job_match:${row.id}`,
    };
  });
}

function collectDueFollowups(
  sqlite: SqliteDatabase,
  now: Date
): NotificationCandidate[] {
  const rows = sqlite
    .prepare(
      `SELECT
         af.id,
         af.application_id,
         af.due_at,
         af.note,
         j.title,
         j.company_name
       FROM application_followups af
       JOIN applications a ON a.id = af.application_id
       JOIN jobs j ON j.id = a.job_id
       WHERE af.completed_at IS NULL
         AND af.dismissed_at IS NULL
         AND af.due_at <= ?
         AND j.merged_into_job_id IS NULL
       ORDER BY af.due_at ASC
       LIMIT 100`
    )
    .all(now.toISOString()) as Array<{
    id: string;
    application_id: string;
    due_at: string;
    note: string | null;
    title: string;
    company_name: string;
  }>;

  return rows.map((row) => ({
    kind: "due_followup",
    title: `Follow up on ${row.title}`,
    body: truncate(
      `${row.company_name} — due ${isoDate(row.due_at)}${
        row.note ? `. ${row.note}` : "."
      }`
    ),
    severity: "action",
    resourceType: "application",
    resourceId: row.application_id,
    dedupeKey: `due_followup:${row.id}:due`,
  }));
}

function collectStaleApplications(
  sqlite: SqliteDatabase,
  now: Date,
  staleDays: number
): NotificationCandidate[] {
  const cutoffIso = new Date(now.getTime() - staleDays * DAY_MS).toISOString();
  const rows = sqlite
    .prepare(
      `SELECT
         a.id,
         a.status,
         COALESCE(a.applied_at, a.updated_at) AS ref_at,
         j.title,
         j.company_name
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       WHERE j.merged_into_job_id IS NULL
         AND a.status IN ('applied', 'response_received', 'interviewing')
         AND COALESCE(a.applied_at, a.updated_at) <= ?
       ORDER BY ref_at ASC
       LIMIT 100`
    )
    .all(cutoffIso) as Array<{
    id: string;
    status: string;
    ref_at: string;
    title: string;
    company_name: string;
  }>;

  return rows.map((row) => {
    const refMs = Date.parse(row.ref_at);
    const staleFor = Number.isFinite(refMs)
      ? Math.max(0, Math.floor((now.getTime() - refMs) / DAY_MS))
      : staleDays;
    return {
      kind: "stale_application",
      title: `Stale application: ${row.title}`,
      body: truncate(
        `${row.company_name} — ${row.status.replace(/_/g, " ")} for ${staleFor} day${
          staleFor === 1 ? "" : "s"
        }. Send a follow-up or log the outcome.`
      ),
      severity: "warning",
      resourceType: "application",
      resourceId: row.id,
      dedupeKey: `stale_application:${row.id}`,
    };
  });
}

function collectUpcomingInterviews(
  sqlite: SqliteDatabase,
  now: Date
): NotificationCandidate[] {
  const untilIso = new Date(
    now.getTime() + INTERVIEW_HORIZON_DAYS * DAY_MS
  ).toISOString();
  const rows = sqlite
    .prepare(
      `SELECT
         ir.id,
         ir.application_id,
         ir.scheduled_at,
         ir.round_type,
         j.title,
         j.company_name
       FROM interview_rounds ir
       JOIN applications a ON a.id = ir.application_id
       JOIN jobs j ON j.id = a.job_id
       WHERE ir.scheduled_at >= ?
         AND ir.scheduled_at <= ?
         AND ir.outcome = 'scheduled'
         AND j.merged_into_job_id IS NULL
       ORDER BY ir.scheduled_at ASC
       LIMIT 100`
    )
    .all(now.toISOString(), untilIso) as Array<{
    id: string;
    application_id: string;
    scheduled_at: string;
    round_type: string;
    title: string;
    company_name: string;
  }>;

  return rows.map((row) => ({
    kind: "interview_scheduled",
    title: `Interview scheduled: ${row.title}`,
    body: truncate(
      `${row.company_name} — ${row.round_type.replace(/_/g, " ")} on ${isoDate(
        row.scheduled_at
      )}.`
    ),
    severity: "action",
    resourceType: "application",
    resourceId: row.application_id,
    dedupeKey: `interview_scheduled:${row.id}`,
  }));
}

function collectOfferDeadlines(
  sqlite: SqliteDatabase,
  now: Date
): NotificationCandidate[] {
  const untilIso = new Date(
    now.getTime() + OFFER_HORIZON_DAYS * DAY_MS
  ).toISOString();
  const rows = sqlite
    .prepare(
      `SELECT
         o.id,
         o.application_id,
         o.decision_deadline,
         o.status,
         j.title,
         j.company_name
       FROM application_offers o
       JOIN applications a ON a.id = o.application_id
       JOIN jobs j ON j.id = a.job_id
       WHERE date(o.decision_deadline) >= date(?)
         AND date(o.decision_deadline) <= date(?)
         AND o.status IN ('received', 'negotiating')
         AND j.merged_into_job_id IS NULL
       ORDER BY o.decision_deadline ASC
       LIMIT 100`
    )
    .all(now.toISOString(), untilIso) as Array<{
    id: string;
    application_id: string;
    decision_deadline: string;
    status: string;
    title: string;
    company_name: string;
  }>;

  return rows.map((row) => ({
    kind: "offer_deadline",
    title: `Offer decision due: ${row.title}`,
    body: truncate(
      `${row.company_name} — decide by ${isoDate(row.decision_deadline)} (${
        row.status
      }).`
    ),
    severity: "warning",
    resourceType: "application",
    resourceId: row.application_id,
    dedupeKey: `offer_deadline:${row.id}`,
  }));
}

function collectSourceFailures(
  sqlite: SqliteDatabase
): NotificationCandidate[] {
  const rows = sqlite
    .prepare(
      `SELECT
         id,
         display_name,
         health_state,
         consecutive_failures,
         last_attempt_at,
         last_error_code,
         last_error_detail AS error_detail,
         config_json
       FROM job_sources
       WHERE enabled = 1`
    )
    .all() as Array<{
    id: string;
    display_name: string;
    health_state: string;
    consecutive_failures: number;
    last_attempt_at: string | null;
    last_error_code: string | null;
    error_detail: string | null;
    config_json: string;
  }>;

  return rows
    .filter(
      (row) =>
        !supportsArchivedFilter(row.config_json) &&
        (row.health_state === "failing" ||
          row.health_state === "degraded" ||
          row.consecutive_failures > 0)
    )
    .map((row) => ({
      kind: "source_failure",
      title: `Source failing: ${row.display_name}`,
      body: truncate(
        `${row.consecutive_failures} consecutive failure${
          row.consecutive_failures === 1 ? "" : "s"
        }${row.last_error_code ? ` (${row.last_error_code})` : ""}. Check the source in Settings.`
      ),
      severity: "warning",
      resourceType: "source",
      resourceId: row.id,
      dedupeKey: `source_failure:${row.id}`,
    }));
}

function collectCandidates(
  sqlite: SqliteDatabase,
  db: AppDatabase,
  now: Date
): NotificationCandidate[] {
  const staleDays = getSettings(db).followup.appliedStaleDays;
  return [
    ...collectNewMatches(sqlite, now),
    ...collectDueFollowups(sqlite, now),
    ...collectStaleApplications(sqlite, now, staleDays),
    ...collectUpcomingInterviews(sqlite, now),
    ...collectOfferDeadlines(sqlite, now),
    ...collectSourceFailures(sqlite),
  ];
}

function mapRow(row: typeof notifications.$inferSelect): NotificationItem {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    severity: row.severity,
    resourceType: row.resourceType,
    resourceId: row.resourceId,
    dedupeKey: row.dedupeKey,
    readAt: row.readAt,
    dismissedAt: row.dismissedAt,
    createdAt: row.createdAt,
  };
}

function emptyUnreadCounts(): NotificationUnreadCounts {
  return {
    new_job_match: 0,
    due_followup: 0,
    stale_application: 0,
    interview_scheduled: 0,
    offer_deadline: 0,
    source_failure: 0,
    digest: 0,
  };
}

/**
 * Upserts all currently-actionable notifications by stable per-entity dedupe
 * key, updates existing rows in place, preserves read/dismissed state (also
 * across retention pruning via `notification_receipts`), and retracts rows that
 * no longer apply to live data.
 */
export function refreshNotifications(options?: {
  db?: AppDatabase;
  sqlite?: SqliteDatabase;
  now?: Date;
}): RefreshNotificationsResult {
  const { db, sqlite } = resolveDbPair(options?.db, options?.sqlite);
  const now = options?.now ?? new Date();
  const nowIso = now.toISOString();
  const candidates = collectCandidates(sqlite, db, now);
  const candidateKeys = new Set(candidates.map((c) => c.dedupeKey));

  const existingKeys = new Set(
    (
      sqlite.prepare(`SELECT dedupe_key FROM notifications`).all() as Array<{
        dedupe_key: string;
      }>
    ).map((row) => row.dedupe_key)
  );
  // Retention prunes old read rows, so read/dismiss state is also stored
  // separately and re-applied here instead of letting the alert resurface as
  // unread (BUG-177).
  const receiptState = new Map(
    (
      sqlite
        .prepare(
          `SELECT dedupe_key, read_at, dismissed_at FROM notification_receipts`
        )
        .all() as Array<{
        dedupe_key: string;
        read_at: string | null;
        dismissed_at: string | null;
      }>
    ).map((row) => [
      row.dedupe_key,
      { readAt: row.read_at, dismissedAt: row.dismissed_at },
    ])
  );

  let inserted = 0;
  let updated = 0;
  for (const candidate of candidates) {
    const receipt = receiptState.get(candidate.dedupeKey);
    db.insert(notifications)
      .values({
        id: crypto.randomUUID(),
        kind: candidate.kind,
        title: candidate.title,
        body: candidate.body,
        severity: candidate.severity,
        resourceType: candidate.resourceType,
        resourceId: candidate.resourceId,
        dedupeKey: candidate.dedupeKey,
        readAt: receipt?.readAt ?? null,
        dismissedAt: receipt?.dismissedAt ?? null,
        createdAt: nowIso,
      })
      .onConflictDoUpdate({
        target: notifications.dedupeKey,
        set: {
          title: candidate.title,
          body: candidate.body,
          severity: candidate.severity,
          resourceType: candidate.resourceType,
          resourceId: candidate.resourceId,
          ...(receipt
            ? { readAt: receipt.readAt, dismissedAt: receipt.dismissedAt }
            : {}),
        },
      })
      .run();

    if (existingKeys.has(candidate.dedupeKey)) {
      updated += 1;
    } else {
      inserted += 1;
    }
  }

  // Keep receipts for rows that were pruned by retention and are still
  // applicable; forget receipts whose condition no longer applies so a later
  // recurrence is genuinely new.
  const staleReceiptKeys = Array.from(receiptState.keys()).filter(
    (key) => !candidateKeys.has(key)
  );
  if (staleReceiptKeys.length > 0) {
    const placeholders = staleReceiptKeys.map(() => "?").join(", ");
    sqlite
      .prepare(
        `DELETE FROM notification_receipts WHERE dedupe_key IN (${placeholders})`
      )
      .run(...staleReceiptKeys);
  }

  // Retract (delete) pipeline notifications that stopped applying, e.g. a
  // follow-up that was completed or a source that recovered. Digests keep their
  // own weekly history.
  const staleKeys = (
    sqlite
      .prepare(
        `SELECT dedupe_key FROM notifications WHERE kind != 'digest'`
      )
      .all() as Array<{ dedupe_key: string }>
  )
    .map((row) => row.dedupe_key)
    .filter((key) => !candidateKeys.has(key));
  if (staleKeys.length > 0) {
    const placeholders = staleKeys.map(() => "?").join(", ");
    sqlite
      .prepare(
        `DELETE FROM notifications WHERE dedupe_key IN (${placeholders})`
      )
      .run(...staleKeys);
  }

  return {
    scanned: candidates.length,
    inserted,
    updated,
    retracted: staleKeys.length,
    unreadTotal: getUnreadCounts(sqlite).total,
  };
}

function getUnreadCounts(sqlite: SqliteDatabase): {
  counts: NotificationUnreadCounts;
  total: number;
} {
  const rows = sqlite
    .prepare(
      `SELECT kind, COUNT(*) AS cnt
       FROM notifications
       WHERE read_at IS NULL AND dismissed_at IS NULL
       GROUP BY kind`
    )
    .all() as Array<{ kind: NotificationKind; cnt: number }>;
  const counts = emptyUnreadCounts();
  let total = 0;
  for (const row of rows) {
    counts[row.kind] = row.cnt;
    total += row.cnt;
  }
  return { counts, total };
}

/**
 * Persists the read/dismiss state of a dedupe key so retention pruning of the
 * notification row cannot resurrect the alert as unread (BUG-177).
 */
function upsertNotificationReceipt(
  sqlite: SqliteDatabase,
  input: {
    dedupeKey: string;
    readAt: string | null;
    dismissedAt: string | null;
  },
  nowIso: string
): void {
  sqlite
    .prepare(
      `INSERT INTO notification_receipts (dedupe_key, read_at, dismissed_at, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(dedupe_key) DO UPDATE SET
         read_at = COALESCE(excluded.read_at, notification_receipts.read_at),
         dismissed_at = COALESCE(excluded.dismissed_at, notification_receipts.dismissed_at),
         updated_at = excluded.updated_at`
    )
    .run(input.dedupeKey, input.readAt, input.dismissedAt, nowIso);
}

export function getUnreadNotificationCounts(options?: {
  db?: AppDatabase;
  sqlite?: SqliteDatabase;
}): { unreadCounts: NotificationUnreadCounts; unreadTotal: number } {
  const { sqlite } = resolveDbPair(options?.db, options?.sqlite);
  const { counts, total } = getUnreadCounts(sqlite);
  return { unreadCounts: counts, unreadTotal: total };
}

export function listNotifications(options?: {
  db?: AppDatabase;
  sqlite?: SqliteDatabase;
  limit?: number;
}): {
  notifications: NotificationItem[];
  unreadCounts: NotificationUnreadCounts;
  unreadTotal: number;
} {
  const { db, sqlite } = resolveDbPair(options?.db, options?.sqlite);
  const limit =
    typeof options?.limit === "number" && options.limit > 0
      ? Math.min(Math.floor(options.limit), 500)
      : LIST_LIMIT;
  const rows = db
    .select()
    .from(notifications)
    .where(isNull(notifications.dismissedAt))
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit)
    .all();
  const { counts, total } = getUnreadCounts(sqlite);
  return {
    notifications: rows.map(mapRow),
    unreadCounts: counts,
    unreadTotal: total,
  };
}

export function markAllNotificationsRead(options?: {
  db?: AppDatabase;
  sqlite?: SqliteDatabase;
  now?: Date;
}): { updated: number; unreadCounts: NotificationUnreadCounts; unreadTotal: number } {
  const { sqlite } = resolveDbPair(options?.db, options?.sqlite);
  const nowIso = (options?.now ?? new Date()).toISOString();
  const result = sqlite
    .prepare(
      `UPDATE notifications
       SET read_at = ?
       WHERE read_at IS NULL AND dismissed_at IS NULL`
    )
    .run(nowIso);
  sqlite
    .prepare(
      `INSERT INTO notification_receipts (dedupe_key, read_at, dismissed_at, updated_at)
       SELECT dedupe_key, ?, dismissed_at, ? FROM notifications
       WHERE read_at IS NOT NULL
       ON CONFLICT(dedupe_key) DO UPDATE SET
         read_at = COALESCE(notification_receipts.read_at, excluded.read_at),
         updated_at = excluded.updated_at`
    )
    .run(nowIso, nowIso);
  const { counts, total } = getUnreadCounts(sqlite);
  return {
    updated: result.changes,
    unreadCounts: counts,
    unreadTotal: total,
  };
}

export function markNotificationRead(
  id: string,
  options?: {
    db?: AppDatabase;
    sqlite?: SqliteDatabase;
    now?: Date;
  }
): NotificationItem | null {
  const { db, sqlite } = resolveDbPair(options?.db, options?.sqlite);
  const existing = db
    .select()
    .from(notifications)
    .where(eq(notifications.id, id))
    .get();
  if (!existing) return null;
  let readAt = existing.readAt;
  if (!readAt) {
    readAt = (options?.now ?? new Date()).toISOString();
    db.update(notifications)
      .set({ readAt })
      .where(eq(notifications.id, id))
      .run();
  }
  upsertNotificationReceipt(
    sqlite,
    { dedupeKey: existing.dedupeKey, readAt, dismissedAt: existing.dismissedAt },
    readAt
  );
  const updated = db
    .select()
    .from(notifications)
    .where(eq(notifications.id, id))
    .get();
  return updated ? mapRow(updated) : null;
}

export function dismissNotification(
  id: string,
  options?: {
    db?: AppDatabase;
    sqlite?: SqliteDatabase;
    now?: Date;
  }
): NotificationItem | null {
  const { db, sqlite } = resolveDbPair(options?.db, options?.sqlite);
  const existing = db
    .select()
    .from(notifications)
    .where(eq(notifications.id, id))
    .get();
  if (!existing) return null;
  const nowIso = (options?.now ?? new Date()).toISOString();
  db.update(notifications)
    .set({
      dismissedAt: nowIso,
      readAt: existing.readAt ?? nowIso,
    })
    .where(eq(notifications.id, id))
    .run();
  upsertNotificationReceipt(
    sqlite,
    {
      dedupeKey: existing.dedupeKey,
      readAt: existing.readAt ?? nowIso,
      dismissedAt: nowIso,
    },
    nowIso
  );
  const updated = db
    .select()
    .from(notifications)
    .where(eq(notifications.id, id))
    .get();
  return updated ? mapRow(updated) : null;
}

/**
 * Unread counts by kind plus this-week actionable counts used by the Overview
 * digest card. These read live data rather than persisted notifications.
 */
export function getNotificationSummary(options?: {
  db?: AppDatabase;
  sqlite?: SqliteDatabase;
  now?: Date;
}): NotificationSummary {
  const { sqlite } = resolveDbPair(options?.db, options?.sqlite);
  const now = options?.now ?? new Date();
  const { counts, total } = getUnreadCounts(sqlite);
  return {
    unreadTotal: total,
    unreadCounts: counts,
    week: {
      newMatches: collectNewMatches(sqlite, now).length,
      dueFollowups: collectDueFollowups(sqlite, now).length,
      interviews: collectUpcomingInterviews(sqlite, now).length,
      offers: collectOfferDeadlines(sqlite, now).length,
    },
  };
}

export interface WeeklyDigestResult {
  notification: NotificationItem;
  counts: NotificationWeekSummary & {
    staleApplications: number;
    sourceFailures: number;
  };
}

/**
 * Materializes one digest notification per ISO week, updating it in place on
 * repeated calls. Summarizes counts and the most urgent item titles.
 */
export function createWeeklyDigest(options?: {
  db?: AppDatabase;
  sqlite?: SqliteDatabase;
  now?: Date;
}): WeeklyDigestResult {
  const { db, sqlite } = resolveDbPair(options?.db, options?.sqlite);
  const now = options?.now ?? new Date();
  refreshNotifications({ db, sqlite, now });

  const weekStart = startOfUtcWeek(now);
  const weekStartIso = weekStart.toISOString();
  const dedupeKey = `digest:${weekStartIso.slice(0, 10)}`;

  const countRows = sqlite
    .prepare(
      `SELECT kind, COUNT(*) AS cnt
       FROM notifications
       WHERE dismissed_at IS NULL
         AND kind != 'digest'
         AND created_at >= ?
       GROUP BY kind`
    )
    .all(weekStartIso) as Array<{ kind: NotificationKind; cnt: number }>;
  const countsByKind = emptyUnreadCounts();
  let totalItems = 0;
  for (const row of countRows) {
    countsByKind[row.kind] = row.cnt;
    totalItems += row.cnt;
  }

  const topRows = sqlite
    .prepare(
      `SELECT title, kind, severity
       FROM notifications
       WHERE dismissed_at IS NULL
         AND kind != 'digest'
         AND created_at >= ?
       ORDER BY
         CASE severity WHEN 'warning' THEN 0 WHEN 'action' THEN 1 ELSE 2 END,
         created_at DESC
       LIMIT 5`
    )
    .all(weekStartIso) as Array<{
    title: string;
    kind: NotificationKind;
    severity: NotificationSeverity;
  }>;

  const partLabels: string[] = [];
  if (countsByKind.new_job_match > 0) {
    partLabels.push(
      `${countsByKind.new_job_match} new match${countsByKind.new_job_match === 1 ? "" : "es"}`
    );
  }
  if (countsByKind.due_followup > 0) {
    partLabels.push(`${countsByKind.due_followup} follow-up${countsByKind.due_followup === 1 ? "" : "s"} due`);
  }
  if (countsByKind.interview_scheduled > 0) {
    partLabels.push(
      `${countsByKind.interview_scheduled} interview${countsByKind.interview_scheduled === 1 ? "" : "s"}`
    );
  }
  if (countsByKind.offer_deadline > 0) {
    partLabels.push(
      `${countsByKind.offer_deadline} offer deadline${countsByKind.offer_deadline === 1 ? "" : "s"}`
    );
  }
  if (countsByKind.stale_application > 0) {
    partLabels.push(
      `${countsByKind.stale_application} stale application${countsByKind.stale_application === 1 ? "" : "s"}`
    );
  }
  if (countsByKind.source_failure > 0) {
    partLabels.push(
      `${countsByKind.source_failure} source failure${countsByKind.source_failure === 1 ? "" : "s"}`
    );
  }

  const topTitles = topRows.map((row) => row.title);
  const body =
    totalItems === 0
      ? "No new pipeline activity this week."
      : truncate(
          `${partLabels.join(" · ")}.${topTitles.length > 0 ? ` Top: ${topTitles.slice(0, 3).join("; ")}.` : ""}`
        );

  db.insert(notifications)
    .values({
      id: crypto.randomUUID(),
      kind: "digest",
      title: "Weekly pipeline digest",
      body,
      severity: "info",
      resourceType: "digest",
      resourceId: weekStartIso.slice(0, 10),
      dedupeKey,
      createdAt: now.toISOString(),
    })
    .onConflictDoUpdate({
      target: notifications.dedupeKey,
      set: {
        title: "Weekly pipeline digest",
        body,
        severity: "info",
        resourceType: "digest",
        resourceId: weekStartIso.slice(0, 10),
      },
    })
    .run();

  const row = db
    .select()
    .from(notifications)
    .where(eq(notifications.dedupeKey, dedupeKey))
    .get();

  return {
    notification: mapRow(row!),
    counts: {
      newMatches: countsByKind.new_job_match,
      dueFollowups: countsByKind.due_followup,
      interviews: countsByKind.interview_scheduled,
      offers: countsByKind.offer_deadline,
      staleApplications: countsByKind.stale_application,
      sourceFailures: countsByKind.source_failure,
    },
  };
}
