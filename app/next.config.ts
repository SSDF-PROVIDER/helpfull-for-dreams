import type { NextConfig } from "next";
import { DOCUMENT_FRAME_HEADERS, DOCUMENT_VIEWER_PATH, SECURITY_HEADERS } from "./src/lib/security-headers";

const config: NextConfig = {
  // Plan section 15: a normal Node server, not serverless.
  output: "standalone",
  poweredByHeader: false,
  // Development only: other addresses (e.g. this machine's LAN IP, for testing on a phone) allowed to load the dev server's scripts.
  allowedDevOrigins: process.env.DEV_ORIGINS ? process.env.DEV_ORIGINS.split(",") : [],
  reactStrictMode: true,
  // Reading ID cards (src/lib/id-card.ts): these load their own files at run time, so they are left out of the bundle and
  // those files are copied into the standalone server.
  serverExternalPackages: ["sharp", "tesseract.js", "zxing-wasm"],
  outputFileTracingIncludes: {
    "/api/auth/student/fallback/start": [
      "./node_modules/@tesseract.js-data/eng/4.0.0_best_int/*", "./node_modules/tesseract.js/**/*", "./node_modules/tesseract.js-core/**/*", "./node_modules/zxing-wasm/dist/reader/*",
      ...["bmp-js", "idb-keyval", "is-url", "node-fetch", "whatwg-url", "tr46", "webidl-conversions", "opencollective-postinstall", "regenerator-runtime", "wasm-feature-detect", "zlibjs"].map((p) => `./node_modules/${p}/**/*`),
    ],
  },
  headers: async () => [
    { source: "/:path*", headers: [...SECURITY_HEADERS] },
    { source: DOCUMENT_VIEWER_PATH, headers: [...DOCUMENT_FRAME_HEADERS] }, // our own viewer frames a claim document (#52)
  ],
};

export default config;
