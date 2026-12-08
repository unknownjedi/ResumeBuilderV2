import { describe, expect, it } from "vitest";
import {
  RequestBodyTooLargeError,
  readBodyBytes,
  readBodyFormData,
  readBodyText,
} from "@/app/api/_request-body";
import { resolveNavItem } from "@/components/shell/nav-items";
import { normalizePaletteJobResults } from "@/components/shell/command-palette-jobs";
import { createTestDatabase } from "@/server/db/client";
import { ingestManualJob, searchJobs } from "@/server/services/jobs";

describe("fix-ui: request body caps", () => {
  it("reads a body under the limit", async () => {
    const req = new Request("http://localhost/api/test", {
      method: "POST",
      body: JSON.stringify({ hello: "world" }),
    });
    await expect(readBodyText(req, 1024)).resolves.toBe(
      '{"hello":"world"}'
    );
  });

  it("rejects a streamed body over the limit without buffering it all", async () => {
    const req = new Request("http://localhost/api/test", {
      method: "POST",
      body: "x".repeat(2048),
    });
    await expect(readBodyBytes(req, 128)).rejects.toBeInstanceOf(
      RequestBodyTooLargeError
    );
  });

  it("rejects from Content-Length before reading", async () => {
    const req = new Request("http://localhost/api/test", {
      method: "POST",
      body: "x".repeat(64),
      headers: { "content-length": "999999" },
    });
    await expect(readBodyBytes(req, 256)).rejects.toBeInstanceOf(
      RequestBodyTooLargeError
    );
  });

  it("re-parses multipart form data within the cap", async () => {
    const form = new FormData();
    form.set("file", new File(["a,b\n1,2"], "sources.csv", { type: "text/csv" }));
    const req = new Request("http://localhost/api/test", {
      method: "POST",
      body: form,
    });
    const parsed = await readBodyFormData(req, 64 * 1024);
    const file = parsed.get("file");
    expect(file).toBeInstanceOf(File);
    await expect((file as File).text()).resolves.toBe("a,b\n1,2");
  });
});

describe("fix-ui: navigation resolution", () => {
  it("highlights Discover for job detail routes instead of Overview", () => {
    expect(resolveNavItem("/jobs/abc")).toMatchObject({
      href: "/discover",
      label: "Job details",
    });
    expect(resolveNavItem("/jobs")).toMatchObject({ href: "/discover" });
  });

  it("keeps other routes mapped to their own sections", () => {
    expect(resolveNavItem("/")).toMatchObject({ href: "/" });
    expect(resolveNavItem("/applications")).toMatchObject({
      href: "/applications",
    });
    expect(resolveNavItem("/resumes/xyz")).toMatchObject({
      href: "/resumes",
    });
  });
});

describe("fix-ui: command palette job results", () => {
  it("normalizes companyName from the jobs API", () => {
    const results = normalizePaletteJobResults({
      ok: true,
      items: [
        {
          id: "job-1",
          title: "Backend Engineer",
          companyName: "Acme",
          locationText: "Remote",
        },
      ],
    });
    expect(results).toEqual([
      {
        id: "job-1",
        title: "Backend Engineer",
        company: "Acme",
        location: "Remote",
      },
    ]);
  });
});

describe("fix-ui: unknown posting-date filter", () => {
  it("returns only jobs with no employer posted date", async () => {
    const { db, sqlite, cleanup } = createTestDatabase();
    try {
      await ingestManualJob(
        {
          title: "Dated Role",
          companyName: "Dated Co",
          descriptionText: "Build services.",
          url: "https://dated.example/jobs/1",
          employerPostedAt: "2026-01-02T00:00:00.000Z",
        },
        db,
        sqlite
      );
      await ingestManualJob(
        {
          title: "Undated Role",
          companyName: "Undated Co",
          descriptionText: "Build services.",
          url: "https://undated.example/jobs/1",
        },
        db,
        sqlite
      );

      const unknown = searchJobs({ postedUnknown: true }, db, sqlite);
      expect(unknown.items.map((item) => item.title)).toEqual([
        "Undated Role",
      ]);
      const known = searchJobs(
        { postedSince: "2026-01-01T00:00:00.000Z" },
        db,
        sqlite
      );
      expect(known.items.map((item) => item.title)).toEqual(["Dated Role"]);
    } finally {
      cleanup();
    }
  });
});
