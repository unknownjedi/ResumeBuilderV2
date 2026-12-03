import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import { bulletVariants } from "@/server/db/schema/career";
import {
  buildMcpStdioSnippet,
  createMcpServer,
  createPjcMcpHandlers,
  ensureMcpToken,
  getMcpTokenStatus,
  listMcpToolRuns,
  McpToolGuardError,
  rotateMcpToken,
  validateMcpBearerToken,
} from "@/server/mcp/server";
import { ingestManualJob } from "@/server/services/jobs";
import {
  createAchievement,
  createExperience,
  createProject,
  createSkill,
  updateEntityVerification,
  upsertProfile,
} from "@/server/services/profile";
import { createSearchProfile } from "@/server/services/search-profiles";

const tempDirs: string[] = [];

function makeTempDataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pjc-mcp-unit-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("V2 MCP Server, Tools, Guardrails, Bearer Auth & Audit Logging", () => {
  it("returns strictly verified-only master profile facts and excludes needs_review/rejected items", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      upsertProfile(
        {
          fullName: "Neha Rao",
          headline: "Staff Backend Engineer",
          summary: "Distributed systems engineer with Go and PostgreSQL.",
        },
        db
      );
      updateEntityVerification("profile", "1", "verified", db);

      const verifiedExp = createExperience(
        {
          employer: "Acme Cloud",
          title: "Senior Backend Engineer",
          description: "Reduced p99 API latency by 42% using Go and Redis.",
        },
        db
      );
      updateEntityVerification("experience", verifiedExp.id, "verified", db);

      const unverifiedExp = createExperience(
        {
          employer: "Unverified Corp",
          title: "Principal Architect",
          description: "Unverified claim that must never leak via MCP.",
        },
        db
      );
      updateEntityVerification(
        "experience",
        unverifiedExp.id,
        "needs_review",
        db
      );

      const rejectedProj = createProject(
        {
          name: "Rejected Project",
          description: "Should never appear in MCP master profile.",
        },
        db
      );
      updateEntityVerification("project", rejectedProj.id, "rejected", db);

      const verifiedAch = createAchievement(
        {
          experienceId: verifiedExp.id,
          text: "Scaled payment pipeline to 18k RPS with zero downtime.",
        },
        db
      );
      updateEntityVerification("achievement", verifiedAch.id, "verified", db);

      const verifiedSkill = createSkill({ canonicalName: "Go" }, db);
      updateEntityVerification("skill", verifiedSkill.id, "verified", db);
      const unverifiedSkill = createSkill({ canonicalName: "UnverifiedRust" }, db);
      updateEntityVerification(
        "skill",
        unverifiedSkill.id,
        "needs_review",
        db
      );

      const nowIso = new Date().toISOString();
      db.insert(bulletVariants)
        .values([
          {
            id: "bv-verified",
            parentType: "experience",
            parentId: verifiedExp.id,
            variantLabel: "Scale focus",
            text: "Cut p99 latency 42% across Go API services.",
            focusTagsJson: JSON.stringify(["Go", "Latency"]),
            verificationStatus: "verified",
            createdAt: nowIso,
            updatedAt: nowIso,
          },
          {
            id: "bv-unverified",
            parentType: "experience",
            parentId: verifiedExp.id,
            variantLabel: "Draft variant",
            text: "Unverified bullet variant.",
            focusTagsJson: "[]",
            verificationStatus: "needs_review",
            createdAt: nowIso,
            updatedAt: nowIso,
          },
        ])
        .run();

      const handlers = createPjcMcpHandlers({ db, sqlite });
      const result = await handlers.get_master_profile();

      expect(result.verifiedOnly).toBe(true);
      expect(result.profile?.fullName).toBe("Neha Rao");
      expect(result.experiences.map((e) => e.id)).toEqual([verifiedExp.id]);
      expect(result.projects).toHaveLength(0);
      expect(result.achievements.map((a) => a.id)).toEqual([verifiedAch.id]);
      expect(result.skills.map((s) => s.canonicalName)).toEqual(["Go"]);
      expect(result.bulletVariants.map((v) => v.id)).toEqual(["bv-verified"]);
    } finally {
      sqlite.close();
    }
  });

  it("blocks sensitive visa/work-auth/EEO questions in draft_application_answers with requiresHumanInput: true and empty string", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      upsertProfile(
        {
          fullName: "Neha Rao",
          headline: "Staff Backend Engineer",
          summary: "Distributed systems engineer with TypeScript and Go.",
        },
        db
      );
      updateEntityVerification("profile", "1", "verified", db);
      const exp = createExperience(
        {
          employer: "Acme Cloud",
          title: "Senior Engineer",
          description: "Built distributed Go microservices and Kafka consumers.",
        },
        db
      );
      updateEntityVerification("experience", exp.id, "verified", db);

      const searchProfile = createSearchProfile(
        {
          name: "Backend Systems",
          targetTitles: ["Senior Backend Engineer"],
        },
        db
      );

      const ingested = await ingestManualJob(
        {
          title: "Senior Backend Engineer",
          companyName: "ScaleGrid",
          descriptionText:
            "Build distributed backend systems using Go, Kafka, and PostgreSQL.",
          workplaceType: "remote",
        },
        db,
        sqlite
      );
      expect(ingested.job).not.toBeNull();
      const jobId = ingested.job!.id;

      const handlers = createPjcMcpHandlers({ db, sqlite });
      const res = await handlers.draft_application_answers({
        jobId,
        searchProfileId: searchProfile.id,
        promptKeys: ["why_interested"],
        customPrompt:
          "Do you now or in the future require visa sponsorship or work authorization?",
        mode: "deterministic",
      });

      const sensitiveItem = res.items.find((item) =>
        item.promptText.toLowerCase().includes("visa")
      );
      expect(sensitiveItem).toBeDefined();
      expect(sensitiveItem?.requiresHumanInput).toBe(true);
      expect(sensitiveItem?.answerText).toBe("");

      const eeoRes = await handlers.draft_application_answers({
        jobId,
        searchProfileId: searchProfile.id,
        customPrompt: "What is your gender, race, or veteran status?",
        mode: "deterministic",
      });
      expect(eeoRes.items[0]?.requiresHumanInput).toBe(true);
      expect(eeoRes.items[0]?.answerText).toBe("");

      const normalItem = res.items.find((item) =>
        item.promptKey === "why_interested"
      );
      expect(normalItem?.requiresHumanInput).toBe(false);
      expect(normalItem?.answerText.length).toBeGreaterThan(0);
    } finally {
      sqlite.close();
    }
  });

  it("refuses autonomous transition to status 'applied' with CONFIRMATION_REQUIRED and logs mcp_tool_runs", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      const searchProfile = createSearchProfile(
        {
          name: "Default",
          targetTitles: ["Backend Engineer"],
        },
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
      expect(ingested.job).not.toBeNull();
      const jobId = ingested.job!.id;

      const handlers = createPjcMcpHandlers({
        db,
        sqlite,
        transport: "http",
      });

      // Attempt autonomous transition to 'applied' via prepare_application
      await expect(
        handlers.prepare_application({
          jobId,
          searchProfileId: searchProfile.id,
          status: "applied",
        })
      ).rejects.toMatchObject({
        code: "CONFIRMATION_REQUIRED",
      });

      // Explicit mark_applied_blocked guard tool must also refuse
      await expect(
        handlers.mark_applied_blocked({ applicationId: "app-123" })
      ).rejects.toBeInstanceOf(McpToolGuardError);

      // Valid preparation at 'preparing' succeeds
      const prepared = await handlers.prepare_application({
        jobId,
        searchProfileId: searchProfile.id,
      });
      expect(prepared.status).toBe("preparing");

      // Verify all invocations are audited in mcp_tool_runs
      const logs = listMcpToolRuns({ db, limit: 10 });
      expect(logs.length).toBe(3);

      const rejectedLogs = logs.filter((l) => l.status === "rejected");
      expect(rejectedLogs.length).toBe(2);
      expect(
        rejectedLogs.every((l) => l.errorCode === "CONFIRMATION_REQUIRED")
      ).toBe(true);
      expect(logs[0]?.transport).toBe("http");

      const succeededLog = logs.find((l) => l.status === "succeeded");
      expect(succeededLog?.toolName).toBe("prepare_application");
    } finally {
      sqlite.close();
    }
  });

  it("rotates and validates bearer tokens with 0600 permissions and rejects missing/bad tokens", () => {
    const appDataDir = makeTempDataDir();

    const initialToken = ensureMcpToken(appDataDir);
    expect(initialToken.length).toBeGreaterThanOrEqual(32);

    const status = getMcpTokenStatus(appDataDir);
    expect(status.configured).toBe(true);
    expect(status.tokenPreview).toContain("••••");

    const tokenFile = path.join(appDataDir, "secrets", "mcp.token");
    expect(fs.existsSync(tokenFile)).toBe(true);
    if (process.platform !== "win32") {
      const mode = fs.statSync(tokenFile).mode & 0o777;
      expect(mode).toBe(0o600);
    }

    // Reject missing, malformed, and wrong bearer tokens
    expect(validateMcpBearerToken(undefined, appDataDir)).toBe(false);
    expect(validateMcpBearerToken("", appDataDir)).toBe(false);
    expect(validateMcpBearerToken("Basic abc123", appDataDir)).toBe(false);
    expect(validateMcpBearerToken("Bearer wrong-token", appDataDir)).toBe(false);
    expect(
      validateMcpBearerToken(`Bearer ${initialToken}`, appDataDir)
    ).toBe(true);

    // Rotate invalidates previous token and activates new token
    const rotated = rotateMcpToken(appDataDir);
    expect(rotated.token).not.toBe(initialToken);
    expect(
      validateMcpBearerToken(`Bearer ${initialToken}`, appDataDir)
    ).toBe(false);
    expect(
      validateMcpBearerToken(`Bearer ${rotated.token}`, appDataDir)
    ).toBe(true);

    // Stdio config snippet contains zero bearer secret
    const snippet = buildMcpStdioSnippet(appDataDir);
    const snippetJson = JSON.stringify(snippet);
    expect(snippetJson).toContain("scripts/mcp-server.mjs");
    expect(snippetJson).not.toContain(rotated.token);
  });

  it("instantiates McpServer cleanly with tools and resources", () => {
    const { db, sqlite } = createTestDatabase();
    try {
      const server = createMcpServer({ db, sqlite, transport: "stdio" });
      expect(server).toBeDefined();
      expect(typeof server.connect).toBe("function");
    } finally {
      sqlite.close();
    }
  });
});
