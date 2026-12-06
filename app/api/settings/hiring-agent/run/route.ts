import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  tokenizeArgsTemplate,
  validateExecutableCommand,
} from "@/server/ai/providers/cli-provider";
import {
  PaperSizeSchema,
  ResumeTemplateSettingsSchema,
} from "@/server/ai/schemas/resume-generation";
import { getDb } from "@/server/db/client";
import {
  exportHtmlToPdfBuffer,
  renderResumeHtml,
} from "@/server/documents/resume-renderer";
import { ensureAppDirectories, writeSecureFile } from "@/server/files/paths";
import { guardMutation } from "@/server/security/host-origin";
import { getResumeDraftDetail } from "@/server/services/resumes";
import { getSettings } from "@/server/services/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

const RUN_TIMEOUT_MS = 120_000;
const OUTPUT_LIMIT = 200_000;

const HiringAgentRunSchema = z
  .object({
    resumeDraftId: z.string().trim().min(1).max(128),
    paperSize: PaperSizeSchema.optional(),
  })
  .strict();

interface RunResult {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  errorCode: string | null;
}

function truncate(value: string, limit = OUTPUT_LIMIT): string {
  return value.length > limit
    ? `${value.slice(0, limit)}\n…[truncated at ${limit} chars]`
    : value;
}

function runCommand(
  executable: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv
): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(
      executable,
      args,
      {
        timeout: RUN_TIMEOUT_MS,
        maxBuffer: 8 * 1024 * 1024,
        cwd,
        env,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const meta = error as
          | (NodeJS.ErrnoException & { killed?: boolean; signal?: string })
          | null;
        resolve({
          exitCode:
            typeof meta?.code === "number"
              ? meta.code
              : error
                ? null
                : 0,
          signal: meta?.signal ?? null,
          timedOut: Boolean(meta?.killed),
          stdout: truncate(stdout ?? ""),
          stderr: truncate(stderr ?? ""),
          errorCode: error ? meta?.code?.toString() ?? error.name : null,
        });
      }
    );
  });
}

export async function POST(req: Request): Promise<NextResponse> {
  const blocked = guardMutation(req);
  if (blocked) return blocked;

  let parsedBody: unknown;
  try {
    parsedBody = await req.json();
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: { code: "INVALID_JSON", message: "Request body must be valid JSON." },
      },
      { status: 400 }
    );
  }

  const input = HiringAgentRunSchema.safeParse(parsedBody);
  if (!input.success) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "VALIDATION_ERROR",
          message:
            input.error.issues[0]?.message ?? "Invalid hiring-agent request.",
        },
      },
      { status: 400 }
    );
  }

  const db = getDb();
  const settings = getSettings(db);
  const commandTemplate = settings.ats.hiringAgentCommand.trim();
  if (!commandTemplate) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "HIRING_AGENT_NOT_CONFIGURED",
          message:
            "Configure a hiring-agent command in Settings → ATS & Discovery first.",
        },
      },
      { status: 400 }
    );
  }

  let executable: string;
  let baseArgs: string[];
  try {
    const tokens = tokenizeArgsTemplate(commandTemplate);
    executable = tokens[0] ?? "";
    baseArgs = tokens.slice(1);
    if (!executable) {
      throw new Error("Hiring-agent command is empty.");
    }
    validateExecutableCommand(executable);
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "HIRING_AGENT_INVALID_COMMAND",
          message:
            err instanceof Error ? err.message : "Invalid hiring-agent command.",
        },
      },
      { status: 400 }
    );
  }

  const draft = getResumeDraftDetail(input.data.resumeDraftId, db);
  if (!draft) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "RESUME_NOT_FOUND",
          message: `Resume draft not found: ${input.data.resumeDraftId}`,
        },
      },
      { status: 404 }
    );
  }

  const templateSettings = ResumeTemplateSettingsSchema.parse({
    ...draft.templateSettings,
    ...(input.data.paperSize ? { paperSize: input.data.paperSize } : {}),
  });
  const paths = ensureAppDirectories();
  const pdfFileName = `hiring-agent-${draft.id.slice(0, 8)}-${crypto.randomUUID().slice(0, 8)}.pdf`;
  const pdfPath = path.join(paths.tmp, pdfFileName);

  try {
    const html = renderResumeHtml(draft.structuredContent, templateSettings, {
      title: `${draft.structuredContent.header.fullName} - ${draft.jobTitle}`,
    });
    const pdfBuffer = await exportHtmlToPdfBuffer(html, templateSettings.paperSize);
    writeSecureFile(pdfPath, pdfBuffer);

    const hasPdfPlaceholder = baseArgs.some((arg) => arg.includes("{pdf}"));
    const args = hasPdfPlaceholder
      ? baseArgs.map((arg) => arg.replaceAll("{pdf}", pdfPath))
      : [...baseArgs, pdfPath];

    const result = await runCommand(executable, args, paths.tmp, {
      NODE_ENV: process.env.NODE_ENV ?? "production",
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      LANG: process.env.LANG ?? "en_US.UTF-8",
      LC_ALL: process.env.LC_ALL ?? "",
      TMPDIR: paths.tmp,
      TEMP: paths.tmp,
      TMP: paths.tmp,
      APP_DATA_DIR: paths.base,
      HIRING_AGENT_PDF: pdfPath,
      HIRING_AGENT_RESUME_DRAFT_ID: draft.id,
      HIRING_AGENT_JOB_TITLE: draft.jobTitle,
    });

    return NextResponse.json({
      ok: result.exitCode === 0 && !result.timedOut,
      command: commandTemplate,
      executable,
      pdf: {
        fileName: pdfFileName,
        paperSize: templateSettings.paperSize,
        bytes: pdfBuffer.byteLength,
      },
      result,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "HIRING_AGENT_RUN_FAILED",
          message:
            err instanceof Error
              ? err.message
              : "Hiring-agent diagnostic failed.",
        },
      },
      { status: 502 }
    );
  } finally {
    try {
      if (fs.existsSync(pdfPath)) fs.unlinkSync(pdfPath);
    } catch {
      // Temp cleanup is best-effort.
    }
  }
}
