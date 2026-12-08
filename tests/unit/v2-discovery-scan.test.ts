import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import {
  applicationFollowups,
  applications,
  careerPersonas,
  jobSources,
  jobs,
  searchProfiles,
  userJobStates,
} from "@/server/db/schema/index";
import type { DnsLookupFn } from "@/server/security/ssrf";
import {
  enqueueDiscoveryScan,
  getDiscoveryScan,
  matchesDiscoveryLocation,
  matchesRoleKeywords,
  runActiveJobDiscoveryScan,
} from "@/server/services/discovery";
import { setUserJobState } from "@/server/services/jobs";
import { getOverviewData } from "@/server/services/overview";
import { getSettings, updateSettings } from "@/server/services/settings";
import {
  listSources,
  recordSourceFailure,
  resolveCompanyCareerPortal,
  updateSourceApproval,
  upsertDiscoveredCompanySource,
} from "@/server/services/sources";
import { createTaskHandlerRegistry } from "@/worker/handlers/index";
import { runSchedulerTick } from "@/worker/scheduler";

const PUBLIC_DNS_LOOKUP: DnsLookupFn = async () => [
  { address: "104.18.10.20", family: 4 },
];

describe("V2 Active Job Discovery, Career Page Resolution, Promotion & Overview", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
  });

  it("fetches aggregators with failure isolation, filters India+Remote & seniority, resolves original company portals, and promotes daily 1440m sources", async () => {
    const { db, sqlite, cleanup } = createTestDatabase();
    cleanups.push(cleanup);

    const nowIso = "2026-11-27T10:00:00.000Z";
    const personaId = crypto.randomUUID();
    db.insert(careerPersonas)
      .values({
        id: personaId,
        slug: "backend-sde",
        name: "Backend Systems",
        isDefault: true,
        targetRoleFocus: "Backend Engineer",
        enabled: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();

    const profileId = crypto.randomUUID();
    db.insert(searchProfiles)
      .values({
        id: profileId,
        name: "India & Remote SDE2/SDE3",
        personaId,
        targetTitlesJson: JSON.stringify([
          "Software Engineer",
          "Backend Engineer",
          "Fullstack Engineer",
        ]),
        allowedSenioritiesJson: JSON.stringify(["sde2", "sde3", "senior_sde"]),
        seniorityHardFilter: true,
        treatUnspecifiedSeniorityAs: "allow_soft_review",
        locationsJson: JSON.stringify(["India", "Remote"]),
        workplaceTypesJson: JSON.stringify(["remote", "hybrid", "onsite"]),
        enabled: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();

    const fetchedUrls: string[] = [];

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      fetchedUrls.push(url);

      // 1. Remotive aggregator JSON
      if (url.startsWith("https://remotive.com/api/remote-jobs")) {
        return new Response(
          JSON.stringify({
            jobs: [
              // Keep: SDE-2 Remote Worldwide -> resolves to Lever via Remotive page HTML
              {
                id: 1001,
                url: "https://remotive.com/remote-jobs/software-dev/beta-backend-sde2",
                title: "Backend Engineer II",
                company_name: "Beta Systems",
                candidate_required_location: "Worldwide",
                job_type: "full_time",
                publication_date: "2026-11-26T08:00:00Z",
                tags: ["TypeScript", "Node.js"],
                description:
                  "<p>Looking for a Backend Engineer II (3-5 years experience) to build distributed APIs.</p>",
              },
              // Skip: Intern (seniority hard filter)
              {
                id: 1002,
                url: "https://remotive.com/remote-jobs/software-dev/intern-role",
                title: "Software Engineering Intern",
                company_name: "InternCorp",
                candidate_required_location: "Worldwide",
                publication_date: "2026-11-26T08:00:00Z",
                description: "<p>Summer internship for students.</p>",
              },
              // Skip: US Only (region filter for India + Remote)
              {
                id: 1003,
                url: "https://remotive.com/remote-jobs/software-dev/us-only",
                title: "Senior Software Engineer",
                company_name: "USOnlyCo",
                candidate_required_location: "US Only",
                publication_date: "2026-11-26T08:00:00Z",
                description: "<p>Senior Backend Engineer with 5+ years experience.</p>",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }

      // 2. Arbeitnow aggregator JSON
      if (url.startsWith("https://www.arbeitnow.com/api/job-board-api")) {
        return new Response(
          JSON.stringify({
            data: [
              // Keep: Bengaluru India Hybrid -> resolves to company /careers HTML
              {
                slug: "gamma-sde3-bengaluru",
                company_name: "Gamma Cloud",
                company_url: "https://gammacloud.example",
                title: "SDE-3 Backend Engineer",
                description:
                  "<p>Join our Bengaluru team as an SDE-3 (4-7 years experience) building Go and SQLite services.</p>",
                remote: false,
                url: "https://www.arbeitnow.com/jobs/gamma-sde3-bengaluru",
                tags: ["Go", "SQLite"],
                job_types: ["Full-time"],
                location: "Bengaluru, India",
                created_at: 1795600000,
              },
              // Skip: Staff Engineer (outside sde2/sde3/senior_sde)
              {
                slug: "staff-role-india",
                company_name: "StaffCo",
                title: "Staff Software Engineer",
                description: "<p>10+ years of architecture experience.</p>",
                remote: true,
                url: "https://www.arbeitnow.com/jobs/staff-role-india",
                tags: ["Architecture"],
                location: "India",
                created_at: 1795600000,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }

      // 3. RemoteOK aggregator fails -> must NOT break scan (graceful per-feed isolation!)
      if (url === "https://remoteok.com/api") {
        return new Response("Upstream rate limit", { status: 503 });
      }

      // Aggregator detail page for Beta Systems containing Lever link
      if (url === "https://remotive.com/remote-jobs/software-dev/beta-backend-sde2") {
        return new Response(
          `<html><body><a href="https://jobs.lever.co/betasystems/abc-123">Apply on Lever</a></body></html>`,
          { status: 200, headers: { "content-type": "text/html" } }
        );
      }

      // Lever live board verification
      if (url === "https://api.lever.co/v0/postings/betasystems?mode=json&limit=1") {
        return new Response(JSON.stringify([{ id: "abc-123", text: "Backend Engineer II" }]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      // Arbeitnow detail page for Gamma Cloud (no ATS link)
      if (url === "https://www.arbeitnow.com/jobs/gamma-sde3-bengaluru") {
        return new Response(
          `<html><body><p>Apply via company site</p></body></html>`,
          { status: 200, headers: { "content-type": "text/html" } }
        );
      }

      // Gamma Cloud homepage -> links to /careers
      if (url === "https://gammacloud.example/" || url === "https://gammacloud.example") {
        return new Response(
          `<html><body><a href="/careers">Careers at Gamma</a></body></html>`,
          { status: 200, headers: { "content-type": "text/html" } }
        );
      }

      if (url === "https://gammacloud.example/careers") {
        return new Response(
          `<html><body><h1>Careers at Gamma Cloud</h1></body></html>`,
          { status: 200, headers: { "content-type": "text/html" } }
        );
      }

      return new Response("Not found", { status: 404 });
    };

    const result = await runActiveJobDiscoveryScan({
      searchProfileId: profileId,
      personaId,
      fetchFn: mockFetch,
      lookup: PUBLIC_DNS_LOOKUP,
      db,
      sqlite,
    });

    expect(result.scan.status).toBe("succeeded");
    expect(result.summary.feedsQueried).toBe(3);
    expect(result.summary.feedsSucceeded).toBe(2); // Remotive + Arbeitnow succeeded, RemoteOK failed gracefully
    expect(result.summary.jobsDiscoveredCount).toBe(2);
    expect(result.summary.sourcesDiscoveredCount).toBe(2);
    expect(result.summary.sourcesPromotedCount).toBe(2);

    // Verify stored jobs have detected seniority & discoveryScanId
    const persistedJobs = db.select().from(jobs).all();
    expect(persistedJobs).toHaveLength(2);
    for (const j of persistedJobs) {
      expect(j.discoveryScanId).toBe(result.scan.id);
      expect(["sde2", "sde3"]).toContain(j.detectedSeniority);
    }

    // Verify promoted sources have daily 1440m cadence and never store aggregator domains
    const promoted = listSources(db).filter((s) => s.origin === "discovery_scan");
    expect(promoted).toHaveLength(2);

    const leverSource = promoted.find((s) => s.sourceType === "lever");
    expect(leverSource).toBeDefined();
    expect(leverSource?.sourceIdentifier).toBe("betasystems");
    expect(leverSource?.baseUrl).toBe("https://jobs.lever.co/betasystems");
    expect(leverSource?.refreshIntervalMinutes).toBe(1440);
    expect(leverSource?.approvalStatus).toBe("approved");
    expect(leverSource?.enabled).toBe(true);
    expect(leverSource?.discoveredViaScanId).toBe(result.scan.id);

    const careerSource = promoted.find((s) => s.sourceType === "generic_career_page");
    expect(careerSource).toBeDefined();
    expect(careerSource?.baseUrl).toBe("https://gammacloud.example/careers");
    expect(careerSource?.refreshIntervalMinutes).toBe(1440);
    expect(careerSource?.approvalStatus).toBe("approved");
    expect(careerSource?.enabled).toBe(true);

    // Ensure no aggregator URL was ever promoted
    for (const s of promoted) {
      expect(s.baseUrl ?? "").not.toMatch(/remotive\.com|arbeitnow\.com|remoteok\.com|linkedin\.com|naukri\.com/);
    }

    // Check discovery_scans record is persisted cleanly
    const savedScan = getDiscoveryScan(result.scan.id, db);
    expect(savedScan?.status).toBe("succeeded");
    expect(savedScan?.queriesRun).toHaveLength(3);
  });

  it("blocks linkedin.com, naukri.com, aggregator portals, and private/SSRF URLs in resolveCompanyCareerPortal", async () => {
    const fetchedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      fetchedUrls.push(url);
      if (url === "https://boards-api.greenhouse.io/v1/boards/acme-live/jobs") {
        return new Response(JSON.stringify({ jobs: [{ id: 1, title: "SDE-2" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://api.ashbyhq.com/posting-api/job-board/ashby-live") {
        return new Response(JSON.stringify({ jobs: [{ id: "a1", title: "SDE-3" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://remotive.com/remote-jobs/self-only") {
        return new Response("<html><body>No external career link</body></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      return new Response("Not found", { status: 404 });
    };

    // 1. Restricted domain linkedin.com must NEVER be fetched
    const linkedinRes = await resolveCompanyCareerPortal({
      companyName: "LinkedInCo",
      applyUrl: "https://www.linkedin.com/jobs/view/123456",
      fetchFn: mockFetch,
      lookup: PUBLIC_DNS_LOOKUP,
    });
    expect(linkedinRes).toBeNull();
    expect(fetchedUrls.some((u) => u.includes("linkedin.com"))).toBe(false);

    // 2. Localhost / private IP SSRF URL must be rejected
    const ssrfRes = await resolveCompanyCareerPortal({
      companyName: "SsrfCo",
      companyUrl: "http://127.0.0.1:8080/careers",
      applyUrl: "http://169.254.169.254/latest/meta-data",
      fetchFn: mockFetch,
      lookup: PUBLIC_DNS_LOOKUP,
    });
    expect(ssrfRes).toBeNull();
    expect(fetchedUrls.some((u) => u.includes("127.0.0.1") || u.includes("169.254"))).toBe(false);

    // 3. Aggregator-only page with no company portal link must NOT promote remotive.com
    const aggRes = await resolveCompanyCareerPortal({
      companyName: "AggOnly",
      applyUrl: "https://remotive.com/remote-jobs/self-only",
      fetchFn: mockFetch,
      lookup: PUBLIC_DNS_LOOKUP,
    });
    expect(aggRes).toBeNull();

    // 4. Greenhouse direct ATS resolution
    const ghRes = await resolveCompanyCareerPortal({
      companyName: "Acme Live",
      applyUrl: "https://boards.greenhouse.io/acme-live/jobs/999?utm_source=remotive",
      fetchFn: mockFetch,
      lookup: PUBLIC_DNS_LOOKUP,
    });
    expect(ghRes).toMatchObject({
      sourceType: "greenhouse",
      sourceIdentifier: "acme-live",
      baseUrl: "https://boards.greenhouse.io/acme-live",
    });

    // 5. Ashby direct ATS resolution
    const ashbyRes = await resolveCompanyCareerPortal({
      companyName: "Ashby Live",
      applyUrl: "https://jobs.ashbyhq.com/ashby-live/a1",
      fetchFn: mockFetch,
      lookup: PUBLIC_DNS_LOOKUP,
    });
    expect(ashbyRes).toMatchObject({
      sourceType: "ashby",
      sourceIdentifier: "ashby-live",
      baseUrl: "https://jobs.ashbyhq.com/ashby-live",
    });
  });

  it("enforces source deduplication, per-scan and total caps, review_queue approval gating, and auto-disable on 5 failures", () => {
    const { db, sqlite, cleanup } = createTestDatabase();
    cleanups.push(cleanup);

    // Configure review_queue mode and tight caps for testing
    const settings = updateSettings(
      {
        discovery: {
          promotionMode: "review_queue",
          defaultIntervalMinutes: 1440,
          maxNewSourcesPerScan: 2,
          maxAutoSourcesTotal: 3,
          autoDisableAfterFailures: 5,
        },
      },
      db
    );

    const scan1 = "scan-1";
    const first = upsertDiscoveredCompanySource({
      resolvedPortal: {
        sourceType: "greenhouse",
        sourceIdentifier: "acme",
        baseUrl: "https://boards.greenhouse.io/acme",
        displayName: "Acme (Greenhouse)",
        resolutionMethod: "ats_url",
      },
      companyName: "Acme",
      scanId: scan1,
      settings,
      db,
    });
    expect(first.created).toBe(true);
    expect(first.source?.approvalStatus).toBe("pending");
    expect(first.source?.enabled).toBe(false);
    expect(first.source?.refreshIntervalMinutes).toBe(1440);

    // Deduplication by (sourceType, sourceIdentifier) and normalized host+path
    const dup = upsertDiscoveredCompanySource({
      resolvedPortal: {
        sourceType: "greenhouse",
        sourceIdentifier: "acme",
        baseUrl: "https://boards.greenhouse.io/acme/",
        displayName: "Acme (Greenhouse)",
        resolutionMethod: "ats_url",
      },
      companyName: "Acme",
      scanId: scan1,
      settings,
      db,
    });
    expect(dup.created).toBe(false);
    expect(dup.reason).toBe("already_exists");

    // Second source within scan1 cap
    const second = upsertDiscoveredCompanySource({
      resolvedPortal: {
        sourceType: "generic_career_page",
        sourceIdentifier: "beta.io/careers",
        baseUrl: "https://www.beta.io/careers/",
        displayName: "Beta Careers",
        resolutionMethod: "career_page_html",
      },
      companyName: "Beta",
      scanId: scan1,
      settings,
      db,
    });
    expect(second.created).toBe(true);

    // Deduplicate generic_career_page by normalized host+path (without www / trailing slash)
    const dupPath = upsertDiscoveredCompanySource({
      resolvedPortal: {
        sourceType: "generic_career_page",
        sourceIdentifier: null,
        baseUrl: "https://beta.io/careers",
        displayName: "Beta Careers",
        resolutionMethod: "career_page_html",
      },
      companyName: "Beta",
      scanId: scan1,
      settings,
      db,
    });
    expect(dupPath.created).toBe(false);
    expect(dupPath.reason).toBe("already_exists");

    // Per-scan cap (maxNewSourcesPerScan = 2) blocks 3rd source in scan1
    const thirdScan1 = upsertDiscoveredCompanySource({
      resolvedPortal: {
        sourceType: "lever",
        sourceIdentifier: "gamma",
        baseUrl: "https://jobs.lever.co/gamma",
        displayName: "Gamma (Lever)",
        resolutionMethod: "ats_url",
      },
      companyName: "Gamma",
      scanId: scan1,
      settings,
      db,
    });
    expect(thirdScan1.created).toBe(false);
    expect(thirdScan1.reason).toBe("scan_cap_reached");

    // Scan 2 can add 1 more (bringing total to 3 = maxAutoSourcesTotal)
    const scan2Third = upsertDiscoveredCompanySource({
      resolvedPortal: {
        sourceType: "lever",
        sourceIdentifier: "gamma",
        baseUrl: "https://jobs.lever.co/gamma",
        displayName: "Gamma (Lever)",
        resolutionMethod: "ats_url",
      },
      companyName: "Gamma",
      scanId: "scan-2",
      settings,
      db,
    });
    expect(scan2Third.created).toBe(true);

    // 4th total source hits maxAutoSourcesTotal = 3
    const fourthTotal = upsertDiscoveredCompanySource({
      resolvedPortal: {
        sourceType: "ashby",
        sourceIdentifier: "delta",
        baseUrl: "https://jobs.ashbyhq.com/delta",
        displayName: "Delta (Ashby)",
        resolutionMethod: "ats_url",
      },
      companyName: "Delta",
      scanId: "scan-2",
      settings,
      db,
    });
    expect(fourthTotal.created).toBe(false);
    expect(fourthTotal.reason).toBe("total_cap_reached");

    // Scheduler must skip pending sources even if somehow enabled=1, and run approved+enabled sources
    const pendingId = first.source!.id;
    db.update(jobSources)
      .set({ enabled: true })
      .where(eq(jobSources.id, pendingId))
      .run();
    const tickWhilePending = runSchedulerTick(sqlite);
    expect(tickWhilePending.enqueuedSourceIds).not.toContain(pendingId);

    // Approve first source -> enabled=true + approvalStatus='approved' -> scheduler enqueues it!
    const approved = updateSourceApproval(
      pendingId,
      { approvalStatus: "approved", enabled: true },
      db
    );
    expect(approved.approvalStatus).toBe("approved");
    expect(approved.enabled).toBe(true);

    const tickAfterApprove = runSchedulerTick(sqlite);
    expect(tickAfterApprove.enqueuedSourceIds).toContain(pendingId);

    // Reject second source -> approvalStatus='rejected' & enabled=false
    const rejected = updateSourceApproval(
      second.source!.id,
      { approvalStatus: "rejected" },
      db
    );
    expect(rejected.approvalStatus).toBe("rejected");
    expect(rejected.enabled).toBe(false);

    // Auto-disable on 5 consecutive failures
    for (let i = 1; i <= 4; i++) {
      const s = recordSourceFailure(
        pendingId,
        { errorCode: "NETWORK_TIMEOUT", errorMessage: `Fail #${i}`, retryable: true },
        db
      );
      expect(s.consecutiveFailures).toBe(i);
      expect(s.enabled).toBe(true);
    }
    const fifthFailure = recordSourceFailure(
      pendingId,
      { errorCode: "NETWORK_TIMEOUT", errorMessage: "Fail #5", retryable: true },
      db
    );
    expect(fifthFailure.consecutiveFailures).toBe(5);
    expect(fifthFailure.enabled).toBe(false);
    expect(fifthFailure.healthState).toBe("failing");
  });

  it("excludes rejected_fit jobs from Overview Top-10, surfaces due followups & stale apps, and registers discovery.scan worker handler", () => {
    const { db, sqlite, cleanup } = createTestDatabase();
    cleanups.push(cleanup);

    const nowIso = new Date().toISOString();
    const staleDate = new Date(Date.now() - 10 * 86_400_000).toISOString();
    const dueDate = new Date(Date.now() - 3600_000).toISOString();

    const profileId = crypto.randomUUID();
    db.insert(searchProfiles)
      .values({
        id: profileId,
        name: "Default Profile",
        targetTitlesJson: JSON.stringify(["Backend Engineer"]),
        enabled: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();

    const jobKeepId = crypto.randomUUID();
    const jobRejectId = crypto.randomUUID();
    db.insert(jobs)
      .values([
        {
          id: jobKeepId,
          companyName: "KeepCo",
          title: "Backend Engineer",
          descriptionText: "Node.js TypeScript backend role",
          descriptionHash: "hash-keep",
          workplaceType: "remote",
          firstSeenAt: nowIso,
          lastSeenAt: nowIso,
          lastVerifiedAt: nowIso,
          status: "open",
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: jobRejectId,
          companyName: "MismatchCo",
          title: "Backend Engineer",
          descriptionText: "Mainframe COBOL role",
          descriptionHash: "hash-reject",
          workplaceType: "remote",
          firstSeenAt: nowIso,
          lastSeenAt: nowIso,
          lastVerifiedAt: nowIso,
          status: "open",
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ])
      .run();

    // Mark jobRejectId as rejected_fit with mismatchReason
    const state = setUserJobState(
      {
        jobId: jobRejectId,
        searchProfileId: profileId,
        state: "rejected_fit",
        mismatchReason: "wrong_tech_stack",
        notes: "COBOL mismatch",
      },
      db
    );
    expect(state.discoveryState).toBe("rejected_fit");
    expect(state.mismatchReason).toBe("wrong_tech_stack");

    const storedState = db.select().from(userJobStates).all();
    expect(storedState).toHaveLength(1);
    expect(storedState[0].mismatchReason).toBe("wrong_tech_stack");

    // Create a stale applied application + due followup
    const appId = crypto.randomUUID();
    db.insert(applications)
      .values({
        id: appId,
        jobId: jobKeepId,
        searchProfileId: profileId,
        status: "applied",
        appliedAt: staleDate,
        createdAt: staleDate,
        updatedAt: staleDate,
      })
      .run();

    db.insert(applicationFollowups)
      .values({
        id: crypto.randomUUID(),
        applicationId: appId,
        dueAt: dueDate,
        reminderType: "follow_up",
        note: "Ping hiring manager",
        createdAt: staleDate,
        updatedAt: staleDate,
      })
      .run();

    // Enqueue a discovery scan so latestDiscoveryScan appears in Overview
    const enqueued = enqueueDiscoveryScan(sqlite, { searchProfileId: profileId });
    expect(enqueued.task.taskType).toBe("discovery.scan");
    expect(enqueued.scan.status).toBe("queued");

    const overview = getOverviewData({ searchProfileId: profileId, db, sqlite });
    const recIds = overview.recommendations.map((r) => r.jobId);
    expect(recIds).toContain(jobKeepId);
    expect(recIds).not.toContain(jobRejectId);

    expect(overview.needsAttention.dueFollowupsCount).toBe(1);
    expect(overview.needsAttention.staleApplicationsCount).toBe(1);
    expect(overview.needsAttention.dueFollowups[0]?.note).toBe("Ping hiring manager");
    expect(overview.needsAttention.staleApplications[0]?.staleDays).toBeGreaterThanOrEqual(9);
    expect(overview.scanSummary.latestDiscoveryScan?.id).toBe(enqueued.scan.id);
    expect(overview.scanStatus.latestDiscoveryScan?.status).toBe("queued");

    // Worker handler registry includes discovery.scan
    const registry = createTaskHandlerRegistry();
    expect(registry.has("discovery.scan")).toBe(true);
    expect(getSettings(db).discovery.defaultIntervalMinutes).toBe(1440);
  });

  it("rejects non-engineering aggregate postings and honors profile locations/exclusions", () => {
    const roleOptions = {
      keywords: [
        "senior software engineer",
        "ai engineer",
        "typescript",
        "react",
      ],
      targetTitles: ["Senior Software Engineer", "AI Engineer"],
      roleCoreTokens: ["ai", "ml", "llm"],
      excludedKeywords: ["crypto casino"],
    };

    for (const title of [
      "(Senior) Sales Manager SaaS (m|w|d)",
      "Senior Account Executive App Dev, APAC",
      "Software Test Engineer",
      "Software Engineer, Developer Relations",
      "(Senior) New Business Manager SaaS & IoT",
      "Marketing Growth Lead",
    ]) {
      expect(
        matchesRoleKeywords(
          { title, descriptionText: "software SaaS TypeScript", tags: ["SaaS"] },
          roleOptions
        ),
        title
      ).toBe(false);
    }

    for (const title of [
      "Backend Engineer II",
      "Software Engineer, Treasury",
      "Senior Backend Engineer, Streaming",
      "Machine Learning Engineer",
    ]) {
      expect(
        matchesRoleKeywords(
          { title, descriptionText: "Build APIs", tags: [] },
          roleOptions
        ),
        title
      ).toBe(true);
    }

    const workplaces = ["remote", "hybrid", "onsite"] as const;
    const indiaRemote = { locations: ["India", "Remote"] };

    expect(
      matchesDiscoveryLocation(
        {
          locationText: "US Only",
          countryCode: "US",
          workplaceType: "remote",
        },
        indiaRemote,
        workplaces
      )
    ).toBe(false);

    expect(
      matchesDiscoveryLocation(
        {
          locationText: "Worldwide",
          countryCode: null,
          workplaceType: "remote",
        },
        indiaRemote,
        workplaces
      )
    ).toBe(true);

    expect(
      matchesDiscoveryLocation(
        {
          locationText: "Bengaluru, India",
          countryCode: "IN",
          workplaceType: "hybrid",
        },
        indiaRemote,
        workplaces
      )
    ).toBe(true);

    expect(
      matchesDiscoveryLocation(
        {
          locationText: "Berlin, Germany",
          countryCode: "DE",
          workplaceType: "onsite",
        },
        indiaRemote,
        workplaces
      )
    ).toBe(false);

    expect(
      matchesDiscoveryLocation(
        {
          locationText: "Berlin, Germany",
          countryCode: "DE",
          workplaceType: "remote",
        },
        {
          locations: ["Europe", "Remote"],
          excludedLocations: ["Europe"],
        },
        workplaces
      )
    ).toBe(false);

    expect(
      matchesDiscoveryLocation(
        {
          locationText: "Europe",
          countryCode: null,
          workplaceType: "remote",
        },
        indiaRemote,
        workplaces
      )
    ).toBe(false);

    expect(
      matchesDiscoveryLocation(
        {
          locationText: "Homeoffice",
          countryCode: "DE",
          workplaceType: "remote",
        },
        indiaRemote,
        workplaces
      )
    ).toBe(false);

    expect(
      matchesDiscoveryLocation(
        {
          locationText: "Toronto",
          countryCode: "CA",
          workplaceType: "remote",
        },
        indiaRemote,
        workplaces
      )
    ).toBe(false);

    expect(
      matchesDiscoveryLocation(
        {
          locationText: "Asia",
          countryCode: null,
          workplaceType: "remote",
        },
        indiaRemote,
        workplaces
      )
    ).toBe(true);

    expect(
      matchesDiscoveryLocation(
        {
          locationText: "Remote - USA",
          countryCode: "US",
          workplaceType: "remote",
        },
        { locations: ["United States", "Remote"] },
        workplaces
      )
    ).toBe(true);
  });
});
