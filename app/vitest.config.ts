import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    fileParallelism: false,
    testTimeout: 30_000, // password hashing is deliberately slow; some tests do dozens
    environment: "node",
    include: ["src/**/*.test.ts"],
    env: {
      MASTER_KEY: "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=",
      INDEX_KEY: "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI=",
    },
  },
});
