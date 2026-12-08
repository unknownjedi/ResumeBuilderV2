import { drizzle } from "drizzle-orm/better-sqlite3";
import type { SqliteDatabase } from "../server/db/client";
import * as schema from "../server/db/schema/index";
import { logger } from "../server/logging/logger";
import { enqueueTask } from "../server/queue/task-queue";
import { getSettings } from "../server/services/settings";
import { isSchedulableSourceType } from "./source-schedule";

export interface SchedulerTickOptions {
  now?: Date;
  isStartup?: boolean;
}

export interface SchedulerTickResult {
  enqueuedSourceIds: string[];
  skippedSourceIds: string[];
  enqueuedBackupTaskId: string | null;
}

interface SchedulableSourceRow {
  id: string;
  source_type: string;
  refresh_interval_minutes: number;
  last_attempt_at: string | null;
}

/**
 * Scheduled local backups run at most once per 24h while the setting is on.
 */
export const SCHEDULED_BACKUP_INTERVAL_MS = 24 * 60 * 60_000;

function isMaintenanceNormal(sqlite: SqliteDatabase): boolean {
  const row = sqlite
    .prepare(`SELECT state FROM system_maintenance WHERE id = 1`)
    .get() as { state: string } | undefined;
  return !row || row.state === "normal";
}

function isSourceOverdue(
  source: SchedulableSourceRow,
  nowMs: number
): boolean {
  if (!source.last_attempt_at) {
    return true;
  }
  const lastAttemptMs = Date.parse(source.last_attempt_at);
  if (Number.isNaN(lastAttemptMs)) {
    return true;
  }
  const intervalMs = Math.max(1, source.refresh_interval_minutes) * 60_000;
  return lastAttemptMs + intervalMs <= nowMs;
}

/**
 * Enqueues one `backup.create` task per day when scheduled local backups are
 * enabled. Idempotency is anchored to the most recently created scheduled
 * backup task (any status) so a crash/failure cannot enqueue a backup every
 * scheduler tick; the per-day key also collapses concurrent ticks.
 */
function maybeEnqueueScheduledBackup(
  sqlite: SqliteDatabase,
  now: Date
): string | null {
  let scheduledBackupsEnabled = false;
  try {
    const db = drizzle(sqlite, { schema });
    scheduledBackupsEnabled = getSettings(db).scheduledBackupsEnabled;
  } catch (err) {
    logger.warn(
      "worker.scheduler.backup_settings_failed",
      "Could not read settings while checking scheduled backups.",
      {
        errorCode: err instanceof Error ? err.name : "SETTINGS_READ_ERROR",
      }
    );
    return null;
  }

  if (!scheduledBackupsEnabled) {
    return null;
  }

  const nowMs = now.getTime();
  const latest = sqlite
    .prepare(
      `SELECT created_at
       FROM background_tasks
       WHERE task_type = 'backup.create'
         AND idempotency_key LIKE 'backup.create:scheduled:%'
       ORDER BY created_at DESC
       LIMIT 1`
    )
    .get() as { created_at: string } | undefined;

  if (latest) {
    const lastCreatedMs = Date.parse(latest.created_at);
    if (
      Number.isFinite(lastCreatedMs) &&
      lastCreatedMs + SCHEDULED_BACKUP_INTERVAL_MS > nowMs
    ) {
      return null;
    }
  }

  const dayKey = now.toISOString().slice(0, 10);
  const result = enqueueTask(sqlite, {
    taskType: "backup.create",
    payload: { trigger: "scheduled" },
    idempotencyKey: `backup.create:scheduled:${dayKey}`,
    now,
  });

  return result.deduplicated ? null : result.task.id;
}

/**
 * Checks enabled job sources and enqueues at most one `source.fetch` task per
 * overdue source (using a stable idempotency key so catch-up never replays missed intervals),
 * and enqueues the daily scheduled local backup when enabled and due.
 */
export function runSchedulerTick(
  sqlite: SqliteDatabase,
  options?: SchedulerTickOptions
): SchedulerTickResult {
  const now = options?.now ?? new Date();
  const nowMs = now.getTime();
  const enqueuedSourceIds: string[] = [];
  const skippedSourceIds: string[] = [];
  let enqueuedBackupTaskId: string | null = null;

  if (!isMaintenanceNormal(sqlite)) {
    return { enqueuedSourceIds, skippedSourceIds, enqueuedBackupTaskId };
  }

  const sources = sqlite
    .prepare(
      `SELECT id, source_type, refresh_interval_minutes, last_attempt_at
       FROM job_sources
       WHERE enabled = 1
         AND approval_status = 'approved'`
    )
    .all() as SchedulableSourceRow[];

  for (const source of sources) {
    if (!isSchedulableSourceType(source.source_type)) {
      skippedSourceIds.push(source.id);
      continue;
    }

    if (!isSourceOverdue(source, nowMs)) {
      skippedSourceIds.push(source.id);
      continue;
    }

    const result = enqueueTask(sqlite, {
      taskType: "source.fetch",
      payload: {
        sourceId: source.id,
        trigger: options?.isStartup ? "startup_catchup" : "scheduled",
      },
      idempotencyKey: `source.fetch:${source.id}`,
      resourceType: "source",
      resourceId: source.id,
      now,
    });

    if (result.deduplicated) {
      skippedSourceIds.push(source.id);
    } else {
      enqueuedSourceIds.push(source.id);
    }
  }

  enqueuedBackupTaskId = maybeEnqueueScheduledBackup(sqlite, now);

  return { enqueuedSourceIds, skippedSourceIds, enqueuedBackupTaskId };
}
