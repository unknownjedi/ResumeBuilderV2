import { describe, expect, it, vi } from "vitest";
import type { DnsLookupFn } from "@/server/security/ssrf";
import {
  bambooHrConnector,
  parseBambooHrSubdomain,
} from "@/server/connectors/bamboohr/index";
import {
  breezyConnector,
  parseBreezySubdomain,
} from "@/server/connectors/breezy/index";
import {
  parseWorkableSlug,
  workableConnector,
} from "@/server/connectors/workable/index";
import { ConnectorError, type SourceConfig } from "@/server/connectors/types";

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

function makeConfig(overrides: Partial<SourceConfig>): SourceConfig {
  return {
    sourceType: "manual",
    displayName: "Acme",
    companyName: "Acme Corp",
    config: {},
    lookup: PUBLIC_LOOKUP,
    timeoutMs: 2_000,
    ...overrides,
  };
}

function makeWorkableConfig(
  fetchImpl: MockFetch,
  overrides: Partial<SourceConfig> = {}
): SourceConfig {
  return makeConfig({
    sourceType: "workable",
    companyName: "Hugging Face",
    sourceIdentifier: "huggingface",
    baseUrl: "https://apply.workable.com/huggingface/",
    fetchImpl,
    ...overrides,
  });
}

function makeBambooHrConfig(
  fetchImpl: MockFetch,
  overrides: Partial<SourceConfig> = {}
): SourceConfig {
  return makeConfig({
    sourceType: "bamboohr",
    companyName: "Beehiiv",
    sourceIdentifier: "beehiiv",
    baseUrl: "https://beehiiv.bamboohr.com/careers",
    fetchImpl,
    ...overrides,
  });
}

function makeBreezyConfig(
  fetchImpl: MockFetch,
  overrides: Partial<SourceConfig> = {}
): SourceConfig {
  return makeConfig({
    sourceType: "breezy",
    companyName: "HotelRunner",
    sourceIdentifier: "hotelrunner",
    baseUrl: "https://hotelrunner.breezy.hr/",
    fetchImpl,
    ...overrides,
  });
}

function asFetch(fn: ReturnType<typeof vi.fn>): MockFetch {
  return fn as unknown as MockFetch;
}

/* -------------------------------------------------------------------------- */
/* Workable                                                                   */
/* -------------------------------------------------------------------------- */

const WORKABLE_LIST_ITEM_1 = {
  shortcode: "AAA111",
  title: "Senior Engineer",
  location: {
    city: "Bengaluru",
    region: "Karnataka",
    country: "India",
    countryCode: "IN",
  },
  workplace: "hybrid",
  type: "full",
  published: "2026-11-20T08:00:00.000Z",
  department: ["Engineering"],
};

const WORKABLE_LIST_ITEM_2 = {
  shortcode: "BBB222",
  title: "Data Engineer",
  location: {
    city: "New York",
    region: "NY",
    country: "United States",
    countryCode: "US",
  },
  workplace: "remote",
  remote: true,
  type: "contract",
  published: "2026-11-18",
};

function workableDetail(shortcode: string): Record<string, unknown> {
  return {
    shortcode,
    title:
      shortcode === "AAA111" ? "Senior Engineer" : "Data Engineer",
    description:
      shortcode === "AAA111"
        ? "<p>Build <strong>APIs</strong>.</p><script>alert('xss')</script>"
        : "<p>Move data.</p>",
    requirements:
      shortcode === "AAA111"
        ? "<ul><li>5+ years of TypeScript</li></ul>"
        : "<p>SQL</p>",
    benefits:
      shortcode === "AAA111" ? "<p>Health insurance</p>" : "<p>401k</p>",
    published:
      shortcode === "AAA111" ? "2026-11-20T08:00:00.000Z" : "2026-11-18",
    type: shortcode === "AAA111" ? "full" : "contract",
    workplace: shortcode === "AAA111" ? "hybrid" : "remote",
    remote: shortcode === "BBB222",
    location:
      shortcode === "AAA111"
        ? WORKABLE_LIST_ITEM_1.location
        : WORKABLE_LIST_ITEM_2.location,
    department: ["Engineering"],
  };
}

describe("Workable connector", () => {
  it("validates a live tenant via the account endpoint", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      expect(url.hostname).toBe("apply.workable.com");
      expect(url.pathname).toBe("/api/v1/accounts/huggingface");
      return jsonResponse({
        id: "abc",
        subdomain: "huggingface",
        name: "Hugging Face",
      });
    });

    const result = await workableConnector.validate(
      makeWorkableConfig(asFetch(fetchImpl))
    );

    expect(result).toEqual({
      valid: true,
      normalizedIdentifier: "huggingface",
      normalizedBaseUrl: "https://apply.workable.com/huggingface/",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("maps a 404 account and a mismatched subdomain to NOT_FOUND", async () => {
    const notFoundFetch = vi.fn(async () => new Response("nope", { status: 404 }));
    const notFound = await workableConnector.validate(
      makeWorkableConfig(asFetch(notFoundFetch))
    );
    expect(notFound.valid).toBe(false);
    expect(notFound.errorCode).toBe("NOT_FOUND");

    const mismatchFetch = vi.fn(async () =>
      jsonResponse({ subdomain: "some-other-tenant" })
    );
    const mismatch = await workableConnector.validate(
      makeWorkableConfig(asFetch(mismatchFetch))
    );
    expect(mismatch.valid).toBe(false);
    expect(mismatch.errorCode).toBe("NOT_FOUND");
  });

  it("rejects non-Workable hosts and reserved slugs before any request", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}));

    for (const config of [
      makeWorkableConfig(asFetch(fetchImpl), {
        sourceIdentifier: undefined,
        baseUrl: "https://evil.example.com/huggingface/",
      }),
      makeWorkableConfig(asFetch(fetchImpl), {
        sourceIdentifier: "api",
        baseUrl: undefined,
      }),
    ]) {
      const result = await workableConnector.validate(config);
      expect(result.valid).toBe(false);
      expect(["ACCESS_DENIED", "INVALID_CONFIG"]).toContain(result.errorCode);
    }

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(() => parseWorkableSlug("https://evil.example.com/acme")).toThrowError(
      ConnectorError
    );
    expect(() => parseWorkableSlug("careers")).toThrowError(ConnectorError);
  });

  it("paginates with nextPage tokens, fetches details, and normalizes", async () => {
    const listTokens: Array<string | null> = [];
    const detailShortcodes: string[] = [];

    const fetchImpl = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = requestUrl(input);
        expect(url.hostname).toBe("apply.workable.com");

        if (url.pathname === "/api/v2/accounts/huggingface/jobs") {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            token?: string;
          };
          listTokens.push(body.token ?? null);
          if (!body.token) {
            return jsonResponse({
              total: 2,
              results: [WORKABLE_LIST_ITEM_1],
              nextPage: "tok-page-2",
            });
          }
          if (body.token === "tok-page-2") {
            return jsonResponse({
              total: 2,
              results: [WORKABLE_LIST_ITEM_2],
              nextPage: null,
            });
          }
          return jsonResponse({ total: 0, results: [], nextPage: null });
        }

        const detailMatch =
          /^\/api\/v1\/accounts\/huggingface\/jobs\/([^/]+)$/.exec(url.pathname);
        if (detailMatch) {
          const shortcode = decodeURIComponent(detailMatch[1]);
          detailShortcodes.push(shortcode);
          return jsonResponse(workableDetail(shortcode));
        }

        throw new Error(`Unexpected Workable path: ${url.pathname}`);
      }
    );

    const config = makeWorkableConfig(asFetch(fetchImpl));
    const batch = await workableConnector.fetch(config);

    expect(listTokens).toEqual([null, "tok-page-2"]);
    expect(detailShortcodes.sort()).toEqual(["AAA111", "BBB222"]);
    expect(batch.jobs).toHaveLength(2);
    expect(batch.isCompleteSnapshot).toBe(true);
    expect(batch.nextCursor).toBeUndefined();

    const jobs = workableConnector.normalize(batch.jobs, config);
    expect(jobs).toHaveLength(2);

    const senior = jobs.find((job) => job.externalId === "AAA111");
    expect(senior).toBeDefined();
    if (!senior) throw new Error("expected Senior Engineer to normalize");

    expect(senior.title).toBe("Senior Engineer");
    expect(senior.companyName).toBe("Hugging Face");
    expect(senior.descriptionText).toContain("Build APIs.");
    expect(senior.descriptionText).toContain("5+ years of TypeScript");
    expect(senior.descriptionText).toContain("Health insurance");
    expect(senior.descriptionHtmlSanitized).toContain("<strong>APIs</strong>");
    expect(senior.descriptionHtmlSanitized).not.toContain("<script");
    expect(senior.locationText).toBe("Bengaluru, Karnataka, India");
    expect(senior.countryCode).toBe("IN");
    expect(senior.workplaceType).toBe("hybrid");
    expect(senior.employmentType).toBe("Full-time");
    expect(senior.employerPostedAt).toBe("2026-11-20T08:00:00.000Z");
    expect(senior.canonicalUrl).toBe(
      "https://apply.workable.com/huggingface/j/AAA111"
    );
    expect(senior.applyUrl).toBe(senior.canonicalUrl);
    expect(senior.rawMetadata).toMatchObject({
      sourceType: "workable",
      slug: "huggingface",
      shortcode: "AAA111",
      detailFetched: true,
    });

    const dataEngineer = jobs.find((job) => job.externalId === "BBB222");
    expect(dataEngineer?.workplaceType).toBe("remote");
    expect(dataEngineer?.countryCode).toBe("US");
    expect(dataEngineer?.employmentType).toBe("Contract");
  });

  it("starts from a cursor token and marks the batch partial", async () => {
    const fetchImpl = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = requestUrl(input);
        if (url.pathname === "/api/v2/accounts/huggingface/jobs") {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            token?: string;
          };
          expect(body.token).toBe("tok-page-2");
          return jsonResponse({
            total: 5,
            results: [WORKABLE_LIST_ITEM_2],
            // Repeating the cursor must stop pagination instead of looping.
            nextPage: "tok-page-2",
          });
        }
        return jsonResponse(workableDetail("BBB222"));
      }
    );

    const batch = await workableConnector.fetch(
      makeWorkableConfig(asFetch(fetchImpl)),
      "tok-page-2"
    );

    expect(batch.jobs).toHaveLength(1);
    expect(batch.isCompleteSnapshot).toBe(false);
    expect(batch.nextCursor).toBe("tok-page-2");
    // Detail lookups still run for the returned page.
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("keeps a listing when its detail request fails", async () => {
    const fetchImpl = vi.fn(
      async (input: RequestInfo | URL) => {
        const url = requestUrl(input);
        if (url.pathname.endsWith("/jobs")) {
          return jsonResponse({
            total: 1,
            results: [WORKABLE_LIST_ITEM_1],
            nextPage: null,
          });
        }
        return new Response("gone", { status: 404 });
      }
    );

    const config = makeWorkableConfig(asFetch(fetchImpl));
    const batch = await workableConnector.fetch(config);
    const jobs = workableConnector.normalize(batch.jobs, config);

    expect(jobs).toHaveLength(1);
    expect(jobs[0].descriptionText).toBe("");
    expect(jobs[0].rawMetadata.detailFetchError).toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

/* -------------------------------------------------------------------------- */
/* BambooHR                                                                   */
/* -------------------------------------------------------------------------- */

const BAMBOO_HR_JOB_1 = {
  id: 66,
  jobOpeningName: "Product Engineer",
  departmentLabel: "Engineering",
  employmentStatusLabel: "Full-Time",
  employmentType: "Full-Time",
  location: { city: "New York", state: "NY" },
  atsLocation: { country: "United States" },
  isRemote: false,
  locationType: "onsite",
};

const BAMBOO_HR_JOB_2 = {
  id: 67,
  jobOpeningName: "Remote Support Engineer",
  departmentLabel: "Support",
  employmentStatusLabel: "Part-Time",
  location: { city: "Austin", state: "TX" },
  atsLocation: { country: "United States" },
  isRemote: true,
  locationType: "remote",
};

describe("BambooHR connector", () => {
  it("validates a tenant board from the list payload", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      expect(url.hostname).toBe("beehiiv.bamboohr.com");
      expect(url.pathname).toBe("/careers/list");
      return jsonResponse({
        meta: { totalCount: 2 },
        result: [BAMBOO_HR_JOB_1, BAMBOO_HR_JOB_2],
      });
    });

    const result = await bambooHrConnector.validate(
      makeBambooHrConfig(asFetch(fetchImpl))
    );

    expect(result).toEqual({
      valid: true,
      normalizedIdentifier: "beehiiv",
      normalizedBaseUrl: "https://beehiiv.bamboohr.com/careers",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("treats a redirect to the BambooHR marketing site as NOT_FOUND", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      if (url.hostname === "beehiiv.bamboohr.com") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://www.bamboohr.com/" },
        });
      }
      return htmlResponse("<html><body>BambooHR marketing</body></html>");
    });

    const result = await bambooHrConnector.validate(
      makeBambooHrConfig(asFetch(fetchImpl))
    );

    expect(result.valid).toBe(false);
    expect(result.errorCode).toBe("NOT_FOUND");
  });

  it("rejects www, foreign hosts, and non-BambooHR identifiers", () => {
    expect(() => parseBambooHrSubdomain("www")).toThrowError(ConnectorError);
    expect(() =>
      parseBambooHrSubdomain("https://www.bamboohr.com/careers")
    ).toThrowError(ConnectorError);
    expect(() =>
      parseBambooHrSubdomain("https://evil.example.com/careers")
    ).toThrowError(
      expect.objectContaining({ code: "ACCESS_DENIED" })
    );
    expect(parseBambooHrSubdomain("https://beehiiv.bamboohr.com/careers")).toBe(
      "beehiiv"
    );
  });

  it("does not fetch foreign hosts from config", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}));

    const result = await bambooHrConnector.validate(
      makeBambooHrConfig(asFetch(fetchImpl), {
        sourceIdentifier: undefined,
        baseUrl: "https://evil.example.com/careers",
      })
    );

    expect(result.valid).toBe(false);
    expect(result.errorCode).toBe("ACCESS_DENIED");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("fetches the whole board, enriches details, and normalizes fields", async () => {
    const detailIds: string[] = [];

    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      expect(url.hostname).toBe("beehiiv.bamboohr.com");

      if (url.pathname === "/careers/list") {
        return jsonResponse({
          meta: { totalCount: 2 },
          result: [BAMBOO_HR_JOB_1, BAMBOO_HR_JOB_2],
        });
      }

      const detailMatch = /^\/careers\/([^/]+)\/detail$/.exec(url.pathname);
      if (detailMatch) {
        const jobId = decodeURIComponent(detailMatch[1]);
        detailIds.push(jobId);
        return jsonResponse({
          result: {
            jobOpening:
              jobId === "66"
                ? {
                    ...BAMBOO_HR_JOB_1,
                    jobOpeningShareUrl:
                      "https://beehiiv.bamboohr.com/careers/66",
                    description:
                      "<p>Build <strong>things</strong>.</p><script>alert('xss')</script>",
                    datePosted: "2026-10-22",
                    compensation: "USD 90,000 / annual",
                  }
                : {
                    ...BAMBOO_HR_JOB_2,
                    description: "<p>Support customers.</p>",
                    datePosted: "2026-10-01",
                    compensation: "Competitive",
                  },
          },
        });
      }

      throw new Error(`Unexpected BambooHR path: ${url.pathname}`);
    });

    const config = makeBambooHrConfig(asFetch(fetchImpl));
    const batch = await bambooHrConnector.fetch(config);

    expect(detailIds.sort()).toEqual(["66", "67"]);
    expect(batch.jobs).toHaveLength(2);
    expect(batch.isCompleteSnapshot).toBe(true);

    const jobs = bambooHrConnector.normalize(batch.jobs, config);
    expect(jobs).toHaveLength(2);

    const product = jobs.find((job) => job.externalId === "66");
    expect(product).toBeDefined();
    if (!product) throw new Error("expected job 66 to normalize");

    expect(product.title).toBe("Product Engineer");
    expect(product.companyName).toBe("Beehiiv");
    expect(product.descriptionText).toContain("Build things.");
    expect(product.descriptionHtmlSanitized).toContain("<strong>things</strong>");
    expect(product.descriptionHtmlSanitized).not.toContain("<script");
    expect(product.locationText).toBe("New York, NY, United States");
    expect(product.countryCode).toBe("US");
    expect(product.workplaceType).toBe("onsite");
    expect(product.employmentType).toBe("Full-time");
    expect(product.employerPostedAt).toBe("2026-10-22T00:00:00.000Z");
    expect(product.salaryMin).toBe(90000);
    expect(product.salaryMax).toBe(90000);
    expect(product.salaryCurrency).toBe("USD");
    expect(product.salaryPeriod).toBe("year");
    expect(product.salarySourceType).toBe("employer_disclosed");
    expect(product.canonicalUrl).toBe(
      "https://beehiiv.bamboohr.com/careers/66"
    );
    expect(product.applyUrl).toBe(product.canonicalUrl);
    expect(product.rawMetadata).toMatchObject({
      sourceType: "bamboohr",
      subdomain: "beehiiv",
      departmentLabel: "Engineering",
      compensation: "USD 90,000 / annual",
      detailFetched: true,
    });

    const support = jobs.find((job) => job.externalId === "67");
    expect(support?.workplaceType).toBe("remote");
    expect(support?.employmentType).toBe("Part-time");
    // "Competitive" is ambiguous and must not be turned into a salary range.
    expect(support?.salaryMin).toBeNull();
    expect(support?.salaryMax).toBeNull();
    expect(support?.salaryCurrency).toBeNull();
    expect(support?.rawMetadata.compensation).toBe("Competitive");
  });

  it("keeps a listing when its detail request fails", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      if (url.pathname === "/careers/list") {
        return jsonResponse({
          meta: { totalCount: 1 },
          result: [BAMBOO_HR_JOB_1],
        });
      }
      return new Response("gone", { status: 404 });
    });

    const config = makeBambooHrConfig(asFetch(fetchImpl));
    const batch = await bambooHrConnector.fetch(config);
    const jobs = bambooHrConnector.normalize(batch.jobs, config);

    expect(jobs).toHaveLength(1);
    expect(jobs[0].descriptionText).toBe("");
    expect(jobs[0].rawMetadata.detailFetchError).toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("ignores share URLs outside the tenant host when normalizing", () => {
    const jobs = bambooHrConnector.normalize(
      [
        {
          id: 99,
          jobOpeningName: "Engineer",
          jobOpeningShareUrl: "https://evil.example.com/careers/99",
        },
      ],
      makeBambooHrConfig(asFetch(vi.fn()))
    );

    expect(jobs[0].canonicalUrl).toBe(
      "https://beehiiv.bamboohr.com/careers/99"
    );
  });
});

/* -------------------------------------------------------------------------- */
/* Breezy HR                                                                  */
/* -------------------------------------------------------------------------- */

const BREEZY_JOB_1 = {
  id: "job-1",
  friendly_id: "senior-engineer-abc",
  name: "Senior Engineer",
  url: "https://hotelrunner.breezy.hr/p/senior-engineer-abc?source=Indeed",
  published_date: "2026-11-01T00:00:00.000Z",
  type: { id: "full", name: "Tam Zamanlı" },
  location: {
    name: "Izmir, Turkey",
    country: { id: "TR", name: "Turkey" },
    is_remote: false,
  },
  department: "Engineering",
  salary: "€40k",
  company: "HotelRunner",
};

const BREEZY_JOB_2 = {
  id: "job-2",
  friendly_id: "support-engineer",
  name: "Support Engineer",
  url: "https://hotelrunner.breezy.hr/p/support-engineer",
  published_date: "2026-10-15",
  type: { id: "part", name: "Yarı Zamanlı" },
  location: {
    name: "Remote",
    country: { id: "US", name: "United States" },
    is_remote: true,
  },
  department: "Support",
};

function breezyDetailPage(posting: Record<string, unknown>): string {
  // Escape closing tags so an inline `</script>` inside a JSON string cannot
  // terminate the HTML script element (a real page JSON-encodes it too).
  const json = JSON.stringify(posting).replace(/<\//g, "<\\/");
  return `<!doctype html><html><head><script type="application/ld+json">${json}</script></head><body><h1>${String(posting.title)}</h1></body></html>`;
}

describe("Breezy HR connector", () => {
  it("validates a tenant board from the /json array", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      expect(url.hostname).toBe("hotelrunner.breezy.hr");
      expect(url.pathname).toBe("/json");
      return jsonResponse([BREEZY_JOB_1, BREEZY_JOB_2]);
    });

    const result = await breezyConnector.validate(
      makeBreezyConfig(asFetch(fetchImpl))
    );

    expect(result).toEqual({
      valid: true,
      normalizedIdentifier: "hotelrunner",
      normalizedBaseUrl: "https://hotelrunner.breezy.hr/",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("maps a 404 and an HTML portal page to NOT_FOUND", async () => {
    const notFoundFetch = vi.fn(async () => new Response("nope", { status: 404 }));
    const notFound = await breezyConnector.validate(
      makeBreezyConfig(asFetch(notFoundFetch))
    );
    expect(notFound.valid).toBe(false);
    expect(notFound.errorCode).toBe("NOT_FOUND");

    const htmlFetch = vi.fn(async () =>
      htmlResponse("<html><body>Career portal not found</body></html>")
    );
    const html = await breezyConnector.validate(
      makeBreezyConfig(asFetch(htmlFetch))
    );
    expect(html.valid).toBe(false);
    expect(html.errorCode).toBe("NOT_FOUND");
  });

  it("rejects www, foreign hosts, and non-Breezy identifiers", () => {
    expect(() => parseBreezySubdomain("www")).toThrowError(ConnectorError);
    expect(() =>
      parseBreezySubdomain("https://evil.example.com/")
    ).toThrowError(
      expect.objectContaining({ code: "ACCESS_DENIED" })
    );
    expect(parseBreezySubdomain("https://hotelrunner.breezy.hr/")).toBe(
      "hotelrunner"
    );
  });

  it("does not fetch foreign hosts from config", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse([]));

    const result = await breezyConnector.validate(
      makeBreezyConfig(asFetch(fetchImpl), {
        sourceIdentifier: undefined,
        baseUrl: "https://evil.example.com/",
      })
    );

    expect(result.valid).toBe(false);
    expect(result.errorCode).toBe("ACCESS_DENIED");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("fetches JSON-LD details and normalizes list+detail fields", async () => {
    const detailPaths: string[] = [];

    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      expect(url.hostname).toBe("hotelrunner.breezy.hr");

      if (url.pathname === "/json") {
        return jsonResponse([BREEZY_JOB_1, BREEZY_JOB_2]);
      }

      if (url.pathname.startsWith("/p/")) {
        const friendlyId = decodeURIComponent(url.pathname.slice(3));
        detailPaths.push(friendlyId);
        if (friendlyId === "senior-engineer-abc") {
          return htmlResponse(
            breezyDetailPage({
              "@context": "https://schema.org",
              "@type": "JobPosting",
              title: "Senior Engineer",
              datePosted: "2026-11-01",
              employmentType: "FULL_TIME",
              jobLocation: {
                "@type": "Place",
                address: {
                  addressCountry: "TR",
                  addressLocality: "Izmir",
                },
              },
              description:
                "<p>Build <strong>things</strong>.</p><script>alert('xss')</script>",
              url: "https://hotelrunner.breezy.hr/p/senior-engineer-abc",
            })
          );
        }
        return htmlResponse(
          breezyDetailPage({
            "@context": "https://schema.org",
            "@type": "JobPosting",
            title: "Support Engineer",
            datePosted: "2026-10-15",
            employmentType: ["PART_TIME"],
            description: "<p>Help customers.</p>",
            jobLocation: {
              "@type": "Place",
              address: {
                addressCountry: "US",
                addressLocality: "Austin",
              },
            },
          })
        );
      }

      throw new Error(`Unexpected Breezy path: ${url.pathname}`);
    });

    const config = makeBreezyConfig(asFetch(fetchImpl));
    const batch = await breezyConnector.fetch(config);

    expect(detailPaths.sort()).toEqual([
      "senior-engineer-abc",
      "support-engineer",
    ]);
    expect(batch.jobs).toHaveLength(2);
    expect(batch.isCompleteSnapshot).toBe(true);

    const jobs = breezyConnector.normalize(batch.jobs, config);
    expect(jobs).toHaveLength(2);

    const senior = jobs.find((job) => job.externalId === "job-1");
    expect(senior).toBeDefined();
    if (!senior) throw new Error("expected job-1 to normalize");

    expect(senior.title).toBe("Senior Engineer");
    expect(senior.companyName).toBe("HotelRunner");
    expect(senior.descriptionText).toContain("Build things.");
    expect(senior.descriptionHtmlSanitized).toContain("<strong>things</strong>");
    expect(senior.descriptionHtmlSanitized).not.toContain("<script");
    expect(senior.locationText).toBe("Izmir, Turkey");
    expect(senior.countryCode).toBe("TR");
    expect(senior.workplaceType).toBe("unspecified");
    expect(senior.employmentType).toBe("Full-time");
    expect(senior.employerPostedAt).toBe("2026-11-01T00:00:00.000Z");
    expect(senior.canonicalUrl).toBe(
      "https://hotelrunner.breezy.hr/p/senior-engineer-abc"
    );
    expect(senior.applyUrl).toBe(senior.canonicalUrl);
    expect(senior.rawMetadata).toMatchObject({
      sourceType: "breezy",
      subdomain: "hotelrunner",
      friendlyId: "senior-engineer-abc",
      department: "Engineering",
      salary: "€40k",
      isRemote: false,
      detailFetched: true,
    });

    const support = jobs.find((job) => job.externalId === "job-2");
    expect(support?.workplaceType).toBe("remote");
    expect(support?.countryCode).toBe("US");
    expect(support?.employmentType).toBe("Part-time");
    expect(support?.canonicalUrl).toBe(
      "https://hotelrunner.breezy.hr/p/support-engineer"
    );
  });

  it("keeps a listing when its JSON-LD detail request fails", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      if (url.pathname === "/json") {
        return jsonResponse([BREEZY_JOB_1]);
      }
      return new Response("gone", { status: 404 });
    });

    const config = makeBreezyConfig(asFetch(fetchImpl));
    const batch = await breezyConnector.fetch(config);
    const jobs = breezyConnector.normalize(batch.jobs, config);

    expect(jobs).toHaveLength(1);
    expect(jobs[0].descriptionText).toBe("");
    expect(jobs[0].rawMetadata.detailFetchError).toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("ignores list URLs outside the tenant host when normalizing", () => {
    const jobs = breezyConnector.normalize(
      [
        {
          id: "poisoned",
          friendly_id: "poisoned-role",
          name: "Engineer",
          url: "https://evil.example.com/p/poisoned-role",
        },
      ],
      makeBreezyConfig(asFetch(vi.fn()))
    );

    expect(jobs[0].canonicalUrl).toBe(
      "https://hotelrunner.breezy.hr/p/poisoned-role"
    );
  });
});
