import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { resolveAppDataDir } from "../files/paths";
import { isPrivateOrReservedIp } from "../security/ssrf";

export class RenderedHtmlBrowserMissingError extends Error {
  readonly code = "PDF_BROWSER_MISSING";
  readonly installCommand: string;

  constructor(message: string, installCommand: string) {
    super(message);
    this.name = "RenderedHtmlBrowserMissingError";
    this.installCommand = installCommand;
  }
}

export class RenderedHtmlNavigationError extends Error {
  readonly code = "BLOCKED_URL";

  constructor(message: string) {
    super(message);
    this.name = "RenderedHtmlNavigationError";
  }
}

export interface RenderHtmlWithPlaywrightOptions {
  /** Overall navigation + settle budget. Defaults to 20s and is capped at 60s. */
  timeoutMs?: number;
  /** Extra time to let client-side rendering finish after load/network idle. */
  settleMs?: number;
  /** Wrapper text used in browser-selection and navigation errors. */
  label?: string;
}

const DEFAULT_RENDER_TIMEOUT_MS = 20_000;
const MAX_RENDER_TIMEOUT_MS = 60_000;
const DEFAULT_SETTLE_MS = 250;
const NETWORK_IDLE_BUDGET_MS = 5_000;

function clampTimeout(value: unknown, fallback: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return Math.min(Math.max(1_000, Math.floor(value)), max);
}

function clampSettleMs(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return DEFAULT_SETTLE_MS;
  }
  return Math.min(Math.floor(value), 5_000);
}

function getManagedPlaywrightBrowsersDir(): string {
  return path.join(resolveAppDataDir(), "runtime", "playwright-browsers");
}

function buildMissingBrowserError(
  browsersDir: string,
  label: string
): RenderedHtmlBrowserMissingError {
  const installCommand = `PLAYWRIGHT_BROWSERS_PATH="${browsersDir}" npx playwright install chromium`;
  return new RenderedHtmlBrowserMissingError(
    `Playwright Chromium runtime is not installed. Run \`${installCommand}\` (or \`npm run setup:pdf-browser\`) to enable ${label}.`,
    installCommand
  );
}

function isMissingExecutableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes("Executable doesn't exist") ||
    msg.includes("browserType.launch") ||
    msg.includes("Failed to launch") ||
    msg.includes("ENOENT")
  );
}

/**
 * Rejects non-http(s) URLs and literal loopback/private hosts before the
 * browser navigates. DNS-based validation stays with the caller (the scrape
 * connector validates the page URL through the SSRF helper first).
 */
export function assertNavigableHttpUrl(input: string | URL): URL {
  let parsed: URL;
  try {
    parsed = input instanceof URL ? input : new URL(input);
  } catch (err) {
    throw new RenderedHtmlNavigationError(
      `Rendered HTML url is not a valid URL.${
        err instanceof Error ? ` (${err.message})` : ""
      }`
    );
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new RenderedHtmlNavigationError(
      `Refusing to render URL with protocol ${parsed.protocol}; only http and https are allowed.`
    );
  }

  if (parsed.username || parsed.password) {
    throw new RenderedHtmlNavigationError(
      "Rendered HTML url must not contain embedded credentials."
    );
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, "").trim().toLowerCase();
  if (!hostname) {
    throw new RenderedHtmlNavigationError("Rendered HTML url hostname is missing.");
  }

  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local")
  ) {
    throw new RenderedHtmlNavigationError(
      "Local hostnames are not permitted for rendered scraping."
    );
  }

  if (net.isIP(hostname) !== 0 && isPrivateOrReservedIp(hostname)) {
    throw new RenderedHtmlNavigationError(
      "Target IP address is in a private or reserved range."
    );
  }

  return parsed;
}

/**
 * Fetches a JavaScript-rendered page with headless Playwright Chromium and
 * returns the post-render DOM HTML. The browser launch path mirrors
 * `server/documents/resume-renderer.ts` (`PLAYWRIGHT_BROWSERS_PATH`, the app
 * data browsers directory, and `PDF_BROWSER_EXECUTABLE_PATH`).
 */
export async function renderHtmlWithPlaywright(
  url: string | URL,
  options: RenderHtmlWithPlaywrightOptions = {}
): Promise<string> {
  const targetUrl = assertNavigableHttpUrl(url);
  const label = options.label ?? "rendered HTML scraping";
  const timeoutMs = clampTimeout(
    options.timeoutMs,
    DEFAULT_RENDER_TIMEOUT_MS,
    MAX_RENDER_TIMEOUT_MS
  );
  const settleMs = clampSettleMs(options.settleMs);

  const browsersDir =
    process.env.PLAYWRIGHT_BROWSERS_PATH?.trim() ||
    getManagedPlaywrightBrowsersDir();

  if (
    !process.env.PLAYWRIGHT_BROWSERS_PATH?.trim() &&
    fs.existsSync(/*turbopackIgnore: true*/ browsersDir)
  ) {
    process.env.PLAYWRIGHT_BROWSERS_PATH = browsersDir;
  }

  const overridePath = process.env.PDF_BROWSER_EXECUTABLE_PATH?.trim();
  if (overridePath && !fs.existsSync(/*turbopackIgnore: true*/ overridePath)) {
    throw buildMissingBrowserError(browsersDir, label);
  }

  const pw = await import("playwright");
  let executablePath = overridePath || "";
  if (!executablePath) {
    try {
      executablePath = pw.chromium.executablePath();
    } catch {
      throw buildMissingBrowserError(browsersDir, label);
    }
    if (
      !executablePath ||
      !fs.existsSync(/*turbopackIgnore: true*/ executablePath)
    ) {
      throw buildMissingBrowserError(browsersDir, label);
    }
  }

  let browser: Awaited<ReturnType<typeof pw.chromium.launch>> | null = null;

  try {
    try {
      browser = await pw.chromium.launch({
        headless: true,
        executablePath,
        args: ["--no-sandbox", "--disable-dev-shm-usage"],
      });
    } catch (err) {
      if (isMissingExecutableError(err)) {
        throw buildMissingBrowserError(browsersDir, label);
      }
      throw err;
    }

    const context = await browser.newContext({
      javaScriptEnabled: true,
      viewport: { width: 1366, height: 900 },
    });

    try {
      const page = await context.newPage();
      page.setDefaultTimeout(timeoutMs);
      page.setDefaultNavigationTimeout(timeoutMs);

      // Re-check every main-frame navigation (including redirect hops) so the
      // browser cannot be bounced from a public URL to a loopback/private host.
      const mainFrame = page.mainFrame();
      await page.route("**/*", (route) => {
        const request = route.request();
        if (request.isNavigationRequest() && request.frame() === mainFrame) {
          try {
            assertNavigableHttpUrl(request.url());
          } catch {
            return route.abort();
          }
        }
        return route.continue();
      });

      const deadline = Date.now() + timeoutMs;
      const remaining = () => Math.max(0, deadline - Date.now());

      await page.goto(targetUrl.toString(), {
        waitUntil: "domcontentloaded",
        timeout: timeoutMs,
      });

      const networkIdleBudget = Math.min(NETWORK_IDLE_BUDGET_MS, remaining());
      if (networkIdleBudget > 0) {
        await page
          .waitForLoadState("networkidle", { timeout: networkIdleBudget })
          .catch(() => undefined);
      }

      const settleBudget = Math.min(settleMs, remaining());
      if (settleBudget > 0) {
        await page.waitForTimeout(settleBudget);
      }

      return await page.content();
    } finally {
      await context.close().catch(() => undefined);
    }
  } finally {
    if (browser) {
      await browser.close().catch(() => undefined);
    }
  }
}
