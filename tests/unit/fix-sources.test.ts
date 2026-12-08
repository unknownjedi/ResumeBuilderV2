import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import {
  appSettings,
  jobSources,
  type JobSourceOrigin,
  type SourceHealthState,
  type SourceType,
} from "@/server/db/schema/index";
import type { DnsLookupFn } from "@/server/security/ssrf";
import {
  createSource,
  enqueueAllSourceRuns,
  testSource,
  updateSource,
  updateSourceApproval,
  upsertDiscoveredCompanySource,
} from "@/server/services/sources";
import { repairSource, robotsPatternMatches } from "@/server/services/source-repair";
import { importSourcesFromCsv } from "@/server/services/source-csv-import";
import { getSettings } from "@/server/services/settings";
import { createWatchlistEntry } from "@/server/services/watchlist";

const PUBLIC_LOOKUP: DnsLookupFn = async () => [
  { address: "104.18.0.10", family: 4 },
];

const NOW = new Date("2026-12-06T12:00:00.000Z");

type MockFetch = typeof fetch;
type Db = ReturnType<typeof createTestDatabase>["db"];

function htmlResponse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function requestUrl(input: RequestInfo | URL): URL {
  if (input instanceof URL) return input;
  if (typeof input === "string") return new URL(input);
  return new URL(input.url);
}

const ROBOTS_ALLOW = "User-agent: *\nAllow: /\n";

const RSS_FEED = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>Acme Jobs</title>
  <item><title>Senior Engineer</title><link>https://acme.test/jobs/1</link><guid>1</guid><description>Build APIs</description></item>
  <item><title>Data Engineer</title><link>https://acme.test/jobs/2</link><guid>2</guid><description>Build data</description></item>
</channel></rss>`;

function insertSource(
  db: Db,
  overrides: Partial<typeof jobSources.$inferInsert> = {}
): string {
  const id = crypto.randomUUID();
  const nowIso = "2026-12-01T00:00:00.000Z";
  db.insert(jobSources)
    .values({
      id,
      sourceType: "generic_career_page" as SourceType,
      displayName: "Acme",
      sourceIdentifier: null,
      baseUrl: "https://acme.test/careers",
      configJson: JSON.stringify({ careersUrl: "https://acme.test/careers" }),
      enabled: true,
      refreshIntervalMinutes: 720,
      healthState: "untested" as SourceHealthState,
      consecutiveFailures: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
      ...overrides,
    })
    .run();
  return id;
}

describe("source lifecycle fixes", () => {
  it("resets approval, failures, errors and validators when an archived source is reactivated", () => {
    const { db, sqlite, cleanup } = createTestDatabase();
    try {
      const id = insertSource(db, {
        sourceType: "greenhouse",
        sourceIdentifier: "acme",
        baseUrl: "https://boards.greenhouse.io/acme",
        origin: "discovery_scan" as JobSourceOrigin,
        approvalStatus: "rejected",
        enabled: false,
        healthState: "failing",
        consecutiveFailures: 4,
        lastErrorCode: "UNSUPPORTED_STRUCTURE",
        lastErrorDetail: "old failure",
        lastEtag: '"etag-old"',
        lastModified: "Wed, 03 Dec 2025 10:00:00 GMT",
        configJson: JSON.stringify({
          archived: true,
          archivedAt: "2026-11-01T00:00:00.000Z",
          notes: "keep-me",
        }),
      });

      const reactivated = createSource(
        {
          sourceType: "greenhouse",
          displayName: "Acme",
          sourceIdentifier: "acme",
          baseUrl: "https://boards.greenhouse.io/acme",
        },
        db
      );

      expect(reactivated.id).toBe(id);
      expect(reactivated.approvalStatus).toBe("approved");
      expect(reactivated.enabled).toBe(true);
      expect(reactivated.healthState).toBe("untested");
      expect(reactivated.consecutiveFailures).toBe(0);
      expect(reactivated.lastErrorCode).toBeNull();
      expect(reactivated.lastErrorDetail).toBeNull();
      expect(reactivated.lastEtag).toBeNull();
      expect(reactivated.lastModified).toBeNull();
      expect(reactivated.archived).toBe(false);

      // Re-approval makes it schedulable again.
      updateSourceApproval(id, { approvalStatus: "approved" }, db);
      const scheduled = enqueueAllSourceRuns(sqlite, { onlyDue: false, now: NOW });
      expect(scheduled.enqueued + scheduled.deduplicated).toBe(1);
    } finally {
      cleanup();
    }
  });

  it("rejects clearing required fields on a fetchable source and clears validators on URL changes", () => {
    const { db, cleanup } = createTestDatabase();
    try {
      const created = createSource(
        {
          sourceType: "generic_career_page",
          displayName: "Acme",
          baseUrl: "https://acme.test/careers",
        },
        db
      );
      db.update(jobSources)
        .set({ lastEtag: '"etag"', lastModified: "Wed, 03 Dec 2025 10:00:00 GMT" })
        .where(eq(jobSources.id, created.id))
        .run();

      const updated = updateSource(
        created.id,
        { baseUrl: "https://acme.test/jobs" },
        db
      );
      expect(updated.baseUrl).toBe("https://acme.test/jobs");
      expect(updated.lastEtag).toBeNull();
      expect(updated.lastModified).toBeNull();

      expect(() => updateSource(created.id, { baseUrl: null }, db)).toThrow(
        /baseUrl is required/
      );
    } finally {
      cleanup();
    }
  });

  it("reuses an archived discovered source instead of returning null", () => {
    const { db, cleanup } = createTestDatabase();
    try {
      const archivedId = insertSource(db, {
        sourceType: "greenhouse",
        sourceIdentifier: "acme",
        baseUrl: "https://boards.greenhouse.io/acme",
        origin: "discovery_scan" as JobSourceOrigin,
        approvalStatus: "rejected",
        enabled: false,
        configJson: JSON.stringify({ archived: true, notes: "lineage" }),
      });

      const result = upsertDiscoveredCompanySource({
        resolvedPortal: {
          sourceType: "greenhouse",
          sourceIdentifier: "acme",
          baseUrl: "https://boards.greenhouse.io/acme",
          displayName: "Acme (Greenhouse)",
          resolutionMethod: "ats_url",
        },
        companyName: "Acme",
        settings: getSettings(db),
        db,
      });

      expect(result.created).toBe(false);
      expect(result.reason).toBe("already_exists");
      expect(result.source?.id).toBe(archivedId);
      expect(result.source?.archived).toBe(false);
      expect(result.source?.approvalStatus).toBe("approved");
      expect(JSON.parse(
        db.select().from(jobSources).where(eq(jobSources.id, archivedId)).get()!
          .configJson
      )).toMatchObject({ archived: false, notes: "lineage" });
    } finally {
      cleanup();
    }
  });

  it("honours watchlist autoScan=false when creating a discovered source", () => {
    const { db, cleanup } = createTestDatabase();
    try {
      createWatchlistEntry({ companyName: "Acme", autoScan: false }, db);

      const result = upsertDiscoveredCompanySource({
        resolvedPortal: {
          sourceType: "greenhouse",
          sourceIdentifier: "acme",
          baseUrl: "https://boards.greenhouse.io/acme",
          displayName: "Acme (Greenhouse)",
          resolutionMethod: "ats_url",
        },
        companyName: "Acme",
        settings: getSettings(db),
        db,
      });

      expect(result.created).toBe(true);
      expect(result.source?.enabled).toBe(false);
      expect(result.source?.approvalStatus).toBe("pending");
    } finally {
      cleanup();
    }
  });
});

describe("source test diagnostics", () => {
  it("returns message, counts and detected format from a live connector probe", async () => {
    const { db, cleanup } = createTestDatabase();
    try {
      const id = insertSource(db, {
        sourceType: "rss_feed",
        displayName: "Acme Feed",
        baseUrl: "https://acme.test/feed.xml",
        configJson: JSON.stringify({}),
      });

      const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
        const url = requestUrl(input);
        if (url.pathname === "/robots.txt") return htmlResponse(ROBOTS_ALLOW);
        if (url.pathname === "/feed.xml") return htmlResponse(RSS_FEED);
        return new Response("not found", { status: 404 });
      });

      const result = await testSource(id, db, {
        fetchImpl: fetchImpl as unknown as MockFetch,
        lookup: PUBLIC_LOOKUP,
        timeoutMs: 2_000,
      });

      expect(result.valid).toBe(true);
      expect(result.sampleCount).toBe(2);
      expect(result.jobCount).toBe(2);
      expect(result.fetchedCount).toBe(2);
      expect(result.detectedFormat).toBe("rss_feed");
      expect(result.errorCode).toBeNull();
      expect(result.message).toContain("2 public job listings");
      expect(result.validation.valid).toBe(true);
      expect(result.source.healthState).toBe("healthy");
    } finally {
      cleanup();
    }
  });

  it("surfaces the connector error text when validation fails", async () => {
    const { db, cleanup } = createTestDatabase();
    try {
      const id = insertSource(db, {
        sourceType: "rss_feed",
        displayName: "Broken Feed",
        baseUrl: "https://acme.test/missing.xml",
        configJson: JSON.stringify({}),
      });

      const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
        const url = requestUrl(input);
        if (url.pathname === "/robots.txt") return htmlResponse(ROBOTS_ALLOW);
        return new Response("not found", { status: 404 });
      });

      const result = await testSource(id, db, {
        fetchImpl: fetchImpl as unknown as MockFetch,
        lookup: PUBLIC_LOOKUP,
        timeoutMs: 2_000,
      });

      expect(result.valid).toBe(false);
      expect(result.errorCode).toBeTruthy();
      expect(result.message.length).toBeGreaterThan(0);
      expect(result.source.healthState).not.toBe("healthy");
    } finally {
      cleanup();
    }
  });
});

describe("CSV import robustness", () => {
  it("rejects an unterminated quoted field instead of swallowing the file", () => {
    const { db, cleanup } = createTestDatabase();
    try {
      const csv = [
        "company_name,careers_page",
        '"Acme,https://acme.test/careers',
      ].join("\n");
      expect(() => importSourcesFromCsv(csv, { enabled: true }, db)).toThrow(
        /unterminated quoted field/
      );
    } finally {
      cleanup();
    }
  });

  it("normalizes CRLF inside quotes and treats a lone CR as a row separator", () => {
    const { db, cleanup } = createTestDatabase();
    try {
      const csv =
        "company_name,careers_page,notes\r\n" +
        'Acme,https://acme.test/careers,"Line one\r\nLine two"\r' +
        "Groww,https://groww.test/jobs,\r\n";

      const summary = importSourcesFromCsv(csv, { enabled: true }, db);
      expect(summary.imported).toBe(2);

      const rows = db.select().from(jobSources).all();
      const acme = rows.find((row) => row.displayName === "Acme");
      const groww = rows.find((row) => row.displayName === "Groww");
      expect(JSON.parse(acme?.configJson ?? "{}").notes).toBe(
        "Line one\nLine two"
      );
      expect(groww?.baseUrl).toBe("https://groww.test/jobs");
      expect(groww?.baseUrl?.endsWith("\r")).toBe(false);
    } finally {
      cleanup();
    }
  });

  it("keeps previously detected metadata when a re-import omits those columns", () => {
    const { db, cleanup } = createTestDatabase();
    try {
      const first = [
        "company_name,careers_page,detected_platform,verification_status,app_supported,scrape_method,scrape_config_json,notes",
        'Acme,https://acme.test/careers,generic,verified,yes,json_ld,"{""method"":""json_ld"",""url"":""https://acme.test/careers""}",keep',
      ].join("\n");
      importSourcesFromCsv(first, { enabled: true }, db);

      const second = ["company_name,careers_page", "Acme,https://acme.test/careers"].join(
        "\n"
      );
      importSourcesFromCsv(second, { enabled: true }, db);

      const row = db.select().from(jobSources).all()[0];
      const config = JSON.parse(row.configJson);
      expect(config.detectedPlatform).toBe("generic");
      expect(config.verificationStatus).toBe("verified");
      expect(config.scrapeMethod).toBe("json_ld");
      expect(config.scrapeConfig).toMatchObject({ method: "json_ld" });
      expect(config.notes).toBe("keep");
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
          lastErrorCode: "FETCH_FAILED",
          lastErrorDetail: "boom",
          lastEtag: '"etag"',
          lastModified: "Wed, 03 Dec 2025 10:00:00 GMT",
          approvalStatus: "rejected",
          enabled: false,
          configJson: JSON.stringify({ importedFrom: "csv", archived: true }),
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
      expect(row.approvalStatus).toBe("approved");
      expect(row.enabled).toBe(true);
      expect(JSON.parse(row.configJson).archived).toBe(false);
    } finally {
      cleanup();
    }
  });
});

describe("source repair hardening", () => {
  it("matches robots patterns without regex backtracking", () => {
    expect(robotsPatternMatches("/jobs/*", "/jobs/senior-engineer")).toBe(true);
    expect(robotsPatternMatches("/jobs/*.json$", "/jobs/list.json")).toBe(true);
    expect(robotsPatternMatches("/jobs/*.json$", "/jobs/list.json?x=1")).toBe(
      false
    );
    // A pathological pattern must complete immediately (no catastrophic regex).
    expect(
      robotsPatternMatches("a*a*a*a*a*a*b", "a".repeat(4_000))
    ).toBe(false);
  });

  it("does not reclassify a source to a detected ATS board that is not live", async () => {
    const { db, cleanup } = createTestDatabase();
    try {
      const page = `<!doctype html><html><body>
        <h1>Careers</h1>
        <a href="https://jobs.lever.co/acme">See all open roles</a>
      </body></html>`;

      const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
        const url = requestUrl(input);
        if (url.pathname === "/robots.txt") return htmlResponse(ROBOTS_ALLOW);
        if (url.hostname === "acme.test" && url.pathname === "/careers") {
          return htmlResponse(page);
        }
        return new Response("not found", { status: 404 });
      });

      const id = insertSource(db);

      const result = await repairSource(id, {
        db,
        fetchImpl: fetchImpl as unknown as MockFetch,
        lookup: PUBLIC_LOOKUP,
        timeoutMs: 2_000,
        now: NOW,
      });

      expect(result.repaired).toBe(false);
      expect(result.message).toContain("Marked for review");
      const row = db.select().from(jobSources).where(eq(jobSources.id, id)).get()!;
      expect(row.sourceType).toBe("generic_career_page");
      expect(JSON.parse(row.configJson)).toMatchObject({
        resolutionStatus: "needs_review",
        atsDetectionPendingReview: {
          sourceType: "lever",
          sourceIdentifier: "acme",
        },
      });
    } finally {
      cleanup();
    }
  });

  it("ignores content reached through a redirect to a restricted domain", async () => {
    const { db, cleanup } = createTestDatabase();
    try {
      const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
        const url = requestUrl(input);
        if (url.pathname === "/robots.txt") return htmlResponse(ROBOTS_ALLOW);
        if (url.hostname === "acme.test" && url.pathname === "/careers") {
          return new Response(null, {
            status: 302,
            headers: { location: "https://www.linkedin.com/jobs" },
          });
        }
        if (url.hostname === "www.linkedin.com") {
          return htmlResponse(
            '<script type="application/ld+json">{"@type":"JobPosting","title":"Senior Engineer","url":"https://www.linkedin.com/jobs/1"}</script>'
          );
        }
        return new Response("not found", { status: 404 });
      });

      const id = insertSource(db);

      const result = await repairSource(id, {
        db,
        fetchImpl: fetchImpl as unknown as MockFetch,
        lookup: PUBLIC_LOOKUP,
        timeoutMs: 2_000,
        now: NOW,
      });

      expect(result.repaired).toBe(false);
      const row = db.select().from(jobSources).where(eq(jobSources.id, id)).get()!;
      expect(row.sourceType).toBe("generic_career_page");
      expect(row.updatedAt).toBe("2026-12-01T00:00:00.000Z");
    } finally {
      cleanup();
    }
  });

  it("clears stale ETag/Last-Modified when a repair retargets the source", async () => {
    const { db, cleanup } = createTestDatabase();
    try {
      const page = `<!doctype html><html><head>
        <script type="application/ld+json">${JSON.stringify({
          "@context": "https://schema.org",
          "@graph": [
            {
              "@type": "JobPosting",
              title: "Senior Engineer",
              url: "https://acme.test/jobs/1",
            },
            {
              "@type": "JobPosting",
              title: "Data Engineer",
              url: "https://acme.test/jobs/2",
            },
          ],
        })}</script>
      </head><body></body></html>`;

      const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
        const url = requestUrl(input);
        if (url.pathname === "/robots.txt") return htmlResponse(ROBOTS_ALLOW);
        if (url.hostname === "acme.test" && url.pathname === "/careers") {
          return htmlResponse(page);
        }
        return new Response("not found", { status: 404 });
      });

      const id = insertSource(db, {
        lastEtag: '"stale"',
        lastModified: "Wed, 03 Dec 2025 10:00:00 GMT",
      });

      const result = await repairSource(id, {
        db,
        fetchImpl: fetchImpl as unknown as MockFetch,
        lookup: PUBLIC_LOOKUP,
        timeoutMs: 2_000,
        now: NOW,
      });

      expect(result.repaired).toBe(true);
      expect(result.method).toBe("json_ld");
      expect(result.itemCount).toBe(2);
      const row = db.select().from(jobSources).where(eq(jobSources.id, id)).get()!;
      expect(row.lastEtag).toBeNull();
      expect(row.lastModified).toBeNull();
    } finally {
      cleanup();
    }
  });

  it("handles a reclassification identifier collision without a UNIQUE error", async () => {
    const { db, cleanup } = createTestDatabase();
    try {
      const page = `<!doctype html><html><head>
        <link rel="alternate" type="application/rss+xml" href="/feed.xml" />
      </head><body><h1>Careers</h1></body></html>`;

      const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
        const url = requestUrl(input);
        if (url.pathname === "/robots.txt") return htmlResponse(ROBOTS_ALLOW);
        if (url.hostname === "acme.test" && url.pathname === "/careers") {
          return htmlResponse(page);
        }
        if (url.hostname === "acme.test" && url.pathname === "/feed.xml") {
          return htmlResponse(RSS_FEED);
        }
        return new Response("not found", { status: 404 });
      });

      const id = insertSource(db, {
        sourceType: "greenhouse",
        sourceIdentifier: "acme",
        baseUrl: "https://boards.greenhouse.io/acme",
      });
      // Another live source already owns rss_feed/acme.
      insertSource(db, {
        sourceType: "rss_feed",
        sourceIdentifier: "acme",
        baseUrl: "https://other.test/feed.xml",
        displayName: "Other Feed",
      });

      const result = await repairSource(id, {
        db,
        fetchImpl: fetchImpl as unknown as MockFetch,
        lookup: PUBLIC_LOOKUP,
        timeoutMs: 2_000,
        now: NOW,
      });

      expect(result.repaired).toBe(true);
      expect(result.sourceType).toBe("rss_feed");
      const row = db.select().from(jobSources).where(eq(jobSources.id, id)).get()!;
      expect(row.sourceIdentifier).toBeNull();
    } finally {
      cleanup();
    }
  });
});

describe("settings resilience", () => {
  it("keeps valid persisted sections and fields when one field is invalid", () => {
    const { db, cleanup } = createTestDatabase();
    try {
      db.insert(appSettings)
        .values({
          key: "app_settings_v1",
          valueJson: JSON.stringify({
            ai: { model: "custom-model", timeoutMs: 1 },
            autoAnalyzeJobs: "yes",
            defaultPaperSize: "Legal",
            backupRetentionCount: 0,
            discovery: {
              defaultIntervalMinutes: 5,
              promotionMode: "review_queue",
            },
            mcp: { httpEnabled: true, httpPort: 3111 },
            ats: { threshold: 82 },
          }),
          schemaVersion: 2,
          updatedAt: "2026-12-01T00:00:00.000Z",
        })
        .run();

      const settings = getSettings(db);
      expect(settings.ai.model).toBe("custom-model");
      expect(settings.ai.timeoutMs).toBe(120_000);
      expect(settings.autoAnalyzeJobs).toBe(false);
      expect(settings.defaultPaperSize).toBe("A4");
      expect(settings.backupRetentionCount).toBe(10);
      expect(settings.discovery.promotionMode).toBe("review_queue");
      expect(settings.discovery.defaultIntervalMinutes).toBe(1440);
      expect(settings.mcp.httpEnabled).toBe(true);
      expect(settings.mcp.httpPort).toBe(3111);
      expect(settings.ats.threshold).toBe(82);
    } finally {
      cleanup();
    }
  });
});
