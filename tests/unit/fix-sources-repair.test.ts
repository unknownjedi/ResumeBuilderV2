import { describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import { jobSources } from "@/server/db/schema/index";
import {
  repairSource,
  robotsPatternMatches,
} from "@/server/services/source-repair";
import { extractStructuredJobsFromDocument } from "@/server/connectors/generic-careers";
import type { DnsLookupFn } from "@/server/security/ssrf";

const PUBLIC_LOOKUP: DnsLookupFn = async () => [
  { address: "104.18.0.10", family: 4 },
];

const NOW = new Date("2026-12-06T12:00:00.000Z");

function requestUrl(input: RequestInfo | URL): URL {
  if (input instanceof URL) return input;
  if (typeof input === "string") return new URL(input);
  return new URL(input.url);
}

function htmlResponse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function insertSource(
  db: ReturnType<typeof createTestDatabase>["db"],
  overrides: Partial<typeof jobSources.$inferInsert> = {}
): string {
  const id = crypto.randomUUID();
  const nowIso = new Date("2026-12-01T00:00:00.000Z").toISOString();
  db.insert(jobSources)
    .values({
      id,
      sourceType: "generic_career_page",
      displayName: "Acme",
      sourceIdentifier: null,
      baseUrl: "https://acme.test/careers",
      configJson: JSON.stringify({ careersUrl: "https://acme.test/careers" }),
      enabled: true,
      refreshIntervalMinutes: 720,
      healthState: "untested",
      consecutiveFailures: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
      ...overrides,
    })
    .run();
  return id;
}

const ROBOTS_ALLOW = "User-agent: *\nAllow: /\n";

describe("robots pattern matching (ReDoS hardening)", () => {
  it("implements * and $ anchors without unbounded regex backtracking", () => {
    expect(robotsPatternMatches("/jobs/*", "/jobs/senior-engineer")).toBe(true);
    expect(robotsPatternMatches("/jobs/*.json$", "/jobs/list.json")).toBe(true);
    expect(robotsPatternMatches("/jobs/*.json$", "/jobs/list.json?x=1")).toBe(
      false
    );
    expect(robotsPatternMatches("/private/*", "/jobs/1")).toBe(false);

    // A hostile pattern with many wildcards must not hang.
    const start = Date.now();
    expect(robotsPatternMatches("a*a*a*a*a*a*b", "a".repeat(4_000))).toBe(
      false
    );
    expect(Date.now() - start).toBeLessThan(500);
  });
});

describe("ATS reclassification validation", () => {
  it("records needs-review instead of persisting a dead detected board", async () => {
    const { db, cleanup } = createTestDatabase();
    try {
      const page = `<!doctype html><html><body>
        <h1>Careers at Acme</h1>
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
        fetchImpl: fetchImpl as unknown as typeof fetch,
        lookup: PUBLIC_LOOKUP,
        timeoutMs: 2_000,
        now: NOW,
      });

      expect(result.repaired).toBe(false);
      expect(result.message).toContain("Marked for review");
      const row = db.select().from(jobSources).all()[0];
      expect(row.sourceType).toBe("generic_career_page");
      expect(row.sourceIdentifier).toBeNull();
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
});

describe("redirect and conflict safety", () => {
  it("rejects a response that redirected to a restricted aggregator", async () => {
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
        fetchImpl: fetchImpl as unknown as typeof fetch,
        lookup: PUBLIC_LOOKUP,
        timeoutMs: 2_000,
        now: NOW,
      });

      expect(result.repaired).toBe(false);
      const row = db.select().from(jobSources).all()[0];
      expect(row.sourceType).toBe("generic_career_page");
      expect(row.updatedAt).toBe("2026-12-01T00:00:00.000Z");
    } finally {
      cleanup();
    }
  });

  it("handles a reclassification identifier collision instead of throwing", async () => {
    const { db, cleanup } = createTestDatabase();
    try {
      const page = `<!doctype html><html><head>
        <link rel="alternate" type="application/rss+xml" href="/feed.xml" />
      </head><body><h1>Careers</h1></body></html>`;

      const feed = `<?xml version="1.0"?><rss version="2.0"><channel>
        <title>Acme Jobs</title>
        <item><title>Senior Engineer</title><link>https://acme.test/jobs/1</link><guid>1</guid></item>
      </channel></rss>`;

      const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
        const url = requestUrl(input);
        if (url.pathname === "/robots.txt") return htmlResponse(ROBOTS_ALLOW);
        if (url.hostname === "acme.test" && url.pathname === "/careers") {
          return htmlResponse(page);
        }
        if (url.hostname === "acme.test" && url.pathname === "/feed.xml") {
          return new Response(feed, {
            status: 200,
            headers: { "content-type": "application/rss+xml" },
          });
        }
        return new Response("not found", { status: 404 });
      });

      const id = insertSource(db, {
        sourceType: "greenhouse",
        sourceIdentifier: "acme",
        baseUrl: "https://job-boards.greenhouse.io/acme",
      });
      insertSource(db, {
        sourceType: "rss_feed",
        sourceIdentifier: "acme",
        baseUrl: "https://other.test/feed.xml",
        displayName: "Other Feed",
      });

      const result = await repairSource(id, {
        db,
        fetchImpl: fetchImpl as unknown as typeof fetch,
        lookup: PUBLIC_LOOKUP,
        timeoutMs: 2_000,
        now: NOW,
      });

      expect(result.repaired).toBe(true);
      expect(result.sourceType).toBe("rss_feed");
      const repaired = db
        .select()
        .from(jobSources)
        .all()
        .find((row) => row.id === id)!;
      expect(repaired.sourceType).toBe("rss_feed");
      expect(repaired.sourceIdentifier).toBeNull();
    } finally {
      cleanup();
    }
  });
});

describe("JSON-LD verification consistency", () => {
  it("counts postings with the same collector the connector uses", async () => {
    const { db, cleanup } = createTestDatabase();
    try {
      const page = `<!doctype html><html><head>
        <script type="application/ld+json">${JSON.stringify({
          "@context": "https://schema.org",
          "@type": "ItemList",
          itemListElement: [
            {
              "@type": "ListItem",
              position: 1,
              item: {
                "@type": "JobPosting",
                title: "Senior Engineer",
                url: "https://acme.test/jobs/1",
              },
            },
            {
              "@type": "ListItem",
              position: 2,
              item: {
                "@type": "JobPosting",
                title: "Data Engineer",
                url: "https://acme.test/jobs/2",
              },
            },
          ],
        })}</script>
      </head><body></body></html>`;

      const expected = extractStructuredJobsFromDocument(
        page,
        "https://acme.test/careers",
        "text/html"
      ).length;

      const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
        const url = requestUrl(input);
        if (url.pathname === "/robots.txt") return htmlResponse(ROBOTS_ALLOW);
        if (url.hostname === "acme.test" && url.pathname === "/careers") {
          return htmlResponse(page);
        }
        return new Response("not found", { status: 404 });
      });

      const id = insertSource(db, {
        lastEtag: 'W/"old"',
        lastModified: "Wed, 01 Jan 2020 00:00:00 GMT",
      });

      const result = await repairSource(id, {
        db,
        fetchImpl: fetchImpl as unknown as typeof fetch,
        lookup: PUBLIC_LOOKUP,
        timeoutMs: 2_000,
        now: NOW,
      });

      expect(result.repaired).toBe(true);
      expect(result.method).toBe("json_ld");
      expect(result.itemCount).toBe(expected);
      expect(result.itemCount).toBeGreaterThan(0);

      const row = db.select().from(jobSources).all()[0];
      expect(row.lastEtag).toBeNull();
      expect(row.lastModified).toBeNull();
    } finally {
      cleanup();
    }
  });
});
