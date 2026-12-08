import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import BetterSqlite3 from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import {
  closeDatabase,
  getDb,
  getOpenDatabaseIdentity,
  getSqlite,
  type AppDatabase,
  type SqliteDatabase,
} from "../server/db/client";
import * as schema from "../server/db/schema/index";
import type { MaintenanceState } from "../server/db/schema/system";
import { pruneOldEvents } from "../server/events/task-events";
import { ensureAppDirectories } from "../server/files/paths";
import { backfillJobLanguages } from "../server/services/job-language";
import {
  claimNextTask,
  completeTaskFailure,
  completeTaskSuccess,
  DEFAULT_LEASE_DURATION_MS,
  isCancellationRequested,
  LEASE_RENEWAL_INTERVAL_MS,
  markTaskCancelled,
  releaseWorkerLeases,
  renewLease,
  updateTaskProgress,
  type BackgroundTask,
} from "../server/queue/task-queue";
import {
  createTaskHandlerRegistry,
  NonRetryableTaskError,
  TaskCancelledError,
  type TaskHandler,
  type TaskHandlerRegistry,
} from "./handlers/index";
import { createMcpHttpSupervisor } from "./mcp-http-supervisor";
import { reconcileOrphanedRunningRows } from "./reconcile";
import { pruneOperationalHistory } from "./retention";
import { runSchedulerTick } from "./scheduler";

export const WORKER_IDLE_MIN_MS = 500;
export const WORKER_IDLE_MAX_MS = 1_000;
export const WORKER_SHUTDOWN_DRAIN_MS = 5_000;
export const WORKER_HEARTBEAT_INTERVAL_MS = 5_000;
export const WORKER_SCHEDULER_INTERVAL_MS = 30_000;
export const WORKER_PRUNE_INTERVAL_MS = 15 * 60_000;
// After the drain window we keep waiting for the in-flight handler so its
// lease/connection are never released underneath it. This is the upper bound
// for that second phase; a truly stuck handler is logged and the process is
// left to the signal handler instead of corrupting its task state.
export const WORKER_SHUTDOWN_HARD_WAIT_MS = 60_000;

export interface StartWorkerOptions {
  sqlite?: SqliteDatabase;
  workerId?: string;
  handlers?: Record<string, TaskHandler>;
  registerSignals?: boolean;
  closeSqliteOnShutdown?: boolean;
  exitOnSignal?: boolean;
  idleMinMs?: number;
  idleMaxMs?: number;
  shutdownDrainMs?: number;
  shutdownHardWaitMs?: number;
  leaseDurationMs?: number;
  leaseRenewalIntervalMs?: number;
  schedulerIntervalMs?: number;
  heartbeatIntervalMs?: number;
  enableMcpHttpSupervisor?: boolean;
  mcpHttpSupervisorIntervalMs?: number;
}

export interface WorkerHandle {
  workerId: string;
  shutdown: (reason?: string) => Promise<void>;
  done: Promise<void>;
}

function logWorker(
  level: "info" | "warn" | "error",
  message: string,
  meta?: Record<string, unknown>
): void {
  const entry = {
    ts: new Date().toISOString(),
    component: "worker",
    level,
    message,
    ...(meta ?? {}),
  };
  const line = JSON.stringify(entry);
  if (level === "error") {
    console.error(line);
  } else if (level === "warn") {
    console.warn(line);
  } else {
    console.log(line);
  }
}

function getMaintenanceState(sqlite: SqliteDatabase): MaintenanceState {
  const row = sqlite
    .prepare(`SELECT state FROM system_maintenance WHERE id = 1`)
    .get() as { state: MaintenanceState } | undefined;
  return row?.state ?? "normal";
}

function updateHeartbeatIfNormal(sqlite: SqliteDatabase, nowIso: string): void {
  const tx = sqlite.transaction(() => {
    sqlite
      .prepare(
        `UPDATE system_maintenance
         SET worker_heartbeat_at = ?,
             updated_at = ?
         WHERE id = 1 AND state = 'normal'`
      )
      .run(nowIso, nowIso);
  });
  tx.immediate();
}

function acknowledgePausedIfQuiescing(
  sqlite: SqliteDatabase,
  workerId: string,
  nowIso: string
): boolean {
  const tx = sqlite.transaction(() => {
    const row = sqlite
      .prepare(`SELECT state FROM system_maintenance WHERE id = 1`)
      .get() as { state: MaintenanceState } | undefined;

    if (!row || row.state !== "quiescing") {
      return false;
    }

    releaseWorkerLeases(sqlite, workerId, new Date(nowIso));

    const res = sqlite
      .prepare(
        `UPDATE system_maintenance
         SET state = 'paused',
             worker_ack_at = ?,
             worker_heartbeat_at = ?,
             updated_at = ?
         WHERE id = 1 AND state = 'quiescing'`
      )
      .run(nowIso, nowIso, nowIso);

    return res.changes === 1;
  });
  return tx.immediate();
}

function toSafeError(err: unknown): {
  errorCode: string;
  errorMessage: string;
  retryable: boolean;
} {
  if (err instanceof NonRetryableTaskError) {
    return {
      errorCode: err.code,
      errorMessage: err.message,
      retryable: false,
    };
  }
  if (err instanceof Error) {
    return {
      errorCode: "TASK_EXECUTION_ERROR",
      errorMessage: err.message || "Task execution failed.",
      retryable: true,
    };
  }
  return {
    errorCode: "TASK_EXECUTION_ERROR",
    errorMessage: "Task execution failed with an unknown error.",
    retryable: true,
  };
}

/**
 * Runs task completion bookkeeping without letting a transient SQLite failure
 * (SQLITE_BUSY/SQLITE_FULL/IO) reject the worker loop. The task row is left as
 * running on failure so lease expiry can reclaim it; the process keeps serving
 * other work instead of crashing on an unhandled rejection.
 */
function runBookkeepingSafely(
  workerId: string,
  operation: string,
  taskId: string,
  fn: () => void
): boolean {
  try {
    fn();
    return true;
  } catch (err) {
    logWorker("error", "Task completion bookkeeping failed", {
      workerId,
      operation,
      taskId,
      errorCode: err instanceof Error ? err.name : "TASK_BOOKKEEPING_ERROR",
    });
    return false;
  }
}

function waitForPromise(promise: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (completed: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(completed);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    (timer as { unref?: () => void }).unref?.();
    promise.then(
      () => finish(true),
      () => finish(true)
    );
  });
}

function getFileIno(filePath: string | null): number | bigint | null {
  if (!filePath) return null;
  try {
    return fs.statSync(filePath).ino;
  } catch {
    return null;
  }
}

function readMaintenanceStateReadonly(filePath: string): MaintenanceState | null {
  if (!fs.existsSync(filePath)) return null;
  let roDb: SqliteDatabase | null = null;
  try {
    roDb = new BetterSqlite3(filePath, { readonly: true });
    const row = roDb
      .prepare(`SELECT state FROM system_maintenance WHERE id = 1`)
      .get() as { state: MaintenanceState } | undefined;
    return row?.state ?? "normal";
  } catch {
    return null;
  } finally {
    if (roDb?.open) {
      roDb.close();
    }
  }
}

/**
 * Starts the local background worker loop with lease renewal, maintenance coordination,
 * startup scheduler catch-up, and bounded graceful shutdown.
 */
export function startWorker(options: StartWorkerOptions = {}): WorkerHandle {
  const usesOwnedSingleton = !options.sqlite;
  const dbFilePath = usesOwnedSingleton
    ? ensureAppDirectories().databaseFile
    : null;
  let sqlite = options.sqlite ?? getSqlite();
  try {
    const backfilled = backfillJobLanguages(sqlite);
    if (backfilled > 0) {
      logWorker("info", "Backfilled job languages", { backfilled });
    }
  } catch (err) {
    logWorker("warn", "Job language backfill failed", {
      errorCode: err instanceof Error ? err.name : "BACKFILL_ERROR",
    });
  }
  // Custom connections (tests / embedded use) keep a stable Drizzle handle;
  // the owned singleton resolves through `getDb()` each tick so maintenance
  // re-opens are picked up.
  const customDb: AppDatabase | null = options.sqlite
    ? drizzle(options.sqlite, { schema })
    : null;
  let openedIno = getFileIno(dbFilePath);
  const workerId =
    options.workerId ??
    `worker-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  const registry: TaskHandlerRegistry = createTaskHandlerRegistry(
    options.handlers
  );

  const idleMinMs = options.idleMinMs ?? WORKER_IDLE_MIN_MS;
  const idleMaxMs = options.idleMaxMs ?? WORKER_IDLE_MAX_MS;
  const shutdownDrainMs = options.shutdownDrainMs ?? WORKER_SHUTDOWN_DRAIN_MS;
  const shutdownHardWaitMs =
    options.shutdownHardWaitMs ?? WORKER_SHUTDOWN_HARD_WAIT_MS;
  const leaseDurationMs = options.leaseDurationMs ?? DEFAULT_LEASE_DURATION_MS;
  const leaseRenewalIntervalMs =
    options.leaseRenewalIntervalMs ?? LEASE_RENEWAL_INTERVAL_MS;
  const schedulerIntervalMs =
    options.schedulerIntervalMs ?? WORKER_SCHEDULER_INTERVAL_MS;
  const heartbeatIntervalMs =
    options.heartbeatIntervalMs ?? WORKER_HEARTBEAT_INTERVAL_MS;
  const registerSignals = options.registerSignals ?? true;
  const closeSqliteOnShutdown =
    options.closeSqliteOnShutdown ?? usesOwnedSingleton;
  const exitOnSignal = options.exitOnSignal ?? true;

  let stopping = false;
  let activeTaskPromise: Promise<void> | null = null;
  let sleepTimer: ReturnType<typeof setTimeout> | null = null;
  let sleepResolver: (() => void) | null = null;
  let shutdownPromise: Promise<void> | null = null;

  const wakeLoop = () => {
    if (sleepTimer) {
      clearTimeout(sleepTimer);
      sleepTimer = null;
    }
    if (sleepResolver) {
      const resolve = sleepResolver;
      sleepResolver = null;
      resolve();
    }
  };

  const waitBounded = (ms: number) =>
    new Promise<void>((resolve) => {
      if (stopping) {
        resolve();
        return;
      }
      sleepResolver = resolve;
      sleepTimer = setTimeout(() => {
        sleepTimer = null;
        sleepResolver = null;
        resolve();
      }, ms);
    });

  const executeTask = async (task: BackgroundTask): Promise<void> => {
    const handler = registry.get(task.taskType);
    if (!handler) {
      runBookkeepingSafely(workerId, "complete_task_failure", task.id, () => {
        completeTaskFailure(sqlite, task.id, workerId, {
          errorCode: "TASK_HANDLER_NOT_REGISTERED",
          errorMessage: `No handler registered for task type: ${task.taskType}`,
          retryable: false,
        });
      });
      logWorker("warn", "No handler registered for task type", {
        workerId,
        taskId: task.id,
        taskType: task.taskType,
      });
      return;
    }

    let leaseLost = false;
    const renewalTimer = setInterval(() => {
      if (!sqlite.open) {
        leaseLost = true;
        return;
      }
      try {
        const renewed = renewLease(sqlite, task.id, workerId, leaseDurationMs);
        if (!renewed) {
          leaseLost = true;
          logWorker("warn", "Lost task lease during renewal", {
            workerId,
            taskId: task.id,
            taskType: task.taskType,
          });
        }
      } catch (err) {
        leaseLost = true;
        logWorker("error", "Lease renewal threw error", {
          workerId,
          taskId: task.id,
          taskType: task.taskType,
          errorCode: err instanceof Error ? err.name : "RENEW_ERROR",
        });
      }
    }, leaseRenewalIntervalMs);

    try {
      const result = await handler({
        sqlite,
        workerId,
        task,
        isCancelled: () =>
          stopping ||
          leaseLost ||
          !sqlite.open ||
          isCancellationRequested(sqlite, task.id),
        reportProgress: (progress) => {
          if (leaseLost || !sqlite.open) {
            return;
          }
          updateTaskProgress(sqlite, task.id, workerId, progress);
        },
      });

      if (leaseLost || !sqlite.open) {
        return;
      }

      // The handler returned, so its work completed. Even during shutdown, the
      // durable side effects are already committed: marking success avoids
      // re-executing a completed non-idempotent task after restart.
      let cancelled = false;
      runBookkeepingSafely(workerId, "check_cancellation", task.id, () => {
        cancelled = isCancellationRequested(sqlite, task.id);
      });
      if (cancelled) {
        runBookkeepingSafely(workerId, "mark_cancelled", task.id, () => {
          markTaskCancelled(sqlite, task.id, workerId);
        });
        return;
      }

      runBookkeepingSafely(workerId, "complete_task_success", task.id, () => {
        completeTaskSuccess(sqlite, task.id, workerId, result ?? undefined);
      });
    } catch (err) {
      if (leaseLost || !sqlite.open) {
        return;
      }

      if (err instanceof TaskCancelledError) {
        // Cancellation is a deliberate checkpoint abort (user cancel or
        // shutdown). Mark it terminal so a graceful restart cannot re-run work
        // whose partial side effects may already be committed.
        runBookkeepingSafely(workerId, "mark_cancelled", task.id, () => {
          markTaskCancelled(sqlite, task.id, workerId);
        });
        return;
      }

      const safeErr = toSafeError(err);
      runBookkeepingSafely(workerId, "complete_task_failure", task.id, () => {
        completeTaskFailure(sqlite, task.id, workerId, safeErr);
      });
      logWorker("warn", "Task execution failed", {
        workerId,
        taskId: task.id,
        taskType: task.taskType,
        errorCode: safeErr.errorCode,
      });
    } finally {
      clearInterval(renewalTimer);
    }
  };

  let mcpHttpSupervisor: ReturnType<typeof createMcpHttpSupervisor> | null = null;
  let mcpSuspendedForMaintenance = false;

  const suspendMcpForMaintenance = async (reason: string): Promise<void> => {
    mcpSuspendedForMaintenance = true;
    if (!mcpHttpSupervisor) return;
    try {
      await mcpHttpSupervisor.suspend(reason);
    } catch (err) {
      logWorker("warn", "Failed suspending MCP HTTP supervisor for maintenance", {
        workerId,
        errorCode: err instanceof Error ? err.name : "MCP_HTTP_SUSPEND_ERROR",
      });
    }
  };

  const resumeMcpAfterMaintenance = (): void => {
    if (!mcpSuspendedForMaintenance) return;
    mcpSuspendedForMaintenance = false;
    mcpHttpSupervisor?.resume();
  };

  const runLoop = async (): Promise<void> => {
    let lastSchedulerTickAt = 0;
    let lastPruneAt = 0;
    let startupCatchupDone = false;
    let startupReconcileDone = false;
    let currentIdleMs = idleMinMs;

    logWorker("info", "Worker started", { workerId });

    while (!stopping) {
      const now = new Date();
      const nowMs = now.getTime();
      const nowIso = now.toISOString();

      if (usesOwnedSingleton && dbFilePath) {
        if (!sqlite.open) {
          const diskState = readMaintenanceStateReadonly(dbFilePath);
          if (diskState === "normal") {
            try {
              sqlite = getSqlite();
              const identity = getOpenDatabaseIdentity();
              const diskIno = getFileIno(dbFilePath);
              if (
                !identity ||
                identity.ino === null ||
                diskIno === null ||
                identity.ino !== diskIno
              ) {
                logWorker(
                  "warn",
                  "Worker reconnect opened a stale database handle; retrying",
                  { workerId }
                );
                closeDatabase();
                await waitBounded(idleMinMs);
                continue;
              }
              openedIno = diskIno;
              logWorker("info", "Worker reconnected to database after maintenance", {
                workerId,
              });
            } catch (err) {
              logWorker("warn", "Waiting to reconnect worker database", {
                workerId,
                errorCode: err instanceof Error ? err.name : "DB_REOPEN_WAIT",
              });
              await waitBounded(idleMinMs);
              continue;
            }
          } else {
            await waitBounded(idleMinMs);
            continue;
          }
        } else {
          const diskIno = getFileIno(dbFilePath);
          if (diskIno !== null && openedIno !== null && diskIno !== openedIno) {
            closeDatabase();
            const diskState = readMaintenanceStateReadonly(dbFilePath);
            if (diskState === "normal") {
              sqlite = getSqlite();
              const identity = getOpenDatabaseIdentity();
              const reconciledIno = getFileIno(dbFilePath);
              if (
                !identity ||
                identity.ino === null ||
                reconciledIno === null ||
                identity.ino !== reconciledIno
              ) {
                logWorker(
                  "warn",
                  "Worker reconnect after file replacement is still stale; retrying",
                  { workerId }
                );
                closeDatabase();
                await waitBounded(idleMinMs);
                continue;
              }
              openedIno = reconciledIno;
              logWorker("info", "Worker detected replaced database file and reconnected", {
                workerId,
              });
            } else {
              await waitBounded(idleMinMs);
              continue;
            }
          }
        }
      }

      let maintenanceState: MaintenanceState = "normal";
      try {
        maintenanceState = getMaintenanceState(sqlite);
      } catch (err) {
        logWorker("error", "Failed reading maintenance state", {
          workerId,
          errorCode: err instanceof Error ? err.name : "DB_READ_ERROR",
        });
        await waitBounded(idleMaxMs);
        continue;
      }

      if (maintenanceState === "quiescing") {
        // Stop accepting MCP requests before releasing leases/closing the DB.
        await suspendMcpForMaintenance("maintenance_quiescing");
        try {
          const acked = acknowledgePausedIfQuiescing(sqlite, workerId, nowIso);
          if (acked) {
            logWorker("info", "Worker acknowledged maintenance pause", {
              workerId,
            });
          }
        } catch (err) {
          logWorker("error", "Failed acknowledging maintenance pause", {
            workerId,
            errorCode: err instanceof Error ? err.name : "MAINTENANCE_ACK_ERROR",
          });
        }
        if (usesOwnedSingleton) {
          closeDatabase();
          openedIno = null;
        }
        await waitBounded(idleMinMs);
        continue;
      }

      if (maintenanceState !== "normal") {
        // Release DB handle in multi-process mode so restore/reset never leaves a dead inode open.
        // Stop the MCP listener first so no in-flight request can call getDb()
        // and re-create the singleton against the pre-restore file.
        await suspendMcpForMaintenance("maintenance_paused");
        if (usesOwnedSingleton && sqlite.open) {
          closeDatabase();
          openedIno = null;
        }
        await waitBounded(idleMinMs);
        continue;
      }

      resumeMcpAfterMaintenance();

      if (!startupReconcileDone) {
        try {
          const reconciled = reconcileOrphanedRunningRows(sqlite, { now });
          startupReconcileDone = true;
          if (
            reconciled.sourceRunsFinalized > 0 ||
            reconciled.discoveryScansFinalized > 0
          ) {
            logWorker("info", "Reconciled orphaned running rows", {
              workerId,
              meta: reconciled,
            });
          }
        } catch (err) {
          logWorker("warn", "Failed reconciling orphaned running rows", {
            workerId,
            errorCode: err instanceof Error ? err.name : "RECONCILE_ERROR",
          });
        }
      }

      if (
        !startupCatchupDone ||
        nowMs - lastSchedulerTickAt >= schedulerIntervalMs
      ) {
        try {
          runSchedulerTick(sqlite, {
            now,
            isStartup: !startupCatchupDone,
          });
          startupCatchupDone = true;
          lastSchedulerTickAt = nowMs;
        } catch (err) {
          logWorker("warn", "Scheduler tick failed", {
            workerId,
            errorCode: err instanceof Error ? err.name : "SCHEDULER_ERROR",
          });
        }
      }

      if (nowMs - lastPruneAt >= WORKER_PRUNE_INTERVAL_MS) {
        try {
          pruneOldEvents(sqlite, { now });
          const retention = pruneOperationalHistory(sqlite, {
            now,
            ...(dbFilePath
              ? { appDataDir: path.dirname(path.dirname(dbFilePath)) }
              : {}),
          });
          lastPruneAt = nowMs;
          logWorker("info", "Operational history retention pruned", {
            workerId,
            meta: retention,
          });
        } catch (err) {
          logWorker("warn", "Operational history retention pruning failed", {
            workerId,
            errorCode: err instanceof Error ? err.name : "PRUNE_ERROR",
          });
        }
      }

      if (stopping) {
        break;
      }

      let claimed: BackgroundTask | null = null;
      try {
        claimed = claimNextTask(sqlite, workerId, {
          leaseDurationMs,
          now,
        });
      } catch (err) {
        logWorker("warn", "Failed claiming next task", {
          workerId,
          errorCode: err instanceof Error ? err.name : "CLAIM_ERROR",
        });
        await waitBounded(idleMaxMs);
        continue;
      }

      if (claimed) {
        currentIdleMs = idleMinMs;
        activeTaskPromise = executeTask(claimed);
        await activeTaskPromise;
        activeTaskPromise = null;
        continue;
      }

      await waitBounded(currentIdleMs);
      currentIdleMs = Math.min(idleMaxMs, currentIdleMs + 125);
    }
  };

  const loopDone = runLoop().catch((err) => {
    // Defense in depth: runLoop already guards each iteration, but a rejection
    // must never surface as an unhandled rejection and kill the process.
    logWorker("error", "Worker loop terminated unexpectedly", {
      workerId,
      errorCode: err instanceof Error ? err.name : "WORKER_LOOP_ERROR",
    });
  });

  mcpHttpSupervisor =
    options.enableMcpHttpSupervisor === false
      ? null
      : createMcpHttpSupervisor({
          resolveDb: () => customDb ?? getDb(),
          ...(customDb ? { serverDb: customDb } : {}),
          appDataDir: process.env.APP_DATA_DIR?.trim() || undefined,
          intervalMs: options.mcpHttpSupervisorIntervalMs,
          isAvailable: () => sqlite.open && !mcpSuspendedForMaintenance,
        });

  // Keep the heartbeat fresh while a task handler runs. The main loop is
  // awaiting the handler, so without an independent timer any task longer than
  // the heartbeat freshness window (60s) makes a healthy worker look dead.
  const beat = (): void => {
    if (stopping || !sqlite.open) return;
    try {
      updateHeartbeatIfNormal(sqlite, new Date().toISOString());
    } catch (err) {
      logWorker("warn", "Failed updating worker heartbeat", {
        workerId,
        errorCode: err instanceof Error ? err.name : "HEARTBEAT_ERROR",
      });
    }
  };
  const heartbeatTimer = setInterval(beat, heartbeatIntervalMs);
  (heartbeatTimer as { unref?: () => void }).unref?.();
  beat();

  const onSigInt = () => {
    void shutdown("SIGINT").then(() => {
      if (exitOnSignal) {
        process.exit(0);
      }
    });
  };

  const onSigTerm = () => {
    void shutdown("SIGTERM").then(() => {
      if (exitOnSignal) {
        process.exit(0);
      }
    });
  };

  if (registerSignals) {
    process.on("SIGINT", onSigInt);
    process.on("SIGTERM", onSigTerm);
  }

  const shutdown = (reason = "manual"): Promise<void> => {
    if (shutdownPromise) {
      return shutdownPromise;
    }

    shutdownPromise = (async () => {
      stopping = true;
      wakeLoop();
      clearInterval(heartbeatTimer);
      logWorker("info", "Worker shutting down", { workerId, reason });

      if (mcpHttpSupervisor) {
        try {
          await mcpHttpSupervisor.stop();
        } catch (err) {
          logWorker("warn", "Failed stopping MCP HTTP supervisor", {
            workerId,
            errorCode: err instanceof Error ? err.name : "MCP_HTTP_STOP_ERROR",
          });
        }
      }

      let activeTaskStillRunning = false;

      if (activeTaskPromise) {
        const drained = await waitForPromise(activeTaskPromise, shutdownDrainMs);
        if (!drained) {
          // Do NOT release the lease or close SQLite while the handler is still
          // running: that re-queues a task whose side effects may already be
          // committed and turns handler DB calls into closed-handle errors.
          logWorker(
            "warn",
            "Active task still running after drain window; keeping lease and database open",
            { workerId }
          );
          const settled = await waitForPromise(
            activeTaskPromise,
            shutdownHardWaitMs
          );
          if (!settled) {
            activeTaskStillRunning = true;
            logWorker(
              "error",
              "Active task did not settle during extended shutdown wait; skipping lease release and database close",
              { workerId }
            );
          }
        }
      }

      try {
        await Promise.race([
          loopDone,
          new Promise<void>((resolve) => {
            setTimeout(resolve, 500);
          }),
        ]);
      } catch {
        // Loop errors are already logged inside runLoop.
      }

      if (activeTaskStillRunning) {
        logWorker(
          "warn",
          "Leaving database open because a task handler is still pending",
          { workerId }
        );
        if (registerSignals) {
          process.off("SIGINT", onSigInt);
          process.off("SIGTERM", onSigTerm);
        }
        logWorker("info", "Worker shutdown deferred", { workerId });
        return;
      }

      if (sqlite.open) {
        try {
          const released = releaseWorkerLeases(sqlite, workerId);
          if (released > 0) {
            logWorker("info", "Released unfinished task leases on shutdown", {
              workerId,
              released,
            });
          }
        } catch (err) {
          logWorker("warn", "Failed releasing worker leases on shutdown", {
            workerId,
            errorCode: err instanceof Error ? err.name : "LEASE_RELEASE_ERROR",
          });
        }

        if (closeSqliteOnShutdown) {
          if (usesOwnedSingleton) {
            closeDatabase();
          } else {
            sqlite.close();
          }
        }
      }

      if (registerSignals) {
        process.off("SIGINT", onSigInt);
        process.off("SIGTERM", onSigTerm);
      }

      logWorker("info", "Worker stopped", { workerId });
    })();

    return shutdownPromise;
  };

  return {
    workerId,
    shutdown,
    done: loopDone,
  };
}

if (typeof require !== "undefined" && require.main === module) {
  startWorker();
}
