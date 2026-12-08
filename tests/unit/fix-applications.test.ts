import JSZip from "jszip";
import { afterEach, describe, expect, it } from "vitest";
import {
  createTestDatabase,
  type SqliteDatabase,
} from "@/server/db/client";
import { createExperience, upsertProfile } from "@/server/services/profile";
import {
  bundleApplicationPacketZip,
  generateAndSaveCoverLetter,
  getApplicationDetail,
  TransitionApplicationStatusSchema,
  transitionApplicationStatus,
  updateApplicationMetadata,
} from "@/server/services/applications";
import {
  listAnswerBankEntries,
  saveAnswerToBank,
  updateAnswerBankEntry,
} from "@/server/services/answer-bank";
import { getAnalyticsData } from "@/server/services/analytics";
import { createOffer } from "@/server/services/offers";
import {
  getUnreadNotificationCounts,
  listNotifications,
  refreshNotifications,
} from "@/server/services/notifications";

const NOW = new Date("2026-06-15T12:00:00.000Z");
const NOW_ISO = NOW.toISOString();
const DAY_MS = 86_400_000;

type TestContext = ReturnType<typeof createTestDatabase>;
const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

function hoursBefore(ms: number, hours: number): string {
  return new Date(ms - hours * 3_600_000).toISOString();
}

function insertJob(
  sqlite: SqliteDatabase,
  input: {
    id?: string;
    company?: string;
    title?: string;
    firstSeenAt?: string;
  } = {}
): string {
  const id = input.id ?? "job-1";
  sqlite
    .prepare(
      `INSERT INTO jobs (id, company_name, title, description_text, description_hash,
         first_seen_at, last_seen_at, last_verified_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      input.company ?? "Acme",
      input.title ?? "Platform Engineer",
      "Build reliable systems.",
      `hash-${id}`,
      input.firstSeenAt ?? hoursBefore(NOW.getTime(), 24 * 60),
      NOW_ISO,
      NOW_ISO,
      NOW_ISO,
      NOW_ISO
    );
  return id;
}

function insertSearchProfile(
  sqlite: SqliteDatabase,
  id: string,
  name: string
): void {
  sqlite
    .prepare(
      `INSERT INTO search_profiles (id, name, created_at, updated_at)
       VALUES (?, ?, ?, ?)`
    )
    .run(id, name, NOW_ISO, NOW_ISO);
}

function insertApplication(
  sqlite: SqliteDatabase,
  input: {
    id?: string;
    searchProfileId?: string;
    status?: string;
    appliedAt?: string | null;
    createdAt?: string;
    updatedAt?: string;
  } = {}
): string {
  const id = input.id ?? "app-1";
  sqlite
    .prepare(
      `INSERT INTO applications (id, job_id, search_profile_id, status, applied_at, created_at, updated_at)
       VALUES (?, 'job-1', ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      input.searchProfileId ?? "sp-1",
      input.status ?? "preparing",
      input.appliedAt ?? null,
      input.createdAt ?? NOW_ISO,
      input.updatedAt ?? NOW_ISO
    );
  return id;
}

function setupBase(options: {
  jobCompany?: string;
  jobTitle?: string;
  applicationStatus?: string;
  appliedAt?: string | null;
} = {}): TestContext {
  const context = createTestDatabase();
  cleanups.push(context.cleanup);
  insertSearchProfile(context.sqlite, "sp-1", "Primary");
  insertSearchProfile(context.sqlite, "sp-2", "Secondary");
  insertJob(context.sqlite, {
    company: options.jobCompany,
    title: options.jobTitle,
  });
  insertApplication(context.sqlite, {
    status: options.applicationStatus,
    appliedAt: options.appliedAt,
  });
  return context;
}

function insertCoverLetter(
  sqlite: SqliteDatabase,
  input: {
    id: string;
    searchProfileId?: string;
    text: string;
    updatedAt?: string;
    contentHash?: string;
    userEditedState?: string;
  }
): void {
  const content = {
    greeting: "Dear Hiring Team,",
    paragraphs: [{ id: "p-1", text: input.text, evidenceRefs: [] }],
    closing: "Sincerely,",
    signature: "Candidate",
  };
  const timestamp = input.updatedAt ?? NOW_ISO;
  sqlite
    .prepare(
      `INSERT INTO cover_letters (id, job_id, search_profile_id, structured_content_json,
         evidence_refs_json, user_edited_state, content_hash, created_at, updated_at)
       VALUES (?, 'job-1', ?, ?, '[]', ?, ?, ?, ?)`
    )
    .run(
      input.id,
      input.searchProfileId ?? "sp-1",
      JSON.stringify(content),
      input.userEditedState ?? "generated",
      input.contentHash ?? `hash-${input.id}`,
      timestamp,
      timestamp
    );
}

function insertAnswer(
  sqlite: SqliteDatabase,
  input: {
    id: string;
    promptKey?: string;
    promptText: string;
    answerText?: string;
    searchProfileId?: string;
    createdAt?: string;
    updatedAt?: string;
  }
): void {
  const createdAt = input.createdAt ?? NOW_ISO;
  sqlite
    .prepare(
      `INSERT INTO application_answers (id, job_id, search_profile_id, application_id,
         prompt_key, prompt_text, answer_text, content_hash, created_at, updated_at)
       VALUES (?, 'job-1', ?, 'app-1', ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.id,
      input.searchProfileId ?? "sp-1",
      input.promptKey ?? "custom",
      input.promptText,
      input.answerText ?? `answer for ${input.id}`,
      `hash-${input.id}`,
      createdAt,
      input.updatedAt ?? createdAt
    );
}

function insertDraft(
  sqlite: SqliteDatabase,
  id: string,
  createdAt: string
): void {
  sqlite
    .prepare(
      `INSERT INTO resume_drafts (id, job_id, search_profile_id, career_profile_snapshot_json,
         career_profile_hash, job_snapshot_json, job_description_hash, structured_content_json,
         created_at, updated_at)
       VALUES (?, 'job-1', 'sp-1', '{}', 'hash', '{}', 'hash', '{}', ?, ?)`
    )
    .run(id, createdAt, createdAt);
}

function insertVersion(
  sqlite: SqliteDatabase,
  input: {
    id: string;
    draftId: string;
    versionNumber: number;
    createdAt: string;
    fullName: string;
    searchProfileId?: string;
  }
): void {
  const doc = {
    version: 1,
    header: { fullName: input.fullName, links: [] },
    sections: [],
  };
  sqlite
    .prepare(
      `INSERT INTO resume_versions (id, resume_draft_id, version_number, job_id, search_profile_id,
         job_description_snapshot_json, job_description_hash, career_profile_snapshot_json,
         career_profile_hash, structured_content_json, claim_evidence_snapshot_json,
         template_settings_json, user_edited_state, content_hash, created_at)
       VALUES (?, ?, ?, 'job-1', ?, '{}', 'hash', '{}', 'hash', ?, '[]', '{}', 'generated', ?, ?)`
    )
    .run(
      input.id,
      input.draftId,
      input.versionNumber,
      input.searchProfileId ?? "sp-1",
      JSON.stringify(doc),
      `hash-${input.id}`,
      input.createdAt
    );
}

function snapshotOf(
  detail: ReturnType<typeof transitionApplicationStatus>
): Record<string, unknown> {
  return detail.submittedMaterialsSnapshot as Record<string, unknown>;
}

describe("frozen submission snapshot materials (BUG-069 / BUG-157)", () => {
  it("honors explicit `null` cover letter and empty answers list as 'none submitted'", () => {
    const { db, sqlite } = setupBase();
    insertCoverLetter(sqlite, { id: "cl-1", text: "Auto-selected letter." });
    insertAnswer(sqlite, { id: "ans-1", promptText: "Why us?" });

    const detail = transitionApplicationStatus(
      {
        applicationId: "app-1",
        newStatus: "applied",
        confirmSubmission: true,
        coverLetterId: null,
        answerIds: [],
      },
      db,
      () => NOW
    );

    const snapshot = snapshotOf(detail);
    expect(snapshot.coverLetterId).toBeNull();
    expect(snapshot.coverLetter).toBeNull();
    expect(snapshot.answerIds).toEqual([]);
    expect(snapshot.answers).toEqual([]);
  });

  it("auto-selects the latest cover letter and all scoped answers only when unspecified", () => {
    const { db, sqlite } = setupBase();
    insertCoverLetter(sqlite, {
      id: "cl-old",
      text: "Older letter.",
      updatedAt: hoursBefore(NOW.getTime(), 2),
    });
    insertCoverLetter(sqlite, { id: "cl-new", text: "Newer letter." });
    insertCoverLetter(sqlite, {
      id: "cl-other-profile",
      searchProfileId: "sp-2",
      text: "Another profile's letter.",
    });
    insertAnswer(sqlite, {
      id: "ans-1",
      promptText: "Why us?",
      createdAt: hoursBefore(NOW.getTime(), 2),
    });
    insertAnswer(sqlite, { id: "ans-2", promptText: "Why this role?" });
    insertAnswer(sqlite, {
      id: "ans-other-profile",
      searchProfileId: "sp-2",
      promptText: "Another profile's question.",
    });

    const detail = transitionApplicationStatus(
      {
        applicationId: "app-1",
        newStatus: "applied",
        confirmSubmission: true,
      },
      db,
      () => NOW
    );

    const snapshot = snapshotOf(detail);
    expect(snapshot.coverLetterId).toBe("cl-new");
    expect(snapshot.answerIds).toEqual(["ans-1", "ans-2"]);
  });

  it("rejects explicit materials that belong to another search profile", () => {
    const { db, sqlite } = setupBase();
    insertCoverLetter(sqlite, { id: "cl-1", text: "Own profile letter." });
    insertCoverLetter(sqlite, {
      id: "cl-other",
      searchProfileId: "sp-2",
      text: "Other profile letter.",
    });
    insertAnswer(sqlite, { id: "ans-1", promptText: "Why us?" });
    insertAnswer(sqlite, {
      id: "ans-other",
      searchProfileId: "sp-2",
      promptText: "Other profile answer.",
    });

    expect(() =>
      transitionApplicationStatus(
        {
          applicationId: "app-1",
          newStatus: "applied",
          confirmSubmission: true,
          coverLetterId: "cl-other",
        },
        db,
        () => NOW
      )
    ).toThrow(/Cover letter not found/);

    expect(() =>
      transitionApplicationStatus(
        {
          applicationId: "app-1",
          newStatus: "applied",
          confirmSubmission: true,
          answerIds: ["ans-other"],
        },
        db,
        () => NOW
      )
    ).toThrow(/answers were not found/);

    const detail = transitionApplicationStatus(
      {
        applicationId: "app-1",
        newStatus: "applied",
        confirmSubmission: true,
      },
      db,
      () => NOW
    );
    const snapshot = snapshotOf(detail);
    expect(snapshot.coverLetterId).toBe("cl-1");
    expect(snapshot.answerIds).toEqual(["ans-1"]);
  });

  it("rejects cross-profile resume versions in metadata and packets", async () => {
    const { db, sqlite } = setupBase();
    insertDraft(sqlite, "draft-other", hoursBefore(NOW.getTime(), 2));
    insertVersion(sqlite, {
      id: "ver-other",
      draftId: "draft-other",
      versionNumber: 1,
      createdAt: hoursBefore(NOW.getTime(), 2),
      fullName: "Other Profile Candidate",
      searchProfileId: "sp-2",
    });

    expect(() =>
      updateApplicationMetadata(
        "app-1",
        { resumeVersionId: "ver-other" },
        db
      )
    ).toThrow(/search profile/);

    await expect(
      bundleApplicationPacketZip("app-1", {
        resumeVersionId: "ver-other",
        includePdf: false,
        db,
      })
    ).rejects.toThrow(/Resume version not found/);
  });
});

describe("applied snapshot immutability (BUG-070)", () => {
  it("does not rebuild the frozen snapshot when an applied application is marked applied again", () => {
    const { db, sqlite } = setupBase();
    insertCoverLetter(sqlite, { id: "cl-1", text: "First letter." });
    insertCoverLetter(sqlite, { id: "cl-2", text: "Second letter." });
    insertAnswer(sqlite, { id: "ans-1", promptText: "Why us?" });

    const first = transitionApplicationStatus(
      {
        applicationId: "app-1",
        newStatus: "applied",
        confirmSubmission: true,
        coverLetterId: "cl-1",
        answerIds: ["ans-1"],
        appliedAt: "2026-01-02T00:00:00.000Z",
      },
      db,
      () => NOW
    );
    const firstSnapshot = snapshotOf(first);
    const before = sqlite
      .prepare(
        `SELECT submitted_materials_snapshot_json, submitted_materials_hash, applied_at,
                resume_version_id
         FROM applications WHERE id = 'app-1'`
      )
      .get() as {
      submitted_materials_snapshot_json: string;
      submitted_materials_hash: string;
      applied_at: string | null;
      resume_version_id: string | null;
    };

    transitionApplicationStatus(
      { applicationId: "app-1", newStatus: "interviewing" },
      db,
      () => NOW
    );

    const reapplied = transitionApplicationStatus(
      {
        applicationId: "app-1",
        newStatus: "applied",
        confirmSubmission: true,
        coverLetterId: "cl-2",
        answerIds: [],
      },
      db,
      () => NOW
    );
    const after = sqlite
      .prepare(
        `SELECT submitted_materials_snapshot_json, submitted_materials_hash, applied_at,
                resume_version_id
         FROM applications WHERE id = 'app-1'`
      )
      .get() as typeof before;

    expect(after.submitted_materials_snapshot_json).toBe(
      before.submitted_materials_snapshot_json
    );
    expect(after.submitted_materials_hash).toBe(before.submitted_materials_hash);
    expect(after.applied_at).toBe(before.applied_at);
    expect(after.resume_version_id).toBe(before.resume_version_id);
    expect(snapshotOf(reapplied).confirmedAt).toBe(firstSnapshot.confirmedAt);
    expect(snapshotOf(reapplied).coverLetterId).toBe("cl-1");
  });
});

describe("application answer dedupe (BUG-071 / BUG-072)", () => {
  it("keeps a later duplicate when an earlier row was replaced", () => {
    const { db, sqlite } = setupBase();
    insertAnswer(sqlite, {
      id: "r1",
      promptKey: "q1",
      promptText: "Why us?",
      answerText: "Old answer",
      createdAt: hoursBefore(NOW.getTime(), 3),
      updatedAt: hoursBefore(NOW.getTime(), 3),
    });
    insertAnswer(sqlite, {
      id: "r2",
      promptKey: "q1",
      promptText: "Why do you want us?",
      answerText: "New answer",
      createdAt: hoursBefore(NOW.getTime(), 2),
      updatedAt: hoursBefore(NOW.getTime(), 2),
    });
    insertAnswer(sqlite, {
      id: "r3",
      promptKey: "custom_q",
      promptText: "Why us?",
      answerText: "Third answer",
      createdAt: hoursBefore(NOW.getTime(), 1),
      updatedAt: hoursBefore(NOW.getTime(), 1),
    });

    const detail = getApplicationDetail("app-1", db)!;
    expect(detail.answers.map((a) => a.promptText)).toEqual([
      "Why do you want us?",
      "Why us?",
    ]);
  });

  it("dedupes distinct non-Latin prompts independently", () => {
    const { db, sqlite } = setupBase();
    insertAnswer(sqlite, {
      id: "jp-1",
      promptKey: "custom_a",
      promptText: "ビザのサポートは必要ですか？",
      createdAt: hoursBefore(NOW.getTime(), 2),
    });
    insertAnswer(sqlite, {
      id: "jp-2",
      promptKey: "custom_b",
      promptText: "在留資格について教えてください。",
      createdAt: hoursBefore(NOW.getTime(), 1),
    });

    const detail = getApplicationDetail("app-1", db)!;
    expect(detail.answers).toHaveLength(2);
    expect(detail.answers.map((a) => a.id).sort()).toEqual(["jp-1", "jp-2"]);
  });
});

describe("answer bank Unicode normalization (BUG-072)", () => {
  it("saves, dedupes, searches and updates non-Latin questions", () => {
    const context = createTestDatabase();
    cleanups.push(context.cleanup);

    const first = saveAnswerToBank(
      {
        question: "ビザのサポートは必要ですか？",
        answerText: "はい、必要です。",
      },
      context.db,
      () => NOW
    );
    expect(first.created).toBe(true);
    expect(first.entry.normalizedQuestion.length).toBeGreaterThan(0);

    const again = saveAnswerToBank(
      {
        question: "ビザのサポートは必要ですか?",
        answerText: "はい、スポンサーが必要です。",
      },
      context.db,
      () => NOW
    );
    expect(again.created).toBe(false);
    expect(again.entry.id).toBe(first.entry.id);

    expect(
      listAnswerBankEntries(context.db, { query: "ビザ" })
    ).toHaveLength(1);

    const updated = updateAnswerBankEntry(
      first.entry.id,
      { question: "在留資格のサポートは必要ですか？" },
      context.db,
      () => NOW
    );
    expect(updated.normalizedQuestion).toContain("在留資格");
  });
});

describe("latest resume version recency (BUG-073)", () => {
  it("orders versions by global creation time, not per-draft version number", () => {
    const { db, sqlite } = setupBase();
    insertDraft(sqlite, "draft-old", hoursBefore(NOW.getTime(), 10));
    insertDraft(sqlite, "draft-new", hoursBefore(NOW.getTime(), 2));
    insertVersion(sqlite, {
      id: "ver-old-high-number",
      draftId: "draft-old",
      versionNumber: 9,
      createdAt: hoursBefore(NOW.getTime(), 10),
      fullName: "Older Draft",
    });
    insertVersion(sqlite, {
      id: "ver-new-low-number",
      draftId: "draft-new",
      versionNumber: 1,
      createdAt: hoursBefore(NOW.getTime(), 2),
      fullName: "Newer Draft",
    });

    const detail = getApplicationDetail("app-1", db)!;
    expect(detail.resumeVersions.map((v) => v.id)).toEqual([
      "ver-new-low-number",
      "ver-old-high-number",
    ]);
  });

  it("auto-attaches the most recently created version to the applied snapshot", () => {
    const { db, sqlite } = setupBase();
    insertDraft(sqlite, "draft-old", hoursBefore(NOW.getTime(), 10));
    insertDraft(sqlite, "draft-new", hoursBefore(NOW.getTime(), 2));
    insertVersion(sqlite, {
      id: "ver-old-high-number",
      draftId: "draft-old",
      versionNumber: 9,
      createdAt: hoursBefore(NOW.getTime(), 10),
      fullName: "Older Draft",
    });
    insertVersion(sqlite, {
      id: "ver-new-low-number",
      draftId: "draft-new",
      versionNumber: 1,
      createdAt: hoursBefore(NOW.getTime(), 2),
      fullName: "Newer Draft",
    });

    const detail = transitionApplicationStatus(
      {
        applicationId: "app-1",
        newStatus: "applied",
        confirmSubmission: true,
        coverLetterId: null,
        answerIds: [],
      },
      db,
      () => NOW
    );
    expect(snapshotOf(detail).resumeVersionId).toBe("ver-new-low-number");
  });

  it("bundles the newest version and produces ASCII-safe packet names (BUG-076)", async () => {
    const { db, sqlite } = setupBase({
      jobCompany: "株式会社テスト",
      jobTitle: "エンジニア",
    });
    insertDraft(sqlite, "draft-old", hoursBefore(NOW.getTime(), 10));
    insertDraft(sqlite, "draft-new", hoursBefore(NOW.getTime(), 2));
    // Invalid header: if the packet selected this older, higher-numbered
    // version, factuality validation would fail instead of returning a file.
    insertVersion(sqlite, {
      id: "ver-old-high-number",
      draftId: "draft-old",
      versionNumber: 9,
      createdAt: hoursBefore(NOW.getTime(), 10),
      fullName: "",
    });
    insertVersion(sqlite, {
      id: "ver-new-low-number",
      draftId: "draft-new",
      versionNumber: 1,
      createdAt: hoursBefore(NOW.getTime(), 2),
      fullName: "Zoë Müller",
    });

    const packet = await bundleApplicationPacketZip("app-1", {
      includePdf: false,
      db,
    });

    expect(packet.filename).toBe("Zoe_Muller_Company_Role_Packet.zip");
    expect(packet.filename).toMatch(/^[\x20-\x7e]+$/);
    for (const file of packet.includedFiles) {
      expect(file).toMatch(/^[\x20-\x7e]+$/);
    }
    const zip = await JSZip.loadAsync(packet.buffer);
    const names = Object.keys(zip.files);
    expect(names.every((name) => /^[\x20-\x7e]+$/.test(name))).toBe(true);
  });
});

describe("application date validation (BUG-078)", () => {
  it("rejects invalid appliedAt values and normalizes valid ones", () => {
    const { db } = setupBase();

    expect(
      TransitionApplicationStatusSchema.safeParse({
        newStatus: "applied",
        appliedAt: "not-a-date",
      }).success
    ).toBe(false);

    expect(() =>
      transitionApplicationStatus(
        {
          applicationId: "app-1",
          newStatus: "applied",
          confirmSubmission: true,
          appliedAt: "not-a-date",
        },
        db,
        () => NOW
      )
    ).toThrow(/valid ISO-8601/);

    const detail = transitionApplicationStatus(
      {
        applicationId: "app-1",
        newStatus: "applied",
        confirmSubmission: true,
        appliedAt: "2026-01-02",
      },
      db,
      () => NOW
    );
    expect(detail.appliedAt).toBe("2026-01-02T00:00:00.000Z");
    expect(snapshotOf(detail).appliedAt).toBe("2026-01-02T00:00:00.000Z");
  });
});

describe("cover letter generation concurrency (BUG-080)", () => {
  it("preserves a user edit made while generation is running", async () => {
    const context = createTestDatabase();
    const { db, sqlite } = context;
    cleanups.push(context.cleanup);

    upsertProfile(
      {
        fullName: "Jordan Patel",
        email: "jordan@example.com",
        location: "Seattle, WA",
        headline: "Senior Engineer",
        summary: "Built TypeScript and SQLite local-first applications.",
        verificationStatus: "verified",
        origin: "manual",
      },
      db
    );
    createExperience(
      {
        employer: "Northwind Labs",
        title: "Senior Software Engineer",
        startDate: "2021-04",
        isCurrent: true,
        description:
          "Architected a Next.js and SQLite sync engine serving 15k weekly users.",
        verificationStatus: "verified",
        origin: "manual",
      },
      db
    );
    insertSearchProfile(sqlite, "sp-1", "Primary");
    insertJob(sqlite);
    insertApplication(sqlite);
    insertCoverLetter(sqlite, {
      id: "cl-1",
      text: "Original generated text.",
      contentHash: "hash-generated",
    });

    const pending = generateAndSaveCoverLetter({
      jobId: "job-1",
      searchProfileId: "sp-1",
      applicationId: "app-1",
      mode: "deterministic",
      regenerate: true,
      db,
      now: () => NOW,
    });

    const editedContent = {
      greeting: "Dear Edited,",
      paragraphs: [
        { id: "p-1", text: "User typed this while generating.", evidenceRefs: [] },
      ],
      closing: "Best,",
      signature: "Jordan",
    };
    const editedAt = new Date(NOW.getTime() + 60_000).toISOString();
    sqlite
      .prepare(
        `UPDATE cover_letters
         SET structured_content_json = ?, content_hash = ?, user_edited_state = 'user_edited', updated_at = ?
         WHERE id = 'cl-1'`
      )
      .run(JSON.stringify(editedContent), "hash-user-edited", editedAt);

    const detail = await pending;
    expect(detail.content.greeting).toBe("Dear Edited,");
    expect(detail.text).toContain("User typed this while generating.");
    expect(detail.userEditedState).toBe("user_edited");
    expect(detail.contentHash).toBe("hash-user-edited");

    const row = sqlite
      .prepare(
        `SELECT user_edited_state, content_hash FROM cover_letters WHERE id = 'cl-1'`
      )
      .get() as { user_edited_state: string; content_hash: string };
    expect(row.user_edited_state).toBe("user_edited");
    expect(row.content_hash).toBe("hash-user-edited");
  });
});

describe("offer timeline note (BUG-077)", () => {
  it("labels the annualized total as per year regardless of the offer period", () => {
    const { db, sqlite } = setupBase({ applicationStatus: "applied" });

    createOffer(
      "app-1",
      {
        status: "received",
        baseAmount: 10_000,
        currency: "USD",
        period: "month",
      },
      db,
      () => NOW
    );

    const event = sqlite
      .prepare(
        `SELECT note FROM application_events
         WHERE application_id = 'app-1' AND new_status = 'offer'`
      )
      .get() as { note: string | null };
    expect(event.note).toBe("Offer recorded: annualized 120,000 USD per year.");
    expect(event.note).not.toContain("per month");
  });
});

describe("weekly trend without applied timestamps (BUG-079)", () => {
  it("buckets response/interview/offer events from their own timestamps", () => {
    const context = createTestDatabase();
    const { db, sqlite } = context;
    cleanups.push(context.cleanup);
    insertSearchProfile(sqlite, "sp-1", "Primary");
    insertJob(sqlite);
    insertApplication(sqlite, {
      status: "response_received",
      appliedAt: null,
      createdAt: new Date(NOW.getTime() - 10 * DAY_MS).toISOString(),
      updatedAt: new Date(NOW.getTime() - 5 * DAY_MS).toISOString(),
    });
    sqlite
      .prepare(
        `INSERT INTO application_events (id, application_id, prior_status, new_status, occurred_at)
         VALUES ('ev-1', 'app-1', 'applied', 'response_received', ?)`
      )
      .run(new Date(NOW.getTime() - 3 * DAY_MS).toISOString());

    const analytics = getAnalyticsData({ days: 90, db, sqlite, now: NOW });
    expect(analytics.totals.responses).toBe(1);
    expect(
      analytics.weeklyTrend.reduce((sum, week) => sum + week.responses, 0)
    ).toBe(1);
  });
});

describe("notification stability (BUG-074 / BUG-075)", () => {
  function insertSource(
    sqlite: SqliteDatabase,
    input: { id: string; healthState: string; failures: number }
  ): void {
    sqlite
      .prepare(
        `INSERT INTO job_sources (id, source_type, display_name, health_state,
           consecutive_failures, config_json, enabled, created_at, updated_at)
         VALUES (?, 'greenhouse', 'Acme Feed', ?, ?, '{}', 1, ?, ?)`
      )
      .run(input.id, input.healthState, input.failures, NOW_ISO, NOW_ISO);
  }

  function insertOffer(
    sqlite: SqliteDatabase,
    input: { id: string; deadline: string; status?: string }
  ): void {
    sqlite
      .prepare(
        `INSERT INTO application_offers (id, application_id, status, decision_deadline,
           created_at, updated_at)
         VALUES (?, 'app-1', ?, ?, ?, ?)`
      )
      .run(input.id, input.status ?? "received", input.deadline, NOW_ISO, NOW_ISO);
  }

  function insertInterview(
    sqlite: SqliteDatabase,
    input: { id: string; scheduledAt: string; outcome?: string }
  ): void {
    sqlite
      .prepare(
        `INSERT INTO interview_rounds (id, application_id, round_number, round_type,
           scheduled_at, outcome, created_at, updated_at)
         VALUES (?, 'app-1', 1, 'technical', ?, ?, ?, ?)`
      )
      .run(
        input.id,
        input.scheduledAt,
        input.outcome ?? "scheduled",
        NOW_ISO,
        NOW_ISO
      );
  }

  it("keeps the offer-deadline alert visible on the deadline day", () => {
    const { db, sqlite } = setupBase();
    insertOffer(sqlite, { id: "offer-today", deadline: "2026-06-15" });
    insertOffer(sqlite, { id: "offer-yesterday", deadline: "2026-06-14" });
    insertOffer(sqlite, { id: "offer-tomorrow", deadline: "2026-06-16" });

    refreshNotifications({ db, sqlite, now: NOW });

    const items = listNotifications({ db, sqlite }).notifications.filter(
      (item) => item.kind === "offer_deadline"
    );
    expect(items.map((item) => item.dedupeKey).sort()).toEqual([
      "offer_deadline:offer-today",
      "offer_deadline:offer-tomorrow",
    ]);
    expect(
      getUnreadNotificationCounts({ db, sqlite }).unreadCounts.offer_deadline
    ).toBe(2);
  });

  it("uses stable keys, updates rows in place and retracts stale notifications", () => {
    const { db, sqlite } = setupBase({
      applicationStatus: "applied",
      appliedAt: NOW_ISO,
    });
    insertSource(sqlite, { id: "src-1", healthState: "failing", failures: 2 });
    insertInterview(sqlite, {
      id: "ir-1",
      scheduledAt: new Date(NOW.getTime() + 2 * DAY_MS).toISOString(),
    });
    insertOffer(sqlite, {
      id: "offer-1",
      deadline: new Date(NOW.getTime() + 5 * DAY_MS).toISOString(),
    });

    const first = refreshNotifications({ db, sqlite, now: NOW });
    expect(first.inserted).toBe(3);
    const initial = listNotifications({ db, sqlite }).notifications;
    const sourceItem = initial.find((item) => item.kind === "source_failure")!;
    const interviewItem = initial.find(
      (item) => item.kind === "interview_scheduled"
    )!;

    sqlite
      .prepare(
        `UPDATE job_sources SET consecutive_failures = 5 WHERE id = 'src-1'`
      )
      .run();
    sqlite
      .prepare(
        `UPDATE interview_rounds SET scheduled_at = ? WHERE id = 'ir-1'`
      )
      .run(new Date(NOW.getTime() + 3 * DAY_MS).toISOString());

    const second = refreshNotifications({ db, sqlite, now: NOW });
    expect(second.inserted).toBe(0);
    expect(second.updated).toBe(3);
    expect(second.retracted).toBe(0);
    const afterUpdate = listNotifications({ db, sqlite }).notifications;
    expect(afterUpdate).toHaveLength(3);
    const updatedSource = afterUpdate.find(
      (item) => item.kind === "source_failure"
    )!;
    expect(updatedSource.id).toBe(sourceItem.id);
    expect(updatedSource.body).toContain("5 consecutive failures");
    expect(
      afterUpdate.find((item) => item.kind === "interview_scheduled")!.id
    ).toBe(interviewItem.id);

    sqlite
      .prepare(
        `UPDATE job_sources SET health_state = 'healthy', consecutive_failures = 0 WHERE id = 'src-1'`
      )
      .run();
    sqlite
      .prepare(`UPDATE interview_rounds SET outcome = 'completed' WHERE id = 'ir-1'`)
      .run();
    sqlite
      .prepare(`UPDATE application_offers SET status = 'accepted' WHERE id = 'offer-1'`)
      .run();

    const third = refreshNotifications({ db, sqlite, now: NOW });
    expect(third.retracted).toBe(3);
    expect(listNotifications({ db, sqlite }).notifications).toHaveLength(0);
    expect(getUnreadNotificationCounts({ db, sqlite }).unreadTotal).toBe(0);
  });
});
