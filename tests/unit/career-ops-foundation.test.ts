import { afterEach, describe, expect, it } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import { detectLanguage } from "@/server/services/language";
import {
  createExclusion,
  deleteExclusion,
  findExclusionHit,
  listExclusions,
  normalizeExclusionValue,
  updateExclusion,
} from "@/server/services/exclusions";
import { backfillJobLanguages } from "@/server/services/job-language";

const ENGLISH_JD = `
About the role
We are looking for a senior full-stack engineer to join our product team. You will
build and maintain web applications using React, TypeScript, and Node.js. You will
work with designers and product managers to ship features that our customers use
every day. Experience with cloud infrastructure and testing is a plus. The role is
remote and you can work from anywhere in India.
`;

const GERMAN_JD = `
Über die Stelle
Wir suchen einen Senior Softwareentwickler für unser Produktteam. Sie entwickeln
und betreuen Webanwendungen mit React, TypeScript und Node.js. Sie arbeiten mit
Designern und Produktmanagern zusammen, um Funktionen zu liefern, die unsere
Kunden täglich nutzen. Erfahrung mit Cloud-Infrastruktur und Tests ist von Vorteil.
Die Stelle ist remote und Sie können von überall in Deutschland arbeiten.
`;

describe("language detection", () => {
  it("detects English and German job descriptions", () => {
    expect(detectLanguage(ENGLISH_JD)).toBe("en");
    expect(detectLanguage(GERMAN_JD)).toBe("de");
  });

  it("returns unknown for short or ambiguous text", () => {
    expect(detectLanguage("Senior Software Engineer")).toBe("unknown");
    expect(detectLanguage("")).toBe("unknown");
  });
});

describe("search profile exclusions", () => {
  let cleanupFns: Array<() => void> = [];
  afterEach(() => {
    for (const fn of cleanupFns) fn();
    cleanupFns = [];
  });

  function setup() {
    const { sqlite, db, cleanup } = createTestDatabase();
    cleanupFns.push(cleanup);
    const now = new Date().toISOString();
    sqlite
      .prepare(
        `INSERT INTO search_profiles (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)`
      )
      .run("sp-1", "Test", now, now);
    return { sqlite, db };
  }

  it("normalizes values and deduplicates rules", () => {
    expect(normalizeExclusionValue("  Java/Spring  ")).toBe("java spring");
    const { db } = setup();
    const first = createExclusion(
      "sp-1",
      { kind: "title", value: "Sales Engineer" },
      db
    );
    const second = createExclusion(
      "sp-1",
      { kind: "title", value: "sales engineer" },
      db
    );
    expect(second.id).toBe(first.id);
    expect(listExclusions("sp-1", db)).toHaveLength(1);
  });

  it("matches titles, keywords, companies and languages", () => {
    const { db } = setup();
    createExclusion("sp-1", { kind: "title", value: "Sales Engineer" }, db);
    createExclusion("sp-1", { kind: "keyword", value: "security clearance" }, db);
    createExclusion("sp-1", { kind: "company", value: "Acme Corp" }, db);
    createExclusion("sp-1", { kind: "language", value: "de" }, db);
    const rules = listExclusions("sp-1", db);

    expect(
      findExclusionHit(rules, { title: "Enterprise Sales Engineer - Germany" })
    ).toMatchObject({ kind: "title" });
    expect(
      findExclusionHit(rules, {
        title: "Software Engineer",
        descriptionText: "Must hold an active security clearance.",
      })
    ).toMatchObject({ kind: "keyword" });
    expect(
      findExclusionHit(rules, {
        title: "Engineer",
        companyName: "Acme Corp India",
      })
    ).toMatchObject({ kind: "company" });
    expect(
      findExclusionHit(rules, { title: "Entwickler", language: "de" })
    ).toMatchObject({ kind: "language" });
    expect(
      findExclusionHit(rules, { title: "Software Engineer", language: "en" })
    ).toBeNull();
    // Word boundaries: "java" must not match "javascript".
    createExclusion("sp-1", { kind: "keyword", value: "java" }, db);
    const withJava = listExclusions("sp-1", db);
    expect(
      findExclusionHit(withJava, {
        title: "Frontend Engineer",
        descriptionText: "Deep JavaScript and TypeScript experience.",
      })
    ).toBeNull();
  });

  it("updates, disables and deletes rules", () => {
    const { db } = setup();
    const rule = createExclusion("sp-1", { kind: "company", value: "Acme" }, db);
    const updated = updateExclusion(
      "sp-1",
      rule.id,
      { enabled: false },
      db
    );
    expect(updated.enabled).toBe(false);
    expect(
      findExclusionHit(listExclusions("sp-1", db), { companyName: "Acme" })
    ).toBeNull();
    expect(deleteExclusion("sp-1", rule.id, db)).toBe(true);
    expect(listExclusions("sp-1", db)).toHaveLength(0);
  });
});

describe("job language backfill", () => {
  it("fills missing languages once and is idempotent", () => {
    const { sqlite, cleanup } = createTestDatabase();
    try {
      const now = new Date().toISOString();
      const insert = sqlite.prepare(
        `INSERT INTO jobs (
          id, company_name, title, description_text, description_hash,
          workplace_type, first_seen_at, last_seen_at, last_verified_at,
          status, analysis_status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'unspecified', ?, ?, ?, 'open', 'pending', ?, ?)`
      );
      insert.run(
        "job-en",
        "Acme",
        "Senior Software Engineer",
        ENGLISH_JD,
        "hash-en",
        now,
        now,
        now,
        now,
        now
      );
      insert.run(
        "job-de",
        "Beispiel",
        "Senior Softwareentwickler",
        GERMAN_JD,
        "hash-de",
        now,
        now,
        now,
        now,
        now
      );

      const updated = backfillJobLanguages(sqlite);
      expect(updated).toBe(2);
      const rows = sqlite
        .prepare("SELECT id, language FROM jobs ORDER BY id")
        .all() as Array<{ id: string; language: string | null }>;
      expect(rows.find((r) => r.id === "job-en")?.language).toBe("en");
      expect(rows.find((r) => r.id === "job-de")?.language).toBe("de");
      // Second run must not touch already-classified rows.
      expect(backfillJobLanguages(sqlite)).toBe(0);
    } finally {
      cleanup();
    }
  });
});
