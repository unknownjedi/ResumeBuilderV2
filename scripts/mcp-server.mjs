#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  startMcpHttpServer,
  startMcpStdioServer,
} from "../server/mcp/server.ts";
import { closeHttpServerWithGrace } from "./lib/http-shutdown.mjs";

function parseArgs(argv) {
  let mode = "stdio";
  let port;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--http") {
      mode = "http";
    } else if (arg === "--stdio") {
      mode = "stdio";
    } else if (arg === "--port" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[i + 1], 10);
      if (Number.isInteger(parsed) && parsed >= 1024 && parsed <= 65535) {
        port = parsed;
      }
      i += 1;
    } else if (arg.startsWith("--port=")) {
      const parsed = Number.parseInt(arg.slice("--port=".length), 10);
      if (Number.isInteger(parsed) && parsed >= 1024 && parsed <= 65535) {
        port = parsed;
      }
    }
  }
  return { mode, port };
}

async function main() {
  const { mode, port } = parseArgs(process.argv.slice(2));
  if (mode === "http") {
    const started = await startMcpHttpServer({ port });
    process.stderr.write(
      `Personal Job Copilot MCP HTTP server listening on http://${started.host}:${started.port}/mcp\n`
    );
    let shuttingDown = false;
    const shutdown = () => {
      if (shuttingDown) return;
      shuttingDown = true;
      void closeHttpServerWithGrace(started.server).then(() => process.exit(0));
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    return;
  }

  await startMcpStdioServer();
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath && fileURLToPath(import.meta.url) === invokedPath) {
  main().catch((err) => {
    process.stderr.write(
      `MCP server failed: ${err instanceof Error ? err.message : String(err)}\n`
    );
    process.exit(1);
  });
}
