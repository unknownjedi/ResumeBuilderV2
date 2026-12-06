import { afterEach, describe, expect, it } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import {
  createApplicationFollowup,
  listApplicationFollowups,
} from "@/server/services/applications";
import {
  normalizeBankQuestion,
  applyAnswerBankEntry,
  listAnswerBankEntries,
  saveApplicationAnswerToBank,
  saveAnswerToBank,
  updateAnswerBankEntry,
} from "@/server/services/answer-bank";
import {
  buildCalendarIcs,
  escapeIcsText,
  foldIcsLine,
} from "@/server/services/calendar";
import {
  createInterviewRound,
  listInterviewRounds,
  normalizeInterviewDate,
  pickNextInterview,
  updateInterviewRound,
} from "@/server/services/interviews";
import {
  annualizedOfferTotal,
  compareOffers,
  createOffer,
  listOffers,
  updateOffer,
} from "@/server/services/offers";

const NOW = new Date("2026-01-15T12:00:00.000Z");
const NOW_ISO = NOW.toISOString();

type TestContext = ReturnType<typeof createTestDatabase>;
const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

function setup(options?: {
  applicationStatus?: string;
  appId?: string;
  withSecondApplication?: boolean;
}): TestContext & { appId: string } {
  const context = createTestDatabase();
  cleanups.push(context.cleanup);
  const { sqlite } = context;
  const appId = options?.appId ?? "app-1";

  sqlite
    .prepare(
      `INSERT INTO search_profiles (id, name, created_at, updated_at)
       VALUES (?, ?, ?, ?)`
    )
    .run("sp-1", "Engineering", NOW_ISO, NOW_ISO);

  const insertJob = sqlite.prepare(
    `INSERT INTO jobs (id, company_name, title, description_text, description_hash, first_seen_at, last_seen_at, last_verified_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  insertJob.run(
    "job-1",
    "Acme, Inc.",
    "Senior Platform Engineer",
    "Build reliable systems.",
    "hash-1",
    NOW_ISO,
    NOW_ISO,
    NOW_ISO,
    NOW_ISO,
    NOW_ISO
  );
  insertJob.run(
    "job-2",
    "Globex Corp",
    "Staff Engineer",
    "Lead platform teams.",
    "hash-2",
    NOW_ISO,
    NOW_ISO,
    NOW_ISO,
    NOW_ISO,
    NOW_ISO
  );

  const insertApplication = sqlite.prepare(
    `INSERT INTO applications (id, job_id, search_profile_id, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  insertApplication.run(
    appId,
    "job-1",
    "sp-1",
    options?.applicationStatus ?? "applied",
    NOW_ISO,
    NOW_ISO
  );
  if (options?.withSecondApplication) {
    insertApplication.run(
      "app-2",
      "job-2",
      "sp-1",
      "applied",
      NOW_ISO,
      NOW_ISO
    );
  }

  return { ...context, appId };
}

function insertAnswer(
  context: TestContext,
  input: {
    id: string;
    promptKey: string;
    promptText: string;
    answerText: string;
    applicationId?: string | null;
  }
) {
  context.sqlite
    .prepare(
      `INSERT INTO application_answers
        (id, job_id, search_profile_id, application_id, prompt_key, prompt_text, answer_text, content_hash, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.id,
      "job-1",
      "sp-1",
      input.applicationId ?? "app-1",
      input.promptKey,
      input.promptText,
      input.answerText,
      `hash-${input.id}`,
      NOW_ISO,
      NOW_ISO
    );
}

function applicationRow(context: TestContext, appId = "app-1") {
  return context.sqlite
    .prepare(`SELECT status FROM applications WHERE id = ?`)
    .get(appId) as { status: string } | undefined;
}

function eventRows(context: TestContext, appId = "app-1") {
  return context.sqlite
    .prepare(
      `SELECT prior_status, new_status, note FROM application_events WHERE application_id = ? ORDER BY occurred_at ASC`
    )
    .all(appId) as Array<{
    prior_status: string | null;
    new_status: string;
    note: string | null;
  }>;
}

describe("interview rounds", () => {
  it("auto-numbers rounds and advances applied applications to interviewing", () => {
    const context = setup();
    const first = createInterviewRound(
      context.appId,
      {
        roundType: "recruiter_screen",
        scheduledAt: "2026-02-01T10:00:00.000Z",
        durationMinutes: 30,
        interviewer: "Jordan Lee",
      },
      context.db,
      () => NOW
    );
    expect(first.roundNumber).toBe(1);
    expect(first.outcome).toBe("scheduled");
    expect(applicationRow(context)?.status).toBe("interviewing");
    expect(eventRows(context)).toEqual([
      {
        prior_status: "applied",
        new_status: "interviewing",
        note: "Interview round 1 scheduled.",
      },
    ]);

    const second = createInterviewRound(
      context.appId,
      { roundType: "technical", scheduledAt: "2026-02-05T15:00:00.000Z" },
      context.db,
      () => NOW
    );
    expect(second.roundNumber).toBe(2);
    expect(applicationRow(context)?.status).toBe("interviewing");
    // No duplicate status event once already interviewing.
    expect(eventRows(context)).toHaveLength(1);
    expect(listInterviewRounds(context.appId, context.db)).toHaveLength(2);
  });

  it("validates ISO dates, duration range and enums", () => {
    const context = setup();
    expect(() =>
      createInterviewRound(
        context.appId,
        { scheduledAt: "not-a-date" },
        context.db
      )
    ).toThrow(/valid ISO-8601/);
    expect(() =>
      createInterviewRound(
        context.appId,
        { scheduledAt: "2026-02-01T10:00:00.000Z", durationMinutes: 0 },
        context.db
      )
    ).toThrow();
    expect(() =>
      createInterviewRound(
        context.appId,
        { scheduledAt: "2026-02-01T10:00:00.000Z", durationMinutes: 481 },
        context.db
      )
    ).toThrow();
    expect(() =>
      createInterviewRound(
        context.appId,
        { roundType: "panel_lunch" as never },
        context.db
      )
    ).toThrow();
    expect(normalizeInterviewDate("2026-02-01")).toBe(
      "2026-02-01T00:00:00.000Z"
    );
  });

  it("sets completedAt when an outcome becomes completed/passed/failed", () => {
    const context = setup({ applicationStatus: "interviewing" });
    const round = createInterviewRound(
      context.appId,
      { scheduledAt: "2026-02-01T10:00:00.000Z" },
      context.db,
      () => NOW
    );
    expect(round.completedAt).toBeNull();

    const passed = updateInterviewRound(
      context.appId,
      round.id,
      { outcome: "passed" },
      context.db,
      () => NOW
    );
    expect(passed.completedAt).toBe(NOW_ISO);

    const rescheduled = updateInterviewRound(
      context.appId,
      round.id,
      { outcome: "scheduled" },
      context.db,
      () => NOW
    );
    expect(rescheduled.completedAt).toBe(NOW_ISO);
  });

  it("picks the soonest upcoming scheduled interview", () => {
    const context = setup({ applicationStatus: "interviewing" });
    const future = createInterviewRound(
      context.appId,
      { scheduledAt: "2026-02-10T10:00:00.000Z" },
      context.db,
      () => NOW
    );
    createInterviewRound(
      context.appId,
      { scheduledAt: "2026-03-10T10:00:00.000Z" },
      context.db,
      () => NOW
    );
    createInterviewRound(
      context.appId,
      { scheduledAt: "2026-01-01T10:00:00.000Z", outcome: "passed" },
      context.db,
      () => NOW
    );
    const next = pickNextInterview(
      listInterviewRounds(context.appId, context.db),
      NOW
    );
    expect(next?.id).toBe(future.id);
  });
});

describe("offers and annualized comparison", () => {
  it("annualizes base + bonus + equity/4 and advances to offer", () => {
    const context = setup();
    const offer = createOffer(
      context.appId,
      {
        status: "received",
        baseAmount: 150_000,
        bonusAmount: 20_000,
        equityAmount: 100_000,
        currency: "usd",
        period: "year",
        decisionDeadline: "2026-03-01",
      },
      context.db,
      () => NOW
    );

    expect(offer.currency).toBe("USD");
    expect(offer.decisionDeadline).toBe("2026-03-01");
    expect(annualizedOfferTotal(offer)).toBe(195_000);
    expect(applicationRow(context)?.status).toBe("offer");
    const events = eventRows(context);
    expect(events).toHaveLength(1);
    expect(events[0]?.prior_status).toBe("applied");
    expect(events[0]?.new_status).toBe("offer");
    expect(events[0]?.note).toContain("195,000 USD");
  });

  it("scales monthly amounts and never compares across currencies", () => {
    const context = setup({ applicationStatus: "interviewing" });
    const usdLow = createOffer(
      context.appId,
      { baseAmount: 10_000, period: "month", currency: "USD" },
      context.db,
      () => NOW
    );
    const usdHigh = createOffer(
      context.appId,
      { baseAmount: 150_000, period: "year", currency: "USD" },
      context.db,
      () => NOW
    );
    const eur = createOffer(
      context.appId,
      { baseAmount: 200_000, period: "year", currency: "EUR" },
      context.db,
      () => NOW
    );

    expect(annualizedOfferTotal(usdLow)).toBe(120_000);
    expect(annualizedOfferTotal(usdHigh)).toBe(150_000);
    expect(annualizedOfferTotal(eur)).toBe(200_000);

    const comparison = compareOffers(
      listOffers(context.appId, context.db)
    );
    expect(comparison.map((group) => group.currency).sort()).toEqual([
      "EUR",
      "USD",
    ]);
    const usdGroup = comparison.find((group) => group.currency === "USD");
    const eurGroup = comparison.find((group) => group.currency === "EUR");
    expect(usdGroup?.bestOfferId).toBe(usdHigh.id);
    expect(usdGroup?.offers.find((item) => item.offerId === usdLow.id)?.isBest).toBe(
      false
    );
    expect(eurGroup?.bestOfferId).toBe(eur.id);
    expect(eurGroup?.bestAnnualizedTotal).toBe(200_000);
  });

  it("rejects negative amounts, bad currencies and invalid periods", () => {
    const context = setup();
    expect(() =>
      createOffer(context.appId, { baseAmount: -1 }, context.db)
    ).toThrow();
    expect(() =>
      createOffer(context.appId, { currency: "US" }, context.db)
    ).toThrow();
    expect(() =>
      createOffer(context.appId, { period: "weekly" as never }, context.db)
    ).toThrow();
    expect(() =>
      createOffer(
        context.appId,
        { decisionDeadline: "2026-13-45" },
        context.db
      )
    ).toThrow(/valid ISO-8601/);
  });

  it("updates an offer and keeps the comparison in sync", () => {
    const context = setup({ applicationStatus: "interviewing" });
    const offer = createOffer(
      context.appId,
      { baseAmount: 100_000, currency: "USD", period: "year" },
      context.db,
      () => NOW
    );
    const updated = updateOffer(
      context.appId,
      offer.id,
      { baseAmount: 120_000, status: "negotiating" },
      context.db,
      () => NOW
    );
    expect(updated.baseAmount).toBe(120_000);
    expect(annualizedOfferTotal(updated)).toBe(120_000);
    expect(updated.status).toBe("negotiating");
  });
});

describe("answer bank", () => {
  it("dedupes by normalized question and updates instead of duplicating", () => {
    const context = setup();
    insertAnswer(context, {
      id: "ans-1",
      promptKey: "why_company",
      promptText: "Why this company?",
      answerText: "Because of the product mission.",
    });

    const first = saveApplicationAnswerToBank(
      { applicationAnswerId: "ans-1" },
      context.db,
      () => NOW
    );
    expect(first.created).toBe(true);
    expect(first.entry.normalizedQuestion).toBe(
      normalizeBankQuestion("Why this company?")
    );

    const second = saveAnswerToBank(
      {
        question: "why  THIS company",
        answerText: "Updated reasoning about mission and team.",
        tags: ["mission", "Mission"],
      },
      context.db,
      () => new Date("2026-01-16T00:00:00.000Z")
    );
    expect(second.created).toBe(false);
    expect(second.entry.id).toBe(first.entry.id);
    expect(second.entry.answerText).toContain("Updated reasoning");
    expect(second.entry.tags).toEqual(["mission"]);
    expect(listAnswerBankEntries(context.db)).toHaveLength(1);
  });

  it("inserts a bank answer into an application answer and counts reuse", () => {
    const context = setup();
    insertAnswer(context, {
      id: "ans-1",
      promptKey: "why_company",
      promptText: "Why this company?",
      answerText: "Original answer.",
    });
    insertAnswer(context, {
      id: "ans-2",
      promptKey: "why_role",
      promptText: "Why this role?",
      answerText: "",
    });

    const { entry } = saveAnswerToBank(
      {
        question: "Why this company?",
        answerText: "Reusable, evidence-backed answer.",
        tags: ["company"],
      },
      context.db,
      () => NOW
    );
    expect(entry.timesUsed).toBe(0);

    const applied = applyAnswerBankEntry(
      entry.id,
      { applicationAnswerId: "ans-2" },
      context.db,
      () => NOW
    );
    expect(applied.answer.answerText).toBe("Reusable, evidence-backed answer.");
    expect(applied.answer.userEditedState).toBe("user_edited");
    expect(applied.entry.timesUsed).toBe(1);
    expect(applied.entry.lastUsedAt).toBe(NOW_ISO);
  });

  it("searches by text/tags and supports updates", () => {
    const context = setup();
    const a = saveAnswerToBank(
      {
        question: "Tell us about a hard bug.",
        answerText: "Diagnosed a memory leak with profiling.",
        tags: ["debugging", "story"],
      },
      context.db,
      () => NOW
    ).entry;
    saveAnswerToBank(
      {
        question: "Why do you want to work here?",
        answerText: "Mission alignment.",
        tags: ["motivation"],
      },
      context.db,
      () => NOW
    );

    expect(
      listAnswerBankEntries(context.db, { query: "memory leak" })
    ).toHaveLength(1);
    expect(
      listAnswerBankEntries(context.db, { tag: "motivation" })
    ).toHaveLength(1);
    expect(listAnswerBankEntries(context.db, { query: "nonexistent" })).toEqual(
      []
    );

    const updated = updateAnswerBankEntry(
      a.id,
      { tags: ["debugging", "war-story"] },
      context.db,
      () => NOW
    );
    expect(updated.tags).toEqual(["debugging", "war-story"]);
  });
});

describe("calendar export (RFC 5545)", () => {
  it("escapes text and folds long lines at 75 octets", () => {
    expect(escapeIcsText("a,b;c\\d\ne")).toBe("a\\,b\\;c\\\\d\\ne");

    const long = `SUMMARY:${"x".repeat(200)}`;
    const folded = foldIcsLine(long);
    const lines = folded.split("\r\n");
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) {
      expect(Buffer.byteLength(line, "utf8")).toBeLessThanOrEqual(75);
    }
    expect(lines.slice(1).every((line) => line.startsWith(" "))).toBe(true);
    expect(folded.replace(/\r\n /g, "")).toBe(long);

    const unicode = foldIcsLine(`DESCRIPTION:${"é".repeat(100)}`);
    for (const line of unicode.split("\r\n")) {
      expect(Buffer.byteLength(line, "utf8")).toBeLessThanOrEqual(75);
      expect(line).not.toContain("\uFFFD");
    }
  });

  it("builds a CRLF .ics with interviews, an all-day deadline and follow-ups", () => {
    const context = setup();
    createInterviewRound(
      context.appId,
      {
        roundType: "system_design",
        scheduledAt: "2026-02-01T10:00:00.000Z",
        durationMinutes: 90,
        location: "Room 1, Building; A\\B",
        notes: "Prepare CAP theorem\nReview sharding",
      },
      context.db,
      () => NOW
    );
    createOffer(
      context.appId,
      {
        baseAmount: 150_000,
        currency: "USD",
        period: "year",
        decisionDeadline: "2026-04-30",
      },
      context.db,
      () => NOW
    );
    createApplicationFollowup(
      context.appId,
      { dueAt: "2026-02-10T09:00:00.000Z", note: "Ping recruiter" },
      context.db,
      () => NOW
    );

    const ics = buildCalendarIcs({
      db: context.db,
      applicationId: context.appId,
      now: NOW,
    });

    expect(ics.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    // Every physical line is CRLF-delimited and within the octet limit.
    const lines = ics.split("\r\n").filter((line) => line.length > 0);
    for (const line of lines) {
      expect(Buffer.byteLength(line, "utf8")).toBeLessThanOrEqual(75);
    }
    expect(ics).toContain("DTSTART:20260201T100000Z");
    expect(ics).toContain("DTEND:20260201T113000Z");
    expect(ics).toContain("LOCATION:Room 1\\, Building\\; A\\\\B");
    expect(ics).toContain("Prepare CAP theorem\\nReview sharding");
    expect(ics).toContain("DTSTART;VALUE=DATE:20260430");
    expect(ics).toContain("DTEND;VALUE=DATE:20260501");
    expect(ics).toContain("SUMMARY:Offer decision deadline: Acme\\, Inc.");
    expect(ics).toContain("SUMMARY:Follow up: Acme\\, Inc.");
    expect(ics).not.toContain("Globex");
  });

  it("filters per application and is deterministic for a fixed clock", () => {
    const context = setup({ withSecondApplication: true });
    createInterviewRound(
      context.appId,
      { scheduledAt: "2026-02-01T10:00:00.000Z" },
      context.db,
      () => NOW
    );
    createInterviewRound(
      "app-2",
      { scheduledAt: "2026-02-02T10:00:00.000Z" },
      context.db,
      () => NOW
    );

    const appOne = buildCalendarIcs({
      db: context.db,
      applicationId: context.appId,
      now: NOW,
    });
    expect(appOne).toContain("Acme");
    expect(appOne).not.toContain("Globex");

    const global = buildCalendarIcs({ db: context.db, now: NOW });
    expect(global).toContain("Acme");
    expect(global).toContain("Globex");

    const again = buildCalendarIcs({
      db: context.db,
      applicationId: context.appId,
      now: NOW,
    });
    expect(again).toBe(appOne);
  });

  it("returns a valid empty calendar and 404s for unknown applications", () => {
    const context = setup();
    const ics = buildCalendarIcs({ db: context.db, now: NOW });
    expect(ics).toBe(
      [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Personal Job Copilot//Career Ops Calendar//EN",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        "X-WR-CALNAME:Personal Job Copilot — Application Pipeline",
        "END:VCALENDAR",
        "",
      ].join("\r\n")
    );
    expect(ics).not.toContain("BEGIN:VEVENT");
    expect(() =>
      buildCalendarIcs({
        db: context.db,
        applicationId: "missing-app",
        now: NOW,
      })
    ).toThrow(/Application not found/);

    // Zero-data list behavior is explicit rather than silently empty.
    expect(() => listInterviewRounds("missing-app", context.db)).toThrow(
      /Application not found/
    );
    expect(listApplicationFollowups(context.appId, context.db)).toEqual([]);
  });
});
