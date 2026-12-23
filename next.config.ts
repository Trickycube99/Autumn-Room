import { execSync } from "child_process";
import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";
import withSerwistInit from "@serwist/next";

let revision = "wp18-shell-v1";
try {
  revision = execSync("git rev-parse HEAD", { stdio: ["ignore", "pipe", "ignore"] })
    .toString()
    .trim();
} catch {
  // Fallback revision when git metadata is unavailable
}

const withSerwist = withSerwistInit({
  swSrc: "app/sw.ts",
  swDest: "public/sw.js",
  disable: process.env.NODE_ENV === "development",
  // Do NOT force a full-page reload on reconnect — ConnectionProvider refreshes
  // Orders and KDS gracefully while preserving unsaved form inputs (WP-18).
  reloadOnOnline: false,
  additionalPrecacheEntries: [
    { url: "/offline", revision },
    { url: "/install", revision },
  ],
  exclude: [
    /\.map$/,
    /^manifest.*\.js$/,
    // Keep excluded business/PII/API route stubs out of precache keys (WP-18)
    /chunks\/app\/api\//,
    /chunks\/app\/orders\//,
    /chunks\/app\/payments\//,
    /chunks\/app\/refunds\//,
    /chunks\/app\/invoices\//,
    /chunks\/app\/print\//,
    /chunks\/app\/cash\//,
    /chunks\/app\/reports\//,
    /chunks\/app\/dashboard\//,
    /chunks\/app\/customers\//,
    /chunks\/app\/kds\//,
    /chunks\/app\/dispatch\//,
  ],
});

const securityHeaders = [
  {
    key: "Content-Security-Policy",
    value: [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data:",
      "connect-src 'self' http://127.0.0.1:54321 ws://127.0.0.1:54321 http://localhost:54321 ws://localhost:54321 https://*.supabase.co wss://*.supabase.co",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "object-src 'none'",
    ].join("; "),
  },
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
  {
    key: "X-Frame-Options",
    value: "DENY",
  },
  {
    key: "Referrer-Policy",
    value: "strict-origin-when-cross-origin",
  },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  },
  {
    key: "X-Content-Type-Options",
    value: "nosniff",
  },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
    ];
  },
};

const sentryAuthToken = process.env.SENTRY_AUTH_TOKEN?.trim();

export default withSentryConfig(withSerwist(nextConfig), {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: sentryAuthToken,
  silent: !process.env.CI,
  sourcemaps: {
    disable: !sentryAuthToken,
  },
});
