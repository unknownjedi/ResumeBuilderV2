import os from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import {
  createTestDatabase,
  ensureDatabaseInitialized,
  reconcileStaleMaintenanceState,
} from "@/server/db/client";
import {
  claimNextTask,
  completeTaskFailure,
  enqueueTask,
  getTaskById,
  requestCancellation,
} from "@/server/queue/task-queue";
import { getMaintenanceRecord } from "@/server/services/maintenance";

const openDatabases: Array<{ cleanup: () => void }> = [];

function makeDatabase() {
  const created = createTestDatabase();
  openDatabases.push(created);
  return created;
}

afterEach(() => {
  while (openDatabases.length > 0) {
    openDatabases.pop()?.cleanup();
  }
});

function writeMaintenanceRow(
  sqlite: ReturnType<typeof createTestDatabase>["sqlite"],
  input: {
    state: string;
    updatedAt: string;
    journal: Record<string, unknown> | null;
  }
): void {
  sqlite
    .prepare(
      `UPDATE system_maintenance
       SET state = ?,
           request_id = 'request-1',
           request_type = 'restore',
           requested_at = ?,
           journal_json = ?,
           updated_at = ?
       WHERE id = 1`
    )
    .run(
      input.state,
      input.updatedAt,
      input.journal === null ? null : JSON.stringify(input.journal),
      input.updatedAt
    );
}

describe("BUG-098 stale maintenance recovery", () => {
  it("resets an abandoned restore left by a dead owner process on startup", () => {
    const { sqlite } = makeDatabase();
    const oldIso = new Date(Date.now() - 60_000).toISOString();
    writeMaintenanceRow(sqlite, {
      state: "restoring",
      updatedAt: oldIso,
      journal: {
        phase: "restoring",
        ownerPid: 2_147_483_646, // effectively never alive
        ownerHostname: os.hostname(),
      },
    });

    ensureDatabaseInitialized(sqlite);

    const record = getMaintenanceRecord(sqlite);
    expect(record.state).toBe("normal");
    expect(record.requestId).toBeNull();
    expect(record.journalJson).toContain("stale_maintenance_recovered");
  });

  it("does not clobber maintenance owned by the live process", () => {
    const { sqlite } = makeDatabase();
    writeMaintenanceRow(sqlite, {
      state: "resetting",
      updatedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      journal: {
        phase: "resetting",
        ownerPid: process.pid,
        ownerHostname: os.hostname(),
      },
    });

    expect(reconcileStaleMaintenanceState(sqlite)).toBe(false);
    expect(getMaintenanceRecord(sqlite).state).toBe("resetting");
  });

  it("uses an age threshold for legacy rows without owner metadata", () => {
    const { sqlite } = makeDatabase();
    writeMaintenanceRow(sqlite, {
      state: "quiescing",
      updatedAt: new Date(Date.now() - 11 * 60 * 1000).toISOString(),
      journal: { phase: "quiescing" },
    });
    expect(reconcileStaleMaintenanceState(sqlite)).toBe(true);
    expect(getMaintenanceRecord(sqlite).state).toBe("normal");

    writeMaintenanceRow(sqlite, {
      state: "restoring",
      updatedAt: new Date().toISOString(),
      journal: { phase: "restoring" },
    });
    expect(reconcileStaleMaintenanceState(sqlite)).toBe(false);
    expect(getMaintenanceRecord(sqlite).state).toBe("restoring");
  });
});

describe("BUG-102 maintenance request vs worker claim", () => {
  it("refuses to claim work once maintenance is quiescing", () => {
    const { sqlite } = makeDatabase();
    const { task } = enqueueTask(sqlite, { taskType: "system.ping" });

    sqlite
      .prepare(
        `UPDATE system_maintenance SET state = 'quiescing', updated_at = ? WHERE id = 1`
      )
      .run(new Date().toISOString());

    expect(claimNextTask(sqlite, "worker-a")).toBeNull();
    const stillQueued = getTaskById(sqlite, task.id);
    expect(stillQueued?.status).toBe("queued");
    expect(stillQueued?.attempts).toBe(0);

    sqlite
      .prepare(
        `UPDATE system_maintenance SET state = 'normal', updated_at = ? WHERE id = 1`
      )
      .run(new Date().toISOString());

    const claimed = claimNextTask(sqlite, "worker-a");
    expect(claimed?.id).toBe(task.id);
    expect(claimed?.attempts).toBe(1);
  });
});

describe("BUG-163 cancellation survives a failed attempt", () => {
  it("finalizes a cancelled running task as cancelled instead of requeueing it", () => {
    const { sqlite } = makeDatabase();
    const { task } = enqueueTask(sqlite, { taskType: "system.ping" });
    const claimed = claimNextTask(sqlite, "worker-a");
    expect(claimed?.id).toBe(task.id);

    const cancelled = requestCancellation(sqlite, task.id);
    expect(cancelled?.status).toBe("running");
    expect(cancelled?.cancelRequestedAt).not.toBeNull();

    const failed = completeTaskFailure(sqlite, task.id, "worker-a", {
      errorCode: "TRANSIENT",
      errorMessage: "Temporary failure",
      retryable: true,
    });

    expect(failed?.status).toBe("cancelled");
    expect(failed?.cancelRequestedAt).not.toBeNull();
    expect(claimNextTask(sqlite, "worker-b")).toBeNull();
  });

  it("skips and finalizes legacy queued rows that still carry a cancel marker", () => {
    const { sqlite } = makeDatabase();
    const { task } = enqueueTask(sqlite, { taskType: "system.ping" });
    sqlite
      .prepare(
        `UPDATE background_tasks SET cancel_requested_at = ?, updated_at = ? WHERE id = ?`
      )
      .run(new Date().toISOString(), new Date().toISOString(), task.id);

    expect(claimNextTask(sqlite, "worker-a")).toBeNull();
    const row = getTaskById(sqlite, task.id);
    expect(row?.status).toBe("cancelled");
    expect(row?.attempts).toBe(0);
  });
});
