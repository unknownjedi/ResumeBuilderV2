import { describe, expect, it, vi } from "vitest";
import {
  parseSmartRecruitersCompanySlug,
  smartRecruitersConnector,
} from "@/server/connectors/smartrecruiters/index";
import { ConnectorError, type SourceConfig } from "@/server/connectors/types";

const PUBLIC_LOOKUP = (async () => [
  { address: "104.18.0.10", family: 4 },
]) as never;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

function makeConfig(overrides: Partial<SourceConfig> = {}): SourceConfig {
  return {
    id: "src-smartrecruiters",
    sourceType: "smartrecruiters",
    displayName: "Acme",
    companyName: "Acme Corp",
    sourceIdentifier: "Acme",
    baseUrl: "https://jobs.smartrecruiters.com/Acme",
    config: {},
    lookup: PUBLIC_LOOKUP,
    ...overrides,
  };
}

function makePosting(index: number): Record<string, unknown> {
  return {
    id: `744000000${String(index).padStart(3, "0")}`,
    uuid: `uuid-${index}`,
    refNumber: `REF-${index}`,
    name: `Engineer ${index}`,
    company: { identifier: "Acme", name: "Acme Inc" },
    releasedDate: "2026-11-20T08:00:00.000Z",
    location: {
      city: "Bengaluru",
      region: "Karnataka",
      country: "in",
      countryName: "India",
      remote: index === 100,
      hybrid: false,
      fullLocation: "Bengaluru, Karnataka, India",
    },
    industry: { id: "computer_software", label: "Computer Software" },
    department: { id: "eng", label: "Engineering" },
    typeOfEmployment: { id: "permanent", label: "Full-time" },
    visibility: "PUBLIC",
    ref: `https://api.smartrecruiters.com/v1/companies/Acme/postings/744000000${String(
      index
    ).padStart(3, "0")}`,
  };
}

/**
 * Detail fixture for the one posting this test asserts on. The company
 * description contains a script tag and the job description contains HTML, so
 * normalization must sanitize while keeping readable text.
 */
function makeDetail(index: number): Record<string, unknown> {
  const isFocusPosting = index === 100;
  return {
    ...makePosting(index),
    postingUrl: `https://jobs.smartrecruiters.com/Acme/744000000${String(
      index
    ).padStart(3, "0")}-engineer-${index}`,
    applyUrl: `https://jobs.smartrecruiters.com/Acme/744000000${String(
      index
    ).padStart(3, "0")}-engineer-${index}?oga=true`,
    jobAd: {
      sections: {
        companyDescription: {
          title: "Company Description",
          text: isFocusPosting
            ? "<p>Acme builds things.</p><script>alert('xss')</script>"
            : "<p>Acme builds things.</p>",
        },
        jobDescription: {
          title: "Job Description",
          text: isFocusPosting
            ? "<p>Build <strong>reliable</strong> APIs.</p>"
            : "<p>Build reliable APIs.</p>",
        },
        qualifications: {
          title: "Qualifications",
          text: "<ul><li>3+ years of TypeScript</li></ul>",
        },
        additionalInformation: {
          title: "Additional Information",
          text: "<p>Remote friendly.</p>",
        },
      },
    },
    location: isFocusPosting
      ? {
          city: "Bengaluru",
          region: "Karnataka",
          country: "in",
          countryName: "India",
          remote: true,
          hybrid: false,
          fullLocation: "Bengaluru, Karnataka, India",
        }
      : makePosting(index).location,
  };
}

describe("SmartRecruiters connector", () => {
  it("validates a company with live postings", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      expect(new URL(String(input)).hostname).toBe("api.smartrecruiters.com");
      return jsonResponse({
        offset: 0,
        limit: 1,
        totalFound: 412,
        content: [{ id: "744000000001", name: "Engineer" }],
      });
    });

    const result = await smartRecruitersConnector.validate(
      makeConfig({ fetchImpl: fetchImpl as unknown as typeof fetch })
    );

    expect(result.valid).toBe(true);
    expect(result.normalizedIdentifier).toBe("Acme");
    expect(result.normalizedBaseUrl).toBe(
      "https://jobs.smartrecruiters.com/Acme"
    );

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const calledUrl = new URL(String(fetchImpl.mock.calls[0][0]));
    expect(calledUrl.hostname).toBe("api.smartrecruiters.com");
    expect(calledUrl.pathname).toBe("/v1/companies/Acme/postings");
    expect(calledUrl.searchParams.get("limit")).toBe("1");
    expect(calledUrl.searchParams.get("offset")).toBe("0");
  });

  it("rejects HTTP 200 + totalFound:0 for an unverified slug", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        offset: 0,
        limit: 1,
        totalFound: 0,
        content: [],
      })
    );

    const result = await smartRecruitersConnector.validate(
      makeConfig({ fetchImpl: fetchImpl as unknown as typeof fetch })
    );

    expect(result.valid).toBe(false);
    expect(result.errorCode).toBe("NOT_FOUND");
    expect(result.errorMessage).toContain("totalFound:0");
  });

  it("accepts HTTP 200 + totalFound:0 only when the slug is sheet-verified", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        offset: 0,
        limit: 1,
        totalFound: 0,
        content: [],
      })
    );

    const result = await smartRecruitersConnector.validate(
      makeConfig({
        fetchImpl: fetchImpl as unknown as typeof fetch,
        config: { verifiedFromDataset: true },
      })
    );

    expect(result.valid).toBe(true);
    expect(result.normalizedIdentifier).toBe("Acme");
    expect(result.warnings?.[0]).toContain("verifiedFromDataset");

    const unverifiedResult = await smartRecruitersConnector.validate(
      makeConfig({
        fetchImpl: fetchImpl as unknown as typeof fetch,
        config: { verifiedFromDataset: "true" },
      })
    );
    expect(unverifiedResult.valid).toBe(false);
    expect(unverifiedResult.errorCode).toBe("NOT_FOUND");
  });

  it("paginates over totalFound, falls back to detail endpoints, and normalizes fields", async () => {
    const postings = Array.from({ length: 101 }, (_, index) => makePosting(index));
    const listOffsets: number[] = [];
    const detailIds: string[] = [];

    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));

      if (url.hostname !== "api.smartrecruiters.com") {
        throw new Error(`Unexpected host: ${url.hostname}`);
      }

      const segments = url.pathname.split("/").filter(Boolean);
      // /v1/companies/Acme/postings/<id>
      if (segments.length === 5) {
        const postingId = decodeURIComponent(segments[4]);
        detailIds.push(postingId);
        const index = Number(postingId.slice(-3));
        return jsonResponse(makeDetail(index));
      }

      const offset = Number(url.searchParams.get("offset") ?? "0");
      listOffsets.push(offset);
      const limit = Number(url.searchParams.get("limit") ?? "100");
      return jsonResponse({
        offset,
        limit,
        totalFound: postings.length,
        content: postings.slice(offset, offset + limit),
      });
    });

    const config = makeConfig({
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const batch = await smartRecruitersConnector.fetch(config);

    expect(batch.isCompleteSnapshot).toBe(true);
    expect(batch.jobs).toHaveLength(101);
    expect(batch.nextCursor).toBeUndefined();
    expect(batch.notModified).toBeUndefined();

    // 101 postings / page size 100 -> two list requests (offsets 0 and 100).
    expect(listOffsets).toEqual([0, 100]);
    // The list payload carries no descriptions, so every posting needs detail.
    expect(detailIds).toHaveLength(101);
    expect(detailIds).toContain("744000000100");
    expect(fetchImpl).toHaveBeenCalledTimes(103);

    const jobs = smartRecruitersConnector.normalize(batch.jobs, config);
    expect(jobs).toHaveLength(101);

    const focusJob = jobs.find((job) => job.externalId === "744000000100");
    expect(focusJob).toBeDefined();
    if (!focusJob) throw new Error("expected focus job to be normalized");

    expect(focusJob.title).toBe("Engineer 100");
    // companyName always comes from the source config, never the scraped payload.
    expect(focusJob.companyName).toBe("Acme Corp");
    expect(focusJob.descriptionText).toContain("Acme builds things.");
    expect(focusJob.descriptionText).toContain("Build reliable APIs.");
    expect(focusJob.descriptionText).toContain("3+ years of TypeScript");
    expect(focusJob.descriptionText).toContain("Remote friendly.");
    expect(focusJob.descriptionHtmlSanitized).not.toContain("<script");
    expect(focusJob.descriptionHtmlSanitized).toContain("<strong>reliable</strong>");
    expect(focusJob.locationText).toBe("Bengaluru, Karnataka, India");
    expect(focusJob.countryCode).toBe("IN");
    expect(focusJob.workplaceType).toBe("remote");
    expect(focusJob.employmentType).toBe("Full-time");
    expect(focusJob.employerPostedAt).toBe("2026-11-20T08:00:00.000Z");
    expect(focusJob.sourceUpdatedAt).toBe("2026-11-20T08:00:00.000Z");
    expect(focusJob.canonicalUrl).toBe(
      "https://jobs.smartrecruiters.com/Acme/744000000100-engineer-100"
    );
    expect(focusJob.applyUrl).toContain(
      "https://jobs.smartrecruiters.com/Acme/744000000100-engineer-100"
    );
    expect(focusJob.salaryMin).toBeNull();
    expect(focusJob.salaryMax).toBeNull();
    expect(focusJob.salaryCurrency).toBeNull();
    expect(focusJob.salaryPeriod).toBeNull();
    expect(focusJob.salarySourceType).toBeNull();
    expect(focusJob.rawMetadata).toMatchObject({
      sourceType: "smartrecruiters",
      companyIdentifier: "Acme",
      refNumber: "REF-100",
      uuid: "uuid-100",
      visibility: "PUBLIC",
      remote: true,
      hybrid: false,
    });
  });

  it("keeps a listing when its detail request fails", async () => {
    const posting = makePosting(1);

    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const segments = url.pathname.split("/").filter(Boolean);
      if (segments.length === 5) {
        return new Response("not found", { status: 404 });
      }
      return jsonResponse({
        offset: 0,
        limit: 100,
        totalFound: 1,
        content: [posting],
      });
    });

    const config = makeConfig({
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const batch = await smartRecruitersConnector.fetch(config);
    expect(batch.jobs).toHaveLength(1);
    expect(batch.isCompleteSnapshot).toBe(true);

    const jobs = smartRecruitersConnector.normalize(batch.jobs, config);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].descriptionText).toBe("");
    expect(jobs[0].rawMetadata.detailFetchError).toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("rejects non-SmartRecruiters hosts when parsing identifiers", () => {
    expect(() =>
      parseSmartRecruitersCompanySlug("https://evil.example.com/Acme")
    ).toThrowError(ConnectorError);
    expect(() =>
      parseSmartRecruitersCompanySlug("not a slug")
    ).toThrowError(ConnectorError);

    expect(parseSmartRecruitersCompanySlug("Acme")).toBe("Acme");
    expect(
      parseSmartRecruitersCompanySlug(
        "https://api.smartrecruiters.com/v1/companies/Acme/postings?limit=100"
      )
    ).toBe("Acme");
  });
});
