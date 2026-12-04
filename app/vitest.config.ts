import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    fileParallelism: false,
    environment: "node",
    include: ["src/**/*.test.ts"],
    env: {
      MASTER_KEY: "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=",
      INDEX_KEY: "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI=",
    },
  },
});
