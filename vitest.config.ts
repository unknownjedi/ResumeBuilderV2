import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  test: {
    environment: "node",
    // The 1,000-pair matching benchmark and the worker/SQLite suites are heavy;
    // under full-suite parallelism their default 5s/20s budgets are too tight.
    testTimeout: 60_000,
    include: ["tests/unit/**/*.test.ts", "tests/integration/**/*.test.ts", "tests/ai-evals/**/*.test.ts"],
    exclude: ["node_modules", ".next", "worker/dist", "tests/e2e/**"],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
    },
  },
});
