import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  extractJsonBlobs,
  scrapeRecipeConnector,
  type ScrapeRecipe,
} from "@/server/connectors/scrape-recipe/index";
import { adzunaConnector } from "@/server/connectors/adzuna/index";
import { genericCareersConnector } from "@/server/connectors/generic-careers/index";
import { jsonFeedConnector } from "@/server/connectors/json-feed/index";
import { rssFeedConnector } from "@/server/connectors/rss-feed/index";
import { smartRecruitersConnector } from "@/server/connectors/smartrecruiters/index";
import { phenomConnector } from "@/server/connectors/phenom/index";
import {
  resolveDetailWindowStart,
  selectDetailEnrichmentWindow,
} from "@/server/connectors/utils";
import { ConnectorError, type SourceConfig } from "@/server/connectors/types";
import { renderHtmlWithPlaywright } from "@/server/documents/rendered-html";
import type { DnsLookupFn } from "@/server/security/ssrf";

vi.mock("@/server/documents/rendered-html", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/server/documents/rendered-html")>();
  return {
    ...actual,
    renderHtmlWithPlaywright: vi.fn(),
  };
});

const PUBLIC_LOOKUP: DnsLookupFn = async () => [
  { address: "104.18.0.10", family: 4 },
];

type MockFetch = typeof fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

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

function recipeConfig(
  fetchImpl: MockFetch,
  recipe: ScrapeRecipe,
  overrides: Partial<SourceConfig> = {}
): SourceConfig {
  return {
    sourceType: "scrape_recipe",
    displayName: "Acme",
    companyName: "Acme Corp",
    config: { scrapeConfig: recipe },
    lookup: PUBLIC_LOOKUP,
    timeoutMs: 2_000,
    fetchImpl,
    ...overrides,
  };
}

function embeddedPage(payload: unknown): string {
  return `<html><body><script type="application/json">${JSON.stringify(
    payload
  )}</script></body></html>`;
}

describe("BUG-002: scrape recipes only claim complete snapshots when fully covered", () => {
  it("marks a page-cap truncated scan incomplete", async () => {
    const requested: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      requested.push(url.searchParams.get("page") ?? "");
      const page = Number(url.searchParams.get("page"));
      return jsonResponse({
        jobs: [
          { id: `job-${page}-a`, title: `Engineer ${page}A` },
          { id: `job-${page}-b`, title: `Engineer ${page}B` },
        ],
      });
    });

    const batch = await scrapeRecipeConnector.fetch(
      recipeConfig(fetchImpl as unknown as MockFetch, {
        method: "internal_api",
        url: "https://acme.test/api/jobs",
        json_path: "$.jobs",
        field_map: { title: "title", id: "id" },
        pagination: { type: "query_param", param: "page", start: 1, step: 1, max_pages: 2 },
      })
    );

    expect(requested).toEqual(["1", "2"]);
    expect(batch.jobs).toHaveLength(4);
    expect(batch.isCompleteSnapshot).toBe(false);
  });

  it("marks a page that returns no new items incomplete", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const page = Number(requestUrl(input).searchParams.get("page"));
      // Page 2 repeats page 1 exactly, so it yields no new deduped items.
      return jsonResponse({
        jobs: [{ id: "same", title: `Engineer ${page}` }],
      });
    });

    const batch = await scrapeRecipeConnector.fetch(
      recipeConfig(fetchImpl as unknown as MockFetch, {
        method: "internal_api",
        url: "https://acme.test/api/jobs",
        json_path: "$.jobs",
        field_map: { title: "title", id: "id" },
        pagination: { type: "query_param", param: "page", start: 1, step: 1, max_pages: 5 },
      })
    );

    expect(batch.jobs).toHaveLength(1);
    expect(batch.isCompleteSnapshot).toBe(false);
  });

  it("keeps a naturally-finished single-page scan complete", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ jobs: [{ id: "a", title: "Engineer A" }] })
    );

    const batch = await scrapeRecipeConnector.fetch(
      recipeConfig(fetchImpl as unknown as MockFetch, {
        method: "internal_api",
        url: "https://acme.test/api/jobs",
        json_path: "$.jobs",
        field_map: { title: "title", id: "id" },
        pagination: { type: "none" },
      })
    );

    expect(batch.isCompleteSnapshot).toBe(true);
  });
});

describe("BUG-145: embedded_json cursor pagination advances past page 1", () => {
  it("reads the next cursor from the embedded page payload", async () => {
    const cursors: Array<string | null> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const cursor = requestUrl(input).searchParams.get("cursor");
      cursors.push(cursor);
      if (!cursor) {
        return htmlResponse(
          embeddedPage({
            jobs: [{ id: "a", title: "Engineer A" }],
            nextCursor: "page-2",
          })
        );
      }
      return htmlResponse(
        embeddedPage({
          jobs: [{ id: "b", title: "Engineer B" }],
          nextCursor: null,
        })
      );
    });

    const batch = await scrapeRecipeConnector.fetch(
      recipeConfig(fetchImpl as unknown as MockFetch, {
        method: "embedded_json",
        url: "https://acme.test/careers",
        selectors: { container: ".job-card" },
        pagination: { type: "cursor", json_field: "nextCursor", max_pages: 5 },
      })
    );

    expect(cursors).toEqual([null, "page-2"]);
    expect(batch.jobs).toHaveLength(2);
    expect(batch.isCompleteSnapshot).toBe(true);
  });
});

describe("BUG-056: recipe dates accept epoch seconds", () => {
  it("normalizes numeric and string epoch-second dates", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        jobs: [
          { id: "a", title: "Engineer A", posted_at: 1735689600 },
          { id: "b", title: "Engineer B", posted_at: "1735689600" },
        ],
      })
    );

    const config = recipeConfig(fetchImpl as unknown as MockFetch, {
      method: "internal_api",
      url: "https://acme.test/api/jobs",
      json_path: "$.jobs",
      field_map: { title: "title", id: "id", date: "posted_at" },
      pagination: { type: "none" },
    });

    const batch = await scrapeRecipeConnector.fetch(config);
    const jobs = scrapeRecipeConnector.normalize(batch.jobs, config);

    expect(jobs.map((job) => job.employerPostedAt)).toEqual([
      "2025-01-01T00:00:00.000Z",
      "2025-01-01T00:00:00.000Z",
    ]);
  });
});

describe("BUG-052: RSC extraction is bounded", () => {
  it("still extracts a valid RSC jobs array", () => {
    const flight = '{"jobs":[{"title":"RSC Engineer"}]}';
    const html = `<script>self.__next_f.push([1,${JSON.stringify(flight)}])</script>`;

    const blobs = extractJsonBlobs(html);
    expect(blobs.some((blob) => blob.name === "rsc_flight")).toBe(true);
  });

  it("terminates on thousands of unbalanced job-array fragments", () => {
    const flight = '"jobs":['.repeat(5_000);
    const html = `<script>self.__next_f.push([1,${JSON.stringify(flight)}])</script>`;

    const started = Date.now();
    const blobs = extractJsonBlobs(html);
    const elapsed = Date.now() - started;

    expect(blobs).toEqual([]);
    expect(elapsed).toBeLessThan(5_000);
  }, 10_000);
});

describe("BUG-053: windowed feeds never claim complete snapshots", () => {
  it("RSS/Atom feeds report an incomplete snapshot", async () => {
    const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>Acme</title>
      <item><title>Engineer</title><link>https://acme.test/jobs/1</link><description>Role</description></item>
    </channel></rss>`;
    const fetchImpl = vi.fn(
      async () =>
        new Response(rss, {
          status: 200,
          headers: { "content-type": "application/rss+xml" },
        })
    );

    const batch = await rssFeedConnector.fetch({
      sourceType: "rss_feed",
      baseUrl: "https://acme.test/feed.xml",
      lookup: PUBLIC_LOOKUP,
      fetchImpl: fetchImpl as unknown as MockFetch,
    });

    expect(batch.jobs).toHaveLength(1);
    expect(batch.isCompleteSnapshot).toBe(false);
  });

  it("JSON feeds report an incomplete snapshot", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse([{ id: "1", title: "Engineer", url: "https://acme.test/jobs/1" }])
    );

    const batch = await jsonFeedConnector.fetch({
      sourceType: "json_feed",
      baseUrl: "https://acme.test/jobs.json",
      lookup: PUBLIC_LOOKUP,
      fetchImpl: fetchImpl as unknown as MockFetch,
    });

    expect(batch.isCompleteSnapshot).toBe(false);
  });

  it("Adzuna search results report an incomplete snapshot", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        results: [
          {
            id: 1,
            title: "Engineer",
            company: { display_name: "Acme" },
            description: "Build things",
            location: { display_name: "Bengaluru, India" },
          },
        ],
      })
    );

    const batch = await adzunaConnector.fetch({
      sourceType: "adzuna",
      config: { appId: "app-id", appKey: "app-key", country: "in" },
      lookup: PUBLIC_LOOKUP,
      fetchImpl: fetchImpl as unknown as MockFetch,
    });

    expect(batch.jobs).toHaveLength(1);
    expect(batch.isCompleteSnapshot).toBe(false);
  });
});

describe("BUG-057 + BUG-146: nested JSON-LD postings and stable identities", () => {
  it("collects JobPostings nested in an ItemList and gives each a unique id", async () => {
    const document = {
      "@context": "https://schema.org",
      "@type": "ItemList",
      itemListElement: [
        {
          "@type": "ListItem",
          item: {
            "@type": "JobPosting",
            title: "Engineer A",
            hiringOrganization: { name: "Acme" },
          },
        },
        {
          "@type": "ListItem",
          item: {
            "@type": "JobPosting",
            title: "Engineer B",
            hiringOrganization: { name: "Acme" },
          },
        },
      ],
    };

    const fetchImpl = vi.fn(async () => jsonResponse(document));
    const config: SourceConfig = {
      sourceType: "generic_career_page",
      baseUrl: "https://acme.test/careers",
      lookup: PUBLIC_LOOKUP,
      fetchImpl: fetchImpl as unknown as MockFetch,
    };

    const batch = await genericCareersConnector.fetch(config);
    const jobs = genericCareersConnector.normalize(batch.jobs, config);

    expect(jobs).toHaveLength(2);
    expect(new Set(jobs.map((job) => job.externalId)).size).toBe(2);
    expect(jobs.every((job) => job.canonicalUrl === null)).toBe(true);
    expect(batch.isCompleteSnapshot).toBe(false);
  });
});

describe("BUG-054: SmartRecruiters requires a valid totalFound", () => {
  it("rejects a list response without a numeric totalFound", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ content: [{ id: "1", name: "Engineer" }] })
    );

    const config: SourceConfig = {
      sourceType: "smartrecruiters",
      sourceIdentifier: "acme",
      lookup: PUBLIC_LOOKUP,
      fetchImpl: fetchImpl as unknown as MockFetch,
    };

    await expect(smartRecruitersConnector.fetch(config)).rejects.toMatchObject({
      code: "MALFORMED_RESPONSE",
    });

    const validation = await smartRecruitersConnector.validate(config);
    expect(validation.valid).toBe(false);
    expect(validation.errorCode).toBe("MALFORMED_RESPONSE");
  });
});

describe("BUG-055: deferred detail enrichment rotates", () => {
  it("selects a different window for an explicit detail cursor", () => {
    const targets = Array.from({ length: 5 }, (_unused, index) => ({ index }));
    const config: SourceConfig = {
      sourceType: "workable",
      config: { detailCursor: 2 },
    };

    const selected = selectDetailEnrichmentWindow(targets, 2, config);
    expect(selected.map((target) => target.index)).toEqual([2, 3]);
    expect(resolveDetailWindowStart(5, 2, config)).toBe(2);
  });

  it("keeps the legacy leading slice for boards with a single deferred item", () => {
    const targets = [{ index: 0 }, { index: 1 }, { index: 2 }];
    const config: SourceConfig = { sourceType: "phenom", config: {} };
    const selected = selectDetailEnrichmentWindow(targets, 2, config);
    expect(selected.map((target) => target.index)).toEqual([0, 1]);
  });

  it("enriches a rotating slice in the Phenom connector", async () => {
    const detailIds: string[] = [];
    const jobs = Array.from({ length: 5 }, (_unused, index) => ({
      jobId: `job-${index}`,
      title: `Engineer ${index}`,
    }));

    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = init?.body
        ? (JSON.parse(String(init.body)) as Record<string, unknown>)
        : {};
      if (body.ddoKey === "jobDetail") {
        detailIds.push(String(body.jobId));
        return jsonResponse({
          jobDetail: {
            status: 200,
            data: {
              job: {
                jobId: body.jobId,
                title: `Engineer ${String(body.jobId).slice(-1)}`,
                description: `<p>Detail ${String(body.jobId)}</p>`,
              },
            },
          },
        });
      }
      return jsonResponse({
        refineSearch: {
          status: 200,
          hits: jobs.length,
          totalHits: jobs.length,
          data: { jobs },
        },
      });
    });

    const config: SourceConfig = {
      id: "src-phenom",
      sourceType: "phenom",
      companyName: "RTX",
      sourceIdentifier: "careers.rtx.com",
      baseUrl: "https://careers.rtx.com/global/en",
      config: { maxDetailFetches: 2, detailCursor: 2 },
      lookup: PUBLIC_LOOKUP,
      fetchImpl: fetchImpl as unknown as MockFetch,
    };

    const batch = await phenomConnector.fetch(config);
    expect(detailIds).toEqual(["job-2", "job-3"]);

    const normalized = phenomConnector.normalize(batch.jobs, config);
    expect(normalized[2].descriptionText).toContain("Detail job-2");
    expect(normalized[3].descriptionText).toContain("Detail job-3");
    expect(normalized[0].rawMetadata.detailDeferred).toBe(true);
  });
});

describe("BUG-147: Phenom empty page terminates instead of repeating a cursor", () => {
  it("returns no next cursor when an empty page is below totalHits", async () => {
    const listCalls: number[] = [];
    const fetchImpl = vi.fn(async () => {
      listCalls.push(1);
      return jsonResponse({
        refineSearch: {
          status: 200,
          hits: 0,
          totalHits: 10,
          data: { jobs: [] },
        },
      });
    });

    const batch = await phenomConnector.fetch({
      sourceType: "phenom",
      companyName: "RTX",
      sourceIdentifier: "careers.rtx.com",
      baseUrl: "https://careers.rtx.com/global/en",
      config: { maxDetailFetches: 0 },
      lookup: PUBLIC_LOOKUP,
      fetchImpl: fetchImpl as unknown as MockFetch,
    });

    expect(listCalls).toHaveLength(1);
    expect(batch.nextCursor).toBeUndefined();
    expect(batch.isCompleteSnapshot).toBe(false);
  });
});

describe("BUG-051: rendered_dom validates the host with DNS before launching", () => {
  beforeEach(() => {
    vi.mocked(renderHtmlWithPlaywright).mockReset();
  });

  it("blocks a hostname that resolves to loopback", async () => {
    let lookups = 0;
    const privateLookup: DnsLookupFn = async () => {
      lookups += 1;
      // The static URL check looks public, then the rendered pre-check sees the
      // rebinding answer and must refuse before Chromium is launched.
      return lookups === 1
        ? [{ address: "93.184.216.34", family: 4 }]
        : [{ address: "127.0.0.1", family: 4 }];
    };

    const config = recipeConfig(
      vi.fn() as unknown as MockFetch,
      {
        method: "rendered_dom",
        url: "https://127-0-0-1.nip.io/careers",
        selectors: { container: ".job-card", title: "h3" },
        pagination: { type: "none" },
      } as unknown as ScrapeRecipe,
      { lookup: privateLookup }
    );

    await expect(scrapeRecipeConnector.fetch(config)).rejects.toMatchObject({
      code: "ACCESS_DENIED",
    });
    expect(renderHtmlWithPlaywright).not.toHaveBeenCalled();
  });

  it("surfaces a ConnectorError for a private literal host", async () => {
    const config = recipeConfig(
      vi.fn() as unknown as MockFetch,
      {
        method: "rendered_dom",
        url: "http://169.254.169.254/latest/meta-data/",
        selectors: { container: ".job-card", title: "h3" },
        pagination: { type: "none" },
      } as unknown as ScrapeRecipe,
      { lookup: undefined }
    );

    await expect(scrapeRecipeConnector.fetch(config)).rejects.toBeInstanceOf(
      ConnectorError
    );
    expect(renderHtmlWithPlaywright).not.toHaveBeenCalled();
  });
});
