import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  parseScrapeRecipe,
  scrapeRecipeConnector,
  type ScrapeRecipe,
} from "@/server/connectors/scrape-recipe/index";
import {
  RenderedHtmlBrowserMissingError,
  renderHtmlWithPlaywright,
} from "@/server/documents/rendered-html";
import { ConnectorError, type SourceConfig } from "@/server/connectors/types";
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

function htmlResponse(body: string, init?: ResponseInit): Response {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
    ...init,
  });
}

function requestUrl(input: RequestInfo | URL): URL {
  if (input instanceof URL) return input;
  if (typeof input === "string") return new URL(input);
  return new URL(input.url);
}

function makeConfig(
  fetchImpl: MockFetch,
  recipe: ScrapeRecipe | string,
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

function rawRecipeConfig(
  scrapeConfig: Record<string, unknown>
): SourceConfig {
  return { sourceType: "scrape_recipe", config: { scrapeConfig } };
}

const INTERNAL_API_RECIPE: ScrapeRecipe = {
  method: "internal_api",
  url: "https://acme.test/api/jobs",
  json_path: "$.data.jobs",
  field_map: {
    title: "title",
    url: "apply_url",
    location: "location.name",
    description: "description_html",
    id: "id",
    date: "posted_at",
  },
  pagination: { type: "none" },
};

describe("scrape recipe connector", () => {
  beforeEach(() => {
    vi.mocked(renderHtmlWithPlaywright).mockReset();
  });

  it("executes an internal_api recipe with json_path and field_map", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      expect(url.hostname).toBe("acme.test");
      expect(url.pathname).toBe("/api/jobs");
      return jsonResponse({
        data: {
          jobs: [
            {
              id: 101,
              title: "Senior Backend Engineer",
              apply_url:
                "https://acme.test/jobs/101?utm_source=linkedin&gh_src=board",
              location: { name: "Bengaluru, India" },
              description_html:
                "<p>Build <strong>reliable</strong> APIs.</p><script>alert('xss')</script>",
              posted_at: "2026-11-20T08:00:00.000Z",
            },
            {
              title: "Platform Engineer",
              apply_url: "/jobs/102",
              location: "Remote - United States",
              description_html: "<p>Remote-first role.</p>",
              posted_at: "2026-11-21",
            },
          ],
        },
      });
    });

    const config = makeConfig(
      fetchImpl as unknown as MockFetch,
      INTERNAL_API_RECIPE
    );

    const batch = await scrapeRecipeConnector.fetch(config);
    expect(batch.isCompleteSnapshot).toBe(true);
    expect(batch.notModified).toBeUndefined();
    expect(batch.jobs).toHaveLength(2);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const jobs = scrapeRecipeConnector.normalize(batch.jobs, config);
    expect(jobs).toHaveLength(2);

    const mapped = jobs.find((job) => job.externalId === "101");
    expect(mapped).toBeDefined();
    if (!mapped) throw new Error("expected mapped job");

    expect(mapped.title).toBe("Senior Backend Engineer");
    expect(mapped.companyName).toBe("Acme Corp");
    expect(mapped.canonicalUrl).toBe("https://acme.test/jobs/101");
    expect(mapped.applyUrl).toBe("https://acme.test/jobs/101");
    expect(mapped.locationText).toBe("Bengaluru, India");
    expect(mapped.countryCode).toBe("IN");
    expect(mapped.workplaceType).toBe("unspecified");
    expect(mapped.descriptionText).toContain("Build reliable APIs.");
    expect(mapped.descriptionText).not.toContain("alert");
    expect(mapped.descriptionHtmlSanitized).not.toContain("<script");
    expect(mapped.descriptionHtmlSanitized).toContain("<strong>reliable</strong>");
    expect(mapped.employerPostedAt).toBe("2026-11-20T08:00:00.000Z");
    expect(mapped.salaryMin).toBeNull();
    expect(mapped.salaryMax).toBeNull();
    expect(mapped.salaryCurrency).toBeNull();
    expect(mapped.salarySourceType).toBeNull();
    expect(mapped.rawMetadata).toMatchObject({
      sourceType: "scrape_recipe",
      method: "internal_api",
      recipeUrl: "https://acme.test/api/jobs",
    });

    const hashed = jobs.find((job) => job.externalId !== "101");
    expect(hashed).toBeDefined();
    if (!hashed) throw new Error("expected hashed job");
    expect(hashed.externalId).toMatch(/^scrape_recipe:/);
    expect(hashed.canonicalUrl).toBe("https://acme.test/jobs/102");
    expect(hashed.locationText).toBe("Remote - United States");
    expect(hashed.countryCode).toBe("US");
    expect(hashed.workplaceType).toBe("remote");
    expect(hashed.employerPostedAt).toBe("2026-11-21T00:00:00.000Z");
  });

  it("accepts scrapeConfigJson as a JSON string", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ data: { jobs: [{ id: 1, title: "Engineer" }] } })
    );

    const config = makeConfig(
      fetchImpl as unknown as MockFetch,
      JSON.stringify({
        method: "internal_api",
        url: "https://acme.test/api/jobs",
        json_path: "$.data.jobs",
        field_map: { title: "title", id: "id" },
        pagination: { type: "none" },
      })
    );

    const batch = await scrapeRecipeConnector.fetch(config);
    const jobs = scrapeRecipeConnector.normalize(batch.jobs, config);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].title).toBe("Engineer");
    expect(jobs[0].externalId).toBe("1");
  });

  it("extracts a named embedded_json source and resolves its json_path", async () => {
    const pageHtml = `<!doctype html>
<html><body>
  <script type="application/ld+json">{"@type":"Organization","name":"Acme"}</script>
  <script id="__NEXT_DATA__" type="application/json">
    {"props":{"pageProps":{"jobs":[
      {"title":"Staff Engineer","url":"/careers/staff-engineer","location":"London, United Kingdom","description":"<p>Lead teams.</p>","id":"job-42","date":"2026-11-18"},
      {"title":"Product Designer","url":"https://acme.test/careers/designer","location":"Berlin, Germany","id":"job-43"}
    ]}}}
  </script>
</body></html>`;

    const fetchImpl = vi.fn(async () => htmlResponse(pageHtml));
    const config = makeConfig(fetchImpl as unknown as MockFetch, {
      method: "embedded_json",
      url: "https://acme.test/careers",
      source: "next_data",
      json_path: "$.props.pageProps.jobs",
      field_map: {
        title: "title",
        url: "url",
        location: "location",
        description: "description",
        id: "id",
        date: "date",
      },
      pagination: { type: "none" },
    });

    const batch = await scrapeRecipeConnector.fetch(config);
    expect(batch.jobs).toHaveLength(2);

    const jobs = scrapeRecipeConnector.normalize(batch.jobs, config);
    expect(jobs).toHaveLength(2);

    const senior = jobs.find((job) => job.externalId === "job-42");
    expect(senior).toBeDefined();
    if (!senior) throw new Error("expected embedded job");
    expect(senior.title).toBe("Staff Engineer");
    expect(senior.canonicalUrl).toBe("https://acme.test/careers/staff-engineer");
    expect(senior.locationText).toBe("London, United Kingdom");
    expect(senior.countryCode).toBe("GB");
    expect(senior.descriptionText).toBe("Lead teams.");
    expect(senior.employerPostedAt).toBe("2026-11-18T00:00:00.000Z");
    expect(senior.rawMetadata).toMatchObject({
      method: "embedded_json",
      recipeSource: "next_data",
      recipeJsonPath: "$.props.pageProps.jobs",
    });
  });

  it("can select an ld_json blob by index", async () => {
    const pageHtml = `<!doctype html>
<html><body>
  <script type="application/ld+json">{"@graph":[
    {"title":"Data Engineer","url":"/jobs/data-engineer","location":"Toronto, Canada","id":"ld-1"}
  ]}</script>
</body></html>`;

    const fetchImpl = vi.fn(async () => htmlResponse(pageHtml));
    const config = makeConfig(fetchImpl as unknown as MockFetch, {
      method: "embedded_json",
      url: "https://acme.test/careers",
      source: "ld_json[0]",
      json_path: "$.@graph",
      field_map: { title: "title", url: "url", location: "location", id: "id" },
      pagination: { type: "none" },
    });

    const batch = await scrapeRecipeConnector.fetch(config);
    const jobs = scrapeRecipeConnector.normalize(batch.jobs, config);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].title).toBe("Data Engineer");
    expect(jobs[0].externalId).toBe("ld-1");
    expect(jobs[0].countryCode).toBe("CA");
  });

  it("executes an html_selector recipe with container, title, link, and location", async () => {
    const pageHtml = `<!doctype html>
<html><body>
  <div class="job-card">
    <h3>Senior Engineer</h3>
    <a href="/jobs/1?utm_campaign=spring">View role</a>
    <span class="location">Remote - India</span>
    <p class="description">Build <strong>things</strong><script>alert(1)</script></p>
    <span class="jid" data-job-id="job-1">job-1</span>
    <time class="posted" datetime="2026-11-19">Nov 19</time>
  </div>
  <div class="job-card">
    <h3>Support Lead</h3>
    <a href="https://acme.test/jobs/2">View role</a>
    <span class="location">Austin, United States</span>
  </div>
  <nav><a href="/about">About</a></nav>
</body></html>`;

    const fetchImpl = vi.fn(async () => htmlResponse(pageHtml));
    const config = makeConfig(fetchImpl as unknown as MockFetch, {
      method: "html_selector",
      url: "https://acme.test/careers",
      selectors: {
        container: ".job-card",
        title: "h3",
        link: "a[href]",
        location: ".location",
        description: ".description",
        id: ".jid",
        date: ".posted",
      },
      pagination: { type: "none" },
    });

    const batch = await scrapeRecipeConnector.fetch(config);
    expect(batch.jobs).toHaveLength(2);

    const jobs = scrapeRecipeConnector.normalize(batch.jobs, config);
    expect(jobs).toHaveLength(2);

    const senior = jobs.find((job) => job.externalId === "job-1");
    expect(senior).toBeDefined();
    if (!senior) throw new Error("expected html selector job");
    expect(senior.title).toBe("Senior Engineer");
    expect(senior.canonicalUrl).toBe("https://acme.test/jobs/1");
    expect(senior.locationText).toBe("Remote - India");
    expect(senior.countryCode).toBe("IN");
    expect(senior.workplaceType).toBe("remote");
    expect(senior.descriptionText).toContain("Build things");
    expect(senior.descriptionHtmlSanitized).not.toContain("<script");
    expect(senior.employerPostedAt).toBe("2026-11-19T00:00:00.000Z");
    expect(senior.rawMetadata).toMatchObject({
      sourceType: "scrape_recipe",
      method: "html_selector",
      recipeUrl: "https://acme.test/careers",
    });

    const support = jobs.find((job) => job.title === "Support Lead");
    expect(support).toBeDefined();
    expect(support?.externalId).toMatch(/^scrape_recipe:/);
    expect(support?.canonicalUrl).toBe("https://acme.test/jobs/2");
    expect(support?.countryCode).toBe("US");
  });

  it("paginates query_param recipes and dedupes repeated ids", async () => {
    const pages: number[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const page = Number(requestUrl(input).searchParams.get("page"));
      pages.push(page);
      if (page === 1) {
        return jsonResponse({
          jobs: [
            { id: "a", title: "Engineer A" },
            { id: "b", title: "Engineer B" },
          ],
        });
      }
      if (page === 2) {
        return jsonResponse({
          jobs: [
            { id: "a", title: "Engineer A" },
            { id: "c", title: "Engineer C" },
          ],
        });
      }
      return jsonResponse({ jobs: [] });
    });

    const config = makeConfig(fetchImpl as unknown as MockFetch, {
      method: "internal_api",
      url: "https://acme.test/api/jobs",
      json_path: "$.jobs",
      field_map: { title: "title", id: "id" },
      pagination: {
        type: "query_param",
        param: "page",
        start: 1,
        step: 1,
        max_pages: 3,
      },
    });

    const batch = await scrapeRecipeConnector.fetch(config);
    expect(pages).toEqual([1, 2, 3]);
    expect(batch.jobs).toHaveLength(3);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("paginates offset recipes using the configured step", async () => {
    const offsets: number[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const offset = Number(requestUrl(input).searchParams.get("offset"));
      offsets.push(offset);
      if (offset === 0) {
        return jsonResponse({
          jobs: [
            { id: "a", title: "Engineer A" },
            { id: "b", title: "Engineer B" },
          ],
        });
      }
      return jsonResponse({ jobs: [{ id: "c", title: "Engineer C" }] });
    });

    const config = makeConfig(fetchImpl as unknown as MockFetch, {
      method: "internal_api",
      url: "https://acme.test/api/jobs",
      json_path: "$.jobs",
      field_map: { title: "title", id: "id" },
      pagination: { type: "offset", param: "offset", step: 2, max_pages: 5 },
    });

    const batch = await scrapeRecipeConnector.fetch(config);
    expect(offsets).toEqual([0, 2]);
    expect(batch.jobs).toHaveLength(3);
  });

  it("paginates cursor recipes using the next cursor json_field", async () => {
    const cursorParams: Array<string | null> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const cursor = requestUrl(input).searchParams.get("cursor");
      cursorParams.push(cursor);
      if (!cursor) {
        return jsonResponse({
          jobs: [
            { id: "a", title: "Engineer A" },
            { id: "b", title: "Engineer B" },
          ],
          nextCursor: "cur-1",
        });
      }
      return jsonResponse({
        jobs: [{ id: "c", title: "Engineer C" }],
        nextCursor: null,
      });
    });

    const config = makeConfig(fetchImpl as unknown as MockFetch, {
      method: "internal_api",
      url: "https://acme.test/api/jobs",
      json_path: "$.jobs",
      field_map: { title: "title", id: "id" },
      pagination: { type: "cursor", json_field: "nextCursor", max_pages: 5 },
    });

    const batch = await scrapeRecipeConnector.fetch(config);
    expect(cursorParams).toEqual([null, "cur-1"]);
    expect(batch.jobs).toHaveLength(3);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("validates a recipe with at least one titled item", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ jobs: [{ id: "1", title: "Engineer" }] })
    );

    const result = await scrapeRecipeConnector.validate(
      makeConfig(fetchImpl as unknown as MockFetch, {
        method: "internal_api",
        url: "https://acme.test/api/jobs",
        json_path: "$.jobs",
        field_map: { title: "title", id: "id" },
        pagination: { type: "query_param", param: "page", start: 1, step: 1, max_pages: 5 },
      })
    );

    expect(result.valid).toBe(true);
    expect(result.normalizedBaseUrl).toBe("https://acme.test/api/jobs");
    expect(result.warnings?.[0]).toContain("1 item");
    // Validation must check exactly one page.
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("fails validation when a recipe extracts zero titled items", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ jobs: [{ id: "1", apply_url: "/jobs/1" }] })
    );

    const result = await scrapeRecipeConnector.validate(
      makeConfig(fetchImpl as unknown as MockFetch, {
        method: "internal_api",
        url: "https://acme.test/api/jobs",
        json_path: "$.jobs",
        field_map: { title: "title", url: "apply_url", id: "id" },
        pagination: { type: "query_param", param: "page", start: 1, step: 1, max_pages: 10 },
      })
    );

    expect(result.valid).toBe(false);
    expect(result.errorCode).toBe("UNSUPPORTED_STRUCTURE");
    expect(result.errorMessage).toContain("0 items with non-empty titles");
    expect(result.errorMessage).toContain("https://acme.test/api/jobs");
  });

  it("fails validation for an html_selector page with no titles", async () => {
    const fetchImpl = vi.fn(async () =>
      htmlResponse('<div class="job-card"><a href="/jobs/1"></a></div>')
    );

    const result = await scrapeRecipeConnector.validate(
      makeConfig(fetchImpl as unknown as MockFetch, {
        method: "html_selector",
        url: "https://acme.test/careers",
        selectors: {
          container: ".job-card",
          title: "h3",
          link: "a[href]",
        },
        pagination: { type: "none" },
      })
    );

    expect(result.valid).toBe(false);
    expect(result.errorCode).toBe("UNSUPPORTED_STRUCTURE");
  });

  it("rejects ats_embed recipes with a clear INVALID_CONFIG", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ jobs: [] }));
    const config = makeConfig(fetchImpl as unknown as MockFetch, {
      method: "ats_embed",
      url: "https://acme.test/careers",
      platform: "workable",
      slug: "acme",
      pagination: { type: "none" },
    } as unknown as ScrapeRecipe);

    const result = await scrapeRecipeConnector.validate(config);
    expect(result.valid).toBe(false);
    expect(result.errorCode).toBe("INVALID_CONFIG");
    expect(result.errorMessage).toContain("ats_embed");

    await expect(scrapeRecipeConnector.fetch(config)).rejects.toBeInstanceOf(
      ConnectorError
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects non-http recipe URLs", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ jobs: [] }));
    const result = await scrapeRecipeConnector.validate(
      makeConfig(fetchImpl as unknown as MockFetch, {
        method: "internal_api",
        url: "file:///etc/passwd",
        pagination: { type: "none" },
      })
    );

    expect(result.valid).toBe(false);
    expect(result.errorCode).toBe("INVALID_CONFIG");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("rendered scrape recipe methods", () => {
  beforeEach(() => {
    vi.mocked(renderHtmlWithPlaywright).mockReset();
  });

  it("normalizes internal_api_rendered to internal_api", () => {
    const recipe = parseScrapeRecipe(
      rawRecipeConfig({
        method: "internal_api_rendered",
        url: "https://admin.models.ai4bharat.org/careers/",
        http_method: "GET",
        json_path: "$",
        field_map: { title: "title", url: "link", id: "id" },
        pagination: { type: "none" },
      })
    );

    expect(recipe.method).toBe("internal_api");
    expect(recipe.render).toBeUndefined();
    expect(recipe.json_path).toBe("$");
    expect(recipe.field_map).toEqual({ title: "title", url: "link", id: "id" });
  });

  it("normalizes rendered_dom to html_selector with the render flag", () => {
    const recipe = parseScrapeRecipe(
      rawRecipeConfig({
        method: "rendered_dom",
        url: "https://apply.actlogica.com/jobs/Careers",
        selectors: {
          container: ".cw-1-title",
          link: "a[href]",
          title: "a",
        },
        pagination: { type: "query_param", param: "page", start: 1, step: 1 },
        note: "requires headless browser rendering at fetch time",
      })
    );

    expect(recipe.method).toBe("html_selector");
    expect(recipe.render).toBe(true);
    expect(recipe.selectors).toEqual({
      container: ".cw-1-title",
      link: "a[href]",
      title: "a",
    });
    expect(recipe.pagination.type).toBe("query_param");
  });

  it("executes internal_api_rendered exactly like internal_api", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        jobs: [
          {
            id: "ai4-1",
            title: "AI Infra Engineer",
            link: "/careers/ai-infra",
            location: "Bengaluru, India",
          },
        ],
      })
    );

    const config = makeConfig(fetchImpl as unknown as MockFetch, {
      method: "internal_api_rendered",
      url: "https://admin.models.ai4bharat.org/careers/",
      json_path: "$.jobs",
      field_map: { title: "title", url: "link", id: "id" },
      pagination: { type: "none" },
    } as unknown as ScrapeRecipe);

    const batch = await scrapeRecipeConnector.fetch(config);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(renderHtmlWithPlaywright).not.toHaveBeenCalled();

    const jobs = scrapeRecipeConnector.normalize(batch.jobs, config);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].title).toBe("AI Infra Engineer");
    expect(jobs[0].canonicalUrl).toBe(
      "https://admin.models.ai4bharat.org/careers/ai-infra"
    );
    expect(jobs[0].rawMetadata).toMatchObject({ method: "internal_api" });
  });

  it("renders rendered_dom pages with Chromium before applying selectors", async () => {
    const renderedHtml = `<!doctype html>
<html><body>
  <div class="job-card">
    <h3>Rendered Engineer</h3>
    <a href="/jobs/r1?utm_campaign=spring">View role</a>
    <span class="location">Remote - India</span>
  </div>
  <div class="job-card">
    <h3>Rendered Designer</h3>
    <a href="https://acme.test/jobs/r2">View role</a>
    <span class="location">Berlin, Germany</span>
  </div>
</body></html>`;

    vi.mocked(renderHtmlWithPlaywright).mockResolvedValueOnce(renderedHtml);

    const fetchImpl = vi.fn();
    const config = makeConfig(fetchImpl as unknown as MockFetch, {
      method: "rendered_dom",
      url: "https://acme.test/careers",
      selectors: {
        container: ".job-card",
        title: "h3",
        link: "a[href]",
        location: ".location",
      },
      pagination: { type: "none" },
    } as unknown as ScrapeRecipe);

    const batch = await scrapeRecipeConnector.fetch(config);

    expect(renderHtmlWithPlaywright).toHaveBeenCalledTimes(1);
    expect(renderHtmlWithPlaywright).toHaveBeenCalledWith(
      "https://acme.test/careers",
      expect.objectContaining({ timeoutMs: 20_000 })
    );
    expect(fetchImpl).not.toHaveBeenCalled();

    const jobs = scrapeRecipeConnector.normalize(batch.jobs, config);
    expect(jobs).toHaveLength(2);

    const engineer = jobs.find((job) => job.title === "Rendered Engineer");
    expect(engineer).toBeDefined();
    expect(engineer?.canonicalUrl).toBe("https://acme.test/jobs/r1");
    expect(engineer?.locationText).toBe("Remote - India");
    expect(engineer?.countryCode).toBe("IN");
    expect(engineer?.rawMetadata).toMatchObject({ method: "html_selector" });

    const designer = jobs.find((job) => job.title === "Rendered Designer");
    expect(designer?.canonicalUrl).toBe("https://acme.test/jobs/r2");
    expect(designer?.countryCode).toBe("DE");
  });

  it("surfaces a clear error when Playwright Chromium is missing", async () => {
    vi.mocked(renderHtmlWithPlaywright).mockRejectedValueOnce(
      new RenderedHtmlBrowserMissingError(
        "Playwright Chromium runtime is not installed. Run `npx playwright install chromium` (or `npm run setup:pdf-browser`) to enable rendered_dom scraping.",
        "npx playwright install chromium"
      )
    );

    const fetchImpl = vi.fn();
    const result = await scrapeRecipeConnector.validate(
      makeConfig(fetchImpl as unknown as MockFetch, {
        method: "rendered_dom",
        url: "https://acme.test/careers",
        selectors: { container: ".job-card", title: "h3", link: "a[href]" },
        pagination: { type: "none" },
      } as unknown as ScrapeRecipe)
    );

    expect(result.valid).toBe(false);
    expect(result.errorCode).toBe("UNSUPPORTED_STRUCTURE");
    expect(result.errorMessage).toContain("Playwright Chromium");
    expect(result.errorMessage).toContain("npm run setup:pdf-browser");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
