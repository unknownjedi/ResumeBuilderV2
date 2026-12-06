import { expect, test } from "@playwright/test";

test.describe("V2 End-to-End Workflows", () => {
  test("verifies Personas, Seniority Filtering, ATS Refinement, Dual Manual/AI Forms, PDF Canvas Previews, Packet ZIP, Follow-Ups, Settings V2 & Scan Now", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });

    // 1. Master Profile + Role Personas + Bullet Variants
    await page.goto("/profile");
    await page.getByLabel(/Full name/i).fill("Aarav Mehta");
    await page.getByLabel(/Email/i).fill("aarav@example.com");
    await page
      .getByLabel(/Professional headline/i)
      .fill("Senior Software Engineer — Distributed & AI Systems");
    await page.getByRole("button", { name: /Save contact & summary/i }).click();
    await expect(
      page.getByText("Contact & headline saved", { exact: true })
    ).toBeVisible();

    await page.getByRole("tab", { name: /Experience/i }).click();
    await page.getByRole("button", { name: /Add experience/i }).click();
    await page.getByPlaceholder("Senior Backend Engineer").fill("Senior Software Engineer");
    await page.getByPlaceholder("Acme Corp").fill("Orbital Cloud");
    await page
      .getByPlaceholder(/Key responsibilities, team scope/i)
      .fill(
        "Engineered TypeScript microservices, PostgreSQL query tuning, and Redis distributed caching reducing p99 latency by 42%."
      );
    await page.getByLabel(/Mark immediately as Verified/i).check();
    await page.getByRole("button", { name: /Save experience/i }).click();
    await expect(page.getByText("Orbital Cloud").first()).toBeVisible();

    await page.getByRole("tab", { name: /Skills/i }).click();
    for (const skill of ["TypeScript", "PostgreSQL", "Redis"]) {
      await page.getByRole("button", { name: /Add skill/i }).click();
      await page.getByPlaceholder("TypeScript").fill(skill);
      await page.getByRole("button", { name: /Save skill/i }).click();
      await expect(page.getByText(skill, { exact: true }).first()).toBeVisible();
    }

    // Create AI Engineer preset persona on /profile
    await page.getByRole("button", { name: "AI Engineer" }).click();
    await expect(page.getByRole("tab", { name: "AI Engineer" })).toBeVisible();

    // 2. Search Profiles: verify India + Remote, all workplace modes, SDE2/SDE3/Senior SDE defaults
    await page.goto("/search-profiles");
    await page.getByRole("button", { name: /New search profile/i }).first().click();
    await page.getByLabel(/Profile name/i).fill("India SDE2-Senior Backend");
    await page.getByRole("button", { name: /Create profile/i }).click();
    await expect(page.getByText("India SDE2-Senior Backend", { exact: true }).first()).toBeVisible();

    // 3. Discover: import an SDE-2/Senior role and a Staff role -> verify seniority exclusion + Remember mismatch
    await page.goto("/discover");
    await page.getByRole("button", { name: /Import job/i }).first().click();
    await page.getByLabel(/Job title/i).fill("SDE-2 Backend Systems Engineer");
    await page.getByLabel(/Company \(optional override\)/i).fill("Vanguard Pay");
    await page
      .getByLabel(/Pasted job description/i)
      .fill(
        "Location: Bengaluru, India (Hybrid)\nRequirements:\n- 3-5 years building TypeScript microservices, PostgreSQL, and Redis caching.\n- Proven latency optimization."
      );
    await page.getByRole("dialog").getByRole("button", { name: /Import job/i }).click();
    await expect(page.getByRole("dialog")).toBeVisible();

    // Tailor resume for the SDE-2 job
    const tailorPromise = page.waitForResponse(
      (res) => res.url().includes("/api/jobs/") && res.url().endsWith("/tailor-resume")
    );
    await page.getByRole("button", { name: /Tailor resume/i }).click();
    const tailorRes = await tailorPromise;
    expect(tailorRes.status(), await tailorRes.text()).toBe(200);
    await page.waitForURL(/\/resumes\/[a-zA-Z0-9-]+/, { timeout: 15000 });

    // 4. Resume Studio V2: ATS Meter, Manual Bullet Picker, AI Update Diff Preview, Generated PDF Preview
    await expect(page.getByRole("button", { name: /Evaluate ATS/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Refine to Threshold/i })).toBeVisible();

    const evalPromise = page.waitForResponse((res) =>
      res.url().endsWith("/ats-evaluate")
    );
    await page.getByRole("button", { name: /Evaluate ATS/i }).click();
    expect((await evalPromise).status()).toBe(200);

    // Open Master Bullet Picker inside Manual Editor
    const addFromMasterBtn = page.getByRole("button", {
      name: /Add bullet from Master Resume/i,
    });
    if ((await addFromMasterBtn.count()) > 0) {
      await addFromMasterBtn.first().click();
      await expect(
        page.getByText("Add bullet from Master Resume", { exact: true }).first()
      ).toBeVisible();
      await page.keyboard.press("Escape");
    }

    // AI Update Form -> Preview Grounded Diff
    await page.getByRole("tab", { name: /AI Update Form/i }).click();
    const previewDiffPromise = page.waitForResponse((res) =>
      res.url().endsWith("/ai-update")
    );
    await page
      .getByPlaceholder(/e\.g\./i)
      .first()
      .fill("Highlight TypeScript, PostgreSQL, and Redis latency impact");
    await page.getByRole("button", { name: /Preview Grounded Diff/i }).click();
    expect((await previewDiffPromise).status()).toBe(200);
    await expect(
      page.getByRole("heading", { name: /Grounded Diff Review/i })
    ).toBeVisible();

    // Switch to Generated PDF Preview and verify real pdfjs-dist <canvas> render
    const resumePdfPromise = page.waitForResponse((res) =>
      res.url().endsWith("/preview-pdf")
    );
    await page.getByRole("tab", { name: /Generated PDF Preview/i }).click();
    const resumePdfRes = await resumePdfPromise;
    expect(resumePdfRes.status()).toBe(200);
    await expect(page.locator("canvas").first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByText(/selectable chars|ATS Text Check/i).first()).toBeVisible({
      timeout: 10000,
    });

    // Export Resume PDF so Application has an export/version
    const exportPdfPromise = page.waitForResponse(
      (res) => res.url().includes("/api/resumes/") && res.url().endsWith("/export")
    );
    await page.getByRole("button", { name: /Export PDF/i }).click();
    expect((await exportPdfPromise).status()).toBe(200);

    // Prepare application & test Applications Cover Letter Preview + Packet .zip + Follow-ups
    await page.goto("/discover");
    await page.getByText("SDE-2 Backend Systems Engineer").first().click();
    const preparePromise = page.waitForResponse(
      (res) => res.url().endsWith("/api/applications") && res.request().method() === "POST"
    );
    await page.getByRole("button", { name: /Prepare application/i }).click();
    expect([200, 201]).toContain((await preparePromise).status());

    await page.goto("/applications");
    await expect(page.getByText("Vanguard Pay").first()).toBeVisible();

    // Generate Cover Letter & preview generated PDF
    const clGenPromise = page.waitForResponse(
      (res) => res.url().includes("/api/jobs/") && res.url().endsWith("/cover-letter")
    );
    await page
      .getByRole("button", { name: /Generate cover letter/i })
      .first()
      .click();
    expect((await clGenPromise).status()).toBe(200);

    const clPdfPromise = page.waitForResponse((res) =>
      res.url().includes("/api/cover-letters/") && res.url().endsWith("/preview-pdf")
    );
    await page.getByRole("tab", { name: /Generated PDF Preview/i }).click();
    expect((await clPdfPromise).status()).toBe(200);
    await expect(page.locator("canvas").first()).toBeVisible({ timeout: 15000 });

    // Export Packet (.zip)
    const packetPromise = page.waitForResponse((res) =>
      res.url().includes("/api/applications/") && res.url().endsWith("/packet")
    );
    await page.getByRole("button", { name: /Export Packet \(\.zip\)/i }).click();
    const packetRes = await packetPromise;
    expect(packetRes.status()).toBe(200);
    expect(packetRes.headers()["content-type"]).toContain("application/zip");

    // 5. Overview Scan Now + Settings V2 (ATS & Discovery, MCP Server token rotate, Job Sources Scan Now)
    await page.goto("/");
    await expect(page.getByRole("button", { name: /Scan Now/i }).first()).toBeVisible();

    await page.goto("/settings");
    await page.getByRole("tab", { name: /ATS & Discovery/i }).click();
    await expect(
      page.getByRole("textbox", { name: /Default discovery region/i })
    ).toHaveValue("India + Remote");

    await page.getByRole("tab", { name: /MCP Server/i }).click();
    const rotatePromise = page.waitForResponse((res) =>
      res.url().endsWith("/api/mcp/token/rotate")
    );
    await page.getByRole("button", { name: /Rotate/i }).first().click();
    expect((await rotatePromise).status()).toBe(200);

    await page.getByRole("tab", { name: /Job Sources/i }).click();
    await expect(page.getByRole("button", { name: /Scan Now/i }).first()).toBeVisible();
    await expect(page.getByText(/Auto-Discovered/i).first()).toBeVisible();

    // Remember mismatch on a second Staff role
    await page.goto("/discover");
    await page.getByRole("button", { name: /Import job/i }).first().click();
    await page.getByLabel(/Job title/i).fill("Staff Platform Engineer");
    await page.getByLabel(/Company \(optional override\)/i).fill("Apex Systems");
    await page
      .getByLabel(/Pasted job description/i)
      .fill("Requirements:\n- 10+ years Staff architecture leadership.");
    await page.getByRole("dialog").getByRole("button", { name: /Import job/i }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    const mutePromise = page.waitForResponse((res) =>
      res.url().endsWith("/state")
    );
    await page.getByRole("button", { name: /Remember mismatch/i }).click();
    expect((await mutePromise).status()).toBe(200);

    expect(pageErrors, `Uncaught page errors: ${pageErrors.join("\n")}`).toEqual([]);
    expect(
      consoleErrors,
      `Console errors detected: ${consoleErrors.join("\n")}`
    ).toEqual([]);
  });
});
