import { describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import { createPjcMcpHandlers } from "@/server/mcp/server";
import { listApplications } from "@/server/services/applications";
import { ingestManualJob } from "@/server/services/jobs";
import { createSearchProfile } from "@/server/services/search-profiles";

async function seedJob(db: ReturnType<typeof createTestDatabase>["db"], sqlite: ReturnType<typeof createTestDatabase>["sqlite"]) {
  const searchProfile = createSearchProfile(
    { name: "Default", targetTitles: ["Backend Engineer"] },
    db
  );
  const ingested = await ingestManualJob(
    {
      title: "Backend Engineer",
      companyName: "Northstar",
      descriptionText: "Node.js, TypeScript, and SQLite systems.",
      workplaceType: "remote",
    },
    db,
    sqlite
  );
  if (!ingested.job) {
    throw new Error("expected manual job to be ingested");
  }
  return { searchProfile, jobId: ingested.job.id };
}

describe("BUG-101 prepare_application validates status before mutating", () => {
  it("rejects an invalid status without creating an application", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      const { searchProfile, jobId } = await seedJob(db, sqlite);
      const handlers = createPjcMcpHandlers({ db, sqlite });

      expect(listApplications(db)).toHaveLength(0);

      await expect(
        handlers.prepare_application({
          jobId,
          searchProfileId: searchProfile.id,
          status: "not_a_real_status",
        })
      ).rejects.toMatchObject({ code: "INVALID_APPLICATION_STATUS" });

      expect(listApplications(db)).toHaveLength(0);
    } finally {
      sqlite.close();
    }
  });

  it("prepares the application normally for a valid status", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      const { searchProfile, jobId } = await seedJob(db, sqlite);
      const handlers = createPjcMcpHandlers({ db, sqlite });

      const prepared = await handlers.prepare_application({
        jobId,
        searchProfileId: searchProfile.id,
        status: "ready_to_apply",
      });
      expect(prepared.status).toBe("ready_to_apply");
      expect(listApplications(db)).toHaveLength(1);
    } finally {
      sqlite.close();
    }
  });
});

describe("BUG-172 MCP audit failures do not fail successful tools", () => {
  it("returns a successful tool result when the audit insert throws", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      const auditFailure = vi.fn(() => {
        throw new Error("audit store unavailable");
      });
      const failingDb = new Proxy(db, {
        get(target, property) {
          if (property === "insert") {
            return auditFailure;
          }
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });

      const handlers = createPjcMcpHandlers({
        db: failingDb as typeof db,
        sqlite,
      });

      const result = await handlers.list_personas({ includeDisabled: true });
      expect(result.ok).toBe(true);
      expect(Array.isArray(result.items)).toBe(true);
      expect(auditFailure).toHaveBeenCalledTimes(1);
    } finally {
      sqlite.close();
    }
  });
});
