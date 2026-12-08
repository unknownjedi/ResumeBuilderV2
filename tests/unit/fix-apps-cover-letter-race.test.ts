import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase, type AppDatabase } from "@/server/db/client";
import { coverLetters } from "@/server/db/schema/applications";
import { generateAndSaveCoverLetter } from "@/server/services/applications";
import { generateCoverLetterDraft } from "@/server/ai/workflows/generate-materials";

vi.mock("@/server/ai/workflows/generate-materials", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/server/ai/workflows/generate-materials")
    >();
  return { ...actual, generateCoverLetterDraft: vi.fn() };
});

const NOW = new Date("2026-03-10T12:00:00.000Z");
const NOW_ISO = NOW.toISOString();

type TestContext = ReturnType<typeof createTestDatabase>;
const cleanups: Array<() => void> = [];

afterEach(() => {
  vi.mocked(generateCoverLetterDraft).mockReset();
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

function setup(): TestContext {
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
       VALUES ('job-1', 'Acme, Inc.', 'Platform Engineer', 'Build systems.',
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

function insertCoverLetter(
  context: TestContext,
  input: {
    id: string;
    text: string;
    contentHash: string;
    userEditedState: "generated" | "user_edited";
    updatedAt: string;
  }
): void {
  context.sqlite
    .prepare(
      `INSERT INTO cover_letters
         (id, job_id, search_profile_id, application_id, structured_content_json,
          content_hash, user_edited_state, created_at, updated_at)
       VALUES (?, 'job-1', 'sp-1', 'app-1', ?, ?, ?, ?, ?)`
    )
    .run(
      input.id,
      JSON.stringify({
        greeting: "Dear Hiring Team,",
        paragraphs: [{ id: "p-1", text: input.text, evidenceRefs: [] }],
        closing: "Sincerely,",
        signature: "Candidate",
      }),
      input.contentHash,
      input.userEditedState,
      input.updatedAt,
      input.updatedAt
    );
}

function generatedResult(text: string) {
  return {
    content: {
      greeting: "Dear Hiring Team,",
      paragraphs: [{ id: "p-1", text, evidenceRefs: [] }],
      closing: "Sincerely,",
      signature: "Candidate",
    },
    evidenceRefs: [],
    contentHash: `generated-hash-${text.length}`,
    modelProvider: "deterministic",
    modelName: null,
    promptVersion: "cover-letter-v1",
    usedAi: false,
    fallbackReason: null,
  };
}

describe("BUG-080 cover-letter generation does not overwrite concurrent edits", () => {
  it("keeps the user's content and edited state when they edit during generation", async () => {
    const context = setup();
    insertCoverLetter(context, {
      id: "cl-1",
      text: "Original user text.",
      contentHash: "original-hash",
      userEditedState: "user_edited",
      updatedAt: "2026-03-09T00:00:00.000Z",
    });

    vi.mocked(generateCoverLetterDraft).mockImplementation(async (input) => {
      const db = input.db as AppDatabase;
      db.update(coverLetters)
        .set({
          structuredContentJson: JSON.stringify({
            greeting: "Dear Hiring Team,",
            paragraphs: [
              {
                id: "p-1",
                text: "Edited while generation was running.",
                evidenceRefs: [],
              },
            ],
            closing: "Sincerely,",
            signature: "Candidate",
          }),
          contentHash: "concurrent-edit-hash",
          userEditedState: "user_edited",
          updatedAt: "2026-03-09T00:05:00.000Z",
        })
        .where(eq(coverLetters.id, "cl-1"))
        .run();
      return generatedResult("Generated content that should not win.");
    });

    const detail = await generateAndSaveCoverLetter({
      jobId: "job-1",
      searchProfileId: "sp-1",
      applicationId: "app-1",
      regenerate: true,
      db: context.db,
      now: () => NOW,
    });

    expect(detail.text).toContain("Edited while generation was running.");
    expect(detail.text).not.toContain("Generated content");
    expect(detail.userEditedState).toBe("user_edited");
    expect(detail.contentHash).toBe("concurrent-edit-hash");
  });

  it("writes generated content when the row did not change during generation", async () => {
    const context = setup();
    insertCoverLetter(context, {
      id: "cl-1",
      text: "Original text.",
      contentHash: "original-hash",
      userEditedState: "generated",
      updatedAt: "2026-03-09T00:00:00.000Z",
    });

    vi.mocked(generateCoverLetterDraft).mockResolvedValue(
      generatedResult("Fresh generated content.")
    );

    const detail = await generateAndSaveCoverLetter({
      jobId: "job-1",
      searchProfileId: "sp-1",
      applicationId: "app-1",
      regenerate: true,
      db: context.db,
      now: () => NOW,
    });

    expect(detail.text).toContain("Fresh generated content.");
    expect(detail.userEditedState).toBe("generated");
  });
});
