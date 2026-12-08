#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import BetterSqlite3 from "better-sqlite3";
import { tsImport } from "tsx/esm/api";

const WORKER_HEARTBEAT_STALE_MS = 60_000;

function resolveAppDataDir(env = process.env) {
  const override = env.APP_DATA_DIR?.trim();
  if (override) return path.resolve(override);
  const home = os.homedir();
  switch (process.platform) {
    case "darwin":
      return path.join(home, "Library", "Application Support", "PersonalJobCopilot");
    case "win32":
      return path.join(
        env.LOCALAPPDATA?.trim() || path.join(home, "AppData", "Local"),
        "PersonalJobCopilot"
      );
    default:
      return path.join(
        env.XDG_DATA_HOME?.trim() || path.join(home, ".local", "share"),
        "personal-job-copilot"
      );
  }
}

function parseArgs(argv) {
  const fileIdx = argv.indexOf("--file");
  const archiveArg = fileIdx >= 0 ? argv[fileIdx + 1] : argv[0];
  return {
    archiveArg,
    force: argv.includes("--force"),
  };
}

/**
 * Detects a running web/worker process. The worker writes a heartbeat every 5s,
 * so a fresh heartbeat (or any non-normal maintenance state) means a restore
 * would race live writes. CLI restores require the app to be stopped unless
 * the user explicitly passes --force.
 */
function detectRunningApp(appDataDir) {
  const dbFile = path.join(appDataDir, "database", "app.sqlite");
  if (!fs.existsSync(dbFile)) return null;

  let db = null;
  try {
    db = new BetterSqlite3(dbFile, { readonly: true, fileMustExist: true });
    const row = db
      .prepare(
        `SELECT state, worker_heartbeat_at FROM system_maintenance WHERE id = 1`
      )
      .get();
    if (row && row.state && row.state !== "normal") {
      return `workspace is in maintenance state "${row.state}"`;
    }
    if (row?.worker_heartbeat_at) {
      const age = Date.now() - Date.parse(row.worker_heartbeat_at);
      if (Number.isFinite(age) && age < WORKER_HEARTBEAT_STALE_MS) {
        return `worker heartbeat was ${Math.max(0, Math.round(age / 1000))}s ago`;
      }
    }
  } catch {
    return null;
  } finally {
    if (db?.open) db.close();
  }

  // A live writer holds an exclusive lock only briefly; this second probe
  // catches an in-flight write transaction that the heartbeat alone misses.
  let probe = null;
  try {
    probe = new BetterSqlite3(dbFile);
    probe.pragma("busy_timeout = 0");
    probe.exec("BEGIN EXCLUSIVE");
    probe.exec("ROLLBACK");
  } catch (err) {
    if (err instanceof Error && /SQLITE_BUSY|database is locked/i.test(err.message)) {
      return "database is locked by a running process";
    }
    return null;
  } finally {
    if (probe?.open) probe.close();
  }

  return null;
}

async function main() {
  const { archiveArg, force } = parseArgs(process.argv.slice(2));
  if (!archiveArg) {
    console.error(
      "Usage: node scripts/restore-local.mjs --file <path-to-backup.tar.gz> [--force]"
    );
    process.exit(1);
  }

  const archivePath = path.resolve(archiveArg);
  if (!fs.existsSync(archivePath)) {
    console.error(`Archive not found: ${archivePath}`);
    process.exit(1);
  }

  const appDataDir = resolveAppDataDir();
  const runningReason = detectRunningApp(appDataDir);
  if (runningReason && !force) {
    console.error(
      `Refusing to restore while the app appears to be running (${runningReason}). ` +
        "Stop the app first, or pass --force if you are certain it is stopped."
    );
    process.exit(1);
  }

  // Reuse the server's restore pipeline end-to-end: archive validation (manifest
  // schema, exact file list, sha256, DB checksum/integrity), pre_restore safety
  // backup, atomic directory swap, and rollback on failure.
  const { restoreFromBackupArchive, BackupServiceError } = await tsImport(
    "../server/services/backup.ts",
    import.meta.url
  );

  try {
    const result = await restoreFromBackupArchive({
      archivePath,
      appDataDir,
      confirmRestore: true,
      createPreRestoreBackup: true,
    });
    console.log(
      JSON.stringify({
        ok: true,
        restoredFiles: result.restoredFileCount,
        preRestoreBackupFilename: result.preRestoreBackupFilename,
        appDataDir,
      })
    );
  } catch (err) {
    if (err instanceof BackupServiceError) {
      console.error(`${err.code}: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
