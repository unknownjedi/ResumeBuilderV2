import { describe, expect, it } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import { jobSources } from "@/server/db/schema/index";
import { importSourcesFromCsv } from "@/server/services/source-csv-import";

describe("Source CSV import", () => {
  it("imports ATS and generic sources, dedupes duplicate rows, and keeps metadata", () => {
    const { db } = createTestDatabase();
    const csv = [
      "company_name,category,size_tier,careers_page,india_hiring_locations,notes",
      'Razorpay,Fintech,Large,https://job-boards.greenhouse.io/razorpaysoftwareprivatelimited,"Bengaluru; Remote-IST",Priority',
      'Groww,Fintech,Mid-size,https://job-boards.greenhouse.io/groww,"Bengaluru",Pay data',
      'Zoho,SaaS,Enterprise,https://www.zoho.com/careers/,Chennai,Custom careers page',
      'Razorpay,Fintech,Large,https://job-boards.greenhouse.io/razorpaysoftwareprivatelimited,"Bengaluru; Remote-IST",Priority',
      ',Missing,Small,https://example.com/careers,,"No company name"',
    ].join("\n");

    const summary = importSourcesFromCsv(csv, { enabled: true }, db);

    expect(summary.totalRows).toBe(5);
    expect(summary.imported).toBe(3);
    expect(summary.skipped).toBe(1);
    expect(summary.invalid).toBe(1);
    expect(summary.bySourceType.greenhouse).toBe(2);
    expect(summary.bySourceType.generic_career_page).toBe(1);

    const rows = db.select().from(jobSources).all();
    expect(rows).toHaveLength(3);

    const razorpay = rows.find((row) => row.displayName === "Razorpay");
    expect(razorpay?.sourceType).toBe("greenhouse");
    expect(razorpay?.sourceIdentifier).toBe("razorpaysoftwareprivatelimited");
    expect(razorpay?.enabled).toBe(true);
    expect(JSON.parse(razorpay?.configJson ?? "{}")).toMatchObject({
      importedFrom: "csv",
      category: "Fintech",
      indiaHiringLocations: "Bengaluru; Remote-IST",
    });

    const zoho = rows.find((row) => row.displayName === "Zoho");
    expect(zoho?.sourceType).toBe("generic_career_page");
    expect(zoho?.refreshIntervalMinutes).toBe(720);

    // Re-import updates existing sources rather than duplicating them.
    const second = importSourcesFromCsv(csv, { enabled: false }, db);
    expect(second.imported).toBe(0);
    expect(second.updated).toBe(3);
    expect(db.select().from(jobSources).all()).toHaveLength(3);
  });

  it("uses dataset verification columns before host derivation", () => {
    const { db } = createTestDatabase();
    const csv = [
      "company_name,careers_page,detected_platform,app_source_type,source_identifier,fetch_method,fetch_url,ats_board_url,careers_page_final_url,verification_status,app_supported,fetch_config_json",
      'Adyen,https://careers.adyen.com/,greenhouse,greenhouse,adyen,ats_api,https://boards-api.greenhouse.io/v1/boards/adyen/jobs?content=true,https://job-boards.greenhouse.io/adyen,https://careers.adyen.com/,verified,yes,"{""companyName"":""Adyen"",""sourceType"":""greenhouse"",""sourceIdentifier"":""adyen""}"',
      '37signals,https://37signals.com/careers/,branded,rss_feed,,rss,https://37signals.com/feed/jobs.xml,,https://37signals.com/jobs,verified,yes,',
      'BlackLine,https://www.blackline.com/careers/,workday,manual,,unsupported,https://blackline.wd108.myworkdayjobs.com/wday/cxs///jobs,https://blackline.wd108.myworkdayjobs.com/BlackLineCareers,https://www.blackline.com/careers/,pattern_inferred,no,',
      'Armis,https://www.armis.com/careers,smartrecruiters,manual,Armis,unsupported,https://api.smartrecruiters.com/v1/companies/Armis/postings,https://jobs.smartrecruiters.com/Armis,https://www.armis.com/careers,verified,no,"{""companyName"":""Armis"",""sourceType"":""manual"",""detectedPlatform"":""smartrecruiters"",""sourceIdentifier"":""Armis""}"',
    ].join("\n");

    const summary = importSourcesFromCsv(csv, { enabled: true }, db);
    expect(summary.imported).toBe(4);
    const rows = db.select().from(jobSources).all();

    const adyen = rows.find((row) => row.displayName === "Adyen");
    expect(adyen).toMatchObject({
      sourceType: "greenhouse",
      sourceIdentifier: "adyen",
      baseUrl: "https://job-boards.greenhouse.io/adyen",
      enabled: true,
    });
    expect(JSON.parse(adyen?.configJson ?? "{}")).toMatchObject({
      detectedPlatform: "greenhouse",
      fetchMethod: "ats_api",
      verificationStatus: "verified",
      fetchConfig: { sourceType: "greenhouse", sourceIdentifier: "adyen" },
    });

    const signals = rows.find((row) => row.displayName === "37signals");
    expect(signals).toMatchObject({
      sourceType: "rss_feed",
      baseUrl: "https://37signals.com/feed/jobs.xml",
      enabled: true,
    });

    const blackline = rows.find((row) => row.displayName === "BlackLine");
    expect(blackline).toMatchObject({
      sourceType: "workday",
      sourceIdentifier:
        "https://blackline.wd108.myworkdayjobs.com/BlackLineCareers",
      enabled: true,
      healthState: "untested",
    });
    expect(JSON.parse(blackline?.configJson ?? "{}").detectedPlatform).toBe(
      "workday"
    );

    const armis = rows.find((row) => row.displayName === "Armis");
    expect(armis).toMatchObject({
      sourceType: "smartrecruiters",
      sourceIdentifier: "Armis",
      enabled: true,
    });
  });

  it("imports scrape recipes and maps ats_embed recipes to native connectors", () => {
    const { db } = createTestDatabase();
    const csv = [
      "company_name,careers_page,detected_platform,scrape_method,scrape_url,scrape_confidence,scrape_item_count,scrape_config_json",
      'BrandedCo,https://branded.example/careers,branded,html_selector,https://branded.example/careers,high,4,"{""method"":""html_selector"",""url"":""https://branded.example/careers"",""selectors"":{""container"":"".job"",""title"":""h3"",""link"":""a""},""pagination"":{""type"":""none""}}"',
      'EmbedCo,https://embed.example/jobs,branded,ats_embed,https://embed.example/jobs,high,12,"{""method"":""ats_embed"",""platform"":""workable"",""slug"":""embedco"",""url"":""https://embed.example/jobs""}"',
    ].join("\n");

    const summary = importSourcesFromCsv(csv, { enabled: true }, db);
    expect(summary.imported).toBe(2);
    const rows = db.select().from(jobSources).all();

    const branded = rows.find((row) => row.displayName === "BrandedCo");
    expect(branded).toMatchObject({
      sourceType: "scrape_recipe",
      baseUrl: "https://branded.example/careers",
      enabled: true,
    });
    expect(JSON.parse(branded?.configJson ?? "{}").scrapeConfig).toMatchObject({
      method: "html_selector",
      url: "https://branded.example/careers",
    });

    const embedded = rows.find((row) => row.displayName === "EmbedCo");
    expect(embedded).toMatchObject({
      sourceType: "workable",
      sourceIdentifier: "embedco",
      enabled: true,
    });
  });

  it("reclassifies an existing company source when a newer CSV supplies the verified ATS link", () => {
    const { db } = createTestDatabase();
    const first = [
      "company_name,careers_page",
      "Razorpay,https://razorpay.com/jobs",
    ].join("\n");
    importSourcesFromCsv(first, { enabled: true }, db);
    expect(db.select().from(jobSources).all()[0]).toMatchObject({
      sourceType: "generic_career_page",
      baseUrl: "https://razorpay.com/jobs",
    });

    const second = [
      "company_name,careers_page,detected_platform,app_source_type,source_identifier,fetch_method,fetch_url,ats_board_url,careers_page_final_url,verification_status,app_supported",
      "Razorpay,https://razorpay.com/jobs,greenhouse,greenhouse,razorpaysoftwareprivatelimited,ats_api,https://boards-api.greenhouse.io/v1/boards/razorpaysoftwareprivatelimited/jobs?content=true,https://job-boards.greenhouse.io/razorpaysoftwareprivatelimited,https://razorpay.com/jobs,verified,yes",
    ].join("\n");
    const summary = importSourcesFromCsv(second, { enabled: true }, db);

    expect(summary.updated).toBe(1);
    const rows = db.select().from(jobSources).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      sourceType: "greenhouse",
      sourceIdentifier: "razorpaysoftwareprivatelimited",
      baseUrl: "https://job-boards.greenhouse.io/razorpaysoftwareprivatelimited",
      enabled: true,
    });
  });

  it("handles quoted commas and newlines in CSV cells", () => {
    const { db } = createTestDatabase();
    const csv = [
      "company_name,careers_page,product_summary",
      '"Acme, Inc.",https://jobs.lever.co/acme,"Line one',
      'Line two"',
    ].join("\n");
    const summary = importSourcesFromCsv(csv, { enabled: true }, db);
    expect(summary.imported).toBe(1);
    const row = db.select().from(jobSources).all()[0];
    expect(row.displayName).toBe("Acme, Inc.");
    expect(JSON.parse(row.configJson).productSummary).toBe(
      "Line one\nLine two"
    );
  });
});
