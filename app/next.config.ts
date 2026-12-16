import type { NextConfig } from "next";
import { DOCUMENT_FRAME_HEADERS, DOCUMENT_VIEWER_PATH, SECURITY_HEADERS } from "./src/lib/security-headers";

const config: NextConfig = {
  // Plan section 15: a normal Node server, not serverless.
  output: "standalone",
  poweredByHeader: false,
  // Development only: other addresses (e.g. this machine's LAN IP, for testing on a phone) allowed to load the dev server's scripts.
  allowedDevOrigins: process.env.DEV_ORIGINS ? process.env.DEV_ORIGINS.split(",") : [],
  reactStrictMode: true,
  headers: async () => [
    { source: "/:path*", headers: [...SECURITY_HEADERS] },
    { source: DOCUMENT_VIEWER_PATH, headers: [...DOCUMENT_FRAME_HEADERS] }, // our own viewer frames a claim document (#52)
  ],
};

export default config;
