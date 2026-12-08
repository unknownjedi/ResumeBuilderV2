import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  CliLlmProvider,
  isWindowsBatchScript,
  tokenizeArgsTemplate,
  type SpawnImpl,
} from "@/server/ai/providers/cli-provider";
import { parseAndValidateStructuredOutput } from "@/server/ai/providers/json-extract";
import { JobAnalysisSchema } from "@/server/ai/schemas/job-analysis";
import { ResumeImportExtractionSchema } from "@/server/ai/schemas/resume-import";
import { AiConfigSchema } from "@/server/ai/types";

const baseConfig = AiConfigSchema.parse({
  provider: "custom",
  cliCommand: "fake-agent",
  cliArgsTemplate: "-",
  model: "test-model",
  dataSharingAccepted: true,
});

afterEach(() => {
  vi.useRealTimers();
});

describe("AI provider JSON extraction", () => {
  const answerSchema = z.object({ answer: z.string().trim().min(1) });

  it("unwraps CLI result envelopes before validating and keeps usage", () => {
    const raw = JSON.stringify({
      type: "result",
      result: JSON.stringify({ answer: "ok" }),
      usage: { input_tokens: 3, output_tokens: 4 },
    });

    const result = parseAndValidateStructuredOutput(raw, answerSchema);

    expect(result.data.answer).toBe("ok");
    expect(result.usage?.inputTokens).toBe(3);
    expect(result.usage?.outputTokens).toBe(4);
    expect(result.usage?.totalTokens).toBe(7);
  });

  it("skips an invalid early bracket and uses a later valid payload", () => {
    const raw = [
      "starting agent...",
      "{not valid json}",
      'diagnostic {"level":"info"}',
      '{"answer":"later"}',
    ].join("\n");

    const result = parseAndValidateStructuredOutput(raw, answerSchema);
    expect(result.data.answer).toBe("later");
  });

  it("uses a fenced JSON block embedded in prose", () => {
    const raw = [
      "Here is the result:",
      "```json",
      '{"answer":"fenced"}',
      "```",
    ].join("\n");

    const result = parseAndValidateStructuredOutput(raw, answerSchema);
    expect(result.data.answer).toBe("fenced");
  });

  it("rejects an object that does not satisfy a meaningful schema", () => {
    expect(() =>
      parseAndValidateStructuredOutput('{"error":"rate limited"}', answerSchema)
    ).toThrow(/schema validation/);
  });
});

describe("CLI argument tokenizer", () => {
  it("preserves Windows path backslashes", () => {
    expect(tokenizeArgsTemplate("--agent C:\\tools\\agent.exe")).toEqual([
      "--agent",
      "C:\\tools\\agent.exe",
    ]);
    expect(tokenizeArgsTemplate('"C:\\Program Files\\agent.exe" --flag')).toEqual([
      "C:\\Program Files\\agent.exe",
      "--flag",
    ]);
  });

  it("keeps POSIX quoting and escaping behavior", () => {
    expect(tokenizeArgsTemplate("a\\ b 'c d' \"e f\"")).toEqual([
      "a b",
      "c d",
      "e f",
    ]);
    expect(() => tokenizeArgsTemplate("'unclosed")).toThrow(/unclosed quote/);
  });

  it("detects Windows batch shims for shell spawning", () => {
    expect(isWindowsBatchScript("C:\\bin\\claude.cmd", "win32")).toBe(true);
    expect(isWindowsBatchScript("C:\\bin\\claude.BAT", "win32")).toBe(true);
    expect(isWindowsBatchScript("C:\\bin\\claude.exe", "win32")).toBe(false);
    expect(isWindowsBatchScript("/usr/local/bin/claude", "darwin")).toBe(false);
  });
});

describe("CLI subprocess environment", () => {
  it("passes PATHEXT through to the child so .cmd shims stay resolvable", async () => {
    const previousAppData = process.env.APP_DATA_DIR;
    const previousPathExt = process.env.PATHEXT;
    process.env.APP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "fix-ai-env-"));
    process.env.PATHEXT = ".EXE;.CMD";

    let capturedEnv: NodeJS.ProcessEnv | undefined;
    const child = new EventEmitter() as EventEmitter & {
      stdout: PassThrough;
      stderr: PassThrough;
      stdin: PassThrough;
      kill: (signal: NodeJS.Signals) => boolean;
    };
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = () => true;

    const spawnImpl: SpawnImpl = (_command, _args, options) => {
      capturedEnv = options.env;
      setImmediate(() => {
        child.stdout.emit("data", Buffer.from('{"answer":"ok"}'));
        child.emit("close", 0);
      });
      return child as never;
    };

    try {
      const provider = new CliLlmProvider("custom", baseConfig, { spawnImpl });
      const result = await provider.generateStructured({
        task: "unit-test",
        systemPrompt: "Return JSON.",
        userPayload: {},
        schema: z.object({ answer: z.string() }),
        model: "test-model",
      });
      expect(result.data.answer).toBe("ok");
      expect(capturedEnv?.PATHEXT).toBe(".EXE;.CMD");
    } finally {
      if (previousAppData === undefined) delete process.env.APP_DATA_DIR;
      else process.env.APP_DATA_DIR = previousAppData;
      if (previousPathExt === undefined) delete process.env.PATHEXT;
      else process.env.PATHEXT = previousPathExt;
    }
  });
});

describe("CLI process timeout handling", () => {
  it("escalates to SIGKILL and settles when the child ignores SIGTERM", async () => {
    vi.useFakeTimers();

    const previousAppData = process.env.APP_DATA_DIR;
    process.env.APP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "fix-ai-cli-"));

    const kills: NodeJS.Signals[] = [];
    const child = new EventEmitter() as EventEmitter & {
      stdout: PassThrough;
      stderr: PassThrough;
      stdin: PassThrough;
      kill: (signal: NodeJS.Signals) => boolean;
    };
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = (signal) => {
      kills.push(signal);
      return true;
    };

    const spawnImpl: SpawnImpl = () => child as never;
    const provider = new CliLlmProvider("custom", baseConfig, { spawnImpl });

    try {
      const settled = provider
        .generateStructured({
          task: "unit-test",
          systemPrompt: "Return JSON.",
          userPayload: { hello: "world" },
          schema: z.object({ ok: z.boolean() }),
          model: "test-model",
          timeoutMs: 10,
        })
        .then(
          () => null,
          (err: unknown) => err as { code?: string }
        );

      await vi.advanceTimersByTimeAsync(10);
      await vi.advanceTimersByTimeAsync(2_000);
      await vi.advanceTimersByTimeAsync(2_000);

      const error = await settled;
      expect(error?.code).toBe("TIMEOUT");
      expect(kills).toEqual(["SIGTERM", "SIGKILL"]);
    } finally {
      if (previousAppData === undefined) delete process.env.APP_DATA_DIR;
      else process.env.APP_DATA_DIR = previousAppData;
    }
  });
});

describe("AI schema collection caps", () => {
  it("limits job requirements and resume import collections", () => {
    const requirement = {
      id: "req-1",
      text: "TypeScript",
      category: "skill",
      priority: "must_have",
      extractionConfidence: 0.9,
    };
    const job = {
      roleTitle: "Engineer",
      locations: ["Remote"],
      workplaceType: "remote",
      requirements: Array.from({ length: 61 }, () => requirement),
      explicitConstraints: [],
      analysisVersion: "1.0.0",
    };
    expect(JobAnalysisSchema.safeParse(job).success).toBe(false);

    const skill = {
      canonicalName: "TypeScript",
      sourceExcerpt: "TypeScript",
      confidence: 0.9,
    };
    expect(
      ResumeImportExtractionSchema.safeParse({
        skills: Array.from({ length: 251 }, () => skill),
      }).success
    ).toBe(false);
    expect(
      ResumeImportExtractionSchema.safeParse({ skills: [skill] }).success
    ).toBe(true);
  });
});
