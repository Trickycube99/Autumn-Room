import { afterEach, describe, expect, it, vi } from "vitest";
import manifest from "../../app/manifest";
import { getOfflineWriteError, OFFLINE_WRITE_ERROR_MESSAGE } from "@/lib/connectivity";
import {
  DRAFT_MAX_AGE_MS,
  getDraftKey,
  isDraftExpired,
  type DraftFormName,
} from "@/lib/draft-store";
import { isCacheExcludedUrl, SW_EXCLUDED_PATTERNS } from "@/lib/sw-cache-config";

describe("WP-18 manifest, SW exclusion config, draft store keys/expiry, and offline guard", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("validates web app manifest fields and icons (192 and 512 px)", () => {
    const m = manifest();
    expect(m.name).toBe("Autumn Room");
    expect(m.short_name).toBe("Autumn Room");
    expect(m.display).toBe("standalone");
    expect(m.start_url).toBe("/");
    expect(m.theme_color).toBe("#a64628");
    expect(m.background_color).toBe("#faf8f5");
    expect(m.icons?.some((i) => i.sizes === "192x192" && i.src === "/icons/icon-192.png")).toBe(
      true,
    );
    expect(m.icons?.some((i) => i.sizes === "512x512" && i.src === "/icons/icon-512.png")).toBe(
      true,
    );
  });

  it("excludes all /api, business data, PII, and Supabase URLs while allowing app shell assets", () => {
    expect(SW_EXCLUDED_PATTERNS.length).toBeGreaterThanOrEqual(8);

    const excluded = [
      "/api/orders",
      "/api/orders/123/payments",
      "/api/customers",
      "/api/cash/sessions",
      "/api/reports/financial",
      "/orders",
      "/orders/new",
      "/orders/00000000-0000-0000-0000-000000000001",
      "/payments",
      "/refunds",
      "/invoices",
      "/print/receipt/123",
      "/cash",
      "/expenses",
      "/reports",
      "/dashboard",
      "/exports",
      "/customers",
      "/customers/123",
      "/kds",
      "/dispatch",
      "/health",
      "http://127.0.0.1:54321/rest/v1/orders",
      "https://example.supabase.co/auth/v1/token",
    ];
    for (const url of excluded) {
      expect(isCacheExcludedUrl(url), `expected excluded: ${url}`).toBe(true);
    }

    const allowed = [
      "/offline",
      "/install",
      "/manifest.webmanifest",
      "/icons/icon-192.png",
      "/icons/icon-512.png",
      "/_next/static/chunks/framework-abc123.js",
    ];
    for (const url of allowed) {
      expect(isCacheExcludedUrl(url), `expected allowed: ${url}`).toBe(false);
    }
  });

  it("namespaces drafts by user and form across all 5 forms and expires after 24 hours", () => {
    const forms: DraftFormName[] = [
      "new-order",
      "customer-create",
      "product-editor",
      "settings-workspace",
      "staff-user-create",
    ];
    const keys = forms.map((f) => getDraftKey(f, "user-1"));
    expect(new Set(keys).size).toBe(5);
    expect(getDraftKey("new-order", "user-1")).not.toBe(getDraftKey("new-order", "user-2"));

    const now = 1_700_000_000_000;
    expect(isDraftExpired(now - DRAFT_MAX_AGE_MS, now)).toBe(false);
    expect(isDraftExpired(now - DRAFT_MAX_AGE_MS - 1, now)).toBe(true);
  });

  it("blocks writes cleanly when navigator.onLine is false", () => {
    vi.stubGlobal("navigator", { onLine: true });
    expect(getOfflineWriteError()).toBeNull();

    vi.stubGlobal("navigator", { onLine: false });
    expect(getOfflineWriteError()).toBe(OFFLINE_WRITE_ERROR_MESSAGE);
    expect(getOfflineWriteError()).toMatch(/not connected/i);
  });
});
