import { execFile } from "node:child_process";
import { NextResponse } from "next/server";
import { ZodError, z } from "zod";
import {
  tokenizeArgsTemplate,
  validateExecutableCommand,
} from "@/server/ai/providers/cli-provider";
import { guardMutation } from "@/server/security/host-origin";
import { getSettings } from "@/server/services/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PROBE_TIMEOUT_MS = 6_000;
const PREVIEW_LIMIT = 2_000;

const HiringAgentTestRequestSchema = z
  .object({
    command: z.string().trim().max(512).optional(),
  })
  .strict();

interface ProbeResult {
  flag: "--version" | "--help";
  ok: boolean;
  exitCode: number | null;
  signal: string | null;
  errorCode: string | null;
  timedOut: boolean;
  stdoutPreview: string;
  stderrPreview: string;
}

function preview(text: string): string {
  const value = text.trim();
  return value.length > PREVIEW_LIMIT
    ? `${value.slice(0, PREVIEW_LIMIT)}\n…[truncated]`
    : value;
}

function runProbe(
  executable: string,
  args: string[],
  flag: ProbeResult["flag"]
): Promise<ProbeResult> {
  return new Promise((resolve) => {
    execFile(
      executable,
      args,
      {
        timeout: PROBE_TIMEOUT_MS,
        maxBuffer: 256 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const errWithMeta = error as
          | (NodeJS.ErrnoException & { killed?: boolean; signal?: string })
          | null;
        const timedOut = Boolean(errWithMeta?.killed);
        const exitCode =
          errWithMeta && typeof errWithMeta.code === "number"
            ? errWithMeta.code
            : error
              ? null
              : 0;

        resolve({
          flag,
          ok: !error && !timedOut,
          exitCode,
          signal: errWithMeta?.signal ?? null,
          errorCode:
            typeof errWithMeta?.code === "string" ? errWithMeta.code : null,
          timedOut,
          stdoutPreview: preview(stdout ?? ""),
          stderrPreview: preview(stderr ?? ""),
        });
      }
    );
  });
}

function jsonError(
  code: string,
  message: string,
  status: number,
  issues?: unknown
): NextResponse {
  return NextResponse.json(
    { ok: false, error: { code, message, ...(issues ? { issues } : {}) } },
    { status }
  );
}

/**
 * Safely probes the optional external hiring-agent command. The command is
 * tokenized (never shell-interpolated), must resolve to a local executable, and
 * is only asked for `--version`/`--help`. No user documents are touched.
 */
export async function POST(req: Request): Promise<NextResponse> {
  const blocked = guardMutation(req);
  if (blocked) return blocked;

  let body: unknown = undefined;
  const rawText = await req.text();
  if (rawText.trim()) {
    try {
      body = JSON.parse(rawText);
    } catch {
      return jsonError("INVALID_JSON", "Request body must be valid JSON.", 400);
    }
  }

  let command: string;
  try {
    const parsed = HiringAgentTestRequestSchema.parse(body ?? {});
    const requested = parsed.command?.trim();
    command = requested || getSettings().ats.hiringAgentCommand.trim();
  } catch (err) {
    if (err instanceof ZodError) {
      return jsonError(
        "VALIDATION_ERROR",
        err.issues[0]?.message ?? "Invalid hiring-agent test payload.",
        400,
        err.issues
      );
    }
    return jsonError("VALIDATION_ERROR", "Invalid request payload.", 400);
  }

  if (!command) {
    return jsonError(
      "COMMAND_REQUIRED",
      "Enter a hiring-agent command before testing.",
      400
    );
  }

  let argv: string[];
  try {
    argv = tokenizeArgsTemplate(command);
    if (argv.length === 0) {
      return jsonError("COMMAND_REQUIRED", "Hiring-agent command is empty.", 400);
    }
    validateExecutableCommand(argv[0]);
  } catch (err) {
    return jsonError(
      "INVALID_COMMAND",
      err instanceof Error ? err.message : "Invalid hiring-agent command.",
      400
    );
  }

  const [executable, ...configuredArgs] = argv;

  let result = await runProbe(
    executable,
    [...configuredArgs, "--version"],
    "--version"
  );

  if (!result.ok && !result.timedOut && !result.errorCode) {
    const helpResult = await runProbe(
      executable,
      [...configuredArgs, "--help"],
      "--help"
    );
    if (
      helpResult.stdoutPreview ||
      helpResult.stderrPreview ||
      helpResult.exitCode !== null
    ) {
      result = helpResult;
    }
  }

  const notFound = result.errorCode === "ENOENT";
  const notExecutable = result.errorCode === "EACCES";

  const message = notFound
    ? `Could not execute "${executable}". Check that the command exists and is on PATH.`
    : notExecutable
      ? `"${executable}" exists but is not executable by this user.`
      : result.ok
        ? `Hiring-agent command responded to ${result.flag}.`
        : result.timedOut
          ? `Hiring-agent command timed out after ${PROBE_TIMEOUT_MS} ms.`
          : `Hiring-agent command ran but exited with code ${result.exitCode ?? "unknown"} on ${result.flag}.`;

  return NextResponse.json({
    ok: result.ok,
    command,
    executable,
    probe: result,
    message,
  });
}
