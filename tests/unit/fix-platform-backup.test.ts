import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSqliteConnection,
} from "@/server/db/client";
import * as schema from "@/server/db/schema/index";
import { ensureAppDirectories, writeSecureFile } from "@/server/files/paths";
import {
  createBackupArchive,
  restoreFromBackupArchive,
} from "@/server/services/backup";
import { getMaintenanceRecord } from "@/server/services/maintenance";
import { getProfileSingleton, upsertProfile } from "@/server/services/profile";

const tempDirs: string[] = [];

function makeTempDir(prefix = "pjc-fix-platform-backup-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("BUG-096 restore rollback preserves the failing target's live data", () => {
  it("restores the original database and documents when a later directory copy fails", async () => {
    const appDataDir = makeTempDir();
    const paths = ensureAppDirectories(appDataDir);
    const sqlite = createSqliteConnection(paths.databaseFile);
    const db = drizzle(sqlite, { schema });

    try {
      upsertProfile(
        { fullName: "Backup Snapshot Name", headline: "Snapshot headline" },
        db
      );
      writeSecureFile(
        path.join(paths.originals, "resume.txt"),
        "original live document"
      );

      const backup = await createBackupArchive({
        sqlite,
        appDataDir,
        trigger: "manual",
      });

      // Mutate live state after the backup was taken.
      upsertProfile(
        { fullName: "Current Live Name", headline: "Current live headline" },
        db
      );
      writeSecureFile(
        path.join(paths.originals, "resume.txt"),
        "current live document"
      );

      const originalCopyFileSync = fs.copyFileSync;
      const copySpy = vi
        .spyOn(fs, "copyFileSync")
        .mockImplementation(((
          src: fs.PathLike,
          dest: fs.PathLike,
          mode?: number
        ) => {
          const destination = String(dest);
          if (
            destination.includes(
              `${path.sep}documents${path.sep}originals${path.sep}resume.txt`
            )
          ) {
            throw new Error("simulated disk full");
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
      ).rejects.toMatchObject({ code: "RESTORE_SWAP_FAILED" });

      expect(copySpy).toHaveBeenCalled();

      // The failing target's pre-restore contents must still be present.
      expect(fs.readFileSync(path.join(paths.originals, "resume.txt"), "utf-8")).toBe(
        "current live document"
      );

      const reopened = createSqliteConnection(paths.databaseFile);
      try {
        const reopenedDb = drizzle(reopened, { schema });
        // The database target was swapped before the document failure and must
        // have been rolled back to the live (pre-restore) state, not the backup.
        expect(getProfileSingleton(reopenedDb)?.fullName).toBe("Current Live Name");
        expect(getMaintenanceRecord(reopened).state).toBe("normal");
      } finally {
        if (reopened.open) reopened.close();
      }

      // Completed rollbacks are cleaned up; no orphaned rollback dirs remain.
      const rollbackLeftovers = fs
        .readdirSync(paths.tmp)
        .filter((entry) => entry.startsWith("restore-rollback-"));
      expect(rollbackLeftovers).toHaveLength(0);
    } finally {
      if (sqlite.open) sqlite.close();
    }
  });

  it("keeps the rollback directory when rollback itself fails", async () => {
    const appDataDir = makeTempDir();
    const paths = ensureAppDirectories(appDataDir);
    const sqlite = createSqliteConnection(paths.databaseFile);
    const db = drizzle(sqlite, { schema });

    try {
      upsertProfile({ fullName: "Rollback Fallback" }, db);
      writeSecureFile(path.join(paths.originals, "resume.txt"), "live document");

      const backup = await createBackupArchive({
        sqlite,
        appDataDir,
        trigger: "manual",
      });

      const originalCopyFileSync = fs.copyFileSync;
      vi.spyOn(fs, "copyFileSync").mockImplementation(((
        src: fs.PathLike,
        dest: fs.PathLike,
        mode?: number
      ) => {
        if (
          String(dest).includes(
            `${path.sep}documents${path.sep}originals${path.sep}resume.txt`
          )
        ) {
          throw new Error("simulated copy failure");
        }
        return originalCopyFileSync(src, dest, mode);
      }) as typeof fs.copyFileSync);

      // Make the rollback rename fail so the original data cannot be restored.
      const originalRenameSync = fs.renameSync;
      vi.spyOn(fs, "renameSync").mockImplementation(((
        oldPath: fs.PathLike,
        newPath: fs.PathLike
      ) => {
        if (
          String(oldPath).includes(`${path.sep}restore-rollback-`) &&
          String(newPath).includes(`${path.sep}documents${path.sep}originals`)
        ) {
          throw new Error("simulated rollback failure");
        }
        return originalRenameSync(oldPath, newPath);
      }) as typeof fs.renameSync);

      await expect(
        restoreFromBackupArchive({
          archivePath: backup.filePath,
          appDataDir,
          sqlite,
          confirmRestore: true,
          createPreRestoreBackup: false,
        })
      ).rejects.toMatchObject({ code: "RESTORE_SWAP_FAILED" });

      const retainedRollbacks = fs
        .readdirSync(paths.tmp)
        .filter((entry) => entry.startsWith("restore-rollback-"));
      expect(retainedRollbacks.length).toBeGreaterThan(0);

      // The live database still points at the pre-restore state.
      const reopened = createSqliteConnection(paths.databaseFile);
      try {
        const reopenedDb = drizzle(reopened, { schema });
        expect(getProfileSingleton(reopenedDb)?.fullName).toBe("Rollback Fallback");
      } finally {
        if (reopened.open) reopened.close();
      }
    } finally {
      if (sqlite.open) sqlite.close();
    }
  });
});
