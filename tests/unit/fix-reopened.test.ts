import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Readable, Writable } from "node:stream";
import { createTestDatabase } from "@/server/db/client";
import { createMcpServer } from "@/server/mcp/server";
import {
  markNotificationRead,
  refreshNotifications,
} from "@/server/services/notifications";
import { ingestManualJob, setUserJobState } from "@/server/services/jobs";
import { createSearchProfile } from "@/server/services/search-profiles";
import { runBoundedProcess } from "@/server/security/bounded-process";
import { parseAndValidateStructuredOutput } from "@/server/ai/providers/json-extract";
import {
  isReloadPayloadStale,
  isResumeListRefreshEvent,
} from "@/features/resume-builder/save-utils";
import { pruneOperationalHistory } from "../../worker/retention";
import { z } from "zod";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const NOW = new Date("2026-05-01T10:00:00.000Z");
const DAY_MS = 86_400_000;

const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.useRealTimers();
  while (cleanups.length > 0) cleanups.pop()?.();
});

// ---------------------------------------------------------------------------
// BUG-175: `npm run mcp` crashed on module load because `path` was never
// imported. Importing the module executes the top-level argv guard.
// ---------------------------------------------------------------------------
describe("BUG-175 MCP stdio entrypoint", () => {
  it("loads without a ReferenceError and guards direct invocation", async () => {
    const previousArgv1 = process.argv[1];
    // A non-matching argv[1] still evaluates `path.resolve(process.argv[1])`
    // at module scope (where the missing import used to throw) without
    // starting the stdio server.
    process.argv[1] = path.join(REPO_ROOT, "scripts/not-the-entrypoint.mjs");
    try {
      // A missing `node:path` import throws ReferenceError during evaluation,
      // before any MCP transport starts.
      const mod = await import(
        // @ts-expect-error - plain ESM helper module has no type declarations
        "../../scripts/mcp-server.mjs"
      );
      expect(typeof mod).toBe("object");
    } finally {
      process.argv[1] = previousArgv1;
    }
  });

  it("uses an explicit node:path import", () => {
    const source = fs.readFileSync(
      path.join(REPO_ROOT, "scripts/mcp-server.mjs"),
      "utf8"
    );
    expect(source).toMatch(/import\s+path\s+from\s+"node:path"/);
  });
});

// ---------------------------------------------------------------------------
// BUG-176: collectBalancedJsonCandidates was O(n^2) on truncated output.
// ---------------------------------------------------------------------------
describe("BUG-176 JSON candidate scanning is linear", () => {
  const answerSchema = z.object({ answer: z.string() });

  it("does not stall on a large truncated transcript with many open brackets", () => {
    const raw = `${"[".repeat(100_000)}${"{".repeat(20_000)}{"answer":"never closed"`;
    const startedAt = performance.now();
    expect(() => parseAndValidateStructuredOutput(raw, answerSchema)).toThrow(
      /schema validation/
    );
    const elapsedMs = performance.now() - startedAt;
    // The previous per-bracket implementation took seconds here; a linear scan
    // should finish in a few milliseconds.
    expect(elapsedMs).toBeLessThan(500);
  });

  it("still finds a payload that follows an unbalanced fragment", () => {
    const raw = [
      "agent log { not json",
      'stray closer ] ignored',
      '{"answer":"recovered"}',
    ].join("\n");
    expect(parseAndValidateStructuredOutput(raw, answerSchema).data.answer).toBe(
      "recovered"
    );
  });

  it("prefers the outermost balanced object", () => {
    const raw = 'prefix {"answer":"outer","nested":{"answer":"inner"}} suffix';
    expect(parseAndValidateStructuredOutput(raw, answerSchema).data.answer).toBe(
      "outer"
    );
  });
});

// ---------------------------------------------------------------------------
// BUG-177: retention deleted read notifications, then refresh re-inserted
// them as unread.
// ---------------------------------------------------------------------------
describe("BUG-177 notification read state survives retention", () => {
  it("re-creates a still-applicable alert as already read", () => {
    const { db, sqlite, cleanup } = createTestDatabase();
    cleanups.push(cleanup);
    const nowIso = NOW.toISOString();

    sqlite
      .prepare(
        `INSERT INTO job_sources (
           id, source_type, display_name, config_json, enabled, health_state,
           consecutive_failures, created_at, updated_at
         ) VALUES ('src-1', 'rss', 'Broken Feed', '{}', 1, 'failing', 3, ?, ?)`
      )
      .run(nowIso, nowIso);

    const first = refreshNotifications({ db, sqlite, now: NOW });
    expect(first.inserted).toBe(1);

    const row = sqlite
      .prepare(`SELECT id, dedupe_key FROM notifications`)
      .get() as { id: string; dedupe_key: string };
    expect(row.dedupe_key).toBe("source_failure:src-1");
    expect(markNotificationRead(row.id, { db, sqlite, now: NOW })).not.toBeNull();
    expect(
      sqlite
        .prepare(`SELECT COUNT(*) AS n FROM notifications WHERE read_at IS NULL`)
        .get()
    ).toEqual({ n: 0 });

    // 31 days later the read row is past the retention window and is pruned.
    const later = new Date(NOW.getTime() + 31 * DAY_MS);
    const pruned = pruneOperationalHistory(sqlite, { now: later });
    expect(pruned.notificationsDeleted).toBe(1);
    expect(
      sqlite.prepare(`SELECT COUNT(*) AS n FROM notifications`).get()
    ).toEqual({ n: 0 });

    // The condition still applies, so refresh recreates the row — but it must
    // stay read instead of resurfacing as a "new" alert.
    const second = refreshNotifications({ db, sqlite, now: later });
    expect(second.inserted).toBe(1);
    expect(second.unreadTotal).toBe(0);
    const recreated = sqlite
      .prepare(`SELECT read_at FROM notifications WHERE dedupe_key = ?`)
      .get("source_failure:src-1") as { read_at: string | null };
    expect(recreated.read_at).not.toBeNull();
  });

  it("forgets the receipt once the condition stops applying", () => {
    const { db, sqlite, cleanup } = createTestDatabase();
    cleanups.push(cleanup);
    const nowIso = NOW.toISOString();
    sqlite
      .prepare(
        `INSERT INTO job_sources (
           id, source_type, display_name, config_json, enabled, health_state,
           consecutive_failures, created_at, updated_at
         ) VALUES ('src-1', 'rss', 'Broken Feed', '{}', 1, 'failing', 3, ?, ?)`
      )
      .run(nowIso, nowIso);
    refreshNotifications({ db, sqlite, now: NOW });
    const row = sqlite
      .prepare(`SELECT id FROM notifications`)
      .get() as { id: string };
    markNotificationRead(row.id, { db, sqlite, now: NOW });

    // Source recovers: the alert is retracted and its receipt removed.
    sqlite
      .prepare(
        `UPDATE job_sources SET health_state = 'healthy', consecutive_failures = 0 WHERE id = 'src-1'`
      )
      .run();
    const retracted = refreshNotifications({ db, sqlite, now: NOW });
    expect(retracted.retracted).toBe(1);
    expect(
      sqlite.prepare(`SELECT COUNT(*) AS n FROM notification_receipts`).get()
    ).toEqual({ n: 0 });

    // If it fails again the alert is genuinely new and unread.
    sqlite
      .prepare(
        `UPDATE job_sources SET health_state = 'failing', consecutive_failures = 2 WHERE id = 'src-1'`
      )
      .run();
    const again = refreshNotifications({ db, sqlite, now: NOW });
    expect(again.inserted).toBe(1);
    expect(again.unreadTotal).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// BUG-037 / BUG-084: UI event filtering and stale reload application.
// ---------------------------------------------------------------------------
describe("BUG-037 resume list event filtering", () => {
  it("ignores unrelated resource.updated events", () => {
    expect(isResumeListRefreshEvent({ resourceType: undefined, taskType: "source.fetch" })).toBe(
      false
    );
    expect(isResumeListRefreshEvent({ resourceType: "job", taskType: "discovery.scan" })).toBe(
      false
    );
    expect(isResumeListRefreshEvent({ resourceType: "application" })).toBe(false);
  });

  it("reacts to resume resources and resume tasks", () => {
    expect(isResumeListRefreshEvent({ resourceType: "resume" })).toBe(true);
    expect(isResumeListRefreshEvent({ taskType: "resume.generate" })).toBe(true);
    expect(isResumeListRefreshEvent({ taskType: "document.export" })).toBe(true);
  });
});

describe("BUG-084 stale reload guard", () => {
  const base = {
    startedEditEpoch: 1,
    currentEditEpoch: 1,
    startedSaveSequence: 2,
    currentSaveSequence: 2,
    isDirty: false,
    allowWhileDirty: false,
  };

  it("applies a reload when nothing changed", () => {
    expect(isReloadPayloadStale(base)).toBe(false);
  });

  it("discards a reload overtaken by a local edit", () => {
    expect(isReloadPayloadStale({ ...base, currentEditEpoch: 2 })).toBe(true);
  });

  it("discards a reload overtaken by a newer save", () => {
    expect(isReloadPayloadStale({ ...base, currentSaveSequence: 3 })).toBe(true);
  });

  it("discards a reload while the buffer is dirty unless explicitly requested", () => {
    expect(isReloadPayloadStale({ ...base, isDirty: true })).toBe(true);
    expect(
      isReloadPayloadStale({ ...base, isDirty: true, allowWhileDirty: true })
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// BUG-041: subprocess timeouts must escalate to SIGKILL.
// ---------------------------------------------------------------------------
function fakeChild(): {
  child: {
    stdout: Readable;
    stderr: Readable;
    stdin: Writable;
    kill: (signal?: string) => boolean;
    on: (event: string, cb: (...args: unknown[]) => void) => unknown;
  };
  signals: string[];
} {
  const signals: string[] = [];
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const child = {
    stdout: new Readable({ read() {} }),
    stderr: new Readable({ read() {} }),
    stdin: new Writable({ write(_c, _e, cb) { cb(); } }),
    kill(signal?: string) {
      signals.push(signal ?? "SIGTERM");
      return true;
    },
    on(event: string, cb: (...args: unknown[]) => void) {
      const list = listeners.get(event) ?? [];
      list.push(cb);
      listeners.set(event, list);
      return child;
    },
  };
  return { child: child as never, signals };
}

describe("BUG-041 bounded process kill escalation", () => {
  it("sends SIGKILL when the child ignores SIGTERM and settles anyway", async () => {
    const { child, signals } = fakeChild();
    const result = await runBoundedProcess({
      executable: "stuck-cli",
      args: [],
      timeoutMs: 10,
      killGraceMs: 15,
      settleGraceMs: 15,
      spawnImpl: (() => child) as never,
    });
    expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBeNull();
  });

  it("escalates on abort as well", async () => {
    const { child, signals } = fakeChild();
    const controller = new AbortController();
    const pending = runBoundedProcess({
      executable: "stuck-cli",
      args: [],
      timeoutMs: 5_000,
      killGraceMs: 10,
      settleGraceMs: 10,
      signal: controller.signal,
      spawnImpl: (() => child) as never,
    });
    controller.abort();
    const result = await pending;
    expect(result.cancelled).toBe(true);
    expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
  });
});

// ---------------------------------------------------------------------------
// BUG-150: MCP job resource hydrated without a search profile.
// ---------------------------------------------------------------------------
describe("BUG-150 MCP job resource uses the effective search profile", () => {
  it("returns the effective profile's user state, not another profile's", async () => {
    const { db, sqlite, cleanup } = createTestDatabase();
    cleanups.push(cleanup);

    const older = createSearchProfile(
      { name: "Older Profile", targetTitles: ["Engineer"] },
      db
    );
    const newer = createSearchProfile(
      { name: "Newer Profile", targetTitles: ["Engineer"] },
      db
    );
    // Ensure the older profile sorts first (effective default).
    sqlite
      .prepare(`UPDATE search_profiles SET created_at = ? WHERE id = ?`)
      .run("2026-01-01T00:00:00.000Z", older.id);
    sqlite
      .prepare(`UPDATE search_profiles SET created_at = ? WHERE id = ?`)
      .run("2026-02-01T00:00:00.000Z", newer.id);

    const ingested = await ingestManualJob(
      {
        title: "MCP Resource Engineer",
        companyName: "Resource Co",
        descriptionText: "TypeScript services.",
        url: "https://resource.example/jobs/1",
      },
      db,
      sqlite
    );
    const jobId = ingested.job!.id;

    // Insert the *other* profile's state first so an unqualified lookup would
    // return it.
    setUserJobState(
      { jobId, searchProfileId: newer.id, state: "saved" },
      db
    );
    setUserJobState(
      { jobId, searchProfileId: older.id, state: "dismissed" },
      db
    );

    const server = createMcpServer({ db, sqlite });
    const client = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);
    try {
      const read = await client.readResource({ uri: `pjc://jobs/${jobId}` });
      const content = read.contents[0];
      const text = content && "text" in content ? content.text : undefined;
      expect(typeof text).toBe("string");
      const detail = JSON.parse(text as string) as {
        userJobState?: { searchProfileId?: string; discoveryState?: string };
      };
      expect(detail.userJobState?.searchProfileId).toBe(older.id);
      expect(detail.userJobState?.discoveryState).toBe("dismissed");
    } finally {
      await client.close();
      await server.close();
    }
  });
});

