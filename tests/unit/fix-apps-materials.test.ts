import { afterEach, describe, expect, it } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import {
  ApplicationServiceError,
  buildPacketContentDisposition,
  bundleApplicationPacketZip,
  createOrPrepareApplication,
  getApplicationDetail,
  toHeaderSafeAscii,
  transitionApplicationStatus,
  updateApplicationMetadata,
} from "@/server/services/applications";
import {
  listAnswerBankEntries,
  normalizeBankQuestion,
  saveAnswerToBank,
  updateAnswerBankEntry,
} from "@/server/services/answer-bank";

const NOW = new Date("2026-03-10T12:00:00.000Z");
const NOW_ISO = NOW.toISOString();

type TestContext = ReturnType<typeof createTestDatabase>;
const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

function setup(options?: { companyName?: string; jobTitle?: string }): TestContext {
  const context = createTestDatabase();
  cleanups.push(context.cleanup);
  const { sqlite } = context;

  const insertProfile = sqlite.prepare(
    `INSERT INTO search_profiles (id, name, created_at, updated_at)
     VALUES (?, ?, ?, ?)`
  );
  insertProfile.run("sp-1", "Primary", NOW_ISO, NOW_ISO);
  insertProfile.run("sp-2", "Other profile", NOW_ISO, NOW_ISO);

  sqlite
    .prepare(
      `INSERT INTO jobs
         (id, company_name, title, description_text, description_hash,
          first_seen_at, last_seen_at, last_verified_at, created_at, updated_at)
       VALUES (?, ?, ?, 'Build reliable systems.', 'hash-job-1', ?, ?, ?, ?, ?)`
    )
    .run(
      "job-1",
      options?.companyName ?? "Acme, Inc.",
      options?.jobTitle ?? "Senior Platform Engineer",
      NOW_ISO,
      NOW_ISO,
      NOW_ISO,
      NOW_ISO,
      NOW_ISO
    );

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
    searchProfileId?: string;
    text?: string;
    updatedAt?: string;
  }
): void {
  const structured = JSON.stringify({
    greeting: "Dear Hiring Team,",
    paragraphs: [
      {
        id: "p-1",
        text: input.text ?? "I am excited about this role.",
        evidenceRefs: [],
      },
    ],
    closing: "Sincerely,",
    signature: "Candidate",
  });
  context.sqlite
    .prepare(
      `INSERT INTO cover_letters
         (id, job_id, search_profile_id, application_id, structured_content_json,
          content_hash, created_at, updated_at)
       VALUES (?, 'job-1', ?, 'app-1', ?, ?, ?, ?)`
    )
    .run(
      input.id,
      input.searchProfileId ?? "sp-1",
      structured,
      `hash-${input.id}`,
      input.updatedAt ?? NOW_ISO,
      input.updatedAt ?? NOW_ISO
    );
}

function insertAnswer(
  context: TestContext,
  input: {
    id: string;
    promptKey: string;
    promptText: string;
    answerText: string;
    searchProfileId?: string;
    createdAt?: string;
    updatedAt?: string;
  }
): void {
  context.sqlite
    .prepare(
      `INSERT INTO application_answers
         (id, job_id, search_profile_id, application_id, prompt_key, prompt_text,
          answer_text, content_hash, created_at, updated_at)
       VALUES (?, 'job-1', ?, 'app-1', ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.id,
      input.searchProfileId ?? "sp-1",
      input.promptKey,
      input.promptText,
      input.answerText,
      `hash-${input.id}`,
      input.createdAt ?? NOW_ISO,
      input.updatedAt ?? NOW_ISO
    );
}

const EMPTY_RESUME_DOC = JSON.stringify({
  version: 1,
  header: { fullName: "Avery Chen", links: [] },
  sections: [],
});

function insertResumeVersion(
  context: TestContext,
  input: {
    id: string;
    versionNumber: number;
    searchProfileId?: string;
    createdAt: string;
    structuredContentJson?: string;
    fullName?: string;
  }
): void {
  const draftId = `draft-${input.id}`;
  context.sqlite
    .prepare(
      `INSERT INTO resume_drafts
         (id, job_id, search_profile_id, career_profile_snapshot_json,
          career_profile_hash, job_snapshot_json, job_description_hash,
          structured_content_json, created_at, updated_at)
       VALUES (?, 'job-1', ?, '{}', 'h', '{}', 'h', '{}', ?, ?)`
    )
    .run(draftId, input.searchProfileId ?? "sp-1", input.createdAt, input.createdAt);

  const structured =
    input.structuredContentJson ??
    (input.fullName
      ? JSON.stringify({
          version: 1,
          header: { fullName: input.fullName, links: [] },
          sections: [],
        })
      : EMPTY_RESUME_DOC);

  context.sqlite
    .prepare(
      `INSERT INTO resume_versions
         (id, resume_draft_id, version_number, job_id, search_profile_id,
          job_description_snapshot_json, job_description_hash,
          career_profile_snapshot_json, career_profile_hash,
          structured_content_json, claim_evidence_snapshot_json,
          content_hash, created_at)
       VALUES (?, ?, ?, 'job-1', ?, '{}', 'h', '{}', 'h', ?, '{}', ?, ?)`
    )
    .run(
      input.id,
      draftId,
      input.versionNumber,
      input.searchProfileId ?? "sp-1",
      structured,
      `content-${input.id}`,
      input.createdAt
    );
}

function snapshotOf(context: TestContext) {
  const row = context.sqlite
    .prepare(
      `SELECT submitted_materials_snapshot_json AS json,
              submitted_materials_hash AS hash,
              applied_at AS appliedAt
         FROM applications WHERE id = 'app-1'`
    )
    .get() as { json: string | null; hash: string | null; appliedAt: string | null };
  return {
    json: row.json,
    hash: row.hash,
    appliedAt: row.appliedAt,
    snapshot: row.json ? JSON.parse(row.json) : null,
  };
}

describe("BUG-069 explicit material exclusions in the frozen snapshot", () => {
  it("freezes exactly the checked materials when cover letter and answers are explicitly excluded", () => {
    const context = setup();
    insertCoverLetter(context, { id: "cl-1" });
    insertAnswer(context, {
      id: "ans-1",
      promptKey: "why_company",
      promptText: "Why this company?",
      answerText: "Mission alignment.",
    });
    insertResumeVersion(context, {
      id: "v-1",
      versionNumber: 1,
      createdAt: "2026-03-01T00:00:00.000Z",
    });

    const detail = transitionApplicationStatus(
      {
        applicationId: "app-1",
        newStatus: "applied",
        confirmSubmission: true,
        resumeVersionId: "v-1",
        coverLetterId: null,
        answerIds: [],
      },
      context.db,
      () => NOW
    );

    const snapshot = detail.submittedMaterialsSnapshot as {
      coverLetterId: string | null;
      coverLetter: unknown;
      answerIds: string[];
      answers: unknown[];
      resumeVersionId: string | null;
    };
    expect(snapshot.coverLetterId).toBeNull();
    expect(snapshot.coverLetter).toBeNull();
    expect(snapshot.answerIds).toEqual([]);
    expect(snapshot.answers).toEqual([]);
    expect(snapshot.resumeVersionId).toBe("v-1");
  });

  it("still auto-selects materials when the selection is unspecified", () => {
    const context = setup();
    insertCoverLetter(context, { id: "cl-1" });
    insertAnswer(context, {
      id: "ans-1",
      promptKey: "why_company",
      promptText: "Why this company?",
      answerText: "Mission alignment.",
    });

    const detail = transitionApplicationStatus(
      {
        applicationId: "app-1",
        newStatus: "applied",
        confirmSubmission: true,
      },
      context.db,
      () => NOW
    );

    const snapshot = detail.submittedMaterialsSnapshot as {
      coverLetterId: string | null;
      answerIds: string[];
    };
    expect(snapshot.coverLetterId).toBe("cl-1");
    expect(snapshot.answerIds).toEqual(["ans-1"]);
  });
});

describe("BUG-070 the submission snapshot is immutable across re-transitions", () => {
  it("keeps the original snapshot/hash/confirmation time when re-applying", () => {
    const context = setup();
    insertCoverLetter(context, { id: "cl-1", text: "Original submitted letter." });
    insertCoverLetter(context, {
      id: "cl-2",
      text: "Regenerated letter that was not submitted.",
      updatedAt: "2026-03-09T00:00:00.000Z",
    });

    transitionApplicationStatus(
      {
        applicationId: "app-1",
        newStatus: "applied",
        confirmSubmission: true,
        coverLetterId: "cl-1",
        answerIds: [],
        appliedAt: "2026-03-01T09:00:00.000Z",
      },
      context.db,
      () => NOW
    );
    const first = snapshotOf(context);

    transitionApplicationStatus(
      { applicationId: "app-1", newStatus: "interviewing" },
      context.db,
      () => NOW
    );
    const detail = transitionApplicationStatus(
      {
        applicationId: "app-1",
        newStatus: "applied",
        confirmSubmission: true,
        coverLetterId: "cl-2",
        appliedAt: "2026-03-01T09:00:00.000Z",
        note: "Status changed back after an interview.",
      },
      context.db,
      () => NOW
    );
    const second = snapshotOf(context);

    expect(second.json).toBe(first.json);
    expect(second.hash).toBe(first.hash);
    expect(second.snapshot.confirmedAt).toBe(first.snapshot.confirmedAt);
    expect(second.snapshot.coverLetterId).toBe("cl-1");
    expect(detail.appliedAt).toBe("2026-03-01T09:00:00.000Z");
  });

  it("preserves the applied date unless explicitly changed", () => {
    const context = setup();
    transitionApplicationStatus(
      {
        applicationId: "app-1",
        newStatus: "applied",
        confirmSubmission: true,
        appliedAt: "2026-03-01T09:00:00.000Z",
      },
      context.db,
      () => NOW
    );

    const detail = transitionApplicationStatus(
      { applicationId: "app-1", newStatus: "applied", confirmSubmission: true },
      context.db,
      () => NOW
    );
    expect(detail.appliedAt).toBe("2026-03-01T09:00:00.000Z");
  });

  it("only rebuilds the snapshot when resetSnapshot is explicitly requested, with an audit note", () => {
    const context = setup();
    insertCoverLetter(context, { id: "cl-1" });
    insertCoverLetter(context, { id: "cl-2", updatedAt: "2026-03-09T00:00:00.000Z" });

    transitionApplicationStatus(
      {
        applicationId: "app-1",
        newStatus: "applied",
        confirmSubmission: true,
        coverLetterId: "cl-1",
      },
      context.db,
      () => NOW
    );
    const first = snapshotOf(context);

    const detail = transitionApplicationStatus(
      {
        applicationId: "app-1",
        newStatus: "applied",
        confirmSubmission: true,
        coverLetterId: "cl-2",
        resetSnapshot: true,
      },
      context.db,
      () => NOW
    );
    const second = snapshotOf(context);

    expect(second.hash).not.toBe(first.hash);
    expect(second.snapshot.coverLetterId).toBe("cl-2");
    expect(
      detail.events.some((event) =>
        (event.note ?? "").includes("snapshot reset")
      )
    ).toBe(true);
  });
});

describe("BUG-071 answer-row dedupe keeps answers", () => {
  it("does not drop a later row whose canonical key pointed at a replaced row", () => {
    const context = setup();
    insertAnswer(context, {
      id: "ans-1",
      promptKey: "q_a",
      promptText: "Question one",
      answerText: "",
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
    });
    insertAnswer(context, {
      id: "ans-2",
      promptKey: "q_b",
      promptText: "Question one",
      answerText: "Answer two",
      createdAt: "2026-03-02T00:00:00.000Z",
      updatedAt: "2026-03-02T00:00:00.000Z",
    });
    insertAnswer(context, {
      id: "ans-3",
      promptKey: "q_a",
      promptText: "Question three",
      answerText: "Answer three",
      createdAt: "2026-03-03T00:00:00.000Z",
      updatedAt: "2026-03-03T00:00:00.000Z",
    });

    const detail = getApplicationDetail("app-1", context.db)!;
    expect(detail.answers.map((answer) => answer.id)).toContain("ans-3");
  });
});

describe("BUG-072 non-Latin question normalization", () => {
  it("keeps distinct non-Latin application answers instead of collapsing them", () => {
    const context = setup();
    insertAnswer(context, {
      id: "ans-jp-1",
      promptKey: "custom_1",
      promptText: "なぜこの会社ですか？",
      answerText: "理念に共感しています。",
    });
    insertAnswer(context, {
      id: "ans-jp-2",
      promptKey: "custom_2",
      promptText: "あなたの強みは何ですか？",
      answerText: "複雑な問題を分解できます。",
    });

    const detail = getApplicationDetail("app-1", context.db)!;
    expect(detail.answers).toHaveLength(2);
    expect(detail.answers.map((answer) => answer.promptText)).toEqual(
      expect.arrayContaining(["なぜこの会社ですか？", "あなたの強みは何ですか？"])
    );
  });

  it("saves, searches and updates non-Latin answer-bank questions", () => {
    const context = setup();
    const saved = saveAnswerToBank(
      {
        question: "なぜこの会社で働きたいですか？",
        answerText: "プロダクトの方向性に共感しています。",
      },
      context.db,
      () => NOW
    );
    expect(saved.created).toBe(true);
    expect(saved.entry.normalizedQuestion).toBe(
      normalizeBankQuestion("なぜこの会社で働きたいですか？")
    );
    expect(saved.entry.normalizedQuestion.length).toBeGreaterThan(0);

    const results = listAnswerBankEntries(context.db, { query: "会社" });
    expect(results.map((entry) => entry.id)).toContain(saved.entry.id);

    const updated = updateAnswerBankEntry(
      saved.entry.id,
      { answerText: "更新した回答です。" },
      context.db,
      () => NOW
    );
    expect(updated.answerText).toBe("更新した回答です。");
  });
});

describe("BUG-073 latest resume version uses global recency", () => {
  it("auto-attaches the newest version by creation time, not the highest per-draft number", () => {
    const context = setup();
    insertResumeVersion(context, {
      id: "v-newer-number-one",
      versionNumber: 1,
      createdAt: "2026-03-05T00:00:00.000Z",
    });
    insertResumeVersion(context, {
      id: "v-older-number-seven",
      versionNumber: 7,
      createdAt: "2026-02-01T00:00:00.000Z",
    });

    const detail = transitionApplicationStatus(
      {
        applicationId: "app-1",
        newStatus: "applied",
        confirmSubmission: true,
        answerIds: [],
        coverLetterId: null,
      },
      context.db,
      () => NOW
    );
    const snapshot = detail.submittedMaterialsSnapshot as {
      resumeVersionId: string | null;
    };
    expect(snapshot.resumeVersionId).toBe("v-newer-number-one");

    const refreshed = getApplicationDetail("app-1", context.db)!;
    expect(refreshed.resumeVersions[0].id).toBe("v-newer-number-one");
  });

  it("exports the newest version by creation time in the packet", async () => {
    const context = setup();
    insertResumeVersion(context, {
      id: "v-valid-newer",
      versionNumber: 1,
      createdAt: "2026-03-05T00:00:00.000Z",
    });
    insertResumeVersion(context, {
      id: "v-broken-older",
      versionNumber: 9,
      createdAt: "2026-02-01T00:00:00.000Z",
      structuredContentJson: JSON.stringify({
        version: 1,
        header: { fullName: "Broken", links: [] },
        sections: "not-an-array",
      }),
    });

    const packet = await bundleApplicationPacketZip("app-1", {
      includePdf: false,
      db: context.db,
    });
    expect(packet.filename.endsWith("_Packet.zip")).toBe(true);
  });
});

describe("BUG-076 packet filenames stay ASCII with an RFC 5987 UTF-8 name", () => {
  it("builds an ASCII download filename and a UTF-8 display filename", async () => {
    const context = setup({
      companyName: "株式会社サンプル",
      jobTitle: "シニアエンジニア",
    });
    insertResumeVersion(context, {
      id: "v-cjk",
      versionNumber: 1,
      createdAt: "2026-03-05T00:00:00.000Z",
      fullName: "山田太郎",
    });

    const packet = await bundleApplicationPacketZip("app-1", {
      includePdf: false,
      db: context.db,
    });

    expect(packet.filename).toMatch(/^[\x20-\x7E]+$/);
    expect(packet.filenameUtf8).toContain("株式会社サンプル");
    expect(packet.includedFiles.every((file) => /^[\x20-\x7E]+$/.test(file))).toBe(
      true
    );

    const disposition = buildPacketContentDisposition(
      packet.filename,
      packet.filenameUtf8
    );
    expect(disposition).toContain(`filename="${packet.filename}"`);
    expect(disposition).toContain("filename*=UTF-8''");
    expect(disposition).not.toMatch(/[^\x20-\x7E]/);

    expect(toHeaderSafeAscii('a"b\r\nc')).toBe("a_b__c");
  });
});

describe("BUG-078 appliedAt is validated and stored as canonical ISO", () => {
  it("rejects an unparseable appliedAt", () => {
    const context = setup();
    expect(() =>
      transitionApplicationStatus(
        {
          applicationId: "app-1",
          newStatus: "applied",
          confirmSubmission: true,
          appliedAt: "not-a-date",
        },
        context.db,
        () => NOW
      )
    ).toThrow(/valid ISO-8601/);
  });

  it("normalizes an offset timestamp to UTC ISO", () => {
    const context = setup();
    const detail = transitionApplicationStatus(
      {
        applicationId: "app-1",
        newStatus: "applied",
        confirmSubmission: true,
        appliedAt: "2026-01-15T12:00:00+05:30",
      },
      context.db,
      () => NOW
    );
    expect(detail.appliedAt).toBe("2026-01-15T06:30:00.000Z");
    expect(snapshotOf(context).snapshot.appliedAt).toBe(
      "2026-01-15T06:30:00.000Z"
    );
  });
});

describe("BUG-157 materials are scoped to the application's search profile", () => {
  it("rejects another profile's resume version, cover letter and answers", () => {
    const context = setup();
    insertResumeVersion(context, {
      id: "v-foreign",
      versionNumber: 1,
      searchProfileId: "sp-2",
      createdAt: "2026-03-05T00:00:00.000Z",
    });
    insertCoverLetter(context, { id: "cl-foreign", searchProfileId: "sp-2" });
    insertAnswer(context, {
      id: "ans-foreign",
      promptKey: "why_company",
      promptText: "Why this company?",
      answerText: "Foreign profile answer.",
      searchProfileId: "sp-2",
    });

    const expectCode = (fn: () => unknown, code: string) => {
      try {
        fn();
        throw new Error("expected a failure");
      } catch (err) {
        expect(err).toBeInstanceOf(ApplicationServiceError);
        expect((err as ApplicationServiceError).code).toBe(code);
      }
    };

    expectCode(
      () =>
        transitionApplicationStatus(
          {
            applicationId: "app-1",
            newStatus: "applied",
            confirmSubmission: true,
            resumeVersionId: "v-foreign",
          },
          context.db,
          () => NOW
        ),
      "VERSION_NOT_FOUND"
    );
    expectCode(
      () =>
        transitionApplicationStatus(
          {
            applicationId: "app-1",
            newStatus: "applied",
            confirmSubmission: true,
            coverLetterId: "cl-foreign",
          },
          context.db,
          () => NOW
        ),
      "COVER_LETTER_NOT_FOUND"
    );
    expectCode(
      () =>
        transitionApplicationStatus(
          {
            applicationId: "app-1",
            newStatus: "applied",
            confirmSubmission: true,
            answerIds: ["ans-foreign"],
          },
          context.db,
          () => NOW
        ),
      "ANSWER_NOT_FOUND"
    );
    expectCode(
      () =>
        createOrPrepareApplication(
          { jobId: "job-1", searchProfileId: "sp-1", resumeVersionId: "v-foreign" },
          context.db
        ),
      "VERSION_NOT_FOUND"
    );
    expectCode(
      () =>
        updateApplicationMetadata(
          "app-1",
          { resumeVersionId: "v-foreign" },
          context.db
        ),
      "VERSION_NOT_FOUND"
    );
  });

  it("never freezes another profile's materials when auto-selecting", () => {
    const context = setup();
    insertCoverLetter(context, { id: "cl-foreign", searchProfileId: "sp-2" });
    insertAnswer(context, {
      id: "ans-foreign",
      promptKey: "why_company",
      promptText: "Why this company?",
      answerText: "Foreign profile answer.",
      searchProfileId: "sp-2",
    });

    const detail = transitionApplicationStatus(
      {
        applicationId: "app-1",
        newStatus: "applied",
        confirmSubmission: true,
      },
      context.db,
      () => NOW
    );
    const snapshot = detail.submittedMaterialsSnapshot as {
      coverLetterId: string | null;
      answerIds: string[];
    };
    expect(snapshot.coverLetterId).toBeNull();
    expect(snapshot.answerIds).toEqual([]);
  });

  it("rejects another profile's cover letter and version when bundling a packet", async () => {
    const context = setup();
    insertResumeVersion(context, {
      id: "v-scoped",
      versionNumber: 1,
      createdAt: "2026-03-01T00:00:00.000Z",
    });
    insertCoverLetter(context, { id: "cl-foreign", searchProfileId: "sp-2" });
    insertResumeVersion(context, {
      id: "v-foreign",
      versionNumber: 1,
      searchProfileId: "sp-2",
      createdAt: "2026-03-05T00:00:00.000Z",
    });

    await expect(
      bundleApplicationPacketZip("app-1", {
        includePdf: false,
        coverLetterId: "cl-foreign",
        db: context.db,
      })
    ).rejects.toMatchObject({ code: "COVER_LETTER_NOT_FOUND" });

    await expect(
      bundleApplicationPacketZip("app-1", {
        includePdf: false,
        resumeVersionId: "v-foreign",
        db: context.db,
      })
    ).rejects.toMatchObject({ code: "VERSION_NOT_FOUND" });
  });
});
