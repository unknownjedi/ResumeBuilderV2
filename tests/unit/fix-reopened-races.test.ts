import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import { saveAnswerToBank } from "@/server/services/answer-bank";
import {
  generateAndSaveCoverLetter,
  type GenerateAndSaveCoverLetterInput,
} from "@/server/services/applications";
import { generateCoverLetterDraft } from "@/server/ai/workflows/generate-materials";
import type { CoverLetterContent } from "@/server/ai/schemas/resume-generation";
import { AiConfigSchema } from "@/server/ai/types";

vi.mock("@/server/ai/workflows/generate-materials", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/server/ai/workflows/generate-materials")
    >();
  return { ...actual, generateCoverLetterDraft: vi.fn() };
});

vi.mock("@/server/security/ssrf", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/server/security/ssrf")>();
  return {
    ...actual,
    safeFetchPublicUrl: vi.fn(async () => {
      const body = Buffer.from(
        JSON.stringify({
          model: "test-model",
          choices: [{ message: { content: '{"ok":true}' } }],
        })
      );
      return {
        status: 200,
        statusText: "OK",
        headers: new Headers(),
        url: "https://93.184.216.34/v1/chat/completions",
        body,
        text: () => body.toString("utf8"),
      };
    }),
  };
});

const NOW = new Date("2026-04-02T09:00:00.000Z");
const NOW_ISO = NOW.toISOString();
const cleanups: Array<() => void> = [];

afterEach(() => {
  vi.mocked(generateCoverLetterDraft).mockReset();
  while (cleanups.length > 0) cleanups.pop()?.();
});

// ---------------------------------------------------------------------------
// BUG-097: the provider always passed `fetchImpl`, which selects the
// unpinned-DNS branch of safeFetchPublicUrl and reopens the rebinding TOCTOU.
// ---------------------------------------------------------------------------
describe("BUG-097 OpenAI-compatible pinned DNS transport", () => {
  const config = AiConfigSchema.parse({
    provider: "openai-compatible",
    baseUrl: "https://93.184.216.34/v1",
    model: "test-model",
    timeoutMs: 5_000,
  });

  it("omits fetchImpl for the production fetch path", async () => {
    const { safeFetchPublicUrl } = await import("@/server/security/ssrf");
    const { OpenAiCompatibleProvider } = await import(
      "@/server/ai/providers/openai-compatible"
    );
    vi.mocked(safeFetchPublicUrl).mockClear();

    const provider = new OpenAiCompatibleProvider(config);
    await provider.generateStructured({
      task: "unit-test",
      systemPrompt: "Return JSON.",
      userPayload: {},
      schema: (await import("zod")).z.object({ ok: (await import("zod")).z.boolean() }),
      model: "test-model",
    });

    const options = vi.mocked(safeFetchPublicUrl).mock.calls[0]?.[1];
    expect(options).toBeDefined();
    expect(options).not.toHaveProperty("fetchImpl");
  });

  it("still forwards an explicitly injected fetch implementation", async () => {
    const { safeFetchPublicUrl } = await import("@/server/security/ssrf");
    const { OpenAiCompatibleProvider } = await import(
      "@/server/ai/providers/openai-compatible"
    );
    vi.mocked(safeFetchPublicUrl).mockClear();
    const injected = vi.fn();

    const provider = new OpenAiCompatibleProvider(config, {
      fetchImpl: injected as unknown as typeof fetch,
    });
    await provider.generateStructured({
      task: "unit-test",
      systemPrompt: "Return JSON.",
      userPayload: {},
      schema: (await import("zod")).z.object({ ok: (await import("zod")).z.boolean() }),
      model: "test-model",
    });

    const options = vi.mocked(safeFetchPublicUrl).mock.calls[0]?.[1];
    expect(options).toHaveProperty("fetchImpl", injected);
  });
});

// ---------------------------------------------------------------------------
// BUG-125: concurrent material creation was check-then-insert outside a
// transaction, so both callers could insert a duplicate row.
// ---------------------------------------------------------------------------
function seedWorkspace(): ReturnType<typeof createTestDatabase> {
  const context = createTestDatabase();
  cleanups.push(context.cleanup);
  const { sqlite } = context;

  sqlite
    .prepare(
      `INSERT INTO search_profiles (id, name, created_at, updated_at)
       VALUES ('sp-1', 'Engineering', ?, ?)`
    )
    .run(NOW_ISO, NOW_ISO);
  sqlite
    .prepare(
      `INSERT INTO jobs
         (id, company_name, title, description_text, description_hash,
          first_seen_at, last_seen_at, last_verified_at, created_at, updated_at)
       VALUES ('job-1', 'Acme', 'Platform Engineer', 'Build systems.',
               'hash-1', ?, ?, ?, ?, ?)`
    )
    .run(NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO);
  sqlite
    .prepare(
      `INSERT INTO applications
         (id, job_id, search_profile_id, status, created_at, updated_at)
       VALUES ('app-1', 'job-1', 'sp-1', 'preparing', ?, ?)`
    )
    .run(NOW_ISO, NOW_ISO);
  return context;
}

function generatedContent(text: string): {
  content: CoverLetterContent;
  evidenceRefs: [];
  contentHash: string;
  modelProvider: string | null;
  modelName: string | null;
  promptVersion: string;
} {
  return {
    content: {
      greeting: "Dear Hiring Team,",
      paragraphs: [{ id: "p-1", text, evidenceRefs: [] }],
      closing: "Sincerely,",
      signature: "Candidate",
    },
    evidenceRefs: [],
    contentHash: `hash-${text}`,
    modelProvider: null,
    modelName: null,
    promptVersion: "v1",
  };
}

describe("BUG-125 cover-letter creation is race-safe", () => {
  it("updates the row a concurrent generation inserted instead of duplicating it", async () => {
    const { db, sqlite } = seedWorkspace();

    // Simulate the interleaving: another request inserts the letter after this
    // request's pre-check but before its write transaction.
    vi.mocked(generateCoverLetterDraft).mockImplementationOnce(async () => {
      sqlite
        .prepare(
          `INSERT INTO cover_letters
             (id, job_id, search_profile_id, application_id, structured_content_json,
              evidence_refs_json, model_provider, model_name, prompt_version,
              user_edited_state, content_hash, created_at, updated_at)
           VALUES ('cl-raced', 'job-1', 'sp-1', 'app-1', ?, '[]',
                   NULL, NULL, 'v1', 'generated', 'hash-other', ?, ?)`
        )
        .run(
          JSON.stringify(generatedContent("Other request content.").content),
          NOW_ISO,
          NOW_ISO
        );
      return generatedContent("This request's content.") as never;
    });

    const input: GenerateAndSaveCoverLetterInput = {
      jobId: "job-1",
      searchProfileId: "sp-1",
      applicationId: "app-1",
      mode: "deterministic",
      db,
      now: () => NOW,
    };
    const detail = await generateAndSaveCoverLetter(input);

    const rows = sqlite
      .prepare(`SELECT id FROM cover_letters WHERE job_id = 'job-1'`)
      .all() as Array<{ id: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe("cl-raced");
    expect(detail.id).toBe("cl-raced");
    expect(detail.text).toContain("This request's content.");
  });

  it("never clobbers a user-edited letter created concurrently", async () => {
    const { db, sqlite } = seedWorkspace();
    vi.mocked(generateCoverLetterDraft).mockImplementationOnce(async () => {
      sqlite
        .prepare(
          `INSERT INTO cover_letters
             (id, job_id, search_profile_id, application_id, structured_content_json,
              evidence_refs_json, model_provider, model_name, prompt_version,
              user_edited_state, content_hash, created_at, updated_at)
           VALUES ('cl-user', 'job-1', 'sp-1', 'app-1', ?, '[]',
                   NULL, NULL, 'v1', 'user_edited', 'hash-user', ?, ?)`
        )
        .run(
          JSON.stringify(generatedContent("User wrote this.").content),
          NOW_ISO,
          NOW_ISO
        );
      return generatedContent("Generated content.") as never;
    });

    const detail = await generateAndSaveCoverLetter({
      jobId: "job-1",
      searchProfileId: "sp-1",
      applicationId: "app-1",
      mode: "deterministic",
      db,
      now: () => NOW,
    });

    expect(detail.id).toBe("cl-user");
    expect(detail.text).toContain("User wrote this.");
    expect(detail.userEditedState).toBe("user_edited");
    expect(
      sqlite.prepare(`SELECT COUNT(*) AS n FROM cover_letters`).get()
    ).toEqual({ n: 1 });
  });
});

describe("BUG-125 answer-bank save takes the write lock up front", () => {
  it("performs the existence check inside an immediate transaction", () => {
    const { db, sqlite, cleanup } = createTestDatabase();
    cleanups.push(cleanup);
    const transactionSpy = vi.spyOn(db, "transaction");

    const save = () =>
      saveAnswerToBank(
        { question: "Why this company?", answerText: "Because." },
        db,
        () => NOW
      );

    expect(save().created).toBe(true);
    expect(transactionSpy).toHaveBeenCalledWith(expect.any(Function), {
      behavior: "immediate",
    });
    // A second save refreshes the same row.
    expect(save().created).toBe(false);
    expect(
      sqlite.prepare(`SELECT COUNT(*) AS n FROM answer_bank_entries`).get()
    ).toEqual({ n: 1 });
  });
});
