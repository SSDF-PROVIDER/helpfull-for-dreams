import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  esbuild: { jsx: "automatic" }, // components are written in JSX; the Next compiler handles them in the app
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    fileParallelism: false,
    testTimeout: 30_000, // password hashing is deliberately slow; some tests do dozens
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}"],
    env: {
      MASTER_KEY: "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=",
      INDEX_KEY: "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI=",
    },
  },
});
