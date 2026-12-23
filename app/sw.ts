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

// 1. Strict NetworkOnly rules for ALL excluded business/PII/API routes FIRST.
const exclusionRules: RuntimeCaching[] = SW_EXCLUDED_PATTERNS.map((rule) => ({
  matcher: ({ url }) => rule.pattern.test(url.pathname) || rule.pattern.test(url.href),
  handler: new NetworkOnly(),
}));

// 2. App shell & static asset caching ONLY.
const staticAssetRules: RuntimeCaching[] = [
  {
    matcher: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith("/_next/static/"),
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
