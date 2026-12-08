import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import {
  careerPersonas,
  jobRequirements,
  jobSources,
  jobs,
  searchProfiles,
  userJobStates,
} from "@/server/db/schema/index";
import type { DnsLookupFn } from "@/server/security/ssrf";
import {
  fetchAdzunaSearch,
  parseAdzunaResults,
  type AdzunaCredentials,
} from "@/server/connectors/adzuna";
import {
  normalizeJsonFeedItem,
  parseJsonFeedDocument,
} from "@/server/connectors/json-feed";
import {
  normalizeRssFeedItem,
  parseRssFeed,
} from "@/server/connectors/rss-feed";
import { createExclusion } from "@/server/services/exclusions";
import { runActiveJobDiscoveryScan } from "@/server/services/discovery";
import { searchJobs } from "@/server/services/jobs";
import { getSkillGapReport } from "@/server/services/skill-gap";
import {
  createWatchlistEntry,
  deleteWatchlistEntry,
  listWatchlist,
  normalizeWatchlistCompanyName,
  updateWatchlistEntry,
} from "@/server/services/watchlist";
import {
  buildCaptureBookmarklet,
  buildDiscoverCapturePath,
  buildDiscoverCaptureUrl,
} from "@/features/job-discovery/capture";

const PUBLIC_DNS_LOOKUP: DnsLookupFn = async () => [
  { address: "104.18.10.20", family: 4 },
];

const ENGLISH_JD = `
About the role
We are looking for a backend engineer to join our product team. You will build
and maintain web services using TypeScript, Node.js, and SQLite. You will work
with product managers and designers to ship reliable features that customers use
every day. Experience with cloud infrastructure, testing, and observability is a
plus. This is a fully remote role open to candidates in India.
`;

const RSS_FIXTURE = `<?xml version="1.0"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>Acme Engineering</title>
    <link>https://acme.example/careers</link>
    <item>
      <title>Senior Backend Engineer</title>
      <link>https://acme.example/jobs/123?utm_source=rss</link>
      <guid>acme-123</guid>
      <description><![CDATA[<p>Build APIs in TypeScript. Remote in India.</p>]]></description>
      <pubDate>Wed, 25 Nov 2026 08:00:00 GMT</pubDate>
      <category>Remote</category>
    </item>
  </channel>
</rss>`;

const ATOM_FIXTURE = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Beta Systems Jobs</title>
  <link href="https://beta.example/careers" rel="alternate" />
  <entry>
    <title>Platform Engineer</title>
    <id>tag:beta.example,2026:job-9</id>
    <link href="https://beta.example/jobs/9" rel="alternate" />
    <summary>Run Kubernetes and Go services for a global platform.</summary>
    <updated>2026-11-26T10:00:00Z</updated>
  </entry>
</feed>`;

describe("career ops discovery precision", () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  function setupDb() {
    const { db, sqlite, cleanup } = createTestDatabase();
    cleanups.push(cleanup);
    return { db, sqlite };
  }

  function insertProfile(
    db: ReturnType<typeof createTestDatabase>["db"],
    overrides?: {
      targetTitles?: string[];
      locations?: string[];
      allowedSeniorities?: string[];
    }
  ) {
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    db.insert(searchProfiles)
      .values({
        id,
        name: "Test Search",
        targetTitlesJson: JSON.stringify(overrides?.targetTitles ?? ["Backend Engineer"]),
        allowedSenioritiesJson: JSON.stringify(
          overrides?.allowedSeniorities ?? ["sde2", "sde3", "senior_sde"]
        ),
        seniorityHardFilter: true,
        treatUnspecifiedSeniorityAs: "allow_soft_review",
        locationsJson: JSON.stringify(overrides?.locations ?? ["Remote"]),
        workplaceTypesJson: JSON.stringify(["remote", "hybrid", "onsite"]),
        enabled: true,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    return id;
  }

  it("parses RSS 2.0 and Atom feeds into normalized jobs", () => {
    const rss = parseRssFeed(RSS_FIXTURE);
    expect(rss.format).toBe("rss");
    expect(rss.feedTitle).toBe("Acme Engineering");
    expect(rss.items).toHaveLength(1);

    const rssJob = normalizeRssFeedItem(rss.items[0], {
      sourceType: "rss_feed",
      baseUrl: "https://acme.example/rss",
      companyName: "Acme",
    });
    expect(rssJob.externalId).toBe("rss:acme-123");
    expect(rssJob.title).toBe("Senior Backend Engineer");
    expect(rssJob.descriptionText).toContain("Build APIs in TypeScript");
    expect(rssJob.locationText).toBe("Remote");
    expect(rssJob.workplaceType).toBe("remote");
    expect(rssJob.canonicalUrl).toBe("https://acme.example/jobs/123");
    expect(rssJob.employerPostedAt).toBe("2026-11-25T08:00:00.000Z");

    const atom = parseRssFeed(ATOM_FIXTURE);
    expect(atom.format).toBe("atom");
    expect(atom.feedTitle).toBe("Beta Systems Jobs");
    const atomJob = normalizeRssFeedItem(atom.items[0], {
      sourceType: "rss_feed",
      baseUrl: "https://beta.example/feed",
      companyName: "Beta Systems",
    });
    expect(atomJob.title).toBe("Platform Engineer");
    expect(atomJob.canonicalUrl).toBe("https://beta.example/jobs/9");
    expect(atomJob.employerPostedAt).toBe("2026-11-26T10:00:00.000Z");
  });

  it("rejects non-feed documents clearly", () => {
    expect(() => parseRssFeed("<html><body>Not a feed</body></html>")).toThrow(
      /did not return an RSS 2.0 feed/i
    );
  });

  it("parses JSON feeds from arrays and { jobs } objects", () => {
    const arrayDoc = parseJsonFeedDocument(
      JSON.stringify([
        {
          title: "Full Stack Engineer",
          company_name: "Gamma",
          url: "https://gamma.example/jobs/1",
          content: "<p>React and Node.js. Remote.</p>",
          location: "Remote, India",
          posted_at: "2026-11-24",
          salary_min: 1200000,
          salary_max: 1800000,
          salary_currency: "inr",
        },
      ])
    );
    const job = normalizeJsonFeedItem(arrayDoc[0], {
      sourceType: "json_feed",
      baseUrl: "https://gamma.example/jobs.json",
    });
    expect(job.companyName).toBe("Gamma");
    expect(job.descriptionText).toContain("React and Node.js");
    expect(job.countryCode).toBe("IN");
    expect(job.workplaceType).toBe("remote");
    expect(job.salaryMin).toBe(1200000);
    expect(job.salaryMax).toBe(1800000);
    expect(job.salaryCurrency).toBe("INR");
    expect(job.salarySourceType).toBe("employer_disclosed");

    const objectDoc = parseJsonFeedDocument(
      JSON.stringify({ jobs: [{ title: "SRE", company: "Delta", description: "SLOs" }] })
    );
    expect(objectDoc).toHaveLength(1);
    expect(() => parseJsonFeedDocument(JSON.stringify({ nope: true }))).toThrow(
      /did not return a JSON job feed/i
    );
  });

  it("normalizes Adzuna results and uses SSRF-safe mocked fetch", async () => {
    const credentials: AdzunaCredentials = {
      appId: "app-id",
      appKey: "app-key",
      country: "in",
    };
    const candidates = parseAdzunaResults(
      {
        results: [
          {
            id: 987,
            title: "Backend Engineer",
            company: { display_name: "Epsilon" },
            location: { display_name: "Bengaluru, India" },
            description: "Build distributed systems with Go and SQLite.",
            redirect_url: "https://epsilon.example/jobs/987",
            created: "2026-11-20T09:00:00Z",
            salary_min: 2000000,
            salary_max: 3000000,
            contract_time: "full_time",
            category: { label: "IT Jobs" },
          },
        ],
      },
      "in"
    );
    expect(candidates).toHaveLength(1);
    expect(candidates[0].externalId).toBe("adzuna:987");
    expect(candidates[0].companyName).toBe("Epsilon");
    expect(candidates[0].countryCode).toBe("IN");
    expect(candidates[0].salaryCurrency).toBe("INR");
    expect(candidates[0].salaryPeriod).toBe("year");

    let requestedUrl = "";
    const mockFetch: typeof fetch = async (input) => {
      requestedUrl = typeof input === "string" ? input : input.toString();
      return new Response(
        JSON.stringify({
          results: [
            {
              id: 1,
              title: "Data Engineer",
              company: { display_name: "Zeta" },
              description: "Pipelines and warehouses.",
              redirect_url: "https://zeta.example/jobs/1",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    };

    const result = await fetchAdzunaSearch(credentials, {
      what: "Backend Engineer",
      where: "India",
      fetchImpl: mockFetch,
      lookup: PUBLIC_DNS_LOOKUP,
    });
    expect(result.candidates).toHaveLength(1);
    expect(requestedUrl).toContain("/v1/api/jobs/in/search/1");
    expect(requestedUrl).toContain("what=Backend+Engineer");
    expect(requestedUrl).toContain("app_id=app-id");
  });

  it("drops excluded jobs before import and assigns language during discovery", async () => {
    const { db, sqlite } = setupDb();
    const now = "2026-11-27T10:00:00.000Z";
    const personaId = crypto.randomUUID();
    db.insert(careerPersonas)
      .values({
        id: personaId,
        slug: "backend",
        name: "Backend",
        isDefault: true,
        targetRoleFocus: "Backend Engineer",
        enabled: true,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    const profileId = insertProfile(db);
    db.update(searchProfiles)
      .set({ personaId })
      .where(eq(searchProfiles.id, profileId))
      .run();
    createExclusion(profileId, { kind: "keyword", value: "security clearance" }, db);

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://remotive.com/api/remote-jobs")) {
        return new Response(
          JSON.stringify({
            jobs: [
              {
                id: 2001,
                url: "https://remotive.com/remote-jobs/software-dev/backend-ok",
                title: "Backend Engineer II",
                company_name: "Good Co",
                candidate_required_location: "Remote",
                job_type: "full_time",
                publication_date: "2026-11-26T08:00:00Z",
                tags: ["TypeScript"],
                description: `<p>${ENGLISH_JD.replace(/\n/g, " ")}</p>`,
              },
              {
                id: 2002,
                url: "https://remotive.com/remote-jobs/software-dev/backend-clearance",
                title: "Backend Engineer II",
                company_name: "Cleared Co",
                candidate_required_location: "Remote",
                job_type: "full_time",
                publication_date: "2026-11-26T08:00:00Z",
                tags: ["TypeScript"],
                description: `<p>${ENGLISH_JD.replace(/\n/g, " ")} Must hold an active security clearance.</p>`,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.startsWith("https://www.arbeitnow.com/api/job-board-api")) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.startsWith("https://remoteok.com/api")) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      // Company career-page resolution probes: no live board in this test.
      return new Response("", { status: 404 });
    };

    const result = await runActiveJobDiscoveryScan({
      db,
      sqlite,
      searchProfileId: profileId,
      fetchFn: mockFetch,
      lookup: PUBLIC_DNS_LOOKUP,
    });

    expect(result.summary.jobsDiscoveredCount).toBe(1);
    const skipped = result.scan.summary.skippedReasons as
      | Record<string, number>
      | undefined;
    expect(skipped?.excludedRule).toBe(1);

    const rows = db.select().from(jobs).all();
    expect(rows).toHaveLength(1);
    expect(rows[0].title).toBe("Backend Engineer II");
    expect(rows[0].companyName).toBe("Good Co");
    expect(rows[0].language).toBe("en");

    const list = searchJobs({ searchProfileId: profileId }, db, sqlite);
    expect(list.items).toHaveLength(1);
  });

  it("keeps explicitly saved jobs visible even when a rule matches", () => {
    const { db, sqlite } = setupDb();
    const profileId = insertProfile(db);
    createExclusion(profileId, { kind: "company", value: "Noisy Corp" }, db);
    const ts = new Date().toISOString();
    sqlite
      .prepare(
        `INSERT INTO jobs (id, company_name, title, description_text, description_hash, first_seen_at, last_seen_at, last_verified_at, created_at, updated_at, language)
         VALUES ('job-saved', 'Noisy Corp', 'Backend Engineer', 'Saved anyway', 'hash-saved', ?, ?, ?, ?, ?, 'en')`
      )
      .run(ts, ts, ts, ts, ts);
    sqlite
      .prepare(
        `INSERT INTO jobs (id, company_name, title, description_text, description_hash, first_seen_at, last_seen_at, last_verified_at, created_at, updated_at, language)
         VALUES ('job-hidden', 'Noisy Corp', 'Backend Engineer', 'Hidden', 'hash-hidden', ?, ?, ?, ?, ?, 'en')`
      )
      .run(ts, ts, ts, ts, ts);
    db.insert(userJobStates)
      .values({
        id: crypto.randomUUID(),
        jobId: "job-saved",
        searchProfileId: profileId,
        discoveryState: "saved",
        createdAt: ts,
        updatedAt: ts,
      })
      .run();

    const result = searchJobs(
      { searchProfileId: profileId, discoveryState: "all" },
      db,
      sqlite
    );
    expect(result.items.map((item) => item.id)).toEqual(["job-saved"]);
  });

  it("computes skill gaps and covered skills from requirements", () => {
    const { db, sqlite } = setupDb();
    const profileId = insertProfile(db);
    const ts = new Date().toISOString();

    // Cover React through the candidate skills table.
    sqlite
      .prepare(
        `INSERT INTO skills (id, canonical_name, normalized_key, aliases_json, verification_status, created_at, updated_at)
         VALUES ('skill-react', 'React', 'react', '[]', 'verified', ?, ?)`
      )
      .run(ts, ts);

    sqlite
      .prepare(
        `INSERT INTO jobs (id, company_name, title, description_text, description_hash, first_seen_at, last_seen_at, last_verified_at, created_at, updated_at, status)
         VALUES ('job-gap-1', 'Acme', 'Backend Engineer', 'Build APIs', 'hash-a', ?, ?, ?, ?, ?, 'open')`
      )
      .run(ts, ts, ts, ts, ts);
    sqlite
      .prepare(
        `INSERT INTO jobs (id, company_name, title, description_text, description_hash, first_seen_at, last_seen_at, last_verified_at, created_at, updated_at, status)
         VALUES ('job-gap-2', 'Beta', 'Backend Engineer', 'Build APIs', 'hash-b', ?, ?, ?, ?, ?, 'open')`
      )
      .run(ts, ts, ts, ts, ts);

    const requirementRows = [
      ["req-1", "job-gap-1", "react", "React", "must_have"],
      ["req-2", "job-gap-1", "kubernetes", "Kubernetes", "must_have"],
      ["req-3", "job-gap-2", "kubernetes", "Kubernetes", "preferred"],
      ["req-4", "job-gap-2", "graphql", "GraphQL", "preferred"],
    ] as const;
    for (const [id, jobId, key, text, priority] of requirementRows) {
      db.insert(jobRequirements)
        .values({
          id,
          jobId,
          requirementKey: key,
          requirementText: text,
          normalizedSkill: key,
          category: "skill",
          priority,
          analysisVersion: "test",
          stableSignature: id,
          sortOrder: 0,
          createdAt: ts,
          updatedAt: ts,
        })
        .run();
    }

    const report = getSkillGapReport(profileId, db);
    expect(report.totalJobsConsidered).toBe(2);
    expect(report.jobSource).toBe("title_fallback");
    expect(report.coveredSkills.map((s) => s.skill)).toContain("react");
    const kubernetes = report.gaps.find((gap) => gap.skill === "kubernetes");
    expect(kubernetes?.count).toBe(2);
    expect(kubernetes?.weightedScore).toBe(5);
    expect(kubernetes?.sampleJobTitles).toHaveLength(2);
    expect(report.learnNext[0].skill).toBe("kubernetes");
  });

  it("normalizes watchlist companies and supports CRUD without touching sources", () => {
    const { db } = setupDb();
    expect(normalizeWatchlistCompanyName("Acme Corp, Inc.")).toBe("acme");

    const created = createWatchlistEntry(
      { companyName: "Acme Corp, Inc.", website: "https://acme.example/careers" },
      db
    );
    expect(created.status).toBe("pending");
    expect(created.normalizedCompanyName).toBe("acme");
    expect(created.autoScan).toBe(true);

    const duplicate = createWatchlistEntry({ companyName: "ACME" }, db);
    expect(duplicate.id).toBe(created.id);

    const updated = updateWatchlistEntry(
      created.id,
      { autoScan: false, notes: "Dream company" },
      db
    );
    expect(updated.autoScan).toBe(false);
    expect(updated.notes).toBe("Dream company");
    expect(listWatchlist(db)).toHaveLength(1);

    const removed = deleteWatchlistEntry(created.id, db);
    expect(removed.deleted).toBe(true);
    expect(listWatchlist(db)).toHaveLength(0);
    expect(db.select().from(jobSources).all()).toHaveLength(0);
  });

  it("builds stable quick-capture and bookmarklet URLs", () => {
    const path = buildDiscoverCapturePath(
      "https://www.linkedin.com/jobs/view/123",
      "Backend Engineer"
    );
    expect(path).toBe(
      "/discover?capture=https%3A%2F%2Fwww.linkedin.com%2Fjobs%2Fview%2F123&title=Backend+Engineer"
    );
    const url = buildDiscoverCaptureUrl(
      "http://127.0.0.1:3000/",
      "https://example.com/job/1",
      "Role"
    );
    expect(url).toBe(
      "http://127.0.0.1:3000/discover?capture=https%3A%2F%2Fexample.com%2Fjob%2F1&title=Role"
    );
    const bookmarklet = buildCaptureBookmarklet("http://127.0.0.1:3000/");
    expect(bookmarklet.startsWith("javascript:")).toBe(true);
    expect(bookmarklet).toContain("http://127.0.0.1:3000/discover");
    expect(bookmarklet).toContain("encodeURIComponent(url)");
    expect(bookmarklet).toContain("encodeURIComponent(title)");
  });
});
