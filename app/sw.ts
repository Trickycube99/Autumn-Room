/// <reference lib="webworker" />
import type { PrecacheEntry, RuntimeCaching, SerwistGlobalConfig } from "serwist";
import { CacheFirst, NetworkFirst, NetworkOnly, Serwist } from "serwist";
import { SW_EXCLUDED_PATTERNS } from "@/lib/sw-cache-config";

declare global {
  interface WorkerGlobalScope extends SerwistGlobalConfig {
    __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
  }
}

declare const self: ServiceWorkerGlobalScope;

// Bypass the SW fetch handler completely for API & Supabase data calls so
// Chromium goes straight to the network (never touches tokens or API payloads,
// never interferes with network tooling or mocks). Excluded document routes
// still use NetworkOnly below so offline navigation shows the static /offline shell.
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  const isApiOrSupabase =
    url.pathname.startsWith("/api/") ||
    url.pathname === "/api" ||
    url.pathname.startsWith("/health") ||
    /(127\.0\.0\.1:54321|localhost:54321|\.supabase\.co)/i.test(url.href);
  if (isApiOrSupabase) {
    event.stopImmediatePropagation();
  }
});

// 1. Strict NetworkOnly rules for ALL excluded business/PII/API routes FIRST.
const exclusionRules: RuntimeCaching[] = SW_EXCLUDED_PATTERNS.map((rule) => ({
  matcher: ({ url }) => rule.pattern.test(url.pathname) || rule.pattern.test(url.href),
  handler: new NetworkOnly(),
}));

// 2. App shell & static asset caching ONLY.
const EXCLUDED_STATIC_CHUNK_SEGMENTS = [
  "/_next/static/chunks/app/api/",
  "/_next/static/chunks/app/orders/",
  "/_next/static/chunks/app/payments/",
  "/_next/static/chunks/app/refunds/",
  "/_next/static/chunks/app/invoices/",
  "/_next/static/chunks/app/print/",
  "/_next/static/chunks/app/cash/",
  "/_next/static/chunks/app/reports/",
  "/_next/static/chunks/app/dashboard/",
  "/_next/static/chunks/app/customers/",
  "/_next/static/chunks/app/kds/",
  "/_next/static/chunks/app/dispatch/",
];

const staticAssetRules: RuntimeCaching[] = [
  {
    matcher: ({ url, sameOrigin }) =>
      sameOrigin &&
      url.pathname.startsWith("/_next/static/") &&
      !EXCLUDED_STATIC_CHUNK_SEGMENTS.some((seg) => url.pathname.startsWith(seg)),
    handler: new CacheFirst({
      cacheName: "autumn-room-static-assets-v1",
    }),
  },
  {
    matcher: ({ url, sameOrigin }) =>
      sameOrigin &&
      (url.pathname.startsWith("/icons/") || url.pathname === "/manifest.webmanifest"),
    handler: new CacheFirst({
      cacheName: "autumn-room-pwa-assets-v1",
    }),
  },
  {
    matcher: ({ request, url, sameOrigin }) =>
      sameOrigin &&
      request.method === "GET" &&
      (url.pathname === "/offline" || url.pathname === "/install"),
    handler: new NetworkFirst({
      cacheName: "autumn-room-app-shell-v1",
      networkTimeoutSeconds: 3,
    }),
  },
];

const serwist = new Serwist({
  precacheEntries: self.__SW_MANIFEST,
  skipWaiting: true,
  clientsClaim: true,
  navigationPreload: false,
  runtimeCaching: [...exclusionRules, ...staticAssetRules],
  fallbacks: {
    entries: [
      {
        url: "/offline",
        matcher: ({ request }) => request.destination === "document",
      },
    ],
  },
});

serwist.addEventListeners();
