import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { createClient } from "@supabase/supabase-js";
import { eq } from "drizzle-orm";
import { expect, test } from "@playwright/test";
import { closeDatabase, getDb } from "@/server/db";
import { users } from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";
import { createCategory, createProduct } from "@/server/services/menu";
import { addTaxRate, createTaxCategory } from "@/server/services/settings";
import type { AuthenticatedUser } from "@/server/auth/session";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Missing local Supabase env vars");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

test.describe("WP-18 PWA manifest, SW cache exclusions, drafts, offline write-blocking & reconnect", () => {
  const testPassword = `TestPass!${randomUUID().slice(0, 8)}`;
  const createdAuthIds: string[] = [];
  let ownerEmail = "";
  let ownerUserId = "";
  let prodSku = "";

  test.beforeAll(async ({}, testInfo) => {
    const db = getDb();
    const admin = getAdminClient();
    const seeded = await seedIdentity(db);
    const tag = `${testInfo.project.name}-${randomUUID().slice(0, 5)}`.toUpperCase();

    ownerEmail = `wp18-own-${tag.toLowerCase()}@autumnroom.local`;
    const { data, error } = await admin.auth.admin.createUser({
      email: ownerEmail,
      password: testPassword,
      email_confirm: true,
    });
    if (error || !data.user) throw new Error(error?.message ?? "createUser failed");
    ownerUserId = data.user.id;
    createdAuthIds.push(ownerUserId);

    await db.insert(users).values({
      id: ownerUserId,
      businessId: DEFAULT_BUSINESS_ID,
      fullName: `WP18 Owner ${tag}`,
      email: ownerEmail,
      roleId: seeded.roleIds.owner,
    });

    const ownerActor: AuthenticatedUser = {
      id: ownerUserId,
      businessId: DEFAULT_BUSINESS_ID,
      fullName: `WP18 Owner ${tag}`,
      email: ownerEmail,
      roleId: seeded.roleIds.owner,
      roleKey: "owner",
      roleName: "Owner",
      permissions: new Set(DEFAULT_ROLE_PERMISSIONS.owner),
      isActive: true,
      onShift: true,
      lastSeenAt: null,
    };

    const taxCat = await createTaxCategory(db, ownerActor, {
      code: `WP18_${tag.replaceAll("-", "_")}`,
      name: `WP18 Tax ${tag}`,
    });
    await addTaxRate(db, ownerActor, {
      taxCategoryId: taxCat.id,
      component: "CGST",
      rateBps: 250,
      effectiveFrom: "2020-01-01",
      effectiveTo: null,
    });
    const cat = await createCategory(db, ownerActor, { name: `WP18 Cat ${tag}` });
    prodSku = `WP18-${tag}`;
    await createProduct(db, ownerActor, {
      name: `WP18 Brew ${tag}`,
      sku: prodSku,
      categoryId: cat.id,
      basePricePaise: 15000n,
      taxCategoryId: taxCat.id,
      station: "BAR",
      isAvailable: true,
    });
  });

  test.afterAll(async () => {
    const db = getDb();
    const admin = getAdminClient();
    for (const id of createdAuthIds) {
      await db
        .update(users)
        .set({ isActive: false, deactivatedAt: new Date() })
        .where(eq(users.id, id));
      await admin.auth.admin.deleteUser(id).catch(() => undefined);
    }
    await closeDatabase();
  });

  async function signIn(page: import("@playwright/test").Page) {
    await page.goto("/sign-in");
    await page.getByLabel("Email address").fill(ownerEmail);
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("link", { name: "Orders queue" })).toBeVisible();
  }

  test("validates manifest, /install guidance, SW cache exclusions, and offline /offline shell", async ({
    page,
    context,
  }) => {
    // 1. Validate manifest JSON & icons
    const manifestRes = await page.request.get("/manifest.webmanifest");
    expect(manifestRes.status()).toBe(200);
    const m = (await manifestRes.json()) as {
      name: string;
      short_name: string;
      display: string;
      theme_color: string;
      start_url: string;
      icons: Array<{ src: string; sizes: string; type: string }>;
    };
    expect(m.name).toBe("Autumn Room");
    expect(m.short_name).toBe("Autumn Room");
    expect(m.display).toBe("standalone");
    expect(m.theme_color).toBe("#a64628");
    expect(m.start_url).toBe("/");
    expect(m.icons.some((i) => i.sizes === "192x192")).toBe(true);
    expect(m.icons.some((i) => i.sizes === "512x512")).toBe(true);

    for (const icon of m.icons) {
      const iconRes = await page.request.get(icon.src);
      expect(iconRes.status()).toBe(200);
      expect(iconRes.headers()["content-type"]).toContain("image/png");
    }

    // 2. /install page renders manual steps without horizontal scroll
    await page.goto("/install");
    await expect(page.getByRole("heading", { name: /Install Autumn Room/i })).toBeVisible();
    await expect(page.getByRole("heading", { name: /Android \(Google Chrome\)/i })).toBeVisible();
    await expect(page.getByRole("heading", { name: /Windows \(Microsoft Edge\)/i })).toBeVisible();
    await expect(page.getByRole("heading", { name: /Windows \(Google Chrome\)/i })).toBeVisible();
    const dims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(dims.scrollWidth).toBeLessThanOrEqual(dims.clientWidth);

    // 3. Wait for production Serwist SW to activate & control the page
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });

    // Visit business/PII pages while online; SW must NEVER cache them
    await signIn(page);
    await page.goto("/orders");
    await page.goto("/customers");
    await page.goto("/cash");
    await page.goto("/reports");
    await page.goto("/offline");
    await expect(page.getByTestId("offline-app-shell")).toBeVisible();

    // 4. Inspect EVERY cache key in Cache Storage — zero excluded business/PII/API entries
    const cachedUrls = await page.evaluate(async () => {
      const names = await caches.keys();
      const urls: string[] = [];
      for (const name of names) {
        const cache = await caches.open(name);
        const reqs = await cache.keys();
        for (const req of reqs) {
          urls.push(req.url);
        }
      }
      return urls;
    });

    const forbiddenSegments = [
      "/api/",
      "/orders",
      "/payments",
      "/refunds",
      "/invoices",
      "/cash",
      "/reports",
      "/customers",
    ];
    for (const url of cachedUrls) {
      const pathname = new URL(url).pathname;
      for (const seg of forbiddenSegments) {
        expect(pathname, `SW cached forbidden URL: ${url}`).not.toContain(seg);
      }
    }
    expect(cachedUrls.some((u) => new URL(u).pathname === "/offline")).toBe(true);

    // 5. Offline navigation loads precached /offline app shell
    await context.setOffline(true);
    try {
      await page.goto("/offline");
      await expect(page.getByTestId("offline-app-shell")).toBeVisible();
    } finally {
      await context.setOffline(false);
    }
  });

  test("blocks offline order writes without queueing, preserves draft, tests discard & 24h expiry, and shows 3 connection states + reconnect refresh", async ({
    page,
    context,
  }) => {
    await signIn(page);

    // --- Part A: Offline write blocking & draft survival ---
    await page.goto("/orders/new?source=PHONE");
    await expect(page.getByTestId("global-connection-state")).toHaveAttribute(
      "data-state",
      "online",
    );

    await page.getByLabel("Customer name").fill("Offline Survivor");
    await page.getByTestId(`picker-product-${prodSku}`).getByRole("button").click();
    await page.waitForTimeout(3500); // auto-save to IndexedDB

    const apiOrderPosts: string[] = [];
    page.on("request", (req) => {
      if (req.method() === "POST" && req.url().includes("/api/orders")) {
        apiOrderPosts.push(req.url());
      }
    });

    await context.setOffline(true);
    await expect(page.getByTestId("global-connection-state")).toHaveAttribute(
      "data-state",
      "offline",
    );
    await expect(page.getByTestId("global-connection-state")).toContainText("Offline");

    await page.getByRole("button", { name: "Create order" }).click();
    await expect(page.getByRole("alert").filter({ hasText: /not connected/i })).toBeVisible();
    expect(apiOrderPosts).toHaveLength(0);
    await expect(page.getByLabel("Customer name")).toHaveValue("Offline Survivor");

    // Reconnect and verify draft is still present on reload (offered, NOT restored silently)
    await context.setOffline(false);
    await expect(page.getByTestId("global-connection-state")).toHaveAttribute(
      "data-state",
      "online",
    );

    await page.reload();
    await expect(page.getByTestId("draft-recovery-notice")).toBeVisible();
    await expect(page.getByLabel("Customer name")).toHaveValue("");

    // Discard removes draft from IndexedDB
    await page.getByRole("button", { name: "Discard draft" }).click();
    await expect(page.getByTestId("draft-recovery-notice")).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId("draft-recovery-notice")).toHaveCount(0);

    // --- Part B: >24h expired draft is purged on next load ---
    const expiredDraftKey = `autumn-room-draft-v1:${ownerUserId}:new-order`;
    await page.evaluate(async (key) => {
      await new Promise<void>((resolve, reject) => {
        const openReq = indexedDB.open("keyval-store");
        openReq.onupgradeneeded = () => {
          openReq.result.createObjectStore("keyval");
        };
        openReq.onerror = () => reject(openReq.error);
        openReq.onsuccess = () => {
          const db = openReq.result;
          const tx = db.transaction("keyval", "readwrite");
          tx.objectStore("keyval").put(
            {
              version: 1,
              formName: "new-order",
              userId: key.split(":")[1],
              savedAt: Date.now() - (24 * 60 * 60 * 1000 + 60_000),
              data: {
                channel: "PHONE",
                customerId: null,
                customerName: "Expired Ghost",
                customerPhone: "",
                createCustomerIfMissing: false,
                fulfilment: "PICKUP",
                deliveryAddress: "",
                deliveryAreaId: "",
                discountRupees: "0",
                paymentState: "UNPAID",
                paymentMethod: "UPI",
                notes: "",
                cart: [],
              },
            },
            key,
          );
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        };
      });
    }, expiredDraftKey);

    await page.reload();
    await expect(page.getByTestId("draft-recovery-notice")).toHaveCount(0);
    const stillExists = await page.evaluate(async (key) => {
      return await new Promise<boolean>((resolve, reject) => {
        const openReq = indexedDB.open("keyval-store");
        openReq.onerror = () => reject(openReq.error);
        openReq.onsuccess = () => {
          const tx = openReq.result.transaction("keyval", "readonly");
          const getReq = tx.objectStore("keyval").get(key);
          getReq.onsuccess = () => resolve(getReq.result !== undefined);
          getReq.onerror = () => reject(getReq.error);
        };
      });
    }, expiredDraftKey);
    expect(stillExists).toBe(false);

    // --- Part C: 3 connection states + reconnect refresh on /orders and /kds ---
    await page.goto("/orders");
    await expect(page.getByTestId("global-connection-state")).toHaveAttribute(
      "data-state",
      "online",
    );
    await expect(page.getByTestId("global-last-sync")).toBeVisible();

    let orderRefreshHits = 0;
    let releaseOrderRefresh: () => void = () => undefined;
    const orderRefreshGate = new Promise<void>((resolve) => {
      releaseOrderRefresh = resolve;
    });
    await page.route("**/api/orders*", async (route) => {
      orderRefreshHits += 1;
      await orderRefreshGate;
      await route.continue();
    });

    await context.setOffline(true);
    await expect(page.getByTestId("global-connection-state")).toContainText("Offline");

    await context.setOffline(false);
    await expect(page.getByTestId("global-connection-state")).toContainText("Reconnecting");
    releaseOrderRefresh();
    await expect(page.getByTestId("global-connection-state")).toContainText("Online");
    expect(orderRefreshHits).toBeGreaterThanOrEqual(1);
    await expect(page.getByTestId("global-last-sync")).toBeVisible();

    // Verify KDS reconnect listener also triggers immediate refresh
    let kdsRefreshHits = 0;
    await page.unroute("**/api/orders*");
    await page.goto("/kds");
    await page.route("**/api/kds/tickets", async (route) => {
      kdsRefreshHits += 1;
      await route.continue();
    });
    await context.setOffline(true);
    await expect(page.getByTestId("global-connection-state")).toContainText("Offline");
    await context.setOffline(false);
    await expect(page.getByTestId("global-connection-state")).toContainText("Online");
    expect(kdsRefreshHits).toBeGreaterThanOrEqual(1);
  });
});
