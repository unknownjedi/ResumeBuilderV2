import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import {
  enqueueTask,
  getTaskById,
} from "@/server/queue/task-queue";

// Simulate transient SQLite failures (SQLITE_BUSY/SQLITE_FULL/IO) on the
// completion writes. These used to reject runLoop, which Node treats as an
// unhandled rejection and kills the whole worker process.
vi.mock("@/server/queue/task-queue", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/server/queue/task-queue")>();
  return {
    ...actual,
    completeTaskSuccess: () => {
      throw new Error("SQLITE_BUSY: simulated completion failure");
    },
    completeTaskFailure: () => {
      throw new Error("SQLITE_BUSY: simulated failure bookkeeping failure");
    },
    markTaskCancelled: () => {
      throw new Error("SQLITE_BUSY: simulated cancellation failure");
    },
  };
});

const { startWorker } = await import("@/worker/index");

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

describe("worker loop bookkeeping failures", () => {
  it("survives throwing completion writes and keeps processing tasks", async () => {
    const { sqlite, cleanup } = createTestDatabase();
    cleanups.push(cleanup);

    const first = enqueueTask(sqlite, {
      taskType: "test.complete",
      payload: {},
    });
    let handled = 0;
    const worker = startWorker({
      sqlite,
      workerId: "test-bookkeeping",
      registerSignals: false,
      enableMcpHttpSupervisor: false,
      handlers: {
        "test.complete": async () => {
          handled += 1;
        },
      },
      idleMinMs: 5,
      idleMaxMs: 10,
      schedulerIntervalMs: 60 * 60_000,
      heartbeatIntervalMs: 50,
      leaseRenewalIntervalMs: 60_000,
      shutdownDrainMs: 50,
      shutdownHardWaitMs: 2_000,
    });

    try {
      // First completion write throws; the loop must still claim more work.
      await vi.waitFor(() => expect(handled).toBe(1), { timeout: 2_000 });
      expect(getTaskById(sqlite, first.task.id)?.status).toBe("running");

      enqueueTask(sqlite, { taskType: "test.complete", payload: {} });
      await vi.waitFor(() => expect(handled).toBe(2), { timeout: 2_000 });

      // runLoop must not have rejected; shutdown resolves normally.
      await worker.shutdown("test");
      await worker.done;
    } finally {
      cleanup();
    }
  });
});
