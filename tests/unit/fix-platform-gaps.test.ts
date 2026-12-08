import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSqliteConnection, createTestDatabase } from "@/server/db/client";
import * as schema from "@/server/db/schema/index";
import { ensureAppDirectories, writeSecureFile } from "@/server/files/paths";
import { redactString, redactValue } from "@/server/security/redaction";
import {
  createBackupArchive,
  restoreFromBackupArchive,
} from "@/server/services/backup";
import {
  beginMaintenance,
  finishMaintenance,
  getMaintenanceRecord,
} from "@/server/services/maintenance";
import { getProfileSingleton, upsertProfile } from "@/server/services/profile";

const tempDirs: string[] = [];
const openDatabases: Array<{ cleanup: () => void }> = [];

function makeTempDir(prefix = "pjc-fix-platform-gaps-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (openDatabases.length > 0) {
    openDatabases.pop()?.cleanup();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("BUG-096 restore verifies the copied database before finishing", () => {
  it("rolls back an unreadable copied database instead of finishing maintenance on it", async () => {
    const appDataDir = makeTempDir();
    const paths = ensureAppDirectories(appDataDir);
    const sqlite = createSqliteConnection(paths.databaseFile);
    const db = drizzle(sqlite, { schema });

    try {
      upsertProfile(
        { fullName: "Snapshot Name", headline: "Snapshot headline" },
        db
      );
      writeSecureFile(
        path.join(paths.originals, "resume.txt"),
        "snapshot document"
      );

      const backup = await createBackupArchive({
        sqlite,
        appDataDir,
        trigger: "manual",
      });

      upsertProfile(
        { fullName: "Live Before Restore", headline: "Live headline" },
        db
      );
      writeSecureFile(
        path.join(paths.originals, "resume.txt"),
        "live document"
      );

      // Simulate a silently corrupted database copy: the copy "succeeds" but
      // writes bytes SQLite cannot open.
      const originalCopyFileSync = fs.copyFileSync;
      vi.spyOn(fs, "copyFileSync").mockImplementation(((
        src: fs.PathLike,
        dest: fs.PathLike,
        mode?: number
      ) => {
        if (String(dest).endsWith(path.join("database", "app.sqlite"))) {
          fs.writeFileSync(String(dest), "definitely not a sqlite database");
          return;
        }
        return originalCopyFileSync(src, dest, mode);
      }) as typeof fs.copyFileSync);

      await expect(
        restoreFromBackupArchive({
          archivePath: backup.filePath,
          appDataDir,
          sqlite,
          confirmRestore: true,
          createPreRestoreBackup: false,
        })
      ).rejects.toMatchObject({ code: "DB_INTEGRITY_FAILED" });

      // The original live database and documents must be restored, and the
      // maintenance flag must not be finished against the broken copy.
      expect(fs.readFileSync(path.join(paths.originals, "resume.txt"), "utf-8")).toBe(
        "live document"
      );

      const reopened = createSqliteConnection(paths.databaseFile);
      try {
        const reopenedDb = drizzle(reopened, { schema });
        expect(getProfileSingleton(reopenedDb)?.fullName).toBe(
          "Live Before Restore"
        );
        expect(getMaintenanceRecord(reopened).state).toBe("normal");
      } finally {
        reopened.close();
      }

      const leftovers = fs
        .readdirSync(paths.tmp)
        .filter((entry) => entry.startsWith("restore-rollback-"));
      expect(leftovers).toHaveLength(0);
    } finally {
      if (sqlite.open) {
        sqlite.close();
      }
    }
  });
});

describe("BUG-098 a crashed restore no longer blocks future restores", () => {
  it("reclaims an ownerless maintenance row when a new maintenance request starts", async () => {
    const { sqlite } = createTestDatabase();
    openDatabases.push({
      cleanup: () => {
        if (sqlite.open) sqlite.close();
      },
    });

    const oldIso = new Date(Date.now() - 60_000).toISOString();
    sqlite
      .prepare(
        `UPDATE system_maintenance
         SET state = 'restoring',
             request_id = 'dead-request',
             request_type = 'restore',
             requested_at = ?,
             journal_json = ?,
             updated_at = ?
         WHERE id = 1`
      )
      .run(
        oldIso,
        JSON.stringify({
          phase: "restoring",
          ownerPid: 2_147_483_646,
          ownerHostname: os.hostname(),
        }),
        oldIso
      );

    const started = await beginMaintenance({
      sqlite,
      targetState: "paused",
      actor: "fix-platform-test",
      waitMs: 0,
    });

    expect(started.state).toBe("paused");
    expect(started.previousState).toBe("normal");

    finishMaintenance({ sqlite, reason: "test_complete" });
    expect(getMaintenanceRecord(sqlite).state).toBe("normal");
  });

  it("still refuses to start while a live owner process holds maintenance", async () => {
    const { sqlite } = createTestDatabase();
    openDatabases.push({
      cleanup: () => {
        if (sqlite.open) sqlite.close();
      },
    });

    const nowIso = new Date().toISOString();
    sqlite
      .prepare(
        `UPDATE system_maintenance
         SET state = 'restoring',
             request_id = 'live-request',
             request_type = 'restore',
             requested_at = ?,
             journal_json = ?,
             updated_at = ?
         WHERE id = 1`
      )
      .run(
        nowIso,
        JSON.stringify({
          phase: "restoring",
          ownerPid: process.pid,
          ownerHostname: os.hostname(),
        }),
        nowIso
      );

    await expect(
      beginMaintenance({
        sqlite,
        targetState: "resetting",
        actor: "fix-platform-test",
        waitMs: 0,
      })
    ).rejects.toMatchObject({ code: "MAINTENANCE_IN_PROGRESS" });
  });
});

describe("BUG-104 query secrets in encoded/array/fragment shapes", () => {
  it("redacts encoded key names, array params, fragments, and semicolon separators", () => {
    const cases: Array<[string, string]> = [
      ["https://api.example.com/x?api%5Fkey=encoded-secret-one", "encoded-secret-one"],
      ["https://api.example.com/x?api%5fkey=encoded-secret-two", "encoded-secret-two"],
      ["https://api.example.com/x?token[]=array-secret-three", "array-secret-three"],
      ["https://api.example.com/x?token%5B0%5D=array-secret-four", "array-secret-four"],
      ["https://api.example.com/x?x-api-key=xapi-secret-five", "xapi-secret-five"],
      ["https://api.example.com/cb#access_token=fragment-secret-six", "fragment-secret-six"],
      ["https://api.example.com/x?a=1;client_secret=semi-secret-seven", "semi-secret-seven"],
      ["https://api.example.com/x?SESSION_ID=upper-secret-eight&jwt=jwt-secret-nine", "upper-secret-eight"],
      ["https://api.example.com/x?SESSION_ID=upper-secret-eight&jwt=jwt-secret-nine", "jwt-secret-nine"],
    ];

    for (const [raw, secret] of cases) {
      const redacted = redactString(raw);
      expect(redacted).toContain("[REDACTED]");
      expect(redacted).not.toContain(secret);
    }
  });

  it("does not redact parameters that only share a sensitive prefix", () => {
    const redacted = redactString(
      "https://api.example.com/jobs?sig_algo=sha256&keyboard=us&authentication=basic&key_id=7"
    );
    expect(redacted).toContain("sig_algo=sha256");
    expect(redacted).toContain("keyboard=us");
    expect(redacted).toContain("authentication=basic");
    expect(redacted).toContain("key_id=7");
  });

  it("redacts credential-shaped structured keys", () => {
    const redacted = redactValue({
      signature: "signature-value",
      sig: "sig-value",
      jwt: "jwt-value",
      sessionId: "session-value",
      clientSecret: "client-secret-value",
      ok: true,
    }) as Record<string, unknown>;

    expect(redacted.signature).toBe("[REDACTED]");
    expect(redacted.sig).toBe("[REDACTED]");
    expect(redacted.jwt).toBe("[REDACTED]");
    expect(redacted.sessionId).toBe("[REDACTED]");
    expect(redacted.clientSecret).toBe("[REDACTED]");
    expect(redacted.ok).toBe(true);
  });
});
