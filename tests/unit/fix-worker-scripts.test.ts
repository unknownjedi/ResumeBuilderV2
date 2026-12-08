import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function onceEvent(emitter: NodeJS.EventEmitter, event: string): Promise<unknown> {
  return new Promise((resolve) => emitter.once(event, resolve));
}

describe("E2E runner app-data isolation", () => {
  it("creates a fresh throwaway APP_DATA_DIR per run", async () => {
    // @ts-expect-error - plain ESM helper module has no type declarations
    const mod = await import("../../scripts/run-playwright-tests.mjs");
    const first = mod.createE2EAppDataDir() as string;
    const second = mod.createE2EAppDataDir() as string;
    try {
      expect(first).not.toBe(second);
      expect(path.dirname(first)).toBe(os.tmpdir());
      expect(fs.statSync(first).isDirectory()).toBe(true);
      if (process.platform !== "win32") {
        expect(fs.statSync(first).mode & 0o777).toBe(0o700);
      }
    } finally {
      fs.rmSync(first, { recursive: true, force: true });
      fs.rmSync(second, { recursive: true, force: true });
    }
  });
});

describe("MCP HTTP script shutdown", () => {
  it("force-closes a keep-alive client after the grace window", async () => {
    const { closeHttpServerWithGrace } = await import(
      // @ts-expect-error - plain ESM helper module has no type declarations
      "../../scripts/lib/http-shutdown.mjs"
    );

    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", () => resolve())
    );
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;

    const socket = net.connect(port, "127.0.0.1");
    try {
      await onceEvent(socket, "connect");
      socket.write(
        "GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n"
      );
      await onceEvent(socket, "data");

      const startedAt = Date.now();
      await closeHttpServerWithGrace(server, 50);
      // Without closeAllConnections this would wait on the keep-alive socket.
      expect(Date.now() - startedAt).toBeLessThan(2_000);
    } finally {
      socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 10_000);
});

describe("local dev runner shutdown budget", () => {
  it("waits longer than the worker's 5s drain budget before SIGKILL", async () => {
    // @ts-expect-error - plain ESM script has no type declarations
    const runLocal = await import("../../scripts/run-local.mjs");
    expect(runLocal.FORCE_KILL_AFTER_MS).toBeGreaterThanOrEqual(5_000);
  });
});

describe("Windows .cmd spawn handling", () => {
  it("uses a shell for .cmd shims in both CLI scripts", () => {
    for (const script of [
      "scripts/setup-pdf-browser.mjs",
      "scripts/run-playwright-tests.mjs",
    ]) {
      const source = fs.readFileSync(path.join(REPO_ROOT, script), "utf-8");
      expect(source).toContain('shell: process.platform === "win32"');
    }
  });
});
