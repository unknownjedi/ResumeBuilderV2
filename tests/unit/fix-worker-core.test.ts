import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  closeDatabase,
  createTestDatabase,
  getOpenDatabaseIdentity,
  getSqlite,
} from "@/server/db/client";
import type { BackgroundTask } from "@/server/queue/task-queue";
import { enqueueTask, getTaskById } from "@/server/queue/task-queue";
import { getSettings, updateSettings } from "@/server/services/settings";
import { createMcpHttpSupervisor } from "@/worker/mcp-http-supervisor";
import {
  createTaskHandlerRegistry,
  handleSourceFetch,
  NonRetryableTaskError,
  type TaskHandlerContext,
} from "@/worker/handlers/index";
import { startWorker } from "@/worker/index";
import { reconcileOrphanedRunningRows } from "@/worker/reconcile";
import { pruneOperationalHistory } from "@/worker/retention";
import { runSchedulerTick } from "@/worker/scheduler";
import { isSchedulableSourceType } from "@/worker/source-schedule";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 3_000
): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("Timed out waiting for condition.");
    }
    await sleep(10);
  }
}

function insertSource(
  sqlite: ReturnType<typeof createTestDatabase>["sqlite"],
  source: {
    id: string;
    sourceType: string;
    enabled?: boolean;
    approvalStatus?: string;
    lastAttemptAt?: string | null;
    refreshIntervalMinutes?: number;
  }
): void {
  const now = new Date().toISOString();
  sqlite
    .prepare(
      `INSERT INTO job_sources (
        id, source_type, display_name, config_json, enabled,
        refresh_interval_minutes, health_state, last_attempt_at,
        consecutive_failures, origin, approval_status, created_at, updated_at
      ) VALUES (?, ?, ?, '{}', ?, ?, 'untested', ?, 0, 'manual', ?, ?, ?)`
    )
    .run(
      source.id,
      source.sourceType,
      source.id,
      source.enabled === false ? 0 : 1,
      source.refreshIntervalMinutes ?? 60,
      source.lastAttemptAt ?? null,
      source.approvalStatus ?? "approved",
      now,
      now
    );
}

function makeTask(taskType: string, payload: unknown): BackgroundTask {
  return {
    id: crypto.randomUUID(),
    taskType,
    payloadJson: JSON.stringify(payload),
    idempotencyKey: null,
    status: "queued",
    priority: 0,
    attempts: 0,
    maxAttempts: 4,
    runAfter: new Date().toISOString(),
    leaseOwner: null,
    leaseExpiresAt: null,
    cancelRequestedAt: null,
    progressStage: null,
    progressPercent: null,
    resourceType: null,
    resourceId: null,
    resultSummaryJson: null,
    errorCode: null,
    errorMessage: null,
    createdAt: new Date().toISOString(),
    startedAt: null,
    updatedAt: new Date().toISOString(),
    completedAt: null,
  } as unknown as BackgroundTask;
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

describe("worker scheduler source types and scheduled backups", () => {
  it("refreshes rss_feed/json_feed/adzuna sources and skips manual sources", () => {
    const { sqlite, cleanup } = createTestDatabase();
    try {
      insertSource(sqlite, { id: "src-rss", sourceType: "rss_feed" });
      insertSource(sqlite, { id: "src-json", sourceType: "json_feed" });
      insertSource(sqlite, { id: "src-adzuna", sourceType: "adzuna" });
      insertSource(sqlite, { id: "src-manual", sourceType: "manual" });

      const result = runSchedulerTick(sqlite, { now: new Date() });

      expect(result.enqueuedSourceIds.sort()).toEqual(
        ["src-adzuna", "src-json", "src-rss"].sort()
      );
      expect(result.skippedSourceIds).toContain("src-manual");
      const queued = sqlite
        .prepare(
          `SELECT task_type, payload_json FROM background_tasks
           WHERE task_type = 'source.fetch' ORDER BY id`
        )
        .all() as Array<{ task_type: string; payload_json: string }>;
      expect(queued).toHaveLength(3);
    } finally {
      cleanup();
    }
  });

  it("shares one schedulable-source list with Overview", () => {
    for (const type of [
      "greenhouse",
      "lever",
      "ashby",
      "smartrecruiters",
      "workday",
      "workable",
      "bamboohr",
      "breezy",
      "phenom",
      "scrape_recipe",
      "generic_career_page",
      "rss_feed",
      "json_feed",
      "adzuna",
    ]) {
      expect(isSchedulableSourceType(type), type).toBe(true);
    }
    expect(isSchedulableSourceType("manual")).toBe(false);
    expect(isSchedulableSourceType("gmail")).toBe(false);
  });

  it("enqueues one scheduled backup per day when the setting is enabled", () => {
    const { sqlite, db, cleanup } = createTestDatabase();
    try {
      updateSettings({ scheduledBackupsEnabled: false }, db);
      const disabled = runSchedulerTick(sqlite, { now: new Date() });
      expect(disabled.enqueuedBackupTaskId).toBeNull();

      updateSettings({ scheduledBackupsEnabled: true }, db);
      const first = runSchedulerTick(sqlite, { now: new Date() });
      expect(first.enqueuedBackupTaskId).not.toBeNull();

      const second = runSchedulerTick(sqlite, { now: new Date() });
      expect(second.enqueuedBackupTaskId).toBeNull();

      const tasks = sqlite
        .prepare(
          `SELECT COUNT(*) AS cnt FROM background_tasks WHERE task_type = 'backup.create'`
        )
        .get() as { cnt: number };
      expect(tasks.cnt).toBe(1);
      expect(getSettings(db).scheduledBackupsEnabled).toBe(true);
    } finally {
      cleanup();
    }
  });
});

describe("worker loop and shutdown", () => {
  it("claims and completes a task, then stops cleanly", async () => {
    const { sqlite, cleanup } = createTestDatabase();
    let runs = 0;
    const queued = enqueueTask(sqlite, {
      taskType: "test.noop",
      payload: {},
    });
    const worker = startWorker({
      sqlite,
      workerId: "test-worker",
      registerSignals: false,
      enableMcpHttpSupervisor: false,
      handlers: {
        "test.noop": async () => {
          runs += 1;
        },
      },
      idleMinMs: 5,
      idleMaxMs: 10,
      schedulerIntervalMs: 60 * 60_000,
      heartbeatIntervalMs: 20,
      leaseRenewalIntervalMs: 60_000,
      shutdownDrainMs: 50,
      shutdownHardWaitMs: 2_000,
    });

    try {
      await waitFor(() => runs === 1);
      await waitFor(
        () => getTaskById(sqlite, queued.task.id)?.status === "succeeded"
      );
      await worker.shutdown("test");
      await worker.done;
    } finally {
      cleanup();
    }
  });

  it("waits for a handler that outlives the drain window before closing/releasing", async () => {
    const { sqlite, cleanup } = createTestDatabase();
    let handlerStarted = false;
    let sqliteOpenInsideHandler = false;
    const queued = enqueueTask(sqlite, {
      taskType: "test.slow",
      payload: {},
    });
    const worker = startWorker({
      sqlite,
      workerId: "test-worker-slow",
      registerSignals: false,
      enableMcpHttpSupervisor: false,
      handlers: {
        "test.slow": async ({ sqlite: handlerSqlite }) => {
          handlerStarted = true;
          await sleep(150);
          sqliteOpenInsideHandler = handlerSqlite.open;
        },
      },
      idleMinMs: 5,
      idleMaxMs: 10,
      schedulerIntervalMs: 60 * 60_000,
      heartbeatIntervalMs: 20,
      leaseRenewalIntervalMs: 60_000,
      shutdownDrainMs: 20,
      shutdownHardWaitMs: 5_000,
    });

    try {
      await waitFor(() => handlerStarted);
      const shutdownPromise = worker.shutdown("test");
      // Past the drain window the task must not be requeued or the DB closed.
      await sleep(80);
      expect(worker.done).toBeInstanceOf(Promise);
      expect(sqlite.open).toBe(true);
      expect(getTaskById(sqlite, queued.task.id)?.status).toBe("running");

      await shutdownPromise;
      expect(sqliteOpenInsideHandler).toBe(true);
      const finished = getTaskById(sqlite, queued.task.id);
      expect(finished?.status).toBe("succeeded");
      // Attempts is 1 from the claim; shutdown must not requeue/decrement it.
      expect(finished?.attempts).toBe(1);
    } finally {
      cleanup();
    }
  });

  it("keeps the worker heartbeat fresh while a long task runs", async () => {
    const { sqlite, cleanup } = createTestDatabase();
    let handlerStarted = false;
    enqueueTask(sqlite, { taskType: "test.long", payload: {} });
    const worker = startWorker({
      sqlite,
      workerId: "test-worker-heartbeat",
      registerSignals: false,
      enableMcpHttpSupervisor: false,
      handlers: {
        "test.long": async () => {
          handlerStarted = true;
          await sleep(220);
        },
      },
      idleMinMs: 5,
      idleMaxMs: 10,
      schedulerIntervalMs: 60 * 60_000,
      heartbeatIntervalMs: 20,
      leaseRenewalIntervalMs: 60_000,
      shutdownDrainMs: 100,
      shutdownHardWaitMs: 3_000,
    });

    try {
      await waitFor(() => handlerStarted);
      await sleep(150);
      const row = sqlite
        .prepare(
          `SELECT worker_heartbeat_at FROM system_maintenance WHERE id = 1`
        )
        .get() as { worker_heartbeat_at: string | null };
      expect(row.worker_heartbeat_at).not.toBeNull();
      const ageMs = Date.now() - Date.parse(row.worker_heartbeat_at ?? "");
      // A loop-only heartbeat would be stale (>150ms) while the handler runs.
      expect(ageMs).toBeLessThan(80);
    } finally {
      await worker.shutdown("test");
      cleanup();
    }
  });
});

describe("source.fetch handler registry and failure finalization", () => {
  it("registers source.fetch and rejects unknown/manual sources", async () => {
    const registry = createTaskHandlerRegistry();
    expect(registry.has("source.fetch")).toBe(true);
    const { sqlite, cleanup } = createTestDatabase();
    try {
      const ctx = (task: BackgroundTask): TaskHandlerContext => ({
        sqlite,
        workerId: "test-worker",
        task,
        isCancelled: () => false,
        reportProgress: () => undefined,
      });

      await expect(
        handleSourceFetch(
          ctx(makeTask("source.fetch", { sourceId: "does-not-exist" }))
        )
      ).rejects.toMatchObject({ code: "SOURCE_NOT_FOUND" });

      insertSource(sqlite, { id: "manual-src", sourceType: "manual" });
      await expect(
        handleSourceFetch(ctx(makeTask("source.fetch", { sourceId: "manual-src" })))
      ).rejects.toBeInstanceOf(NonRetryableTaskError);
    } finally {
      cleanup();
    }
  });
});

describe("orphaned running rows reconciliation", () => {
  it("finalizes source_runs and discovery_scans left running by a crash", () => {
    const { sqlite, cleanup } = createTestDatabase();
    try {
      insertSource(sqlite, { id: "src-reconcile", sourceType: "greenhouse" });
      const now = new Date().toISOString();
      sqlite
        .prepare(
          `INSERT INTO source_runs (
            id, source_id, task_id, started_at, outcome, created_at
          ) VALUES (?, ?, NULL, ?, 'running', ?)`
        )
        .run("run-orphan", "src-reconcile", now, now);
      sqlite
        .prepare(
          `INSERT INTO discovery_scans (
            id, status, queries_run_json, jobs_discovered_count,
            sources_discovered_count, sources_promoted_count, summary_json, created_at
          ) VALUES (?, 'running', '[]', 0, 0, 0, '{}', ?)`
        )
        .run("scan-orphan", now);

      const result = reconcileOrphanedRunningRows(sqlite, { now: new Date() });

      expect(result.sourceRunsFinalized).toBeGreaterThanOrEqual(1);
      expect(result.discoveryScansFinalized).toBeGreaterThanOrEqual(1);
      const run = sqlite
        .prepare(`SELECT outcome, completed_at FROM source_runs WHERE id = ?`)
        .get("run-orphan") as { outcome: string; completed_at: string | null };
      expect(run.outcome).toBe("failed");
      expect(run.completed_at).not.toBeNull();
      const scan = sqlite
        .prepare(`SELECT status, completed_at FROM discovery_scans WHERE id = ?`)
        .get("scan-orphan") as { status: string; completed_at: string | null };
      expect(scan.status).toBe("failed");
      expect(scan.completed_at).not.toBeNull();
    } finally {
      cleanup();
    }
  });
});

describe("operational history retention", () => {
  it("prunes only old terminal rows and unreferenced export files", () => {
    const { sqlite, cleanup } = createTestDatabase();
    const appDataDir = makeTempDir("pjc-retention-");
    try {
      const now = new Date("2026-06-01T00:00:00.000Z");
      const old = new Date(
        now.getTime() - 400 * 24 * 60 * 60_000
      ).toISOString();
      const fresh = now.toISOString();

      const insertTask = (id: string, status: string, when: string) => {
        sqlite
          .prepare(
            `INSERT INTO background_tasks (
              id, task_type, payload_json, status, priority, attempts,
              max_attempts, run_after, created_at, updated_at, completed_at
            ) VALUES (?, 'system.ping', '{}', ?, 0, 0, 4, ?, ?, ?, ?)`
          )
          .run(id, status, when, when, when, when);
      };
      insertTask("task-old", "succeeded", old);
      insertTask("task-new", "succeeded", fresh);
      insertTask("task-queued-old", "queued", old);

      insertSource(sqlite, { id: "src-retention", sourceType: "greenhouse" });
      sqlite
        .prepare(
          `INSERT INTO source_runs (
            id, source_id, started_at, completed_at, outcome, created_at
          ) VALUES ('run-old', 'src-retention', ?, ?, 'succeeded', ?)`
        )
        .run(old, old, old);

      sqlite
        .prepare(
          `INSERT INTO ai_runs (
            id, task_type, provider, model, prompt_version, schema_version,
            input_hash, status, created_at
          ) VALUES ('ai-old', 'job.analyze', 'cli', 'm', 'v1', '1', 'h', 'succeeded', ?)`
        )
        .run(old);

      sqlite
        .prepare(
          `INSERT INTO mcp_tool_runs (id, tool_name, status, created_at)
           VALUES ('mcp-old', 'search_jobs', 'succeeded', ?)`
        )
        .run(old);

      sqlite
        .prepare(
          `INSERT INTO notifications (
            id, kind, title, body, severity, dedupe_key, read_at, created_at
          ) VALUES ('notif-old', 'digest', 'Old', '', 'info', 'old', ?, ?)`
        )
        .run(old, old);
      sqlite
        .prepare(
          `INSERT INTO notifications (
            id, kind, title, body, severity, dedupe_key, created_at
          ) VALUES ('notif-unread-old', 'digest', 'Unread', '', 'info', 'unread', ?)`
        )
        .run(old);

      const exportsDir = path.join(appDataDir, "exports", "resumes");
      fs.mkdirSync(exportsDir, { recursive: true });
      const oldExport = path.join(exportsDir, "old.pdf");
      const newExport = path.join(exportsDir, "new.pdf");
      fs.writeFileSync(oldExport, "old");
      fs.writeFileSync(newExport, "new");
      const oldTime = new Date(now.getTime() - 400 * 24 * 60 * 60_000);
      fs.utimesSync(oldExport, oldTime, oldTime);

      const result = pruneOperationalHistory(sqlite, { now, appDataDir });

      expect(result.backgroundTasksDeleted).toBeGreaterThanOrEqual(1);
      expect(result.sourceRunsDeleted).toBeGreaterThanOrEqual(1);
      expect(result.aiRunsDeleted).toBeGreaterThanOrEqual(1);
      expect(result.mcpToolRunsDeleted).toBeGreaterThanOrEqual(1);
      expect(result.notificationsDeleted).toBe(1);
      expect(result.exportFilesDeleted).toBe(1);

      const remainingTaskIds = (
        sqlite
          .prepare(`SELECT id FROM background_tasks ORDER BY id`)
          .all() as Array<{ id: string }>
      ).map((row) => row.id);
      expect(remainingTaskIds).toContain("task-new");
      expect(remainingTaskIds).toContain("task-queued-old");
      expect(remainingTaskIds).not.toContain("task-old");
      expect(fs.existsSync(oldExport)).toBe(false);
      expect(fs.existsSync(newExport)).toBe(true);
    } finally {
      cleanup();
    }
  });
});

describe("database singleton inode verification", () => {
  it("reopens the live app.sqlite when the file was atomically replaced", () => {
    const tempDir = makeTempDir("pjc-inode-");
    const previousAppDataDir = process.env.APP_DATA_DIR;
    process.env.APP_DATA_DIR = tempDir;
    closeDatabase();
    try {
      const livePath = path.join(tempDir, "database", "app.sqlite");
      const first = getSqlite();
      const firstIdentity = getOpenDatabaseIdentity();
      expect(firstIdentity?.filePath).toBe(path.resolve(livePath));

      // Simulate a restore: a new database file is moved over the live path
      // while a process still holds the old inode.
      const replacementDir = makeTempDir("pjc-inode-replacement-");
      const replacementDbPath = path.join(replacementDir, "app.sqlite");
      const replacement = createTestDatabase({ filePath: replacementDbPath });
      replacement.sqlite
        .prepare(
          `INSERT OR REPLACE INTO profile (id, full_name, created_at, updated_at)
           VALUES (1, 'Replacement Profile', ?, ?)`
        )
        .run(new Date().toISOString(), new Date().toISOString());
      replacement.cleanup();
      fs.renameSync(replacementDbPath, livePath);
      // Drop the stale WAL/SHM of the unlinked pre-restore database so SQLite
      // does not try to replay it against the replacement file.
      fs.rmSync(`${livePath}-wal`, { force: true });
      fs.rmSync(`${livePath}-shm`, { force: true });
      fs.rmSync(`${livePath}-wal`, { force: true });
      fs.rmSync(`${livePath}-shm`, { force: true });

      const reopened = getSqlite();
      const identity = getOpenDatabaseIdentity();
      expect(identity?.ino).not.toBe(firstIdentity?.ino);
      const profile = reopened
        .prepare(`SELECT full_name FROM profile WHERE id = 1`)
        .get() as { full_name: string };
      expect(profile.full_name).toBe("Replacement Profile");
      expect(first.open).toBe(false);
    } finally {
      closeDatabase();
      if (previousAppDataDir === undefined) {
        delete process.env.APP_DATA_DIR;
      } else {
        process.env.APP_DATA_DIR = previousAppDataDir;
      }
    }
  });
});

describe("MCP HTTP supervisor", () => {
  it("starts, suspends for maintenance, resumes, and stops", async () => {
    const { db, cleanup } = createTestDatabase();
    const appDataDir = makeTempDir("pjc-mcp-supervisor-");
    const port = await getFreePort();
    try {
      updateSettings({ mcp: { httpEnabled: false, httpPort: port } }, db);
      const supervisor = createMcpHttpSupervisor({
        resolveDb: () => db,
        serverDb: db,
        appDataDir,
        intervalMs: 60 * 60_000,
        isAvailable: () => true,
        log: () => undefined,
      });

      try {
        await supervisor.tick();
        expect(supervisor.getState().running).toBe(false);

        updateSettings({ mcp: { httpEnabled: true, httpPort: port } }, db);
        await supervisor.tick();
        expect(supervisor.getState().running).toBe(true);
        expect(supervisor.getState().port).toBe(port);

        await supervisor.suspend("maintenance");
        expect(supervisor.getState().running).toBe(false);

        supervisor.resume();
        await supervisor.tick();
        expect(supervisor.getState().running).toBe(true);
      } finally {
        await supervisor.stop();
        expect(supervisor.getState().running).toBe(false);
      }
    } finally {
      cleanup();
    }
  });
});
