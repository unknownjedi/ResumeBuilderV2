import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { OpenAiCompatibleProvider } from "@/server/ai/providers/openai-compatible";
import { AiConfigSchema } from "@/server/ai/types";

const chatSchema = z.object({ ok: z.boolean() });

function responseWithJson(body: unknown, status = 200): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers(),
    body: null,
    text: async () => JSON.stringify(body),
    json: async () => body,
  } as unknown as Response;
}

describe("BUG-049 OpenAI-compatible redirect SSRF", () => {
  it("does not follow a public endpoint redirect into a private address", async () => {
    const config = AiConfigSchema.parse({
      provider: "openai-compatible",
      baseUrl: "http://93.184.216.34/v1",
      model: "test-model",
      timeoutMs: 5_000,
    });
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      return new Response(null, {
        status: 307,
        headers: { location: "http://127.0.0.1:8123/v1/chat/completions" },
      });
    });
    const provider = new OpenAiCompatibleProvider(config, {
      fetchImpl: fetchImpl as typeof fetch,
    });

    await expect(
      provider.generateStructured({
        task: "unit-test",
        systemPrompt: "Return JSON.",
        userPayload: {},
        schema: chatSchema,
        model: "test-model",
      })
    ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    // The prompt body must not be replayed to the private redirect target.
    expect(calls).toBe(1);
  });

  it("rejects redirects from a loopback endpoint", async () => {
    const config = AiConfigSchema.parse({
      provider: "openai-compatible",
      baseUrl: "http://127.0.0.1:8123/v1",
      model: "test-model",
      timeoutMs: 5_000,
    });
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      return new Response(null, {
        status: 302,
        headers: { location: "http://169.254.169.254/latest/meta-data" },
      });
    });
    const provider = new OpenAiCompatibleProvider(config, {
      fetchImpl: fetchImpl as typeof fetch,
    });

    await expect(
      provider.generateStructured({
        task: "unit-test",
        systemPrompt: "Return JSON.",
        userPayload: {},
        schema: chatSchema,
        model: "test-model",
      })
    ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    expect(calls).toBe(1);
  });

  it("returns parsed data for a successful loopback response", async () => {
    const config = AiConfigSchema.parse({
      provider: "openai-compatible",
      baseUrl: "http://127.0.0.1:8123/v1",
      model: "test-model",
      timeoutMs: 5_000,
    });
    const provider = new OpenAiCompatibleProvider(config, {
      fetchImpl: (async () =>
        responseWithJson({
          model: "test-model",
          choices: [{ message: { content: '{"ok":true}' } }],
        })) as typeof fetch,
    });

    const result = await provider.generateStructured({
      task: "unit-test",
      systemPrompt: "Return JSON.",
      userPayload: {},
      schema: chatSchema,
      model: "test-model",
    });
    expect(result.data.ok).toBe(true);
  });
});

describe("BUG-047 abort during body read", () => {
  it("classifies a timeout during body read as TIMEOUT, not INVALID_OUTPUT", async () => {
    const config = AiConfigSchema.parse({
      provider: "openai-compatible",
      baseUrl: "http://127.0.0.1:8123/v1",
      model: "test-model",
      timeoutMs: 5_000,
    });
    const fetchImpl = vi.fn(async () => {
      return {
        status: 200,
        ok: true,
        headers: new Headers(),
        body: null,
        json: () =>
          new Promise((_resolve, reject) => {
            setTimeout(() => reject(new DOMException("aborted", "AbortError")), 20);
          }),
      } as unknown as Response;
    });
    const provider = new OpenAiCompatibleProvider(config, {
      fetchImpl: fetchImpl as typeof fetch,
    });

    await expect(
      provider.generateStructured({
        task: "unit-test",
        systemPrompt: "Return JSON.",
        userPayload: {},
        schema: chatSchema,
        model: "test-model",
        timeoutMs: 5,
      })
    ).rejects.toMatchObject({ code: "TIMEOUT" });
  });

  it("classifies an already-cancelled request as CANCELLED", async () => {
    const config = AiConfigSchema.parse({
      provider: "openai-compatible",
      baseUrl: "http://127.0.0.1:8123/v1",
      model: "test-model",
      timeoutMs: 5_000,
    });
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = vi.fn(async () => {
      throw new DOMException("aborted", "AbortError");
    });
    const provider = new OpenAiCompatibleProvider(config, {
      fetchImpl: fetchImpl as typeof fetch,
    });

    await expect(
      provider.generateStructured({
        task: "unit-test",
        systemPrompt: "Return JSON.",
        userPayload: {},
        schema: chatSchema,
        model: "test-model",
        signal: controller.signal,
      })
    ).rejects.toMatchObject({ code: "CANCELLED" });
  });
});
