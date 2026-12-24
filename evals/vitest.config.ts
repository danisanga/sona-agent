import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { defineConfig } from "vitest/config";

if (existsSync("../.env")) loadEnvFile("../.env");

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    coverage: {
      reporter: ["text"],
      // A scoring bug invalidates every result. Elsewhere there is no coverage target.
      include: ["src/score.ts", "src/metrics.ts", "src/gate.ts"],
      thresholds: { 100: true },
    },
  },
});
