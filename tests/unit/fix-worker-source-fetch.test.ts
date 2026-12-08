import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import type { BackgroundTask } from "@/server/queue/task-queue";

const connectorState = vi.hoisted(() => ({
  fetchJobs: [] as Array<Record<string, unknown>>,
  completeSnapshot: true,
}));

vi.mock("@/server/connectors/index", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/server/connectors/index")>();
  const fakeConnector = {
    async validate() {
      return { valid: true };
    },
    async fetch() {
      return {
        jobs: connectorState.fetchJobs,
        fetchedAt: new Date().toISOString(),
        isCompleteSnapshot: connectorState.completeSnapshot,
        nextCursor: undefined,
      };
    },
    normalize(jobs: unknown[]) {
      return jobs;
    },
  };
  return {
    ...actual,
    getConnectorForSourceType: () => fakeConnector,
  };
});

const { handleSourceFetch } = await import("@/worker/handlers/index");

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

function insertGreenhouseSource(
  sqlite: ReturnType<typeof createTestDatabase>["sqlite"]
): void {
  const now = new Date().toISOString();
  sqlite
    .prepare(
      `INSERT INTO job_sources (
        id, source_type, display_name, source_identifier, config_json,
        enabled, refresh_interval_minutes, health_state,
        consecutive_failures, origin, approval_status, created_at, updated_at
      ) VALUES ('src-158', 'greenhouse', '158 Source', 'board-158', '{}',
        1, 60, 'healthy', 0, 'manual', 'approved', ?, ?)`
    )
    .run(now, now);
}

function makeTask(): BackgroundTask {
  return {
    id: "task-158",
    taskType: "source.fetch",
    payloadJson: JSON.stringify({ sourceId: "src-158" }),
  } as unknown as BackgroundTask;
}

describe("source.fetch post-ingest bookkeeping", () => {
  it("does not fail or auto-disable the source when bookkeeping throws after a committed ingest", async () => {
    const { sqlite, cleanup } = createTestDatabase();
    cleanups.push(cleanup);
    insertGreenhouseSource(sqlite);

    let progressCalls = 0;
    const result = await handleSourceFetch({
      sqlite,
      workerId: "test-158",
      task: makeTask(),
      isCancelled: () => false,
      reportProgress: (progress) => {
        progressCalls += 1;
        // Fail the post-ingest completion write, exactly the old failure mode
        // that marked healthy sources failed/disabled.
        if (progress.stage === "completed") {
          throw new Error("SQLITE_BUSY: simulated bookkeeping failure");
        }
      },
    });

    expect(progressCalls).toBeGreaterThan(0);
    expect(result?.resultSummary).toMatchObject({
      sourceId: "src-158",
      outcome: "succeeded",
    });

    const source = sqlite
      .prepare(
        `SELECT consecutive_failures, health_state, last_error_code
         FROM job_sources WHERE id = 'src-158'`
      )
      .get() as {
      consecutive_failures: number;
      health_state: string;
      last_error_code: string | null;
    };
    expect(source.consecutive_failures).toBe(0);
    expect(source.health_state).toBe("healthy");
    expect(source.last_error_code).toBeNull();

    const run = sqlite
      .prepare(
        `SELECT outcome, completed_at FROM source_runs
         WHERE source_id = 'src-158' ORDER BY started_at DESC LIMIT 1`
      )
      .get() as { outcome: string; completed_at: string | null };
    expect(run.outcome).toBe("succeeded");
    expect(run.completed_at).not.toBeNull();
  });

  it("still records a pre-ingest fetch failure and finalizes the run", async () => {
    const { sqlite, cleanup } = createTestDatabase();
    cleanups.push(cleanup);
    insertGreenhouseSource(sqlite);
    connectorState.completeSnapshot = false;

    // Force a connector failure before the ingest transaction.
    const failingConnector = vi.fn(async () => {
      throw new Error("FETCH_FAILED");
    });
    const connectors = await import("@/server/connectors/index");
    vi.spyOn(connectors, "getConnectorForSourceType").mockImplementation(
      failingConnector as unknown as typeof connectors.getConnectorForSourceType
    );

    try {
      await expect(
        handleSourceFetch({
          sqlite,
          workerId: "test-158-fail",
          task: makeTask(),
          isCancelled: () => false,
          reportProgress: () => undefined,
        })
      ).rejects.toBeTruthy();

      const run = sqlite
        .prepare(
          `SELECT outcome, completed_at FROM source_runs
           WHERE source_id = 'src-158' ORDER BY started_at DESC LIMIT 1`
        )
        .get() as { outcome: string; completed_at: string | null };
      expect(run.outcome).not.toBe("running");
      expect(run.completed_at).not.toBeNull();
    } finally {
      vi.restoreAllMocks();
      connectorState.completeSnapshot = true;
    }
  });
});
