import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  createTestDatabase,
  type AppDatabase,
  type SqliteDatabase,
} from "@/server/db/client";
import {
  companyWatchlist,
  jobDuplicateCandidates,
  jobRequirements,
  jobSourceRecords,
  jobSources,
  jobs,
  matchEvidence,
  matchRuns,
  searchProfiles,
} from "@/server/db/schema/index";
import {
  enqueueDiscoveryScan,
  getDiscoveryScan,
} from "@/server/services/discovery";
import {
  createExclusion,
  normalizeExclusionValue,
  updateExclusion,
} from "@/server/services/exclusions";
import {
  autoResolveDuplicateCandidates,
  canonicalizeJobSpecificUrl,
  getJobDetail,
  ingestManualJob,
  ingestSourceBatch,
  listDuplicateCandidates,
  searchJobs,
  setUserJobState,
} from "@/server/services/jobs";
import { createSource } from "@/server/services/sources";
import {
  createWatchlistEntry,
  updateWatchlistEntry,
} from "@/server/services/watchlist";

function insertProfile(
  db: AppDatabase,
  id: string,
  createdAt = "2026-01-01T00:00:00.000Z"
): void {
  db.insert(searchProfiles)
    .values({ id, name: id, createdAt, updatedAt: createdAt })
    .run();
}

async function importJob(
  db: AppDatabase,
  sqlite: SqliteDatabase,
  overrides: Record<string, unknown> = {}
) {
  return ingestManualJob(
    {
      title: "Backend Engineer",
      companyName: "Acme",
      locationText: "Remote",
      descriptionText: "Build TypeScript services with SQLite.",
      ...overrides,
    },
    db,
    sqlite
  );
}

function makeSourceMeta(
  source: ReturnType<typeof createSource>
) {
  return {
    id: source.id,
    sourceType: source.sourceType,
    displayName: source.displayName,
    companyId: source.companyId,
    refreshIntervalMinutes: source.refreshIntervalMinutes,
    lastSuccessfulFullScanAt: null,
  };
}

describe("fix-jobs: discovery, closure, dedupe, filters, exclusions", () => {
  it("015: bulk auto-resolve merges only provably exact pairs", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      const exactA = await importJob(db, sqlite, {
        title: "Data Engineer",
        companyName: "Exact One",
        url: "https://exact.example/jobs/1",
      });
      const exactB = await importJob(db, sqlite, {
        title: "Data Engineer",
        companyName: "Exact Two",
        url: "https://exact.example/jobs/2",
      });
      const fuzzyA = await importJob(db, sqlite, {
        title: "Platform Engineer",
        companyName: "Fuzzy One",
        url: "https://fuzzy.example/jobs/1",
      });
      const fuzzyB = await importJob(db, sqlite, {
        title: "Platform Engineer",
        companyName: "Fuzzy Two",
        url: "https://fuzzy.example/jobs/2",
      });

      const nowIso = "2026-01-05T00:00:00.000Z";
      // Clear any detection-produced pairs so this test isolates the bulk action.
      db.delete(jobDuplicateCandidates).run();
      db.insert(jobDuplicateCandidates)
        .values([
          {
            id: "cand-exact",
            jobAId: exactA.job!.id,
            jobBId: exactB.job!.id,
            matchMethod: "exact_canonical_url",
            evidenceJson: "{}",
            similarityScore: 1,
            state: "proposed",
            createdAt: nowIso,
          },
          {
            id: "cand-fuzzy",
            jobAId: fuzzyA.job!.id,
            jobBId: fuzzyB.job!.id,
            matchMethod: "fuzzy_title_description",
            evidenceJson: "{}",
            similarityScore: 0.8,
            state: "proposed",
            createdAt: nowIso,
          },
        ])
        .run();

      const result = autoResolveDuplicateCandidates(db, sqlite);
      expect(result.resolved).toBe(1);
      expect(result.requiresReview).toBe(1);
      expect(getJobDetail(exactA.job!.id, db)?.job.id).toBe(exactB.job!.id);
      // Fuzzy pair stays separate and stays proposed for human review.
      expect(getJobDetail(fuzzyA.job!.id, db)?.job.id).toBe(fuzzyA.job!.id);
      expect(
        listDuplicateCandidates(db).some((c) => c.id === "cand-fuzzy")
      ).toBe(true);
    } finally {
      sqlite.close();
    }
  });

  it("016: closes only after two consecutive misses separated by the refresh interval", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      const src = createSource(
        {
          sourceType: "greenhouse",
          displayName: "Closure GH",
          sourceIdentifier: "closure-co",
          refreshIntervalMinutes: 360,
        },
        db
      );
      const source = makeSourceMeta(src);
      const t0 = new Date("2026-02-01T00:00:00.000Z");
      const first = ingestSourceBatch({
        db,
        sqlite,
        source,
        now: t0,
        batch: {
          isCompleteSnapshot: true,
          fetchedAt: t0.toISOString(),
          jobs: [
            {
              externalId: "c-1",
              title: "Closure Engineer",
              companyName: "Closure Co",
              descriptionText: "Closure test description.",
              canonicalUrl: "https://boards.greenhouse.io/closure-co/jobs/1",
            },
          ],
        },
      });
      const jobId = first.touchedJobIds[0];

      // First miss: possibly closed, not closed.
      const t1 = new Date("2026-02-01T06:00:00.000Z");
      const miss1 = ingestSourceBatch({
        db,
        sqlite,
        source,
        now: t1,
        batch: { isCompleteSnapshot: true, fetchedAt: t1.toISOString(), jobs: [] },
      });
      expect(miss1.possiblyClosedCount).toBe(1);
      expect(miss1.closedCount).toBe(0);
      expect(getJobDetail(jobId, db)?.job.status).toBe("possibly_closed");

      // A second miss that arrives too early must not close it.
      const t2 = new Date("2026-02-01T07:00:00.000Z");
      const miss2 = ingestSourceBatch({
        db,
        sqlite,
        source,
        now: t2,
        batch: { isCompleteSnapshot: true, fetchedAt: t2.toISOString(), jobs: [] },
      });
      expect(miss2.closedCount).toBe(0);
      expect(getJobDetail(jobId, db)?.job.status).toBe("possibly_closed");

      // Second miss after the refresh interval closes it.
      const t3 = new Date("2026-02-01T13:00:00.000Z");
      const miss3 = ingestSourceBatch({
        db,
        sqlite,
        source,
        now: t3,
        batch: { isCompleteSnapshot: true, fetchedAt: t3.toISOString(), jobs: [] },
      });
      expect(miss3.closedCount).toBe(1);
      expect(getJobDetail(jobId, db)?.job.status).toBe("closed");
    } finally {
      sqlite.close();
    }
  });

  it("017: exclusions are applied before pagination so total/page size stay stable", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      insertProfile(db, "sp-exclusions");
      createExclusion(
        "sp-exclusions",
        { kind: "title", value: "Blocked" },
        db
      );
      await importJob(db, sqlite, {
        title: "Blocked Engineer",
        companyName: "One",
        url: "https://one.example/jobs/1",
      });
      await importJob(db, sqlite, {
        title: "Blocked Manager",
        companyName: "Two",
        url: "https://two.example/jobs/1",
      });
      await importJob(db, sqlite, {
        title: "Backend Engineer",
        companyName: "Three",
        url: "https://three.example/jobs/1",
      });
      await importJob(db, sqlite, {
        title: "Frontend Engineer",
        companyName: "Four",
        url: "https://four.example/jobs/1",
      });

      const page1 = searchJobs(
        { searchProfileId: "sp-exclusions", limit: 1, offset: 0 },
        db,
        sqlite
      );
      expect(page1.total).toBe(2);
      expect(page1.excludedHiddenCount).toBe(2);
      expect(page1.items).toHaveLength(1);

      const page2 = searchJobs(
        { searchProfileId: "sp-exclusions", limit: 1, offset: 1 },
        db,
        sqlite
      );
      expect(page2.total).toBe(2);
      expect(page2.items).toHaveLength(1);
      expect(page2.items[0].id).not.toBe(page1.items[0].id);

      const page3 = searchJobs(
        { searchProfileId: "sp-exclusions", limit: 1, offset: 2 },
        db,
        sqlite
      );
      expect(page3.total).toBe(2);
      expect(page3.items).toHaveLength(0);
    } finally {
      sqlite.close();
    }
  });

  it("018: manual imports never adopt a discovery-feed source", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      db.insert(jobSources)
        .values({
          id: "discovery-feed-remotive",
          sourceType: "manual",
          displayName: "Discovery Feed (Remotive)",
          sourceIdentifier: "discovery-feed-remotive",
          enabled: false,
          createdAt: "2025-01-01T00:00:00.000Z",
          updatedAt: "2025-01-01T00:00:00.000Z",
        })
        .run();

      const imported = await importJob(db, sqlite, {
        title: "Manual Source Engineer",
        url: "https://manual.example/jobs/1",
      });
      const record = db
        .select({ sourceId: jobSourceRecords.sourceId })
        .from(jobSourceRecords)
        .where(eq(jobSourceRecords.jobId, imported.job!.id))
        .get();
      expect(record?.sourceId).toBe("manual-imports");

      const manualSource = db
        .select()
        .from(jobSources)
        .where(eq(jobSources.id, "manual-imports"))
        .get();
      expect(manualSource?.displayName).toBe("Manual Imports");
      expect(manualSource?.sourceIdentifier).toBe("manual");
    } finally {
      sqlite.close();
    }
  });

  it("021: eligible filter treats a missing match run as eligible", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      insertProfile(db, "sp-eligible");
      const imported = await importJob(db, sqlite, {
        title: "Imported Without Match",
        url: "https://eligible.example/jobs/1",
      });
      expect(imported.job).not.toBeNull();

      const eligible = searchJobs(
        {
          searchProfileId: "sp-eligible",
          matchStatus: "eligible",
        },
        db,
        sqlite
      );
      expect(eligible.items.map((item) => item.id)).toContain(
        imported.job!.id
      );

      const excluded = searchJobs(
        { searchProfileId: "sp-eligible", matchStatus: "excluded" },
        db,
        sqlite
      );
      expect(excluded.items).toHaveLength(0);
    } finally {
      sqlite.close();
    }
  });

  it("022: duplicate detection still proposes candidates with the bucketed index", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      for (const suffix of ["a", "b", "c"]) {
        await importJob(db, sqlite, {
          title: "Indexed Platform Engineer",
          companyName: "Index Co",
          url: `https://index.example/jobs/${suffix}`,
        });
      }
      const candidates = listDuplicateCandidates(db);
      expect(candidates.length).toBeGreaterThanOrEqual(3);
      expect(
        candidates.every(
          (candidate) =>
            candidate.matchMethod === "exact_company_title_location"
        )
      ).toBe(true);
    } finally {
      sqlite.close();
    }
  });

  it("023: rejects listing/search pages and keeps imports from one listing distinct", async () => {
    expect(
      canonicalizeJobSpecificUrl(
        "https://www.linkedin.com/jobs/search?keywords=engineer"
      )
    ).toBeNull();
    expect(
      canonicalizeJobSpecificUrl("https://careers.example.com/engineering")
    ).toBeNull();
    expect(
      canonicalizeJobSpecificUrl("https://www.linkedin.com/jobs/view/123")
    ).toBe("https://www.linkedin.com/jobs/view/123");
    expect(
      canonicalizeJobSpecificUrl(
        "https://boards.greenhouse.io/acme/jobs/123"
      )
    ).not.toBeNull();

    const { db, sqlite } = createTestDatabase();
    try {
      const listingUrl = "https://www.linkedin.com/jobs/search?keywords=x";
      const first = await importJob(db, sqlite, {
        title: "First Listing Role",
        companyName: "Listing One",
        descriptionText: "First pasted description from a listing page.",
        url: listingUrl,
      });
      const second = await importJob(db, sqlite, {
        title: "Second Listing Role",
        companyName: "Listing Two",
        descriptionText: "Second pasted description from the same listing page.",
        url: listingUrl,
      });
      expect(first.job).not.toBeNull();
      expect(second.job).not.toBeNull();
      expect(first.job!.id).not.toBe(second.job!.id);

      const search = searchJobs({ limit: 50 }, db, sqlite);
      expect(search.items).toHaveLength(2);
    } finally {
      sqlite.close();
    }
  });

  it("024: discovery scan enqueue is transactional and repairs an orphaned task", () => {
    const { db, sqlite } = createTestDatabase();
    try {
      insertProfile(db, "sp-discovery");
      const first = enqueueDiscoveryScan(sqlite, {
        searchProfileId: "sp-discovery",
      });
      expect(first.deduplicated).toBe(false);
      expect(getDiscoveryScan(first.scan.id, db)).not.toBeNull();

      const second = enqueueDiscoveryScan(sqlite, {
        searchProfileId: "sp-discovery",
      });
      expect(second.deduplicated).toBe(true);
      expect(second.taskId).toBe(first.taskId);

      // Simulate a missing scan row for an active task.
      sqlite
        .prepare(`DELETE FROM discovery_scans WHERE id = ?`)
        .run(first.scan.id);
      const repaired = enqueueDiscoveryScan(sqlite, {
        searchProfileId: "sp-discovery",
      });
      expect(repaired.deduplicated).toBe(true);
      expect(repaired.scan.id).toBe(first.scan.id);
      expect(getDiscoveryScan(first.scan.id, db)).not.toBeNull();
    } finally {
      sqlite.close();
    }
  });

  it("025: renaming a watchlist company clears its previous resolution", () => {
    const { db, sqlite } = createTestDatabase();
    try {
      const entry = createWatchlistEntry(
        { companyName: "Old Company", website: "https://old.example" },
        db
      );
      const source = createSource(
        {
          sourceType: "greenhouse",
          displayName: "Old Company GH",
          sourceIdentifier: "old-company",
        },
        db
      );
      db.update(companyWatchlist)
        .set({
          sourceId: source.id,
          status: "resolved",
          lastResolvedAt: "2026-01-01T00:00:00.000Z",
        })
        .where(eq(companyWatchlist.id, entry.id))
        .run();

      const renamed = updateWatchlistEntry(
        entry.id,
        { companyName: "New Company" },
        db
      );
      expect(renamed.sourceId).toBeNull();
      expect(renamed.status).toBe("pending");
      expect(renamed.lastResolvedAt).toBeNull();

      db.update(companyWatchlist)
        .set({
          sourceId: source.id,
          status: "resolved",
          lastResolvedAt: "2026-01-01T00:00:00.000Z",
        })
        .where(eq(companyWatchlist.id, entry.id))
        .run();
      const websiteChanged = updateWatchlistEntry(
        entry.id,
        { website: "https://new.example" },
        db
      );
      expect(websiteChanged.sourceId).toBeNull();
      expect(websiteChanged.status).toBe("pending");
    } finally {
      sqlite.close();
    }
  });

  it("026: date conflicts replace per source and stay capped", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      const sourceA = createSource(
        {
          sourceType: "greenhouse",
          displayName: "Date A",
          sourceIdentifier: "date-a",
        },
        db
      );
      const sourceB = createSource(
        {
          sourceType: "lever",
          displayName: "Date B",
          sourceIdentifier: "date-b",
        },
        db
      );
      const url = "https://dates.example/jobs/shared";
      const t0 = new Date("2026-03-01T00:00:00.000Z");
      const first = ingestSourceBatch({
        db,
        sqlite,
        source: makeSourceMeta(sourceA),
        now: t0,
        batch: {
          isCompleteSnapshot: false,
          fetchedAt: t0.toISOString(),
          jobs: [
            {
              externalId: "a-1",
              title: "Date Engineer",
              companyName: "Date Co",
              descriptionText: "Date conflict description.",
              canonicalUrl: url,
              employerPostedAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        },
      });
      const jobId = first.touchedJobIds[0];

      // Source B disagrees materially, then updates its date many times.
      for (let day = 1; day <= 12; day++) {
        ingestSourceBatch({
          db,
          sqlite,
          source: makeSourceMeta(sourceB),
          now: new Date(t0.getTime() + day * 60 * 60 * 1000),
          batch: {
            isCompleteSnapshot: false,
            fetchedAt: new Date(
              t0.getTime() + day * 60 * 60 * 1000
            ).toISOString(),
            jobs: [
              {
                externalId: "b-1",
                title: "Date Engineer",
                companyName: "Date Co",
                descriptionText: "Date conflict description.",
                canonicalUrl: url,
                employerPostedAt: `2026-02-${String(day).padStart(2, "0")}T00:00:00.000Z`,
              },
            ],
          },
        });
      }

      const row = sqlite
        .prepare(`SELECT date_conflict_json FROM jobs WHERE id = ?`)
        .get(jobId) as { date_conflict_json: string | null };
      expect(row.date_conflict_json).toBeTruthy();
      const parsed = JSON.parse(row.date_conflict_json!) as {
        values: Array<{ sourceId: string; postedAt: string }>;
      };
      expect(parsed.values.length).toBeLessThanOrEqual(8);
      expect(parsed.values.filter((v) => v.sourceId === sourceB.id)).toHaveLength(
        1
      );
    } finally {
      sqlite.close();
    }
  });

  it("029: postedSince/firstSeenSince bounds are normalized to UTC instants", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      const imported = await importJob(db, sqlite, {
        title: "Date Bound Engineer",
        url: "https://bounds.example/jobs/1",
        employerPostedAt: "2026-01-02T00:00:00.000Z",
      });
      const jobId = imported.job!.id;
      db.update(jobs)
        .set({ firstSeenAt: "2026-01-02T00:00:00.000Z" })
        .where(eq(jobs.id, jobId))
        .run();

      // 2026-01-01T00:00:00+05:30 is 2025-12-31T18:30Z, before the posting.
      expect(
        searchJobs(
          { postedSince: "2026-01-01T00:00:00+05:30" },
          db,
          sqlite
        ).items
      ).toHaveLength(1);
      // 2026-01-02T06:00:00+05:30 is 2026-01-02T00:30Z, after the posting.
      expect(
        searchJobs(
          { postedSince: "2026-01-02T06:00:00+05:30" },
          db,
          sqlite
        ).items
      ).toHaveLength(0);
      // Date-only bounds are parsed as UTC midnight.
      expect(
        searchJobs({ firstSeenSince: "2026-01-02" }, db, sqlite).items
      ).toHaveLength(1);
      expect(
        searchJobs({ firstSeenSince: "2026-01-03" }, db, sqlite).items
      ).toHaveLength(0);
    } finally {
      sqlite.close();
    }
  });

  it("121: source exclusions are evaluated with the job's source", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      insertProfile(db, "sp-source");
      const source = createSource(
        {
          sourceType: "greenhouse",
          displayName: "Excluded Source",
          sourceIdentifier: "excluded-source",
        },
        db
      );
      const t0 = new Date("2026-04-01T00:00:00.000Z");
      ingestSourceBatch({
        db,
        sqlite,
        source: makeSourceMeta(source),
        now: t0,
        batch: {
          isCompleteSnapshot: false,
          fetchedAt: t0.toISOString(),
          jobs: [
            {
              externalId: "s-1",
              title: "Source Engineer",
              companyName: "Source Co",
              descriptionText: "Source exclusion description.",
              canonicalUrl: "https://source.example/jobs/1",
            },
          ],
        },
      });
      createExclusion(
        "sp-source",
        { kind: "source", value: source.id },
        db
      );
      const result = searchJobs(
        { searchProfileId: "sp-source" },
        db,
        sqlite
      );
      expect(result.items).toHaveLength(0);
      expect(result.excludedHiddenCount).toBe(1);
    } finally {
      sqlite.close();
    }
  });

  it("122: duplicate exclusion updates conflict and creates re-enable", () => {
    const { db, sqlite } = createTestDatabase();
    try {
      insertProfile(db, "sp-dup-exclusion");
      const first = createExclusion(
        "sp-dup-exclusion",
        { kind: "keyword", value: "Alpha" },
        db
      );
      const second = createExclusion(
        "sp-dup-exclusion",
        { kind: "keyword", value: "Beta" },
        db
      );

      expect(() =>
        updateExclusion(
          "sp-dup-exclusion",
          second.id,
          { value: "Alpha" },
          db
        )
      ).toThrowError(
        expect.objectContaining({ code: "EXCLUSION_ALREADY_EXISTS" })
      );

      const disabled = createExclusion(
        "sp-dup-exclusion",
        { kind: "keyword", value: "Gamma", enabled: false },
        db
      );
      expect(disabled.enabled).toBe(false);
      const reenabled = createExclusion(
        "sp-dup-exclusion",
        { kind: "keyword", value: "Gamma" },
        db
      );
      expect(reenabled.id).toBe(disabled.id);
      expect(reenabled.enabled).toBe(true);
      expect(first.enabled).toBe(true);
    } finally {
      sqlite.close();
    }
  });

  it("123: non-Latin exclusion values normalize and match", async () => {
    expect(normalizeExclusionValue("工程师")).toBe("工程师");
    expect(normalizeExclusionValue("データ")).toBe("データ");
    expect(normalizeExclusionValue("！！！")).toBe("");

    const { db, sqlite } = createTestDatabase();
    try {
      insertProfile(db, "sp-cjk");
      createExclusion(
        "sp-cjk",
        { kind: "title", value: "工程师" },
        db
      );
      await importJob(db, sqlite, {
        title: "高级工程师",
        companyName: "CJK Co",
        url: "https://cjk.example/jobs/1",
      });
      const result = searchJobs({ searchProfileId: "sp-cjk" }, db, sqlite);
      expect(result.items).toHaveLength(0);
      expect(result.excludedHiddenCount).toBe(1);
    } finally {
      sqlite.close();
    }
  });

  it("150: manual import detail is hydrated for the requested profile", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      insertProfile(db, "sp-a", "2026-01-01T00:00:00.000Z");
      insertProfile(db, "sp-b", "2026-01-02T00:00:00.000Z");
      const imported = await importJob(db, sqlite, {
        title: "Profile Engineer",
        url: "https://profile.example/jobs/1",
      });
      const jobId = imported.job!.id;
      setUserJobState(
        { jobId, searchProfileId: "sp-a", state: "dismissed" },
        db
      );
      setUserJobState(
        { jobId, searchProfileId: "sp-b", state: "saved" },
        db
      );

      const reimported = await importJob(db, sqlite, {
        title: "Profile Engineer",
        url: "https://profile.example/jobs/1",
        searchProfileId: "sp-b",
      });
      expect(reimported.detail?.userJobState?.searchProfileId).toBe("sp-b");
      expect(reimported.detail?.userJobState?.discoveryState).toBe("saved");
    } finally {
      sqlite.close();
    }
  });

  it("153: list response exposes source, snippet, analysis, and duplicate fields", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      const imported = await importJob(db, sqlite, {
        title: "Listed Engineer",
        companyName: "Listed Co",
        descriptionText:
          "A long description that should be exposed as a snippet in the Discover list response.",
        url: "https://listed.example/jobs/1",
      });
      const jobId = imported.job!.id;
      await importJob(db, sqlite, {
        title: "Listed Engineer",
        companyName: "Listed Co",
        descriptionText:
          "A long description that should be exposed as a snippet in the Discover list response.",
        url: "https://listed.example/jobs/2",
      });

      const result = searchJobs({ limit: 50 }, db, sqlite);
      const item = result.items.find((entry) => entry.id === jobId);
      expect(item).toBeDefined();
      expect(item!.primarySourceName).toBe("Manual Imports");
      expect(item!.primarySourceType).toBe("manual");
      expect(item!.sourceCount).toBe(1);
      expect(item!.descriptionSnippet).toContain("A long description");
      expect(item!.duplicateCandidateCount).toBeGreaterThanOrEqual(1);
      expect(item!.hasDuplicateCandidates).toBe(true);
      expect(Array.isArray(item!.sources)).toBe(true);
      expect(item!.sources[0]?.displayName).toBe("Manual Imports");
      expect(result.pendingDuplicateCount).toBeGreaterThanOrEqual(1);
      expect(result.sources.some((source) => source.id === "manual-imports")).toBe(
        true
      );
    } finally {
      sqlite.close();
    }
  });

  it("173: job detail returns the latest match evidence", async () => {
    const { db, sqlite } = createTestDatabase();
    try {
      insertProfile(db, "sp-evidence");
      const imported = await importJob(db, sqlite, {
        title: "Evidence Engineer",
        url: "https://evidence.example/jobs/1",
      });
      const jobId = imported.job!.id;
      const nowIso = "2026-05-01T00:00:00.000Z";

      db.insert(jobRequirements)
        .values({
          id: "req-evidence",
          jobId,
          requirementKey: "typescript",
          requirementText: "TypeScript",
          category: "skill",
          analysisVersion: "v1",
          stableSignature: "typescript",
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();
      db.insert(matchRuns)
        .values({
          id: "match-evidence",
          jobId,
          searchProfileId: "sp-evidence",
          documentedFitScore: 80,
          searchSkillAlignmentScore: 75,
          priorityScore: 70,
          hardFilterPassed: true,
          hardFilterStatus: "eligible",
          includedFactorsJson: "{}",
          inputsSnapshotJson: "{}",
          weightVersion: "w1",
          calculationVersion: "c1",
          analysisVersion: "a1",
          createdAt: nowIso,
        })
        .run();
      db.insert(matchEvidence)
        .values({
          id: "ev-1",
          matchRunId: "match-evidence",
          jobRequirementId: "req-evidence",
          supportState: "supported",
          linkedFactType: "skill",
          linkedFactId: "fact-typescript",
          explanation: "Used TypeScript across multiple roles.",
          createdAt: nowIso,
        })
        .run();

      const detail = getJobDetail(jobId, db, {
        searchProfileId: "sp-evidence",
      });
      expect(detail?.matchEvidence).toHaveLength(1);
      expect(detail?.matchEvidence[0]?.explanation).toContain("TypeScript");
      expect(detail?.latestMatch?.evidence).toHaveLength(1);
      expect(detail?.latestMatch?.evidence[0]?.jobRequirementId).toBe(
        "req-evidence"
      );
    } finally {
      sqlite.close();
    }
  });
});
