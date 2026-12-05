import type { NextConfig } from "next";
import { SECURITY_HEADERS } from "./src/lib/security-headers";

const config: NextConfig = {
  // Plan section 15: a normal Node server, not serverless.
  output: "standalone",
  poweredByHeader: false,
  reactStrictMode: true,
  headers: async () => [{ source: "/:path*", headers: [...SECURITY_HEADERS] }],
};

export default config;
