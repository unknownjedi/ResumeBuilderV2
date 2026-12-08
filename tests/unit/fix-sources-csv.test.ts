import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDatabase } from "@/server/db/client";
import { jobSources } from "@/server/db/schema/index";
import { importSourcesFromCsv } from "@/server/services/source-csv-import";

describe("CSV import hardening", () => {
  it("rejects an unterminated quoted field instead of swallowing the rest of the file", () => {
    const { db, cleanup } = createTestDatabase();
    try {
      const csv = [
        "company_name,careers_page,notes",
        'Acme,https://acme.test/careers,"unterminated',
        "Another,https://another.test/careers,row",
      ].join("\n");

      expect(() => importSourcesFromCsv(csv, { enabled: true }, db)).toThrow(
        /unterminated quoted field/i
      );
      expect(db.select().from(jobSources).all()).toHaveLength(0);
    } finally {
      cleanup();
    }
  });

  it("normalizes CRLF inside quotes and treats lone CR as a row separator", () => {
    const { db, cleanup } = createTestDatabase();
    try {
      const csv =
        "company_name,careers_page,notes\r\n" +
        'Acme,https://acme.test/careers,"Line one\r\nLine two"\r' +
        "Groww,https://groww.test/careers,ok\r";

      const summary = importSourcesFromCsv(csv, { enabled: true }, db);
      expect(summary.imported).toBe(2);

      const rows = db.select().from(jobSources).all();
      const acme = rows.find((row) => row.displayName === "Acme");
      const groww = rows.find((row) => row.displayName === "Groww");
      expect(acme?.baseUrl).toBe("https://acme.test/careers");
      expect(JSON.parse(acme?.configJson ?? "{}").notes).toBe(
        "Line one\nLine two"
      );
      expect(groww?.baseUrl).toBe("https://groww.test/careers");
    } finally {
      cleanup();
    }
  });

  it("does not overwrite repaired config metadata with nulls on re-import", () => {
    const { db, cleanup } = createTestDatabase();
    try {
      const first = [
        "company_name,careers_page,detected_platform,verification_status,scrape_method,scrape_config_json",
        'Acme,https://acme.test/careers,generic,verified,json_ld,"{""method"":""json_ld"",""url"":""https://acme.test/careers""}"',
      ].join("\n");
      importSourcesFromCsv(first, { enabled: true }, db);
      const id = db.select().from(jobSources).all()[0].id;

      const second = ["company_name,careers_page", "Acme,https://acme.test/careers"].join(
        "\n"
      );
      const summary = importSourcesFromCsv(second, { enabled: true }, db);
      expect(summary.updated).toBe(1);

      const config = JSON.parse(
        db.select().from(jobSources).where(eq(jobSources.id, id)).get()!.configJson
      );
      expect(config.detectedPlatform).toBe("generic");
      expect(config.verificationStatus).toBe("verified");
      expect(config.scrapeMethod).toBe("json_ld");
      expect(config.scrapeConfig).toMatchObject({ method: "json_ld" });
    } finally {
      cleanup();
    }
  });

  it("resets health counters, errors and validators on re-import", () => {
    const { db, cleanup } = createTestDatabase();
    try {
      const csv = ["company_name,careers_page", "Acme,https://acme.test/careers"].join(
        "\n"
      );
      importSourcesFromCsv(csv, { enabled: true }, db);
      const id = db.select().from(jobSources).all()[0].id;
      db.update(jobSources)
        .set({
          consecutiveFailures: 4,
          lastErrorCode: "UNSUPPORTED_STRUCTURE",
          lastErrorDetail: "old error",
          lastEtag: 'W/"old"',
          lastModified: "Wed, 01 Jan 2020 00:00:00 GMT",
        })
        .where(eq(jobSources.id, id))
        .run();

      importSourcesFromCsv(csv, { enabled: true }, db);

      const row = db.select().from(jobSources).where(eq(jobSources.id, id)).get()!;
      expect(row.consecutiveFailures).toBe(0);
      expect(row.lastErrorCode).toBeNull();
      expect(row.lastErrorDetail).toBeNull();
      expect(row.lastEtag).toBeNull();
      expect(row.lastModified).toBeNull();
      expect(row.healthState).toBe("untested");
    } finally {
      cleanup();
    }
  });

  it("re-enables an archived source with a fresh approval on re-import", () => {
    const { db, cleanup } = createTestDatabase();
    try {
      const csv = ["company_name,careers_page", "Acme,https://acme.test/careers"].join(
        "\n"
      );
      importSourcesFromCsv(csv, { enabled: true }, db);
      const id = db.select().from(jobSources).all()[0].id;
      const existing = db
        .select()
        .from(jobSources)
        .where(eq(jobSources.id, id))
        .get()!;
      const existingConfig = JSON.parse(existing.configJson) as Record<
        string,
        unknown
      >;
      db.update(jobSources)
        .set({
          enabled: false,
          approvalStatus: "rejected",
          healthState: "paused",
          consecutiveFailures: 5,
          lastErrorCode: "FETCH_FAILED",
          lastErrorDetail: "old error",
          configJson: JSON.stringify({
            ...existingConfig,
            archived: true,
            archivedAt: "2025-01-01",
          }),
        })
        .where(eq(jobSources.id, id))
        .run();

      importSourcesFromCsv(csv, { enabled: true }, db);

      const row = db.select().from(jobSources).where(eq(jobSources.id, id)).get()!;
      expect(row.enabled).toBe(true);
      expect(row.approvalStatus).toBe("approved");
      expect(row.consecutiveFailures).toBe(0);
      expect(row.lastErrorCode).toBeNull();
      expect(JSON.parse(row.configJson).archived).toBe(false);
    } finally {
      cleanup();
    }
  });
});
