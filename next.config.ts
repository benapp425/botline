import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  eslint: { ignoreDuringBuilds: false },
  serverExternalPackages: ["sharp", "postgres"],
};

export default nextConfig;
