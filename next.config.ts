import type { NextConfig } from "next";
import { PAGE_CSP } from "./lib/server/html";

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
  serverExternalPackages: ["sharp", "postgres"],
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // Later entries win for the same header. These two pages are plain HTML forms with no script.
      { source: "/dashboard", headers: [{ key: "Content-Security-Policy", value: PAGE_CSP }] },
      { source: "/dashboard/sign-in", headers: [{ key: "Content-Security-Policy", value: PAGE_CSP }] },
    ];
  },
};

export default nextConfig;
