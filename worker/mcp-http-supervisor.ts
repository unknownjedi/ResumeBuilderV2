import type { Server } from "node:http";
import { getDb, type AppDatabase } from "../server/db/client";
import { startMcpHttpServer } from "../server/mcp/server";
import { getSettings } from "../server/services/settings";

export const MCP_HTTP_SUPERVISOR_INTERVAL_MS = 5_000;
const MCP_HTTP_STOP_GRACE_MS = 2_000;

type SupervisorLogLevel = "info" | "warn" | "error";

export type SupervisorLogFn = (
  level: SupervisorLogLevel,
  message: string,
  meta?: Record<string, unknown>
) => void;

export interface McpHttpSupervisorOptions {
  /** Resolves the current app database (re-opened singletons are picked up each tick). */
  resolveDb?: () => AppDatabase;
  /** Bind started MCP servers to a specific database instead of the process singleton. */
  serverDb?: AppDatabase;
  appDataDir?: string;
  intervalMs?: number;
  /** Returns false while the worker database is closed (e.g. during maintenance). */
  isAvailable?: () => boolean;
  log?: SupervisorLogFn;
}

export interface McpHttpSupervisorState {
  enabled: boolean;
  running: boolean;
  port: number | null;
  lastFailureSignature: string | null;
}

export interface McpHttpSupervisorHandle {
  tick: () => Promise<void>;
  /**
   * Stops accepting MCP requests immediately (used while the workspace enters
   * maintenance and the database handle is released). Safe to call repeatedly.
   */
  suspend: (reason?: string) => Promise<void>;
  /** Re-enables normal settings-driven supervision after maintenance ends. */
  resume: () => void;
  stop: () => Promise<void>;
  getState: () => McpHttpSupervisorState;
}

function defaultLog(
  level: SupervisorLogLevel,
  message: string,
  meta?: Record<string, unknown>
): void {
  const entry = {
    ts: new Date().toISOString(),
    component: "worker-mcp-http",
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

function getErrorCode(err: unknown): string {
  if (
    err &&
    typeof err === "object" &&
    "code" in err &&
    typeof (err as { code?: unknown }).code === "string"
  ) {
    return (err as { code: string }).code;
  }
  return err instanceof Error ? err.name : "MCP_HTTP_SUPERVISOR_ERROR";
}

function closeHttpServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      // A stuck keep-alive/stream request must not block worker shutdown.
      server.closeAllConnections?.();
      finish();
    }, MCP_HTTP_STOP_GRACE_MS);
    (timer as { unref?: () => void }).unref?.();

    try {
      server.close(() => finish());
      server.closeIdleConnections?.();
    } catch {
      finish();
    }
  });
}

/**
 * Supervises the optional loopback MCP HTTP listener from inside the worker
 * process. It polls settings, starts/stops the listener as `mcp.httpEnabled`
 * changes, restarts it when `mcp.httpPort` changes, and keeps retrying safely
 * (including `EADDRINUSE`) without ever crashing the worker.
 */
export function createMcpHttpSupervisor(
  options: McpHttpSupervisorOptions = {}
): McpHttpSupervisorHandle {
  const resolveDb = options.resolveDb ?? getDb;
  const intervalMs = Math.max(
    1_000,
    Math.floor(options.intervalMs ?? MCP_HTTP_SUPERVISOR_INTERVAL_MS)
  );
  const log = options.log ?? defaultLog;

  let stopped = false;
  let suspended = false;
  let enabled = false;
  let running: { server: Server; port: number } | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let tickInFlight: Promise<void> | null = null;
  let lastFailureSignature: string | null = null;

  const logFailureOnce = (
    signature: string,
    level: SupervisorLogLevel,
    message: string,
    meta?: Record<string, unknown>
  ) => {
    if (lastFailureSignature === signature) return;
    lastFailureSignature = signature;
    log(level, message, meta);
  };

  const stopRunning = async (reason: string): Promise<void> => {
    if (!running) return;
    const active = running;
    running = null;
    await closeHttpServer(active.server);
    log("info", "MCP HTTP server stopped", {
      reason,
      port: active.port,
    });
  };

  const startRunning = async (port: number): Promise<void> => {
    const started = await startMcpHttpServer({
      port,
      ...(options.appDataDir ? { appDataDir: options.appDataDir } : {}),
      ...(options.serverDb ? { db: options.serverDb } : {}),
    });

    if (stopped) {
      await closeHttpServer(started.server);
      return;
    }

    if (suspended) {
      // A maintenance suspend landed while the listener was starting.
      await closeHttpServer(started.server);
      return;
    }

    running = { server: started.server, port: started.port };
    started.server.on("error", (err) => {
      log("error", "MCP HTTP server emitted an error", {
        port: started.port,
        errorCode: getErrorCode(err),
      });
      if (running?.server === started.server) {
        running = null;
      }
      void closeHttpServer(started.server);
    });
    lastFailureSignature = null;
    log("info", "MCP HTTP server listening", {
      host: started.host,
      port: started.port,
    });
  };

  const tick = async (): Promise<void> => {
    if (stopped) return;
    if (tickInFlight) return tickInFlight;

    const run = (async () => {
      // Maintenance pauses the supervisor explicitly before the worker closes
      // its SQLite handle. Never re-read settings / reopen the DB while
      // suspended; the listener must already be closed.
      if (suspended) {
        enabled = false;
        await stopRunning("suspended");
        return;
      }

      if (options.isAvailable && !options.isAvailable()) {
        enabled = false;
        await stopRunning("database_unavailable");
        return;
      }

      let settings: ReturnType<typeof getSettings>;
      try {
        settings = getSettings(resolveDb());
      } catch (err) {
        const code = getErrorCode(err);
        logFailureOnce(
          `settings:${code}`,
          "warn",
          "MCP HTTP supervisor could not read settings; will retry",
          { errorCode: code }
        );
        return;
      }

      const desiredEnabled = settings.mcp.httpEnabled === true;
      const desiredPort = settings.mcp.httpPort;
      enabled = desiredEnabled;

      if (!desiredEnabled) {
        await stopRunning("disabled");
        return;
      }

      if (running && running.port !== desiredPort) {
        await stopRunning("port_changed");
      }

      if (running) return;

      try {
        await startRunning(desiredPort);
      } catch (err) {
        const code = getErrorCode(err);
        if (code === "EADDRINUSE") {
          logFailureOnce(
            `eaddrinuse:${desiredPort}`,
            "warn",
            "MCP HTTP port is already in use; will retry",
            { port: desiredPort, errorCode: code }
          );
        } else {
          logFailureOnce(
            `start:${desiredPort}:${code}`,
            "error",
            "Failed to start MCP HTTP server; will retry",
            { port: desiredPort, errorCode: code }
          );
        }
      }
    })().finally(() => {
      tickInFlight = null;
    });

    tickInFlight = run;
    return run;
  };

  const runTickSafely = (): void => {
    void tick().catch((err) => {
      log("error", "Unexpected MCP HTTP supervisor failure", {
        errorCode: getErrorCode(err),
      });
    });
  };

  timer = setInterval(runTickSafely, intervalMs);
  (timer as { unref?: () => void }).unref?.();
  runTickSafely();

  const suspend = async (reason = "maintenance"): Promise<void> => {
    if (stopped) return;
    suspended = true;
    enabled = false;
    if (tickInFlight) {
      try {
        await tickInFlight;
      } catch {
        // Tick failures are logged by runTickSafely.
      }
    }
    await stopRunning(reason);
  };

  const resume = (): void => {
    if (stopped) return;
    suspended = false;
  };

  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (tickInFlight) {
      try {
        await tickInFlight;
      } catch {
        // Tick failures are logged by runTickSafely.
      }
    }
    await stopRunning("shutdown");
  };

  return {
    tick,
    suspend,
    resume,
    stop,
    getState: () => ({
      enabled,
      running: running !== null,
      port: running?.port ?? null,
      lastFailureSignature,
    }),
  };
}
