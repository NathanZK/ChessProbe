import type { NextConfig } from "next";
import { BundledPackagesPlugin } from "../licenses/lib/bundled-packages.cjs";
import policy from "../licenses/policy.json";

const demo = process.env.NEXT_PUBLIC_DEMO_MODE === "true";

const nextConfig: NextConfig = {
  // A production client build fails on an npm package that the licence inventory does not list.
  webpack: (config, { dev, isServer }) => {
    if (!dev && !isServer) config.plugins.push(new BundledPackagesPlugin(policy));
    return config;
  },
  // Next.js turns the build worker off for a custom webpack hook unless asked: keep building as before.
  experimental: { webpackBuildWorker: true },
  // Always defined, so the bundler sees a constant and leaves the demo's data out of the normal build.
  env: { NEXT_PUBLIC_DEMO_MODE: String(demo) },
  // The static demo (#890) is exported under the Pages base path; trailing slashes give each route an index.html,
  // since GitHub Pages cannot rewrite `/login` to `login.html`.
  ...(demo ? { output: "export", basePath: process.env.NEXT_PUBLIC_BASE_PATH || undefined, trailingSlash: true } : {}),
};

export default nextConfig;
