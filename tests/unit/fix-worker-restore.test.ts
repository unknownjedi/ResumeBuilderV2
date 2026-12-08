import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as tar from "tar";
import { afterEach, describe, expect, it } from "vitest";
import { createSqliteConnection } from "@/server/db/client";
import { createBackupArchive } from "@/server/services/backup";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const RESTORE_SCRIPT = path.join(REPO_ROOT, "scripts", "restore-local.mjs");

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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

function createWorkspace(fullName: string): {
  appDataDir: string;
  dbFile: string;
} {
  const appDataDir = makeTempDir("pjc-restore-ws-");
  const dbFile = path.join(appDataDir, "database", "app.sqlite");
  const sqlite = createSqliteConnection(dbFile);
  const now = new Date().toISOString();
  sqlite
    .prepare(
      `INSERT OR REPLACE INTO profile (id, full_name, created_at, updated_at)
       VALUES (1, ?, ?, ?)`
    )
    .run(fullName, now, now);
  sqlite.close();
  return { appDataDir, dbFile };
}

function readProfileName(dbFile: string): string {
  const sqlite = createSqliteConnection(dbFile);
  try {
    const row = sqlite
      .prepare(`SELECT full_name FROM profile WHERE id = 1`)
      .get() as { full_name: string } | undefined;
    return row?.full_name ?? "";
  } finally {
    sqlite.close();
  }
}

function runRestore(
  appDataDir: string,
  archivePath: string,
  extraArgs: string[] = []
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(
    process.execPath,
    [RESTORE_SCRIPT, "--file", archivePath, ...extraArgs],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, APP_DATA_DIR: appDataDir },
      encoding: "utf8",
      timeout: 120_000,
    }
  );
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

describe("CLI restore", () => {
  it("validates like the app, snapshots pre-restore data and swaps atomically", async () => {
    const source = createWorkspace("Restored Person");
    const sourceSqlite = createSqliteConnection(source.dbFile);
    const backup = await createBackupArchive({
      sqlite: sourceSqlite,
      appDataDir: source.appDataDir,
      trigger: "manual",
    });
    sourceSqlite.close();

    const target = createWorkspace("Mutated After Backup");
    const result = runRestore(target.appDataDir, backup.filePath);

    expect(result.status, result.stderr).toBe(0);
    expect(readProfileName(target.dbFile)).toBe("Restored Person");
    const preRestoreBackups = fs
      .readdirSync(path.join(target.appDataDir, "backups"))
      .filter((name) => name.includes("-pre_restore-"));
    expect(preRestoreBackups.length).toBeGreaterThanOrEqual(1);
  });

  it("rejects an archive the in-app validator rejects without touching live data", async () => {
    const target = createWorkspace("Keep Me");
    const stage = makeTempDir("pjc-bad-archive-");
    const stageDb = path.join(stage, "database", "app.sqlite");
    const sqlite = createSqliteConnection(stageDb);
    sqlite.close();
    fs.writeFileSync(path.join(stage, "manifest.json"), "{}");
    const archivePath = path.join(stage, "bad.tar.gz");
    await tar.create(
      { gzip: true, file: archivePath, cwd: stage, portable: true },
      ["manifest.json", "database"]
    );

    const result = runRestore(target.appDataDir, archivePath);

    expect(result.status).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toMatch(
      /INVALID_MANIFEST|manifest/i
    );
    expect(readProfileName(target.dbFile)).toBe("Keep Me");
  });

  it("refuses to restore while the worker heartbeat is fresh", () => {
    const source = createWorkspace("Should Not Apply");
    const sourceSqlite = createSqliteConnection(source.dbFile);
    const now = new Date().toISOString();
    sourceSqlite
      .prepare(
        `UPDATE system_maintenance SET worker_heartbeat_at = ?, updated_at = ? WHERE id = 1`
      )
      .run(now, now);
    sourceSqlite.close();

    const target = createWorkspace("Keep Live Data");
    const targetSqlite = createSqliteConnection(target.dbFile);
    targetSqlite
      .prepare(
        `UPDATE system_maintenance SET worker_heartbeat_at = ?, updated_at = ? WHERE id = 1`
      )
      .run(now, now);
    targetSqlite.close();

    // A cheap archive path that would fail validation anyway; the running-app
    // guard must trip before that.
    const archivePath = path.join(target.appDataDir, "dummy.tar.gz");
    fs.writeFileSync(archivePath, "not-a-real-archive");
    const result = runRestore(target.appDataDir, archivePath);
    expect(result.status).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toMatch(/Refusing to restore/i);
    expect(readProfileName(target.dbFile)).toBe("Keep Live Data");
  });
});
