import { getSqlite, type SqliteDatabase } from "../db/client";
import { detectLanguage } from "./language";

interface JobLanguageRow {
  id: string;
  title: string;
  description_text: string;
}

/**
 * One-time deterministic backfill for jobs imported before language detection
 * existed. Safe to run on every worker start: it only touches rows whose
 * language is still NULL/empty, and unknown detections remain NULL so they are
 * never hidden by an English/language exclusion.
 */
export function backfillJobLanguages(
  sqlite: SqliteDatabase = getSqlite()
): number {
  const rows = sqlite
    .prepare(
      `SELECT id, title, description_text
       FROM jobs
       WHERE language IS NULL OR language = ''`
    )
    .all() as JobLanguageRow[];
  if (rows.length === 0) return 0;

  const update = sqlite.prepare(
    `UPDATE jobs SET language = ? WHERE id = ? AND (language IS NULL OR language = '')`
  );

  const run = sqlite.transaction(() => {
    let updated = 0;
    for (const row of rows) {
      const detected = detectLanguage(`${row.title}\n${row.description_text}`);
      if (detected === "unknown") continue;
      const result = update.run(detected, row.id);
      updated += result.changes;
    }
    return updated;
  });

  return run();
}
