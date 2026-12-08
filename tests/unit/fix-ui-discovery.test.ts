import { describe, expect, it } from "vitest";
import {
  PRIMARY_NAV_ITEMS,
  isNavItemActive,
  resolveNavItem,
} from "@/components/shell/nav-items";
import { notificationHref } from "@/components/shell/notification-links";
import { normalizePaletteJobResults } from "@/components/shell/command-palette-jobs";
import {
  buildEventsPath,
  shouldRequestResync,
} from "@/components/shell/live-cursor";
import {
  buildJobsSearchQuery,
  buildManualImportPayload,
} from "@/features/job-discovery/query";
import { normalizeSourceTestResponse } from "@/features/job-sources/api";
import {
  RequestBodyTooLargeError,
  bodyTooLargeResponse,
  readBodyBytes,
} from "@/app/api/_request-body";

const DISCOVER = PRIMARY_NAV_ITEMS[1];

describe("BUG-061 nav resolution for job detail routes", () => {
  it("maps /jobs/<id> to the Discover section instead of Overview", () => {
    const item = resolveNavItem("/jobs/job-123");
    expect(item.href).toBe("/discover");
    expect(item.label).toBe("Job details");
  });

  it("keeps the root path on Overview", () => {
    expect(resolveNavItem("/").href).toBe("/");
  });

  it("highlights Discover for job detail routes", () => {
    expect(isNavItemActive(DISCOVER, "/jobs/job-123")).toBe(true);
    expect(isNavItemActive(DISCOVER, "/discover")).toBe(true);
    expect(isNavItemActive(DISCOVER, "/")).toBe(false);
  });

  it("does not false-positive on lookalike prefixes", () => {
    expect(resolveNavItem("/jobsomething").href).toBe("/");
    expect(isNavItemActive(DISCOVER, "/jobsomething")).toBe(false);
  });
});

describe("BUG-058 notification links use the real application route", () => {
  it("opens the pipeline with an applicationId query param", () => {
    expect(
      notificationHref({ kind: "interview_scheduled", resourceId: "app 1" })
    ).toBe("/applications?applicationId=app%201");
    expect(
      notificationHref({ kind: "offer_deadline", resourceId: "app-2" })
    ).toBe("/applications?applicationId=app-2");
  });

  it("keeps job, source, and digest destinations", () => {
    expect(notificationHref({ kind: "new_job_match", resourceId: "job-9" })).toBe(
      "/jobs/job-9"
    );
    expect(notificationHref({ kind: "source_failure", resourceId: "s1" })).toBe(
      "/settings?tab=sources"
    );
    expect(notificationHref({ kind: "digest", resourceId: null })).toBe("/");
  });

  it("falls back to the pipeline list without a resource id", () => {
    expect(
      notificationHref({ kind: "due_followup", resourceId: null })
    ).toBe("/applications");
  });
});

describe("BUG-151 command palette job result normalization", () => {
  it("accepts the API's companyName field", () => {
    const results = normalizePaletteJobResults({
      items: [
        {
          id: "j1",
          title: "Staff Engineer",
          companyName: "Acme",
          locationText: "Remote",
        },
        { id: "j2", title: "Backend Engineer", company: "Beta" },
      ],
    });
    expect(results).toHaveLength(2);
    expect(results[0]).toEqual({
      id: "j1",
      title: "Staff Engineer",
      company: "Acme",
      location: "Remote",
    });
    expect(results[1].company).toBe("Beta");
  });

  it("accepts a bare array and drops unusable rows", () => {
    const results = normalizePaletteJobResults([
      { id: "j1", title: "Role", companyName: "Co" },
      { id: "j2", title: "No company" },
      null,
    ]);
    expect(results.map((r) => r.id)).toEqual(["j1"]);
  });

  it("respects the result limit", () => {
    const items = Array.from({ length: 10 }, (_, i) => ({
      id: `j${i}`,
      title: `Role ${i}`,
      companyName: "Co",
    }));
    expect(normalizePaletteJobResults({ items }, 3)).toHaveLength(3);
  });
});

describe("BUG-059/063 live event cursor recovery", () => {
  it("resumes a fresh leader from its last seen cursor", () => {
    expect(buildEventsPath(42)).toBe("/api/events?lastEventId=42");
    expect(buildEventsPath(null)).toBe("/api/events");
  });

  it("detects a takeover gap when the ready cursor is newer", () => {
    expect(shouldRequestResync(10, 15)).toBe(true);
    expect(shouldRequestResync(15, 15)).toBe(false);
    expect(shouldRequestResync(null, 15)).toBe(false);
  });
});

describe("BUG-034 posted-date filter query building", () => {
  const now = Date.parse("2026-06-01T00:00:00.000Z");

  it("translates relative windows into postedSince", () => {
    const qs = buildJobsSearchQuery({ postedDate: "7d" }, now);
    expect(qs.get("postedSince")).toBe("2026-05-25T00:00:00.000Z");
    expect(qs.get("postedUnknown")).toBeNull();
  });

  it("keeps known_only as the epoch lower bound", () => {
    const qs = buildJobsSearchQuery({ postedDate: "known_only" }, now);
    expect(qs.get("postedSince")).toBe("1970-01-01T00:00:00.000Z");
    expect(qs.get("postedUnknown")).toBeNull();
  });

  it("sends an explicit postedUnknown flag instead of dropping the filter", () => {
    const qs = buildJobsSearchQuery({ postedDate: "unknown_only" }, now);
    expect(qs.get("postedUnknown")).toBe("1");
    expect(qs.get("postedSince")).toBeNull();
  });

  it("omits posting-date params for the default any filter", () => {
    const qs = buildJobsSearchQuery({ postedDate: "any" }, now);
    expect(qs.get("postedSince")).toBeNull();
    expect(qs.get("postedUnknown")).toBeNull();
  });
});

describe("BUG-033 preview metadata survives manual import", () => {
  it("sends previewed posted date, salary, canonical and apply URLs", () => {
    const payload = buildManualImportPayload({
      url: "https://jobs.example.com/1",
      descriptionText: "Pasted JD",
      title: "Engineer",
      companyName: "Acme",
      employerPostedAt: "2026-05-20T00:00:00.000Z",
      salaryMin: 120000,
      salaryMax: 160000,
      salaryCurrency: "usd",
      salaryPeriod: "year",
      canonicalUrl: "https://jobs.example.com/jobs/1",
      applyUrl: "https://apply.example.com/1",
      searchProfileId: "sp-1",
    });
    expect(payload.employerPostedAt).toBe("2026-05-20T00:00:00.000Z");
    expect(payload.salaryMin).toBe(120000);
    expect(payload.salaryMax).toBe(160000);
    expect(payload.salaryCurrency).toBe("usd");
    expect(payload.salaryPeriod).toBe("year");
    expect(payload.canonicalUrl).toBe("https://jobs.example.com/jobs/1");
    expect(payload.applyUrl).toBe("https://apply.example.com/1");
    expect(payload.url).toBe("https://jobs.example.com/1");
    expect(payload.searchProfileId).toBe("sp-1");
  });

  it("omits empty/unspecified values but keeps partial salary bounds", () => {
    const payload = buildManualImportPayload({
      title: "Engineer",
      workplaceType: "unspecified",
      salaryMin: 90000,
      salaryPeriod: null,
    });
    expect("workplaceType" in payload).toBe(false);
    expect("canonicalUrl" in payload).toBe(false);
    expect(payload.salaryMin).toBe(90000);
    expect("salaryMax" in payload).toBe(false);
  });
});

describe("BUG-174 source test diagnostics", () => {
  it("reads root-level service diagnostics", () => {
    const result = normalizeSourceTestResponse("s1", true, {
      ok: true,
      valid: false,
      message: "HTTP 403 from the careers page.",
      errorCode: "FETCH_FORBIDDEN",
      sampleCount: 0,
      jobCount: 0,
      fetchedCount: 0,
      detectedFormat: "greenhouse",
      format: "greenhouse",
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("403");
    expect(result.errorCode).toBe("FETCH_FORBIDDEN");
    expect(result.sampleCount).toBe(0);
    expect(result.detectedFormat).toBe("greenhouse");
  });

  it("falls back to validation diagnostics and job/fetched counts", () => {
    const result = normalizeSourceTestResponse("s2", true, {
      valid: true,
      fetchedCount: 12,
      validation: { valid: true, errorCode: null, format: "json_feed" },
    });
    expect(result.ok).toBe(true);
    expect(result.sampleCount).toBe(12);
    expect(result.detectedFormat).toBe("json_feed");
  });

  it("reads a nested result envelope", () => {
    const result = normalizeSourceTestResponse("s3", true, {
      result: {
        valid: true,
        message: "3 listings",
        jobCount: 3,
        detectedFormat: "rss",
      },
    });
    expect(result.message).toBe("3 listings");
    expect(result.sampleCount).toBe(3);
    expect(result.detectedFormat).toBe("rss");
  });
});

describe("BUG-066 bounded request bodies", () => {
  it("rejects a declared oversized Content-Length before reading", async () => {
    const request = new Request("http://localhost/api/restore", {
      method: "POST",
      headers: { "content-length": String(64) },
      body: new Uint8Array(8),
    });
    await expect(readBodyBytes(request, 32)).rejects.toBeInstanceOf(
      RequestBodyTooLargeError
    );
  });

  it("caps streamed bodies that do not declare a size", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(20));
        controller.enqueue(new Uint8Array(20));
        controller.close();
      },
    });
    const request = new Request("http://localhost/api/restore", {
      method: "POST",
      body: stream,
      ...({ duplex: "half" } as RequestInit),
    });
    await expect(readBodyBytes(request, 32)).rejects.toBeInstanceOf(
      RequestBodyTooLargeError
    );
  });

  it("reads a body within the limit", async () => {
    const request = new Request("http://localhost/api/restore", {
      method: "POST",
      body: new TextEncoder().encode("hello"),
    });
    const bytes = await readBodyBytes(request, 32);
    expect(new TextDecoder().decode(bytes)).toBe("hello");
  });

  it("returns a 413 payload for oversized bodies", async () => {
    const response = bodyTooLargeResponse(1024);
    expect(response.status).toBe(413);
    const body = (await response.json()) as {
      ok: boolean;
      error: { code: string };
    };
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("PAYLOAD_TOO_LARGE");
  });
});
