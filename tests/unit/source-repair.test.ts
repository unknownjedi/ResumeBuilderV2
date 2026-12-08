import { describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import { jobSources } from "@/server/db/schema/index";
import { repairSource } from "@/server/services/source-repair";
import type { DnsLookupFn } from "@/server/security/ssrf";

const PUBLIC_LOOKUP: DnsLookupFn = async () => [
  { address: "104.18.0.10", family: 4 },
];

const NOW = new Date("2026-12-06T12:00:00.000Z");

type MockFetch = typeof fetch;

function htmlResponse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function requestUrl(input: RequestInfo | URL): URL {
  if (input instanceof URL) return input;
  if (typeof input === "string") return new URL(input);
  return new URL(input.url);
}

const ROBOTS_ALLOW = "User-agent: *\nAllow: /\n";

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

describe("source repair", () => {
  it("repairs an embedded JSON job array and preserves existing config keys", async () => {
    const { db, cleanup } = createTestDatabase();

    const page = `<!doctype html><html><head>
      <script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
        props: {
          pageProps: {
            jobs: [
              {
                id: "101",
                title: "Senior Backend Engineer",
                applyUrl: "https://acme.test/jobs/101",
                location: { name: "Bengaluru, India" },
                descriptionHtml: "<p>Build APIs.</p>",
                posted_at: "2026-11-20T08:00:00.000Z",
              },
              {
                id: "102",
                title: "Platform Engineer",
                applyUrl: "/jobs/102",
                location: "Remote - United States",
                descriptionHtml: "<p>Run the platform.</p>",
              },
            ],
          },
        },
      })}</script>
    </head><body><h1>Careers</h1></body></html>`;

    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      if (url.pathname === "/robots.txt") return htmlResponse(ROBOTS_ALLOW);
      if (url.hostname === "acme.test" && url.pathname === "/careers") {
        return htmlResponse(page);
      }
      // BUG-131: a detected ATS board is reclassified only after a live check.
      if (
        url.hostname === "api.lever.co" &&
        url.pathname === "/v0/postings/acme"
      ) {
        return jsonResponse([]);
      }
      return new Response("not found", { status: 404 });
    });

    const id = insertSource(db, {
      sourceType: "scrape_recipe",
      configJson: JSON.stringify({
        careersUrl: "https://acme.test/careers",
        minCooldownSeconds: 90,
        notes: "keep-me",
        repairCount: 2,
      }),
      healthState: "failing",
      lastErrorCode: "UNSUPPORTED_STRUCTURE",
      lastErrorDetail: "old selector broke",
    });

    const result = await repairSource(id, {
      db,
      fetchImpl: fetchImpl as unknown as MockFetch,
      lookup: PUBLIC_LOOKUP,
      timeoutMs: 2_000,
      now: NOW,
    });

    expect(result.repaired).toBe(true);
    expect(result.method).toBe("embedded_json");
    expect(result.sourceType).toBe("scrape_recipe");
    expect(result.itemCount).toBe(2);
    expect(result.config).toMatchObject({
      minCooldownSeconds: 90,
      notes: "keep-me",
      repairCount: 3,
      repairSource: "deep_probe_ts",
      scrapeMethod: "embedded_json",
      scrapeConfidence: "high",
      scrapeItemCount: 2,
      resolutionStatus: "resolved",
      appSupported: true,
      resolvedCareersUrl: "https://acme.test/careers",
    });
    expect(result.config?.scrapeConfig).toMatchObject({
      method: "embedded_json",
      source: "next_data",
      json_path: "$.props.pageProps.jobs",
      field_map: {
        title: "title",
        url: "applyUrl",
        location: "location",
        description: "descriptionHtml",
        id: "id",
        date: "posted_at",
      },
    });

    const row = db.select().from(jobSources).all()[0];
    expect(row).toMatchObject({
      sourceType: "scrape_recipe",
      baseUrl: "https://acme.test/careers",
      enabled: true,
      healthState: "untested",
      consecutiveFailures: 0,
      lastErrorCode: null,
      lastErrorDetail: null,
      updatedAt: NOW.toISOString(),
    });
    expect(JSON.parse(row.configJson)).toMatchObject({
      notes: "keep-me",
      repairCount: 3,
    });

    cleanup();
  });

  it("repairs a basic same-host internal jobs API", async () => {
    const { db, cleanup } = createTestDatabase();

    const page = `<!doctype html><html><body>
      <h1>Careers</h1>
      <script>const endpoint = "/api/jobs";</script>
    </body></html>`;

    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      if (url.pathname === "/robots.txt") return htmlResponse(ROBOTS_ALLOW);
      if (url.hostname === "acme.test" && url.pathname === "/careers") {
        return htmlResponse(page);
      }
      if (url.hostname === "acme.test" && url.pathname === "/api/jobs") {
        return jsonResponse({
          data: {
            jobs: [
              { id: 1, title: "Staff Software Engineer", url: "/jobs/1" },
              { id: 2, title: "Data Engineer", url: "/jobs/2" },
            ],
          },
        });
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

    expect(result.repaired).toBe(true);
    expect(result.method).toBe("internal_api");
    expect(result.sourceType).toBe("scrape_recipe");
    expect(result.itemCount).toBe(2);
    expect(result.config?.scrapeConfig).toMatchObject({
      method: "internal_api",
      url: "https://acme.test/api/jobs",
      json_path: "$.data.jobs",
      field_map: { title: "title", url: "url", id: "id" },
    });

    cleanup();
  });

  it("derives and validates html selectors from repeated job anchors", async () => {
    const { db, cleanup } = createTestDatabase();

    const page = `<!doctype html><html><body>
      <section class="openings">
        <div class="job-card">
          <a href="/jobs/senior-engineer-123">Senior Software Engineer</a>
          <span class="location">Bengaluru, India</span>
        </div>
        <div class="job-card">
          <a href="/jobs/platform-engineer-456">Platform Engineer</a>
          <span class="location">Remote</span>
        </div>
      </section>
    </body></html>`;

    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      if (url.pathname === "/robots.txt") return htmlResponse(ROBOTS_ALLOW);
      if (url.hostname === "acme.test" && url.pathname === "/careers") {
        return htmlResponse(page);
      }
      // BUG-131: a detected ATS board is reclassified only after a live check.
      if (
        url.hostname === "api.lever.co" &&
        url.pathname === "/v0/postings/acme"
      ) {
        return jsonResponse([]);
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

    expect(result.repaired).toBe(true);
    expect(result.method).toBe("html_selector");
    expect(result.itemCount).toBe(2);
    expect(result.config?.scrapeConfig).toMatchObject({
      method: "html_selector",
      url: "https://acme.test/careers",
      selectors: {
        container: ".job-card",
        title: "a",
        link: "a[href]",
        location: "[class*=location]",
      },
      pagination: { type: "none" },
    });

    cleanup();
  });

  it("reclassifies a branded page that links to a supported ATS", async () => {
    const { db, cleanup } = createTestDatabase();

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
      // BUG-131: a detected ATS board is reclassified only after a live check.
      if (
        url.hostname === "api.lever.co" &&
        url.pathname === "/v0/postings/acme"
      ) {
        return jsonResponse([]);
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

    expect(result.repaired).toBe(true);
    expect(result.method).toBe("ats_embed");
    expect(result.sourceType).toBe("lever");
    expect(result.config?.scrapeMethod).toBe("ats_embed");
    expect(result.config?.detectedPlatform).toBe("lever");

    const row = db.select().from(jobSources).all()[0];
    expect(row).toMatchObject({
      sourceType: "lever",
      sourceIdentifier: "acme",
      baseUrl: "https://jobs.lever.co/acme",
      enabled: true,
      healthState: "untested",
    });

    cleanup();
  });

  it("leaves the row unchanged when nothing verifies", async () => {
    const { db, cleanup } = createTestDatabase();

    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      if (url.pathname === "/robots.txt") return htmlResponse(ROBOTS_ALLOW);
      return new Response("not found", { status: 404 });
    });

    const id = insertSource(db, {
      enabled: false,
      healthState: "failing",
      lastErrorCode: "UNSUPPORTED_STRUCTURE",
      lastErrorDetail: "broken",
    });

    const result = await repairSource(id, {
      db,
      fetchImpl: fetchImpl as unknown as MockFetch,
      lookup: PUBLIC_LOOKUP,
      timeoutMs: 2_000,
      now: NOW,
    });

    expect(result.repaired).toBe(false);
    expect(result.method).toBeNull();
    expect(result.config).toBeNull();
    expect(result.message).toContain("No supported");

    const row = db.select().from(jobSources).all()[0];
    expect(row).toMatchObject({
      enabled: false,
      healthState: "failing",
      lastErrorCode: "UNSUPPORTED_STRUCTURE",
      updatedAt: "2026-12-01T00:00:00.000Z",
    });

    cleanup();
  });

  it("honours the six-hour repair cooldown unless force is set", async () => {
    const { db, cleanup } = createTestDatabase();

    const page = `<!doctype html><html><body>
      <a href="https://jobs.lever.co/acme">Open roles</a>
    </body></html>`;

    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      if (url.pathname === "/robots.txt") return htmlResponse(ROBOTS_ALLOW);
      if (url.hostname === "acme.test" && url.pathname === "/careers") {
        return htmlResponse(page);
      }
      // BUG-131: a detected ATS board is reclassified only after a live check.
      if (
        url.hostname === "api.lever.co" &&
        url.pathname === "/v0/postings/acme"
      ) {
        return jsonResponse([]);
      }
      return new Response("not found", { status: 404 });
    });

    const id = insertSource(db, {
      configJson: JSON.stringify({
        careersUrl: "https://acme.test/careers",
        lastRepairAt: "2026-12-06T11:00:00.000Z",
      }),
    });

    const skipped = await repairSource(id, {
      db,
      fetchImpl: fetchImpl as unknown as MockFetch,
      lookup: PUBLIC_LOOKUP,
      timeoutMs: 2_000,
      now: NOW,
    });

    expect(skipped.repaired).toBe(false);
    expect(skipped.message).toContain("6 hours");
    expect(fetchImpl).not.toHaveBeenCalled();

    const forced = await repairSource(id, {
      db,
      fetchImpl: fetchImpl as unknown as MockFetch,
      lookup: PUBLIC_LOOKUP,
      timeoutMs: 2_000,
      now: NOW,
      force: true,
    });

    expect(forced.repaired).toBe(true);
    expect(forced.sourceType).toBe("lever");
    expect(fetchImpl).toHaveBeenCalled();

    cleanup();
  });

  it("does not repair manual or news (gmail) sources", async () => {
    const { db, cleanup } = createTestDatabase();
    const fetchImpl = vi.fn();

    const manualId = insertSource(db, {
      sourceType: "manual",
      displayName: "Manual Import",
      enabled: false,
    });
    const gmailId = insertSource(db, {
      sourceType: "gmail",
      displayName: "Newsletter",
      enabled: false,
    });

    const manual = await repairSource(manualId, {
      db,
      fetchImpl: fetchImpl as unknown as MockFetch,
      lookup: PUBLIC_LOOKUP,
      now: NOW,
    });
    const gmail = await repairSource(gmailId, {
      db,
      fetchImpl: fetchImpl as unknown as MockFetch,
      lookup: PUBLIC_LOOKUP,
      now: NOW,
    });

    expect(manual.repaired).toBe(false);
    expect(manual.message).toContain("not a company careers source");
    expect(gmail.repaired).toBe(false);
    expect(gmail.message).toContain("not a company careers source");
    expect(fetchImpl).not.toHaveBeenCalled();

    cleanup();
  });
});
