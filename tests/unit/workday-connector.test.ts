import { describe, expect, it } from "vitest";
import type { DnsLookupFn } from "@/server/security/ssrf";
import {
  parseWorkdayBoardUrl,
  workdayConnector,
} from "@/server/connectors/workday/index";
import type { SourceConfig } from "@/server/connectors/types";

const lookup: DnsLookupFn = async () => [
  { address: "104.18.0.1", family: 4 },
];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function configFor(
  fetchImpl: typeof fetch,
  overrides: Partial<SourceConfig> = {}
): SourceConfig {
  return {
    sourceType: "workday",
    displayName: "Acme",
    companyName: "Acme",
    sourceIdentifier: "acme.wd5.myworkdayjobs.com",
    baseUrl: "https://acme.wd5.myworkdayjobs.com/en-US/External",
    config: {},
    fetchImpl,
    lookup,
    timeoutMs: 2_000,
    ...overrides,
  };
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

describe("Workday CXS connector", () => {
  it("parses board URLs with optional locales and rejects non-Workday hosts", () => {
    expect(
      parseWorkdayBoardUrl(
        "https://acme.wd5.myworkdayjobs.com/en-US/External"
      )
    ).toMatchObject({
      tenant: "acme",
      wd: "wd5",
      host: "acme.wd5.myworkdayjobs.com",
      site: "External",
      locale: "en-US",
      boardUrl: "https://acme.wd5.myworkdayjobs.com/en-US/External",
    });

    expect(
      parseWorkdayBoardUrl(
        "https://acme.wd5.myworkdayjobs.com/External/login?redirect=%2Ffoo"
      )
    ).toMatchObject({
      tenant: "acme",
      wd: "wd5",
      site: "External",
      locale: null,
      boardUrl: "https://acme.wd5.myworkdayjobs.com/External",
    });

    expect(() =>
      parseWorkdayBoardUrl("https://evil.example.com/careers")
    ).toThrowError(
      expect.objectContaining({ code: "ACCESS_DENIED" })
    );
  });

  it("POSTs the CXS list fixture, fetches detail descriptions, and normalizes fields", async () => {
    const listRequests: Array<{
      url: string;
      method: string;
      body: Record<string, unknown>;
    }> = [];
    const detailRequests: string[] = [];

    const fetchImpl: typeof fetch = async (input, init = {}) => {
      const url = requestUrl(input);
      const method = (init.method ?? "GET").toUpperCase();

      if (method === "POST" && url.endsWith("/jobs")) {
        const body = JSON.parse(String(init.body ?? "{}"));
        listRequests.push({ url, method, body });
        return jsonResponse({
          total: 2,
          jobPostings: [
            {
              title: "Senior Backend Engineer",
              externalPath:
                "/job/Bengaluru/Senior-Backend-Engineer_JR101",
              locationsText: "Bengaluru, India",
              postedOn: "Posted 3 Days Ago",
              bulletFields: ["JR101"],
            },
            {
              title: "Platform Engineer",
              externalPath: "/job/Remote/Platform-Engineer_JR102",
              locationsText: "Remote - India",
              postedOn: "2026-11-20",
              bulletFields: ["JR102"],
            },
          ],
        });
      }

      if (url.includes("/job/Bengaluru/Senior-Backend-Engineer_JR101")) {
        detailRequests.push(url);
        return jsonResponse({
          jobPosting: {
            title: "Senior Backend Engineer",
            description:
              "<div><p>Build reliable services.</p><script>alert(1)</script><ul><li>TypeScript</li></ul></div>",
            locationsText: "Bengaluru, India",
            timeType: "Full time",
            remoteType: "Hybrid",
            country: { descriptor: "India" },
            externalUrl:
              "https://acme.wd5.myworkdayjobs.com/en-US/External/job/Bengaluru/Senior-Backend-Engineer_JR101?utm_source=test",
            jobRequisitionId: "JR101",
          },
        });
      }

      if (url.includes("/job/Remote/Platform-Engineer_JR102")) {
        detailRequests.push(url);
        return new Response("Forbidden", { status: 403 });
      }

      return new Response("Not found", { status: 404 });
    };

    const config = configFor(fetchImpl);
    const batch = await workdayConnector.fetch(config);

    expect(listRequests).toHaveLength(1);
    expect(listRequests[0].method).toBe("POST");
    expect(listRequests[0].url).toBe(
      "https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/External/jobs"
    );
    expect(listRequests[0].body).toMatchObject({
      appliedFacets: {},
      limit: 20,
      offset: 0,
      searchText: "",
    });

    expect(batch.isCompleteSnapshot).toBe(true);
    expect(batch.jobs).toHaveLength(2);
    expect(detailRequests).toHaveLength(2);
    for (const detailUrl of detailRequests) {
      expect(detailUrl).toContain("/wday/cxs/acme/External/job/");
      expect(detailUrl).not.toContain("/job/job/");
    }

    const jobs = workdayConnector.normalize(batch.jobs, config);
    expect(jobs).toHaveLength(2);

    const first = jobs[0];
    expect(first.title).toBe("Senior Backend Engineer");
    expect(first.descriptionText).toContain("Build reliable services.");
    expect(first.descriptionText).toContain("TypeScript");
    expect(first.descriptionText).not.toContain("alert(1)");
    expect(first.descriptionHtmlSanitized).not.toContain("<script");
    expect(first.locationText).toBe("Bengaluru, India");
    expect(first.countryCode).toBe("IN");
    expect(first.workplaceType).toBe("hybrid");
    expect(first.employmentType).toBe("Full-time");
    expect(first.externalId).toBe(
      "/job/Bengaluru/Senior-Backend-Engineer_JR101"
    );
    expect(first.canonicalUrl).toBe(
      "https://acme.wd5.myworkdayjobs.com/en-US/External/job/Bengaluru/Senior-Backend-Engineer_JR101"
    );
    expect(first.applyUrl).toBe(first.canonicalUrl);
    expect(first.employerPostedAt).not.toBeNull();
    expect(first.rawMetadata).toMatchObject({
      sourceType: "workday",
      tenant: "acme",
      wd: "wd5",
      site: "External",
      locale: "en-US",
      jobRequisitionId: "JR101",
      detailFetched: true,
    });
    expect(first.rawMetadata.bulletFields).toEqual(["JR101"]);

    // Detail request failed with 403: keep the list posting and use list fields.
    const second = jobs[1];
    expect(second.title).toBe("Platform Engineer");
    expect(second.descriptionText).toBe("");
    expect(second.locationText).toBe("Remote - India");
    expect(second.countryCode).toBe("IN");
    expect(second.workplaceType).toBe("remote");
    expect(second.employerPostedAt).toBe("2026-11-20T00:00:00.000Z");
    expect(second.canonicalUrl).toBe(
      "https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote/Platform-Engineer_JR102"
    );
    expect(second.rawMetadata).toMatchObject({
      externalPath: "/job/Remote/Platform-Engineer_JR102",
      detailFetched: false,
    });
  });

  it("paginates by offset until the reported total is covered and accepts raw tenant/site config", async () => {
    const offsets: number[] = [];

    const fetchImpl: typeof fetch = async (input, init = {}) => {
      const url = requestUrl(input);
      const method = (init.method ?? "GET").toUpperCase();
      if (method === "POST" && url.endsWith("/jobs")) {
        const body = JSON.parse(String(init.body ?? "{}"));
        offsets.push(Number(body.offset));
        if (body.offset === 0) {
          return jsonResponse({
            total: 3,
            jobPostings: [
              {
                title: "Engineer One",
                externalPath: "/job/India/Engineer-One_JR1",
                locationsText: "India",
              },
              {
                title: "Engineer Two",
                externalPath: "/job/India/Engineer-Two_JR2",
                locationsText: "India",
              },
            ],
          });
        }
        return jsonResponse({
          total: 3,
          jobPostings: [
            {
              title: "Engineer Three",
              externalPath: "/job/India/Engineer-Three_JR3",
              locationsText: "India",
            },
          ],
        });
      }
      return new Response("Not found", { status: 404 });
    };

    const config = configFor(fetchImpl, {
      sourceIdentifier: "acme/External",
      baseUrl: null,
      config: { wd: 5 },
    });

    const batch = await workdayConnector.fetch(config);
    expect(offsets).toEqual([0, 2]);
    expect(batch.jobs).toHaveLength(3);
    expect(batch.isCompleteSnapshot).toBe(true);

    offsets.length = 0;
    const validation = await workdayConnector.validate(config);
    expect(validation.valid).toBe(true);
    expect(validation.normalizedIdentifier).toBe("acme/External");
    expect(validation.normalizedBaseUrl).toBe(
      "https://acme.wd5.myworkdayjobs.com/External"
    );
    expect(offsets).toEqual([0]);
  });

  it("validates with a small list POST and reports non-200 or malformed payloads", async () => {
    let validateBody: Record<string, unknown> | null = null;
    const valid = await workdayConnector.validate(
      configFor(async (_input, init = {}) => {
        validateBody = JSON.parse(String(init.body ?? "{}"));
        return jsonResponse({ total: 0, jobPostings: [] });
      })
    );
    expect(valid.valid).toBe(true);
    expect(valid.normalizedIdentifier).toBe("acme/External");
    expect(validateBody).toMatchObject({ limit: 1, offset: 0, searchText: "" });

    const denied = await workdayConnector.validate(
      configFor(async () => new Response("Forbidden", { status: 403 }))
    );
    expect(denied).toMatchObject({
      valid: false,
      errorCode: "ACCESS_DENIED",
    });

    const malformed = await workdayConnector.validate(
      configFor(async () =>
        jsonResponse({ jobPostings: "not-an-array" })
      )
    );
    expect(malformed).toMatchObject({
      valid: false,
      errorCode: "MALFORMED_RESPONSE",
    });

    const missingTotal = await workdayConnector.validate(
      configFor(async () => jsonResponse({ jobPostings: [] }))
    );
    expect(missingTotal).toMatchObject({
      valid: false,
      errorCode: "MALFORMED_RESPONSE",
    });
  });

  it("rejects non-myworkdayjobs hosts before making any request", async () => {
    let called = false;
    const fetchImpl: typeof fetch = async () => {
      called = true;
      return jsonResponse({ total: 0, jobPostings: [] });
    };

    const validation = await workdayConnector.validate(
      configFor(fetchImpl, {
        sourceIdentifier: "evil.example.com/External",
        baseUrl: null,
        config: {},
      })
    );
    expect(validation).toMatchObject({
      valid: false,
      errorCode: "ACCESS_DENIED",
    });

    await expect(
      workdayConnector.fetch(
        configFor(fetchImpl, {
          sourceIdentifier: null,
          baseUrl: "https://evil.example.com/careers",
          config: {},
        })
      )
    ).rejects.toMatchObject({ code: "ACCESS_DENIED" });

    expect(called).toBe(false);
  });
});
