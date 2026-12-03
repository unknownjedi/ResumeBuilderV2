import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import BetterSqlite3 from "better-sqlite3";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as tar from "tar";
import { afterEach, describe, expect, it } from "vitest";
import { buildContentSecurityPolicy } from "@/proxy";
import {
  createSqliteConnection,
  ensureDatabaseInitialized,
  runAdditiveMigrations,
} from "@/server/db/client";
import * as schema from "@/server/db/schema/index";
import { ensureAppDirectories, writeSecureFile } from "@/server/files/paths";
import {
  createBackupArchive,
  restoreFromBackupArchive,
  validateBackupArchive,
} from "@/server/services/backup";
import { getSettings, updateSettings } from "@/server/services/settings";

const tempDirs: string[] = [];

function makeTempDir(prefix = "pjc-v2-foundation-"): string {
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

function buildSingleFileTarGz(name: string, content: string): Buffer {
  const contentBuf = Buffer.from(content, "utf-8");
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, 100, "utf-8");
  header.write("0000644\0", 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(
    contentBuf.byteLength.toString(8).padStart(11, "0") + "\0",
    124,
    12,
    "ascii"
  );
  header.write("14000000000\0", 136, 12, "ascii");
  header.fill(0x20, 148, 156);
  header.write("0", 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");

  let chksum = 0;
  for (let i = 0; i < 512; i += 1) {
    chksum += header[i];
  }
  header.write(chksum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");

  const paddedSize = Math.ceil(contentBuf.byteLength / 512) * 512;
  const dataBlock = Buffer.alloc(paddedSize, 0);
  contentBuf.copy(dataBlock);

  return zlib.gzipSync(
    Buffer.concat([header, dataBlock, Buffer.alloc(1024, 0)])
  );
}

/**
 * Creates a raw v1.4-shaped SQLite database without V2 columns or V2 tables,
 * populated with representative v1.4 rows.
 */
function createRawV14Database(dbPath: string): void {
  const raw = new BetterSqlite3(dbPath);
  try {
    raw.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE profile (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        full_name TEXT NOT NULL DEFAULT '',
        email TEXT,
        phone TEXT,
        location TEXT,
        headline TEXT,
        summary TEXT,
        website_url TEXT,
        linkedin_url TEXT,
        github_url TEXT,
        notice_period TEXT,
        work_authorization_summary TEXT,
        additional_details_json TEXT,
        verification_status TEXT NOT NULL DEFAULT 'needs_review',
        origin TEXT NOT NULL DEFAULT 'manual',
        verified_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE search_profiles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        target_titles_json TEXT NOT NULL DEFAULT '[]',
        target_seniority_json TEXT NOT NULL DEFAULT '[]',
        min_years_experience INTEGER,
        max_years_experience INTEGER,
        locations_json TEXT NOT NULL DEFAULT '[]',
        remote_eligible_countries_json TEXT NOT NULL DEFAULT '[]',
        workplace_types_json TEXT NOT NULL DEFAULT '[]',
        employment_types_json TEXT NOT NULL DEFAULT '[]',
        relocation_allowed INTEGER,
        max_job_age_days INTEGER,
        hard_filters_json TEXT NOT NULL DEFAULT '{}',
        ranking_weights_json TEXT NOT NULL DEFAULT '{}',
        resume_preferences_json TEXT NOT NULL DEFAULT '{}',
        fail_closed_on_unknown INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE companies (
        id TEXT PRIMARY KEY,
        canonical_name TEXT NOT NULL,
        normalized_name TEXT NOT NULL,
        website TEXT,
        aliases_json TEXT NOT NULL DEFAULT '[]',
        industry_tags_json TEXT NOT NULL DEFAULT '[]',
        notes TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE job_sources (
        id TEXT PRIMARY KEY,
        source_type TEXT NOT NULL,
        display_name TEXT NOT NULL,
        company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
        source_identifier TEXT,
        base_url TEXT,
        config_json TEXT NOT NULL DEFAULT '{}',
        enabled INTEGER NOT NULL DEFAULT 1,
        refresh_interval_minutes INTEGER NOT NULL DEFAULT 360,
        health_state TEXT NOT NULL DEFAULT 'untested',
        last_attempt_at TEXT,
        last_success_at TEXT,
        last_successful_full_scan_at TEXT,
        consecutive_failures INTEGER NOT NULL DEFAULT 0,
        last_error_code TEXT,
        last_error_detail TEXT,
        last_etag TEXT,
        last_modified TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE jobs (
        id TEXT PRIMARY KEY,
        company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
        company_name TEXT NOT NULL,
        primary_source_id TEXT REFERENCES job_sources(id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        description_text TEXT NOT NULL,
        description_html_sanitized TEXT,
        description_hash TEXT NOT NULL,
        location_text TEXT,
        country_code TEXT,
        workplace_type TEXT NOT NULL DEFAULT 'unspecified',
        employment_type TEXT,
        seniority_level TEXT,
        seniority_min_years REAL,
        seniority_max_years REAL,
        salary_min REAL,
        salary_max REAL,
        salary_currency TEXT,
        salary_period TEXT,
        salary_source_type TEXT,
        employer_posted_at TEXT,
        date_conflict_json TEXT,
        source_updated_at TEXT,
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        last_verified_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        canonical_url TEXT,
        apply_url TEXT,
        merged_into_job_id TEXT,
        merged_at TEXT,
        analysis_status TEXT NOT NULL DEFAULT 'pending',
        analysis_version TEXT,
        analyzed_description_hash TEXT,
        analyzed_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE user_job_states (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        search_profile_id TEXT NOT NULL REFERENCES search_profiles(id) ON DELETE CASCADE,
        discovery_state TEXT NOT NULL,
        notes TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE resume_drafts (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        search_profile_id TEXT NOT NULL REFERENCES search_profiles(id) ON DELETE CASCADE,
        career_profile_snapshot_json TEXT NOT NULL,
        career_profile_hash TEXT NOT NULL,
        job_snapshot_json TEXT NOT NULL,
        job_description_hash TEXT NOT NULL,
        structured_content_json TEXT NOT NULL,
        template_settings_json TEXT NOT NULL DEFAULT '{}',
        model_provider TEXT,
        model_name TEXT,
        prompt_version TEXT,
        state TEXT NOT NULL DEFAULT 'draft',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE app_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        schema_version INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );
    `);

    const ts = "2026-01-15T10:00:00.000Z";
    raw
      .prepare(
        `INSERT INTO profile (id, full_name, headline, verification_status, origin, created_at, updated_at)
         VALUES (1, 'Aarav Mehta', 'Senior Backend Engineer', 'verified', 'manual', ?, ?)`
      )
      .run(ts, ts);
    raw
      .prepare(
        `INSERT INTO search_profiles (id, name, target_titles_json, created_at, updated_at)
         VALUES ('sp-1', 'Backend India', '["SDE 2","Senior Software Engineer"]', ?, ?)`
      )
      .run(ts, ts);
    raw
      .prepare(
        `INSERT INTO job_sources (id, source_type, display_name, source_identifier, created_at, updated_at)
         VALUES ('src-1', 'greenhouse', 'Acme Corp', 'acme', ?, ?)`
      )
      .run(ts, ts);
    raw
      .prepare(
        `INSERT INTO jobs (id, company_name, primary_source_id, title, description_text, description_hash, first_seen_at, last_seen_at, last_verified_at, created_at, updated_at)
         VALUES ('job-1', 'Acme Corp', 'src-1', 'SDE-2 Distributed Systems', 'Build Go and TypeScript services', 'hash-1', ?, ?, ?, ?, ?)`
      )
      .run(ts, ts, ts, ts, ts);
    raw
      .prepare(
        `INSERT INTO user_job_states (id, job_id, search_profile_id, discovery_state, notes, created_at, updated_at)
         VALUES ('ujs-1', 'job-1', 'sp-1', 'saved', 'Strong match', ?, ?)`
      )
      .run(ts, ts);
    raw
      .prepare(
        `INSERT INTO resume_drafts (id, job_id, search_profile_id, career_profile_snapshot_json, career_profile_hash, job_snapshot_json, job_description_hash, structured_content_json, created_at, updated_at)
         VALUES ('rd-1', 'job-1', 'sp-1', '{}', 'chash', '{}', 'jhash', '{"summary":"Backend engineer"}', ?, ?)`
      )
      .run(ts, ts);
    raw
      .prepare(
        `INSERT INTO app_settings (key, value_json, schema_version, updated_at)
         VALUES ('app_settings_v1', ?, 1, ?)`
      )
      .run(
        JSON.stringify({
          ai: { provider: "none" },
          autoAnalyzeJobs: true,
          defaultPaperSize: "Letter",
          scheduledBackupsEnabled: false,
          backupRetentionCount: 12,
        }),
        ts
      );
  } finally {
    raw.close();
  }
}

describe("Wave 1 V2 Foundation", () => {
  it("creates V2 app paths with private permissions and includes CSP worker-src directive", () => {
    const tmpRoot = makeTempDir();
    const paths = ensureAppDirectories(tmpRoot);

    expect(paths.modelsRuntime).toBe(path.join(path.resolve(tmpRoot), "runtime", "models"));
    expect(paths.previewCache).toBe(path.join(path.resolve(tmpRoot), "tmp", "preview-cache"));
    expect(paths.mcpTokenFile).toBe(path.join(path.resolve(tmpRoot), "secrets", "mcp.token"));
    expect(fs.existsSync(paths.modelsRuntime)).toBe(true);
    expect(fs.existsSync(paths.previewCache)).toBe(true);
    expect(fs.existsSync(paths.mcpTokenFile)).toBe(false);

    if (process.platform !== "win32") {
      expect(fs.statSync(paths.modelsRuntime).mode & 0o777).toBe(0o700);
      expect(fs.statSync(paths.previewCache).mode & 0o777).toBe(0o700);
      writeSecureFile(paths.mcpTokenFile, "secret-token");
      expect(fs.statSync(paths.mcpTokenFile).mode & 0o777).toBe(0o600);
    }

    const prodCsp = buildContentSecurityPolicy("nonce-123", false);
    expect(prodCsp).toContain("worker-src 'self' blob:");
    expect(prodCsp).toContain("script-src 'self' 'nonce-nonce-123' 'strict-dynamic'");
    expect(prodCsp).not.toContain("'unsafe-eval'");

    const devCsp = buildContentSecurityPolicy("nonce-456", true);
    expect(devCsp).toContain("worker-src 'self' blob:");
    expect(devCsp).toContain("'unsafe-eval'");
  });

  it("upgrades a raw v1.4 SQLite DB in place without data loss, seeds Default Profile idempotently, and supports V2 tables", () => {
    const tmpRoot = makeTempDir();
    const dbPath = path.join(tmpRoot, "v14.sqlite");
    createRawV14Database(dbPath);

    const sqlite = createSqliteConnection(dbPath);
    const db = drizzle(sqlite, { schema });
    try {
      // Existing v1.4 rows preserved
      const prof = db
        .select()
        .from(schema.profile)
        .where(eq(schema.profile.id, 1))
        .get();
      expect(prof?.fullName).toBe("Aarav Mehta");

      const sp = db
        .select()
        .from(schema.searchProfiles)
        .where(eq(schema.searchProfiles.id, "sp-1"))
        .get();
      expect(sp?.name).toBe("Backend India");
      expect(sp?.allowedSenioritiesJson).toBe('["sde2","sde3","senior_sde"]');
      expect(sp?.seniorityHardFilter).toBe(true);
      expect(sp?.treatUnspecifiedSeniorityAs).toBe("allow_soft_review");
      expect(sp?.experienceHardFilter).toBe(false);

      const src = db
        .select()
        .from(schema.jobSources)
        .where(eq(schema.jobSources.id, "src-1"))
        .get();
      expect(src?.origin).toBe("manual");
      expect(src?.approvalStatus).toBe("approved");

      const job = db
        .select()
        .from(schema.jobs)
        .where(eq(schema.jobs.id, "job-1"))
        .get();
      expect(job?.title).toBe("SDE-2 Distributed Systems");
      expect(job?.detectedSeniority).toBeNull();

      const ujs = db
        .select()
        .from(schema.userJobStates)
        .where(eq(schema.userJobStates.id, "ujs-1"))
        .get();
      expect(ujs?.discoveryState).toBe("saved");
      expect(ujs?.mismatchReason).toBeNull();

      const draft = db
        .select()
        .from(schema.resumeDrafts)
        .where(eq(schema.resumeDrafts.id, "rd-1"))
        .get();
      expect(draft?.atsStatus).toBe("pending");
      expect(draft?.latestAtsScore).toBeNull();

      // Default Profile persona seeded idempotently
      const personasBefore = db.select().from(schema.careerPersonas).all();
      expect(personasBefore).toHaveLength(1);
      expect(personasBefore[0]?.slug).toBe("default");
      expect(personasBefore[0]?.name).toBe("Default Profile");
      expect(personasBefore[0]?.isDefault).toBe(true);

      ensureDatabaseInitialized(sqlite);
      runAdditiveMigrations(sqlite);
      expect(db.select().from(schema.careerPersonas).all()).toHaveLength(1);

      // Does not re-seed Default Profile if user replaced it with a custom persona
      const ts = "2026-02-01T00:00:00.000Z";
      db.insert(schema.careerPersonas)
        .values({
          id: "persona-backend",
          slug: "backend-sde2",
          name: "Backend SDE-2",
          isDefault: true,
          createdAt: ts,
          updatedAt: ts,
        })
        .run();
      db.delete(schema.careerPersonas)
        .where(eq(schema.careerPersonas.id, "default"))
        .run();
      runAdditiveMigrations(sqlite);
      const afterCustom = db.select().from(schema.careerPersonas).all();
      expect(afterCustom).toHaveLength(1);
      expect(afterCustom[0]?.id).toBe("persona-backend");

      // Exercise new V2 tables & enums
      db.insert(schema.bulletVariants)
        .values({
          id: "bv-1",
          parentType: "experience",
          parentId: "exp-1",
          variantLabel: "Distributed Systems Focus",
          text: "Reduced tail latency by 42% across Go microservices.",
          focusTagsJson: '["go","latency"]',
          verificationStatus: "verified",
          createdAt: ts,
          updatedAt: ts,
        })
        .run();

      db.insert(schema.careerPersonaItems)
        .values({
          id: "cpi-1",
          personaId: "persona-backend",
          itemType: "experience",
          itemId: "exp-1",
          included: true,
          preferredVariantId: "bv-1",
          sortOrder: 1,
          priorityBoost: 1.5,
        })
        .run();

      db.insert(schema.discoveryScans)
        .values({
          id: "scan-1",
          searchProfileId: "sp-1",
          personaId: "persona-backend",
          status: "succeeded",
          regionFilter: "India + Remote",
          jobsDiscoveredCount: 14,
          sourcesDiscoveredCount: 3,
          sourcesPromotedCount: 2,
          createdAt: ts,
        })
        .run();

      db.insert(schema.atsEvaluations)
        .values({
          id: "ats-1",
          resumeDraftId: "rd-1",
          jobId: "job-1",
          passNumber: 1,
          compositeScore: 84.5,
          thresholdTarget: 78,
          status: "threshold_met",
          parseIntegrityScore: 95,
          lexicalBm25Score: 82,
          semanticSeniorityScore: 86,
          preferredSkillsScore: 75,
          engineeringQualityScore: 88,
          hiringAgentScore120: 102,
          createdAt: ts,
        })
        .run();

      db.insert(schema.applications)
        .values({
          id: "app-1",
          jobId: "job-1",
          searchProfileId: "sp-1",
          status: "applied",
          createdAt: ts,
          updatedAt: ts,
        })
        .run();

      db.insert(schema.applicationFollowups)
        .values({
          id: "fu-1",
          applicationId: "app-1",
          dueAt: "2026-02-08T00:00:00.000Z",
          reminderType: "stale_applied",
          note: "Follow up with recruiter",
          createdAt: ts,
          updatedAt: ts,
        })
        .run();

      db.insert(schema.mcpToolRuns)
        .values({
          id: "mcp-1",
          toolName: "list_jobs",
          transport: "stdio",
          status: "succeeded",
          requestSummaryJson: '{"limit":10}',
          durationMs: 24,
          createdAt: ts,
        })
        .run();

      db.insert(schema.userJobStates)
        .values({
          id: "ujs-2",
          jobId: "job-1",
          searchProfileId: "sp-1",
          discoveryState: "rejected_fit",
          mismatchReason: "Requires 10+ years staff leadership",
          createdAt: ts,
          updatedAt: ts,
        })
        .onConflictDoUpdate({
          target: [schema.userJobStates.jobId, schema.userJobStates.searchProfileId],
          set: {
            discoveryState: "rejected_fit",
            mismatchReason: "Requires 10+ years staff leadership",
            updatedAt: ts,
          },
        })
        .run();

      expect(
        db
          .select()
          .from(schema.userJobStates)
          .where(eq(schema.userJobStates.jobId, "job-1"))
          .get()?.discoveryState
      ).toBe("rejected_fit");

      // Backwards-compatible v1 settings merge + V2 patch persistence
      const initialSettings = getSettings(db);
      expect(initialSettings.autoAnalyzeJobs).toBe(true);
      expect(initialSettings.defaultPaperSize).toBe("Letter");
      expect(initialSettings.backupRetentionCount).toBe(12);
      expect(initialSettings.ats.threshold).toBe(78);
      expect(initialSettings.ats.maxRefinementPasses).toBe(3);
      expect(initialSettings.ats.weights.requiredSkillsLexical).toBe(35);
      expect(initialSettings.discovery.defaultRegion).toBe("India + Remote");
      expect(initialSettings.discovery.promotionMode).toBe("auto_enable");
      expect(initialSettings.mcp.httpEnabled).toBe(false);
      expect(initialSettings.mcp.httpPort).toBe(3105);
      expect(initialSettings.followup.appliedStaleDays).toBe(7);
      expect(initialSettings.followup.readyStaleDays).toBe(3);

      const updatedSettings = updateSettings(
        {
          ats: {
            threshold: 82,
            weights: { requiredSkillsLexical: 40 },
          },
          discovery: {
            promotionMode: "review_queue",
            maxNewSourcesPerScan: 10,
          },
          mcp: {
            httpEnabled: true,
            httpPort: 3210,
          },
          followup: {
            appliedStaleDays: 10,
          },
        },
        db
      );

      expect(updatedSettings.ats.threshold).toBe(82);
      expect(updatedSettings.ats.weights.requiredSkillsLexical).toBe(40);
      expect(updatedSettings.ats.weights.semanticAndSeniorityFit).toBe(30);
      expect(updatedSettings.discovery.promotionMode).toBe("review_queue");
      expect(updatedSettings.discovery.maxNewSourcesPerScan).toBe(10);
      expect(updatedSettings.mcp.httpEnabled).toBe(true);
      expect(updatedSettings.mcp.httpPort).toBe(3210);
      expect(updatedSettings.followup.appliedStaleDays).toBe(10);
      expect(updatedSettings.followup.readyStaleDays).toBe(3);

      // Strict Zod validation rejects invalid bounds and unknown keys
      expect(() => updateSettings({ ats: { threshold: 99 } }, db)).toThrow();
      expect(() => updateSettings({ mcp: { httpPort: 80 } }, db)).toThrow();
      expect(() =>
        updateSettings(
          { ats: { unknownField: true } } as unknown as Parameters<
            typeof updateSettings
          >[0],
          db
        )
      ).toThrow();
    } finally {
      sqlite.close();
    }
  });

  it("excludes runtime/models, secrets/mcp.token, and tmp/preview-cache from backups and upgrades restored v1.4 DBs", async () => {
    const appDataDir = makeTempDir();
    const paths = ensureAppDirectories(appDataDir);
    const sqlite = createSqliteConnection(paths.databaseFile);

    try {
      writeSecureFile(
        path.join(paths.originals, "cv.txt"),
        "Verified CV contents"
      );
      writeSecureFile(
        path.join(paths.modelsRuntime, "bge-small.onnx"),
        "binary-model-placeholder"
      );
      writeSecureFile(paths.mcpTokenFile, "mcp-local-bearer-secret");
      writeSecureFile(
        path.join(paths.previewCache, "page-1.png"),
        "cached-preview-png"
      );

      const backup = await createBackupArchive({
        sqlite,
        appDataDir,
        trigger: "manual",
      });

      const entryPaths: string[] = [];
      await tar.list({
        file: backup.filePath,
        onReadEntry: (entry) => {
          entryPaths.push(entry.path);
          entry.resume();
        },
      });

      expect(entryPaths).toContain("database/app.sqlite");
      expect(entryPaths).toContain("documents/originals/cv.txt");
      expect(entryPaths.some((p) => p.includes("runtime"))).toBe(false);
      expect(entryPaths.some((p) => p.includes("models"))).toBe(false);
      expect(entryPaths.some((p) => p.includes("mcp.token"))).toBe(false);
      expect(entryPaths.some((p) => p.includes("preview-cache"))).toBe(false);

      const disallowedModelsTar = path.join(paths.tmp, "bad-models.tar.gz");
      writeSecureFile(
        disallowedModelsTar,
        buildSingleFileTarGz("runtime/models/evil.onnx", "bad")
      );
      await expect(
        validateBackupArchive({ archivePath: disallowedModelsTar, appDataDir })
      ).rejects.toThrow(/Disallowed/i);

      const disallowedMcpTokenTar = path.join(paths.tmp, "bad-mcp.tar.gz");
      writeSecureFile(
        disallowedMcpTokenTar,
        buildSingleFileTarGz("secrets/mcp.token", "steal")
      );
      await expect(
        validateBackupArchive({ archivePath: disallowedMcpTokenTar, appDataDir })
      ).rejects.toThrow(/Disallowed/i);

      // Build a v1.4-shaped backup archive and verify restore upgrades it cleanly to V2
      const v14Dir = makeTempDir();
      const v14DbPath = path.join(v14Dir, "v14.sqlite");
      createRawV14Database(v14DbPath);
      const v14RawSqlite = new BetterSqlite3(v14DbPath);
      const v14Backup = await createBackupArchive({
        sqlite: v14RawSqlite,
        appDataDir: v14Dir,
        trigger: "manual",
      });
      v14RawSqlite.close();

      await restoreFromBackupArchive({
        archivePath: v14Backup.filePath,
        appDataDir,
        sqlite,
        confirmRestore: true,
        createPreRestoreBackup: false,
      });

      const restored = createSqliteConnection(paths.databaseFile);
      try {
        const restoredDb = drizzle(restored, { schema });
        expect(
          restoredDb
            .select()
            .from(schema.profile)
            .where(eq(schema.profile.id, 1))
            .get()?.fullName
        ).toBe("Aarav Mehta");
        expect(
          restoredDb.select().from(schema.careerPersonas).all()
        ).toHaveLength(1);
        expect(
          restoredDb
            .select()
            .from(schema.searchProfiles)
            .where(eq(schema.searchProfiles.id, "sp-1"))
            .get()?.allowedSenioritiesJson
        ).toBe('["sde2","sde3","senior_sde"]');
      } finally {
        restored.close();
      }
    } finally {
      if (sqlite.open) {
        sqlite.close();
      }
    }
  });
});
