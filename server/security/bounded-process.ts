import { spawn } from "node:child_process";

/**
 * Bounded child-process execution with a hard kill escalation.
 *
 * `execFile({ timeout })` only sends a single SIGTERM, and a CLI that ignores
 * (or delays) SIGTERM keeps the promise pending forever: the HTTP request, the
 * worker task and its temp directory leak. This helper always escalates to
 * SIGKILL after a grace window, capures bounded output, and settles even if the
 * child's stdio never closes.
 */
export interface BoundedProcessOptions {
  executable: string;
  args: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  /** Per-stream capture cap; extra output is dropped (never buffered). */
  maxBufferBytes?: number;
  /** How long to wait for a graceful exit before SIGKILL. */
  killGraceMs?: number;
  /** Extra time after SIGKILL before the call is force-settled. */
  settleGraceMs?: number;
  signal?: AbortSignal;
  /** Test seam: defaults to `child_process.spawn`. */
  spawnImpl?: typeof spawn;
}

export interface BoundedProcessResult {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  cancelled: boolean;
  stdout: string;
  stderr: string;
  errorCode: string | null;
}

const DEFAULT_MAX_BUFFER_BYTES = 8 * 1024 * 1024;
const DEFAULT_KILL_GRACE_MS = 2_000;
const DEFAULT_SETTLE_GRACE_MS = 2_000;

export function runBoundedProcess(
  options: BoundedProcessOptions
): Promise<BoundedProcessResult> {
  const spawnImpl = options.spawnImpl ?? spawn;
  const maxBufferBytes = options.maxBufferBytes ?? DEFAULT_MAX_BUFFER_BYTES;
  const killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
  const settleGraceMs = options.settleGraceMs ?? DEFAULT_SETTLE_GRACE_MS;

  return new Promise((resolve) => {
    if (options.signal?.aborted) {
      resolve({
        exitCode: null,
        signal: null,
        timedOut: false,
        cancelled: true,
        stdout: "",
        stderr: "",
        errorCode: null,
      });
      return;
    }

    let child: ReturnType<typeof spawn>;
    try {
      child = spawnImpl(options.executable, options.args, {
        cwd: options.cwd,
        env: options.env,
        windowsHide: true,
        // `.cmd`/`.bat` shims (e.g. npm-installed CLIs on Windows) can only be
        // launched through the shell; arguments are still passed as an array so
        // no user text is interpolated into a command line.
        shell:
          process.platform === "win32" &&
          /\.(?:cmd|bat)$/i.test(options.executable),
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      resolve({
        exitCode: null,
        signal: null,
        timedOut: false,
        cancelled: false,
        stdout: "",
        stderr: "",
        errorCode: err instanceof Error ? err.name : "SPAWN_FAILED",
      });
      return;
    }

    let settled = false;
    let timedOut = false;
    let cancelled = false;
    let childSignal: string | null = null;
    let childErrorCode: string | null = null;
    let killTimer: NodeJS.Timeout | undefined;
    let settleTimer: NodeJS.Timeout | undefined;

    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    const stderrChunks: Buffer[] = [];
    let stderrBytes = 0;

    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      if (settleTimer) clearTimeout(settleTimer);
      options.signal?.removeEventListener("abort", onAbort);
      resolve({
        exitCode,
        signal: childSignal,
        timedOut,
        cancelled,
        stdout: Buffer.concat(stdoutChunks, stdoutBytes).toString("utf8"),
        stderr: Buffer.concat(stderrChunks, stderrBytes).toString("utf8"),
        errorCode: childErrorCode,
      });
    };

    const terminate = () => {
      if (settled) return;
      try {
        child.kill("SIGTERM");
      } catch {
        // Process may have already exited.
      }
      if (killTimer) return;
      // `child.killed` only records that a signal was sent, so escalation is
      // anchored to a timer and to the `close` event clearing `settled`.
      killTimer = setTimeout(() => {
        if (settled) return;
        try {
          child.kill("SIGKILL");
        } catch {
          // Process may have already exited.
        }
        settleTimer = setTimeout(() => {
          if (settled) return;
          finish(null);
        }, settleGraceMs);
      }, killGraceMs);
    };

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, options.timeoutMs);

    const onAbort = () => {
      cancelled = true;
      terminate();
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdoutBytes + chunk.byteLength > maxBufferBytes) {
        terminate();
        return;
      }
      stdoutChunks.push(chunk);
      stdoutBytes += chunk.byteLength;
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrBytes + chunk.byteLength > maxBufferBytes) {
        terminate();
        return;
      }
      stderrChunks.push(chunk);
      stderrBytes += chunk.byteLength;
    });

    child.on("error", (err) => {
      childErrorCode = (err as NodeJS.ErrnoException).code ?? err.name;
      finish(null);
    });

    child.on("close", (code, signal) => {
      childSignal = signal ?? null;
      finish(code);
    });
  });
}
