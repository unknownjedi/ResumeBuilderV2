import fs from "node:fs";
import path from "node:path";
import type { SqliteDatabase } from "../server/db/client";
import { ensureAppDirectories } from "../server/files/paths";

/**
 * Bounded retention for operational history.
 *
 * The workspace is local-first and long-lived, so diagnostics/history tables
 * and exported artifacts otherwise grow without limit (slower backups, larger
 * archives, degraded queries). Only terminal/derived rows are pruned; live
 * workflow data (jobs, applications, resumes, tasks, unread notifications) is
 * never touched. The windows are intentionally generous so recent activity and
 * anything a user is likely to look at remains available.
 */
export const TASK_HISTORY_RETENTION_DAYS = 90;
export const SOURCE_RUN_RETENTION_DAYS = 90;
export const DISCOVERY_SCAN_RETENTION_DAYS = 180;
export const AI_RUN_RETENTION_DAYS = 90;
export const MCP_TOOL_RUN_RETENTION_DAYS = 30;
export const READ_NOTIFICATION_RETENTION_DAYS = 30;
export const APPLICATION_EVENT_RETENTION_DAYS = 730;
export const ATS_EVALUATION_RETENTION_DAYS = 180;
export const DOCUMENT_EXPORT_RETENTION_DAYS = 180;
export const EXPORT_FILE_RETENTION_DAYS = 365;

/** Number of newest evaluations/exports kept even when they are older than the window. */
const KEEP_LATEST_PER_PARENT = 3;

export interface RetentionPruneResult {
  backgroundTasksDeleted: number;
  sourceRunsDeleted: number;
  discoveryScansDeleted: number;
  aiRunsDeleted: number;
  mcpToolRunsDeleted: number;
  notificationsDeleted: number;
  applicationEventsDeleted: number;
  atsEvaluationsDeleted: number;
  documentExportsDeleted: number;
  exportFilesDeleted: number;
}

function cutoffIso(now: Date, days: number): string {
  return new Date(now.getTime() - days * 24 * 60 * 60_000).toISOString();
}

function runDelete(
  sqlite: SqliteDatabase,
  sql: string,
  ...params: unknown[]
): number {
  return Number(sqlite.prepare(sql).run(...params).changes);
}

function pruneExportFiles(
  sqlite: SqliteDatabase,
  appDataDir: string | undefined,
  now: Date
): number {
  if (!appDataDir) {
    // Embedded/test connections have no workspace; never touch the real one.
    return 0;
  }
  const paths = ensureAppDirectories(appDataDir);
  const cutoffMs = now.getTime() - EXPORT_FILE_RETENTION_DAYS * 24 * 60 * 60_000;

  const referenced = new Set<string>();
  const rows = sqlite
    .prepare(`SELECT file_path FROM document_exports`)
    .all() as Array<{ file_path: string }>;
  for (const row of rows) {
    referenced.add(path.resolve(paths.base, row.file_path));
  }

  let deleted = 0;
  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        continue;
      }
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!entry.isFile() || referenced.has(path.resolve(fullPath))) {
        continue;
      }
      try {
        const stat = fs.statSync(fullPath);
        if (stat.mtimeMs < cutoffMs) {
          fs.rmSync(fullPath, { force: true });
          deleted += 1;
        }
      } catch {
        // A file removed concurrently or a permission error must not abort pruning.
      }
    }
  };

  walk(paths.resumeExports);
  walk(paths.coverLetterExports);
  return deleted;
}

/**
 * Prunes terminal/derived operational rows and unreferenced export files older
 * than their retention windows. Safe to call periodically; every statement is
 * independent so one failing table does not roll back the others.
 */
export function pruneOperationalHistory(
  sqlite: SqliteDatabase,
  options?: { now?: Date; appDataDir?: string }
): RetentionPruneResult {
  const now = options?.now ?? new Date();

  const taskCutoff = cutoffIso(now, TASK_HISTORY_RETENTION_DAYS);
  const backgroundTasksDeleted = runDelete(
    sqlite,
    `DELETE FROM background_tasks
     WHERE status IN ('succeeded', 'failed', 'cancelled')
       AND COALESCE(completed_at, updated_at) < ?`,
    taskCutoff
  );

  const sourceRunCutoff = cutoffIso(now, SOURCE_RUN_RETENTION_DAYS);
  const sourceRunsDeleted = runDelete(
    sqlite,
    `DELETE FROM source_runs
     WHERE outcome <> 'running'
       AND COALESCE(completed_at, started_at) < ?`,
    sourceRunCutoff
  );

  const discoveryScanCutoff = cutoffIso(now, DISCOVERY_SCAN_RETENTION_DAYS);
  const discoveryScansDeleted = runDelete(
    sqlite,
    `DELETE FROM discovery_scans
     WHERE status IN ('succeeded', 'failed', 'cancelled')
       AND COALESCE(completed_at, created_at) < ?`,
    discoveryScanCutoff
  );

  const aiRunCutoff = cutoffIso(now, AI_RUN_RETENTION_DAYS);
  const aiRunsDeleted = runDelete(
    sqlite,
    `DELETE FROM ai_runs WHERE created_at < ?`,
    aiRunCutoff
  );

  const mcpToolRunCutoff = cutoffIso(now, MCP_TOOL_RUN_RETENTION_DAYS);
  const mcpToolRunsDeleted = runDelete(
    sqlite,
    `DELETE FROM mcp_tool_runs WHERE created_at < ?`,
    mcpToolRunCutoff
  );

  const notificationCutoff = cutoffIso(now, READ_NOTIFICATION_RETENTION_DAYS);
  // Preserve read/dismiss state before pruning rows: the notification refresh
  // job re-creates every still-applicable alert from live data, and without a
  // receipt it would resurface as unread (BUG-177).
  runDelete(
    sqlite,
    `INSERT INTO notification_receipts (dedupe_key, read_at, dismissed_at, updated_at)
     SELECT dedupe_key, read_at, dismissed_at, ?
     FROM notifications
     WHERE created_at < ?
       AND (read_at IS NOT NULL OR dismissed_at IS NOT NULL)
     ON CONFLICT(dedupe_key) DO UPDATE SET
       read_at = COALESCE(notification_receipts.read_at, excluded.read_at),
       dismissed_at = COALESCE(notification_receipts.dismissed_at, excluded.dismissed_at),
       updated_at = excluded.updated_at`,
    now.toISOString(),
    notificationCutoff
  );
  const notificationsDeleted = runDelete(
    sqlite,
    `DELETE FROM notifications
     WHERE created_at < ?
       AND (read_at IS NOT NULL OR dismissed_at IS NOT NULL)`,
    notificationCutoff
  );

  const applicationEventCutoff = cutoffIso(now, APPLICATION_EVENT_RETENTION_DAYS);
  const applicationEventsDeleted = runDelete(
    sqlite,
    `DELETE FROM application_events WHERE occurred_at < ?`,
    applicationEventCutoff
  );

  const atsEvaluationCutoff = cutoffIso(now, ATS_EVALUATION_RETENTION_DAYS);
  const atsEvaluationsDeleted = runDelete(
    sqlite,
    `DELETE FROM ats_evaluations
     WHERE created_at < ?
       AND id NOT IN (
         SELECT id FROM (
           SELECT id,
                  ROW_NUMBER() OVER (
                    PARTITION BY resume_draft_id
                    ORDER BY created_at DESC
                  ) AS rn
           FROM ats_evaluations
         ) WHERE rn <= ?
       )`,
    atsEvaluationCutoff,
    KEEP_LATEST_PER_PARENT
  );

  const documentExportCutoff = cutoffIso(now, DOCUMENT_EXPORT_RETENTION_DAYS);
  const documentExportsDeleted = runDelete(
    sqlite,
    `DELETE FROM document_exports
     WHERE exported_at < ?
       AND id NOT IN (
         SELECT id FROM (
           SELECT id,
                  ROW_NUMBER() OVER (
                    PARTITION BY COALESCE(resume_version_id, cover_letter_id, document_type)
                    ORDER BY exported_at DESC
                  ) AS rn
           FROM document_exports
         ) WHERE rn <= ?
       )`,
    documentExportCutoff,
    KEEP_LATEST_PER_PARENT
  );

  const exportFilesDeleted = pruneExportFiles(sqlite, options?.appDataDir, now);

  return {
    backgroundTasksDeleted,
    sourceRunsDeleted,
    discoveryScansDeleted,
    aiRunsDeleted,
    mcpToolRunsDeleted,
    notificationsDeleted,
    applicationEventsDeleted,
    atsEvaluationsDeleted,
    documentExportsDeleted,
    exportFilesDeleted,
  };
}
