import type { NextConfig } from "next";

/**
 * Every response carries these. HTML pages also get a nonce-based script
 * policy from middleware.ts (lib/csp.ts). The policy here only forbids
 * framing, so it never loosens the page policy: a browser enforces both.
 */
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  eslint: { ignoreDuringBuilds: false },
  // A demo build (NEXT_PUBLIC_BOTLINE_DEMO=1) can go to its own directory so it never replaces the real build.
  distDir: process.env.BOTLINE_DIST_DIR || ".next",
  serverExternalPackages: ["sharp", "postgres"],
  // Serverless functions only ship files the build traces. Boot reads
  // migrations/ from disk, and that read is dynamic, so include the folder.
  outputFileTracingIncludes: {
    "*": ["./migrations/**/*"],
    "/**": ["./migrations/**/*"],
  },
  async redirects() {
    return [{ source: "/sign-in", destination: "/dashboard/sign-in", permanent: false }];
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
