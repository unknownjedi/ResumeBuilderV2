import { getSqlite } from "@/server/db/client";
import {
  getLatestEventId,
  getOldestEventId,
  listEventsAfter,
  type TaskEvent,
} from "@/server/events/task-events";
import { logger } from "@/server/logging/logger";
import { validateHostAndOrigin } from "@/server/security/host-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const POLL_INTERVAL_MS = 750;
const HEARTBEAT_INTERVAL_MS = 15_000;

const globalForSse = globalThis as typeof globalThis & {
  __pjcSseCleanups?: Set<() => void>;
  __pjcSseSignalsRegistered?: boolean;
};

function getActiveSseCleanups(): Set<() => void> {
  if (!globalForSse.__pjcSseCleanups) {
    globalForSse.__pjcSseCleanups = new Set();
  }
  if (!globalForSse.__pjcSseSignalsRegistered && typeof process !== "undefined") {
    globalForSse.__pjcSseSignalsRegistered = true;
    const closeAllStreams = () => {
      const cleanups = Array.from(globalForSse.__pjcSseCleanups ?? []);
      for (const fn of cleanups) {
        try {
          fn();
        } catch {
          // Ignore individual cleanup errors during shutdown
        }
      }
    };
    process.once("SIGINT", closeAllStreams);
    process.once("SIGTERM", closeAllStreams);
  }
  return globalForSse.__pjcSseCleanups;
}

function formatSseMessage(
  eventName: string,
  data: unknown,
  id?: number
): string {
  const lines: string[] = [];
  if (id !== undefined) {
    lines.push(`id: ${id}`);
  }
  lines.push(`event: ${eventName}`);
  lines.push(`data: ${JSON.stringify(data)}`);
  return `${lines.join("\n")}\n\n`;
}

export async function GET(req: Request): Promise<Response> {
  const hostCheck = validateHostAndOrigin(req);
  if (!hostCheck.ok) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: { code: hostCheck.code, message: hostCheck.message },
      }),
      {
        status: hostCheck.status,
        headers: { "Content-Type": "application/json" },
      }
    );
  }

  let sqlite = getSqlite();
  const encoder = new TextEncoder();
  // A newly elected leader resumes from the cursor it persisted; the client
  // sends it as a query parameter because EventSource cannot set headers on a
  // fresh connection. The Last-Event-ID header still wins when present.
  const headerLastEventId = req.headers.get("last-event-id")?.trim();
  const queryLastEventId = new URL(req.url).searchParams
    .get("lastEventId")
    ?.trim();
  const rawLastEventId =
    headerLastEventId && headerLastEventId !== ""
      ? headerLastEventId
      : queryLastEventId;

  let pollTimer: NodeJS.Timeout | undefined;
  let heartbeatTimer: NodeJS.Timeout | undefined;
  let closed = false;
  let cleanupRef: (() => void) | undefined;
  const activeCleanups = getActiveSseCleanups();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const cleanup = () => {
        if (closed) return;
        closed = true;
        activeCleanups.delete(cleanup);
        if (pollTimer) clearInterval(pollTimer);
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        req.signal.removeEventListener("abort", onAbort);
        try {
          controller.close();
        } catch {
          // Stream already closed
        }
      };
      cleanupRef = cleanup;
      activeCleanups.add(cleanup);

      const onAbort = () => {
        cleanup();
      };

      req.signal.addEventListener("abort", onAbort, { once: true });

      const enqueueText = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };

      const latestId = getLatestEventId(sqlite);
      const oldestId = getOldestEventId(sqlite);
      let cursor = latestId;

      const emitReset = (reason: string) => {
        const resetCursor =
          sqlite.open ? getLatestEventId(sqlite) : 0;
        cursor = resetCursor;
        enqueueText(
          formatSseMessage(
            "reset",
            { cursor: resetCursor, reason },
            resetCursor
          )
        );
      };

      if (rawLastEventId !== undefined && rawLastEventId !== "") {
        const parsedId = Number(rawLastEventId);
        const isInvalidCursor =
          !Number.isInteger(parsedId) ||
          parsedId < 0 ||
          parsedId > latestId ||
          (oldestId !== null && parsedId < oldestId - 1) ||
          (oldestId === null && parsedId < latestId);

        if (isInvalidCursor) {
          cursor = latestId;
          enqueueText(
            formatSseMessage(
              "reset",
              { cursor: latestId, reason: "cursor_pruned" },
              latestId
            )
          );
        } else {
          cursor = parsedId;
          const missed = listEventsAfter(sqlite, cursor, 500);
          for (const ev of missed) {
            enqueueText(formatSseMessage(ev.eventType, ev, ev.id));
            cursor = ev.id;
          }
          enqueueText(
            formatSseMessage("ready", { cursor }, cursor)
          );
        }
      } else {
        cursor = latestId;
        enqueueText(formatSseMessage("ready", { cursor: latestId }, latestId));
      }

      let polling = false;
      let pollFailures = 0;
      pollTimer = setInterval(() => {
        if (closed || polling) return;
        polling = true;
        try {
          // Restore/reset closes and replaces the process database handle. Do
          // not keep polling a closed handle: tell the client to re-sync and
          // end the stream so EventSource reconnects against the new database.
          if (!sqlite.open) {
            enqueueText(
              formatSseMessage(
                "reset",
                { cursor: 0, reason: "database_closed" },
                0
              )
            );
            cleanup();
            return;
          }
          const liveSqlite = getSqlite();
          if (liveSqlite !== sqlite) {
            sqlite = liveSqlite;
            emitReset("database_replaced");
            return;
          }

          const events: TaskEvent[] = listEventsAfter(sqlite, cursor, 200);
          pollFailures = 0;

          // Retention pruning may delete events a connected client has not
          // consumed yet. If the first retained event skips sequence numbers,
          // signal a reset instead of silently dropping the gap.
          if (events.length > 0 && events[0].id > cursor + 1) {
            emitReset("events_pruned");
            return;
          }

          for (const ev of events) {
            enqueueText(formatSseMessage(ev.eventType, ev, ev.id));
            cursor = ev.id;
          }

          if (events.length === 0) {
            const oldest = getOldestEventId(sqlite);
            if (oldest === null && cursor < getLatestEventId(sqlite)) {
              emitReset("events_pruned");
            }
          }
        } catch (err) {
          pollFailures += 1;
          logger.warn("sse.poll_error", "Error polling task_events stream.", {
            errorCode: "SSE_POLL_ERROR",
            meta: {
              reason: err instanceof Error ? err.message : "unknown",
              consecutiveFailures: pollFailures,
            },
          });

          // A transient failure may just be a handle that was replaced under
          // us; reopen and re-arm the cursor. Persistent failures end the
          // stream so EventSource reconnects instead of the UI staying
          // "connected" to a dead poller.
          try {
            const recoveredSqlite = getSqlite();
            if (recoveredSqlite !== sqlite && recoveredSqlite.open) {
              sqlite = recoveredSqlite;
              emitReset("database_replaced");
              pollFailures = 0;
              return;
            }
          } catch {
            // Recovery failed; fall through to the failure threshold.
          }
          if (pollFailures >= 3) {
            emitReset("poll_failed");
            cleanup();
          }
        } finally {
          polling = false;
        }
      }, POLL_INTERVAL_MS);

      heartbeatTimer = setInterval(() => {
        enqueueText(": heartbeat\n\n");
      }, HEARTBEAT_INTERVAL_MS);

      pollTimer.unref?.();
      heartbeatTimer.unref?.();

      if (req.signal.aborted) {
        cleanup();
      }
    },
    cancel() {
      cleanupRef?.();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
