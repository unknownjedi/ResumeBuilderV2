import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET } from "@/app/api/events/route";
import { closeDatabase, getSqlite } from "@/server/db/client";
import { emitTaskEvent, pruneOldEvents } from "@/server/events/task-events";
import { enqueueTask } from "@/server/queue/task-queue";

let dataDir: string | null = null;
let previousAppDataDir: string | undefined;

beforeEach(() => {
  previousAppDataDir = process.env.APP_DATA_DIR;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "pjc-fix-platform-events-"));
  process.env.APP_DATA_DIR = dataDir;
  closeDatabase();
});

afterEach(() => {
  closeDatabase();
  if (previousAppDataDir === undefined) {
    delete process.env.APP_DATA_DIR;
  } else {
    process.env.APP_DATA_DIR = previousAppDataDir;
  }
  if (dataDir && fs.existsSync(dataDir)) {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  dataDir = null;
});

function closeStream(
  controller: AbortController,
  reader: ReadableStreamDefaultReader<Uint8Array>
): void {
  controller.abort();
  void reader.cancel().catch(() => undefined);
}

async function openStreamAsync(): Promise<{
  controller: AbortController;
  reader: ReadableStreamDefaultReader<Uint8Array>;
}> {
  const controller = new AbortController();
  const request = new Request("http://127.0.0.1:3000/api/events", {
    method: "GET",
    headers: { host: "127.0.0.1:3000" },
    signal: controller.signal,
  });
  const response = await GET(request);
  if (!response.body) {
    throw new Error("expected an SSE body");
  }
  return { controller, reader: response.body.getReader() };
}

async function readUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  predicate: (text: string) => boolean,
  timeoutMs = 5_000
): Promise<{ text: string; done: boolean }> {
  const decoder = new TextDecoder();
  let text = "";
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const remaining = deadline - Date.now();
    const outcome = await Promise.race([
      reader.read(),
      new Promise<{ timeout: true }>((resolve) => {
        setTimeout(() => resolve({ timeout: true }), remaining).unref?.();
      }),
    ]);

    if ("timeout" in outcome) {
      break;
    }
    if (outcome.done) {
      return { text, done: true };
    }
    text += decoder.decode(outcome.value, { stream: true });
    if (predicate(text)) {
      return { text, done: false };
    }
  }

  return { text, done: false };
}

describe("BUG-162 SSE streams drop closed database handles", () => {
  it("emits a reset and ends the stream instead of polling a closed handle", async () => {
    const { controller, reader } = await openStreamAsync();
    try {
      const initial = await readUntil(reader, (text) =>
        text.includes("event: ready")
      );
      expect(initial.text).toContain("event: ready");

      // Simulates restore/reset closing the process singleton in this process.
      closeDatabase();

      const afterClose = await readUntil(
        reader,
        (text) => text.includes("event: reset"),
        4_000
      );
      expect(afterClose.text).toContain("event: reset");
      expect(afterClose.text).toContain("database_closed");
    } finally {
      closeStream(controller, reader);
    }
  });
});

describe("BUG-165 retention pruning signals a reset to live clients", () => {
  it("emits reset when pruning removed events the client had not consumed", async () => {
    const { controller, reader } = await openStreamAsync();
    try {
      const initial = await readUntil(reader, (text) =>
        text.includes("event: ready")
      );
      expect(initial.text).toContain("event: ready");

      const sqlite = getSqlite();
      const nowIso = new Date().toISOString();
      const { task } = enqueueTask(sqlite, { taskType: "system.ping" });
      for (let i = 0; i < 5; i += 1) {
        emitTaskEvent(sqlite, {
          taskId: task.id,
          taskType: "system.ping",
          eventType: "task.queued",
          status: "queued",
          occurredAt: nowIso,
        });
      }

      // Keep only the newest event; the connected stream's cursor (0) now has a
      // gap that must produce a reset rather than a silent skip.
      pruneOldEvents(sqlite, { maxCount: 1 });

      const afterPrune = await readUntil(
        reader,
        (text) => text.includes("event: reset"),
        4_000
      );
      expect(afterPrune.text).toContain("event: reset");
      expect(afterPrune.text).toContain("events_pruned");
      expect(afterPrune.text).not.toContain("event: task.queued");
    } finally {
      closeStream(controller, reader);
    }
  });
});
