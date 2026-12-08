import type { SqliteDatabase } from "../server/db/client";

export interface ReconcileOrphanedRunsResult {
  sourceRunsFinalized: number;
  discoveryScansFinalized: number;
}

/**
 * Marks `source_runs` / `discovery_scans` rows that were left in a transient
 * `running` state by a previous process as failed.
 *
 * Those rows are finalized only by the handler that started them. A crash (or
 * a killed worker) leaves them permanently "running", which makes the UI think
 * a scan is still in flight and disables the "Run discovery" action forever.
 * A row is only reconciled when its owning task is missing or is no longer in
 * the `running` state, so an actively running worker is never disturbed.
 */
export function reconcileOrphanedRunningRows(
  sqlite: SqliteDatabase,
  options?: { now?: Date }
): ReconcileOrphanedRunsResult {
  const nowIso = (options?.now ?? new Date()).toISOString();

  const sourceRunsFinalized = sqlite
    .prepare(
      `UPDATE source_runs
       SET outcome = 'failed',
           completed_at = COALESCE(completed_at, ?),
           is_complete_snapshot = 0,
           error_code = COALESCE(error_code, 'WORKER_RESTART_INTERRUPTED'),
           error_detail = COALESCE(error_detail, 'Source run was interrupted by a worker restart.')
       WHERE outcome = 'running'
         AND (
           task_id IS NULL
           OR NOT EXISTS (
             SELECT 1 FROM background_tasks t
             WHERE t.id = source_runs.task_id AND t.status = 'running'
           )
         )`
    )
    .run(nowIso).changes;

  const discoveryScansFinalized = sqlite
    .prepare(
      `UPDATE discovery_scans
       SET status = 'failed',
           completed_at = COALESCE(completed_at, ?),
           error_message = COALESCE(error_message, 'Discovery scan was interrupted by a worker restart.')
       WHERE status = 'running'
         AND (
           task_id IS NULL
           OR NOT EXISTS (
             SELECT 1 FROM background_tasks t
             WHERE t.id = discovery_scans.task_id AND t.status = 'running'
           )
         )`
    )
    .run(nowIso).changes;

  return {
    sourceRunsFinalized: Number(sourceRunsFinalized),
    discoveryScansFinalized: Number(discoveryScansFinalized),
  };
}
