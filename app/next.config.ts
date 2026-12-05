import type { NextConfig } from "next";

const config: NextConfig = {
  // Plan section 15: a normal Node server, not serverless.
  output: "standalone",
  poweredByHeader: false,
  reactStrictMode: true,
};

export default config;
