import { describe, expect, it, vi } from "vitest";
import {
  parsePhenomHost,
  PHENOM_ALLOWED_HOSTS,
  phenomConnector,
} from "@/server/connectors/phenom/index";
import type { SourceConfig } from "@/server/connectors/types";

const PUBLIC_LOOKUP = (async () => [
  { address: "104.18.0.10", family: 4 },
]) as never;

const HOST = "careers.rtx.com";

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

function makeConfig(overrides: Partial<SourceConfig> = {}): SourceConfig {
  return {
    id: "src-phenom",
    sourceType: "phenom",
    displayName: "RTX",
    companyName: "RTX",
    sourceIdentifier: HOST,
    baseUrl: `https://${HOST}/global/en`,
    config: {},
    lookup: PUBLIC_LOOKUP,
    ...overrides,
  };
}

function readRequest(
  input: RequestInfo | URL,
  init?: RequestInit
): { url: URL; body: Record<string, unknown> } {
  const url = new URL(String(input));
  const body = init?.body
    ? (JSON.parse(String(init.body)) as Record<string, unknown>)
    : {};
  return { url, body };
}

function listResponse(
  jobs: unknown[],
  totalHits: number
): Response {
  return jsonResponse({
    refineSearch: {
      status: 200,
      hits: jobs.length,
      totalHits,
      data: { jobs },
    },
  });
}

describe("Phenom connector", () => {
  it("rejects hosts outside the checked-in tenant allowlist without fetching", async () => {
    const fetchImpl = vi.fn(async () =>
      listResponse([{ jobId: "1", title: "Engineer" }], 1)
    );

    const rejected = [
      "evil.example.com",
      "careers.rtx.com.evil.com",
      "https://evil.example.com/global/en",
    ];

    for (const sourceIdentifier of rejected) {
      const result = await phenomConnector.validate(
        makeConfig({
          sourceIdentifier,
          baseUrl: null,
          fetchImpl: fetchImpl as unknown as typeof fetch,
        })
      );

      expect(result.valid).toBe(false);
      expect(result.errorCode).toBe("ACCESS_DENIED");
    }

    // Scheme and credential tricks are rejected before the allowlist is
    // consulted.
    for (const sourceIdentifier of [
      `http://${HOST}`,
      `https://${HOST}@evil.example.com/global/en`,
    ]) {
      const result = await phenomConnector.validate(
        makeConfig({
          sourceIdentifier,
          baseUrl: null,
          fetchImpl: fetchImpl as unknown as typeof fetch,
        })
      );
      expect(result.valid).toBe(false);
      expect(result.errorCode).toBe("INVALID_CONFIG");
    }

    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("parses allowlisted hosts from bare hosts and careers URLs", () => {
    expect(parsePhenomHost(HOST)).toBe(HOST);
    expect(parsePhenomHost(`https://${HOST}/global/en/collins-aerospace`)).toBe(
      HOST
    );
    expect(
      parsePhenomHost("https://www.phenom.com:443/careers")
    ).toBe("www.phenom.com");
    expect(() => parsePhenomHost("careers.not-a-tenant.com")).toThrowError(
      /allowlist/
    );
  });

  it("accepts every checked-in dataset host", () => {
    expect(PHENOM_ALLOWED_HOSTS.size).toBe(23);
    for (const host of PHENOM_ALLOWED_HOSTS) {
      expect(parsePhenomHost(host)).toBe(host);
      expect(parsePhenomHost(`https://${host}/global/en`)).toBe(host);
    }
  });

  it("validates with a size-1 refineSearch probe", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchImpl = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const { url, body } = readRequest(input, init);
        bodies.push(body);

        expect(init?.method).toBe("POST");
        expect(url.hostname).toBe(HOST);
        expect(url.pathname).toBe("/widgets");

        return listResponse([{ jobId: "1", title: "Engineer" }], 2);
      }
    );

    const result = await phenomConnector.validate(
      makeConfig({ fetchImpl: fetchImpl as unknown as typeof fetch })
    );

    expect(result.valid).toBe(true);
    expect(result.normalizedIdentifier).toBe(HOST);
    expect(result.normalizedBaseUrl).toBe(`https://${HOST}`);
    expect(result.warnings).toBeUndefined();

    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      ddoKey: "refineSearch",
      jobs: true,
      from: 0,
      size: 1,
      sort: { order: "desc", field: "dateCreated" },
    });
  });

  it("treats totalHits:0 on a valid tenant as an empty board", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ refineSearch: { status: 200, totalHits: 0 } })
    );

    const result = await phenomConnector.validate(
      makeConfig({ fetchImpl: fetchImpl as unknown as typeof fetch })
    );

    expect(result.valid).toBe(true);
    expect(result.warnings?.[0]).toContain("totalHits:0");
  });

  it("maps 403 and HTML challenge responses to connector errors", async () => {
    const forbidden = vi.fn(
      async () => new Response("blocked", { status: 403 })
    );
    const denied = await phenomConnector.validate(
      makeConfig({ fetchImpl: forbidden as unknown as typeof fetch })
    );
    expect(denied.valid).toBe(false);
    expect(denied.errorCode).toBe("ACCESS_DENIED");

    const challenged = vi.fn(
      async () =>
        new Response("<html><body>Just a moment...</body></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        })
    );
    const malformed = await phenomConnector.validate(
      makeConfig({ fetchImpl: challenged as unknown as typeof fetch })
    );
    expect(malformed.valid).toBe(false);
    expect(malformed.errorCode).toBe("MALFORMED_RESPONSE");
  });

  it("paginates by from and stops at the reported total", async () => {
    const total = 501;
    const listOffsets: number[] = [];

    const fetchImpl = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const { body } = readRequest(input, init);
        const from = Number(body.from);
        const size = Number(body.size);
        listOffsets.push(from);

        const jobs = Array.from(
          { length: Math.max(0, Math.min(size, total - from)) },
          (_unused, index) => ({
            jobId: `job-${from + index}`,
            title: `Engineer ${from + index}`,
          })
        );
        return listResponse(jobs, total);
      }
    );

    const config = makeConfig({
      config: { maxDetailFetches: 0 },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const batch = await phenomConnector.fetch(config);

    expect(listOffsets).toEqual([0, 500]);
    expect(batch.jobs).toHaveLength(501);
    expect(batch.isCompleteSnapshot).toBe(true);
    expect(batch.nextCursor).toBeUndefined();
    // No details are fetched when the cap is 0.
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    const jobs = phenomConnector.normalize(batch.jobs, config);
    expect(jobs).toHaveLength(501);
    expect(jobs[0].externalId).toBe("job-0");
    expect(jobs[0].canonicalUrl).toBe(
      `https://${HOST}/global/en/job/job-0`
    );
    expect(jobs[0].rawMetadata).toMatchObject({
      sourceType: "phenom",
      host: HOST,
      detailFetched: false,
      detailDeferred: true,
      partial: true,
    });
  });

  it("normalizes list jobs, enriches details, and keeps failed-detail listings", async () => {
    const focusJob = {
      jobId: "01887587",
      reqId: "1001",
      title: "Senior Software Engineer",
      location: "Bengaluru, Karnataka, India",
      country: "India",
      locationType: "Hybrid",
      type: "Full time",
      postedDate: "2026-11-20",
      dateCreated: "2026-11-19T10:00:00Z",
      applyUrl:
        "https://rtx.wd5.myworkdayjobs.com/en-US/RTX/job/Bengaluru/Senior-Engineer_1001?source=phenom",
      descriptionTeaser: "Teaser one",
      category: "Engineering",
      experienceLevel: "Senior level",
    };
    const failedDetailJob = {
      jobId: "999",
      reqId: "1002",
      title: "Software Engineer II",
      location: "Hyderabad, India",
      country: "India",
      locationType: "Onsite",
      type: "Full time",
      descriptionTeaser: "Teaser two",
    };

    const fetchImpl = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const { url, body } = readRequest(input, init);
        expect(url.hostname).toBe(HOST);

        if (body.ddoKey === "jobDetail") {
          if (body.jobId === "01887587") {
            return jsonResponse({
              jobDetail: {
                status: 200,
                hits: 1,
                data: {
                  job: {
                    jobId: "01887587",
                    reqId: "1001",
                    title: "Senior Software Engineer",
                    description:
                      '<h2>Role</h2><p>Build <strong>APIs</strong>.</p><script>alert("x")</script>',
                    ml_Description: "Build APIs.",
                  },
                },
              },
            });
          }
          return new Response("not found", { status: 404 });
        }

        return listResponse([focusJob, failedDetailJob], 2);
      }
    );

    const config = makeConfig({
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const batch = await phenomConnector.fetch(config);

    expect(batch.isCompleteSnapshot).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(3);

    const jobs = phenomConnector.normalize(batch.jobs, config);
    expect(jobs).toHaveLength(2);

    const focus = jobs.find((job) => job.externalId === "1001");
    expect(focus).toBeDefined();
    if (!focus) throw new Error("expected normalized focus job");

    expect(focus.title).toBe("Senior Software Engineer");
    expect(focus.companyName).toBe("RTX");
    expect(focus.descriptionText).toContain("Build APIs.");
    expect(focus.descriptionHtmlSanitized).toContain("<strong>APIs</strong>");
    expect(focus.descriptionHtmlSanitized).not.toContain("<script");
    expect(focus.locationText).toBe("Bengaluru, Karnataka, India");
    expect(focus.countryCode).toBe("IN");
    expect(focus.workplaceType).toBe("hybrid");
    expect(focus.employmentType).toBe("Full-time");
    expect(focus.employerPostedAt).toBe("2026-11-20T00:00:00.000Z");
    expect(focus.sourceUpdatedAt).toBe("2026-11-19T10:00:00.000Z");
    expect(focus.canonicalUrl).toBe(
      `https://${HOST}/global/en/job/01887587`
    );
    expect(focus.applyUrl).toBe(
      "https://rtx.wd5.myworkdayjobs.com/en-US/RTX/job/Bengaluru/Senior-Engineer_1001"
    );
    expect(focus.rawMetadata).toMatchObject({
      sourceType: "phenom",
      host: HOST,
      jobId: "01887587",
      reqId: "1001",
      category: "Engineering",
      experienceLevel: "Senior level",
      detailFetched: true,
      detailDeferred: false,
      detailFetchError: null,
      partial: false,
    });

    // The failed detail must not drop the listing: the teaser is the fallback
    // and the failure is recorded for a later enrichment pass.
    const failed = jobs.find((job) => job.externalId === "1002");
    expect(failed).toBeDefined();
    if (!failed) throw new Error("expected normalized failed-detail job");

    expect(failed.descriptionText).toBe("Teaser two");
    expect(failed.descriptionHtmlSanitized).toBeNull();
    expect(failed.canonicalUrl).toBe(`https://${HOST}/global/en/job/999`);
    expect(failed.rawMetadata).toMatchObject({
      detailFetched: false,
      detailDeferred: false,
      partial: true,
      detailFetchError: { code: "NOT_FOUND" },
    });
  });

  it("caps detail enrichment and marks the remainder deferred", async () => {
    const jobs = Array.from({ length: 3 }, (_unused, index) => ({
      jobId: `job-${index}`,
      title: `Engineer ${index}`,
      location: "Bengaluru, India",
      country: "India",
    }));
    const detailIds: string[] = [];

    const fetchImpl = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const { body } = readRequest(input, init);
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
        return listResponse(jobs, jobs.length);
      }
    );

    const config = makeConfig({
      config: { maxDetailFetches: 2 },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const batch = await phenomConnector.fetch(config);

    expect(detailIds).toEqual(["job-0", "job-1"]);
    expect(batch.jobs).toHaveLength(3);

    const normalized = phenomConnector.normalize(batch.jobs, config);
    expect(normalized).toHaveLength(3);

    expect(normalized[0].descriptionText).toContain("Detail job-0");
    expect(normalized[1].descriptionText).toContain("Detail job-1");
    expect(normalized[2].descriptionText).toBe("");
    expect(normalized[2].rawMetadata).toMatchObject({
      detailFetched: false,
      detailDeferred: true,
      partial: true,
    });
  });

  it("caps list pagination at 10,000 jobs and marks the snapshot partial", async () => {
    const total = 12_000;
    const listOffsets: number[] = [];

    const fetchImpl = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const { body } = readRequest(input, init);
        const from = Number(body.from);
        const size = Number(body.size);
        listOffsets.push(from);

        const jobs = Array.from(
          { length: Math.max(0, Math.min(size, total - from)) },
          (_unused, index) => ({
            jobId: `job-${from + index}`,
            title: "Engineer",
          })
        );
        return listResponse(jobs, total);
      }
    );

    const config = makeConfig({
      config: { maxDetailFetches: 0 },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const batch = await phenomConnector.fetch(config);

    expect(listOffsets).toHaveLength(20);
    expect(listOffsets[0]).toBe(0);
    expect(listOffsets.at(-1)).toBe(9_500);
    expect(batch.jobs).toHaveLength(10_000);
    expect(batch.isCompleteSnapshot).toBe(false);
    expect(batch.nextCursor).toBeUndefined();

    const [first] = phenomConnector.normalize(
      batch.jobs.slice(0, 1),
      config
    );
    expect(first.rawMetadata).toMatchObject({
      listPartial: true,
      partial: true,
    });
  });
});
