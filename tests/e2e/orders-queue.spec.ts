import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { expect, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import { createClient } from "@supabase/supabase-js";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import type { AuthenticatedUser } from "@/server/auth/session";
import { closeDatabase, getDb } from "@/server/db";
import { orders, orderTargets, users } from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";
import { createCategory, createProduct } from "@/server/services/menu";
import { createOrder, transitionOrder } from "@/server/services/orders";
import { addTaxRate, createTaxCategory } from "@/server/services/settings";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("Local Supabase env vars are required for WP-07 E2E tests");
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

test.describe("WP-07 unified order queue, detail, redaction, realtime & polling", () => {
  const testPassword = `TestPass!${randomUUID().slice(0, 8)}`;
  const createdAuthIds: string[] = [];
  let ownerEmail = "";
  let kitchenEmail = "";
  let ownerActor: AuthenticatedUser;
  let kitchenActor: AuthenticatedUser;
  let productId = "";
  let timelineOrderNumber = "";
  let timelineOrderId = "";
  let overdueOrderNumber = "";
  let tag = "";

  test.beforeAll(async ({}, testInfo) => {
    const db = getDb();
    const seeded = await seedIdentity(db);
    const admin = getAdminClient();
    tag = `${testInfo.project.name}-${randomUUID().slice(0, 5)}`.toUpperCase();

    async function provision(label: string, roleKey: "owner" | "kitchen") {
      const email = `wp07-${label}-${tag.toLowerCase()}@autumnroom.local`;
      const { data, error } = await admin.auth.admin.createUser({
        email,
        password: testPassword,
        email_confirm: true,
      });
      if (error || !data.user) {
        throw new Error(`Failed to create user ${email}: ${error?.message}`);
      }
      createdAuthIds.push(data.user.id);
      await db.insert(users).values({
        id: data.user.id,
        businessId: DEFAULT_BUSINESS_ID,
        fullName: `WP07 ${label}`,
        email,
        roleId: seeded.roleIds[roleKey],
      });
      return {
        email,
        actor: {
          id: data.user.id,
          businessId: DEFAULT_BUSINESS_ID,
          fullName: `WP07 ${label}`,
          email,
          roleId: seeded.roleIds[roleKey],
          roleKey,
          roleName: roleKey,
          permissions: new Set(DEFAULT_ROLE_PERMISSIONS[roleKey]),
          isActive: true,
          onShift: true,
          lastSeenAt: null,
        } satisfies AuthenticatedUser,
      };
    }

    const ownerUser = await provision("owner", "owner");
    const kitchenUser = await provision("kitchen", "kitchen");
    ownerEmail = ownerUser.email;
    ownerActor = ownerUser.actor;
    kitchenEmail = kitchenUser.email;
    kitchenActor = kitchenUser.actor;

    const taxCat = await createTaxCategory(db, ownerActor, {
      code: `WP07E2E_${tag.replaceAll("-", "_")}`,
      name: `WP07 E2E Tax ${tag}`,
    });
    await addTaxRate(db, ownerActor, {
      taxCategoryId: taxCat.id,
      component: "CGST",
      rateBps: 250,
      effectiveFrom: "2020-01-01",
      effectiveTo: null,
    });
    const cat = await createCategory(db, ownerActor, { name: `WP07 E2E Cat ${tag}` });
    await db.insert(orderTargets).values({
      businessId: DEFAULT_BUSINESS_ID,
      categoryId: cat.id,
      targetMinutes: 10,
    });
    const prod = await createProduct(db, ownerActor, {
      name: `Paneer Wrap ${tag}`,
      sku: `WP07E2E-${tag}`,
      categoryId: cat.id,
      basePricePaise: 18000n,
      taxCategoryId: taxCat.id,
      station: "GRILL",
      isAvailable: true,
    });
    productId = prod.id;

    // Order with timeline NEW -> ACCEPTED -> PREPARING
    const { body: timelineOrder } = await createOrder(
      db,
      {
        channel: "WALK_IN",
        fulfilment: "PICKUP",
        customerName: `Timeline ${tag}`,
        customerPhone: "9811122233",
        items: [{ productId, quantity: 2, notes: "Extra crisp" }],
      },
      ownerActor,
      `wp07e2e-tl-${tag}`,
    );
    timelineOrderId = timelineOrder.id;
    timelineOrderNumber = timelineOrder.orderNumber;
    await transitionOrder(db, timelineOrderId, "ACCEPTED", kitchenActor);
    await transitionOrder(db, timelineOrderId, "PREPARING", kitchenActor);

    // Overdue order
    const { body: overdueOrder } = await createOrder(
      db,
      {
        channel: "PHONE",
        fulfilment: "PICKUP",
        customerName: `Overdue ${tag}`,
        customerPhone: "9822233344",
        items: [{ productId, quantity: 1 }],
      },
      ownerActor,
      `wp07e2e-od-${tag}`,
    );
    overdueOrderNumber = overdueOrder.orderNumber;
    await db
      .update(orders)
      .set({ receivedAt: new Date(Date.now() - 30 * 60 * 1000) })
      .where(eq(orders.id, overdueOrder.id));
  });

  test.afterAll(async () => {
    const db = getDb();
    const admin = getAdminClient();
    for (const id of createdAuthIds) {
      await db
        .update(users)
        .set({ isActive: false, deactivatedAt: new Date() })
        .where(eq(users.id, id));
      await admin.auth.admin.deleteUser(id).catch(() => {});
    }
    await closeDatabase();
  });

  async function signIn(page: import("@playwright/test").Page, email: string) {
    await page.goto("/sign-in");
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("link", { name: "Orders queue" })).toBeVisible();
  }

  test("shows exact tab counts, overdue text label, chronological timeline, and responsive detail", async ({
    page,
  }, testInfo) => {
    await signIn(page, ownerEmail);
    await page.getByRole("link", { name: "Orders queue" }).click();
    await expect(page.getByRole("heading", { name: "Unified Order Queue" })).toBeVisible();

    // No horizontal scroll at 390px or 1366px
    const dims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(dims.scrollWidth).toBeLessThanOrEqual(dims.clientWidth);

    // Filter to this worker's orders using search so parallel workers cannot skew counts
    await page.getByLabel("Search").fill(tag);
    await expect(page.getByTestId("status-tab-count-ALL")).toHaveText("2");
    await expect(page.getByTestId(`order-card-${timelineOrderNumber}`)).toBeVisible();

    // Overdue card has explicit text badge (not color alone)
    await expect(
      page.getByTestId(`order-card-${overdueOrderNumber}`).getByTestId("order-overdue-badge"),
    ).toContainText("OVERDUE");

    // Verify exact ORD-09 tab counts match rendered card counts
    const prepCountText = await page.getByTestId("status-tab-count-PREPARING").innerText();
    await page.getByTestId("status-tab-PREPARING").click();
    await expect(page.getByTestId(`order-card-${timelineOrderNumber}`)).toBeVisible();
    await expect(page.locator("[data-testid='orders-list'] > li")).toHaveCount(
      Number(prepCountText.trim()),
    );

    // Open order detail (drawer on desktop, full page on android)
    await page.getByTestId(`order-card-${timelineOrderNumber}`).click();
    if (testInfo.project.name === "desktop") {
      await expect(page.getByTestId("order-detail-drawer")).toBeVisible();
    } else {
      await expect(page).toHaveURL(new RegExp(`/orders/${timelineOrderId}$`));
    }

    const timeline = page.getByTestId("detail-timeline");
    await expect(timeline).toBeVisible();
    const timelineText = await timeline.innerText();
    const idxNew = timelineText.indexOf("NEW");
    const idxAcc = timelineText.indexOf("ACCEPTED");
    const idxPrep = timelineText.indexOf("PREPARING");
    expect(idxNew).toBeGreaterThanOrEqual(0);
    expect(idxAcc).toBeGreaterThan(idxNew);
    expect(idxPrep).toBeGreaterThan(idxAcc);
  });

  test("kitchen API omits totals, paymentState, and customerPhone; UI hides financials", async ({
    page,
  }) => {
    await signIn(page, kitchenEmail);

    // Check list API payload directly
    const listRes = await page.request.get(`/api/orders?q=${encodeURIComponent(tag)}`);
    expect(listRes.ok()).toBe(true);
    const listJson = (await listRes.json()) as {
      orders: Array<Record<string, unknown>>;
      canViewFinancial: boolean;
      canViewContact: boolean;
    };
    expect(listJson.canViewFinancial).toBe(false);
    expect(listJson.canViewContact).toBe(false);
    expect(listJson.orders.length).toBeGreaterThan(0);
    for (const row of listJson.orders) {
      expect("totalPaise" in row).toBe(false);
      expect("paymentState" in row).toBe(false);
      expect("customerPhone" in row).toBe(false);
    }

    // Check detail API payload directly
    const detailRes = await page.request.get(`/api/orders/${timelineOrderId}`);
    expect(detailRes.ok()).toBe(true);
    const detailJson = (await detailRes.json()) as { order: Record<string, unknown> };
    expect("totalPaise" in detailJson.order).toBe(false);
    expect("paymentState" in detailJson.order).toBe(false);
    expect("customerPhone" in detailJson.order).toBe(false);
    expect("deliveryAddress" in detailJson.order).toBe(false);

    // UI hides totals too
    await page.goto("/orders");
    await page.getByLabel("Search").fill(tag);
    await expect(page.getByTestId(`order-card-${timelineOrderNumber}`)).toBeVisible();
    await expect(page.getByTestId(`order-total-${timelineOrderNumber}`)).toHaveCount(0);
  });

  test("shows a newly created order within 5s without reload via Supabase Realtime", async ({
    page,
  }) => {
    await signIn(page, ownerEmail);
    await page.goto("/orders");
    await expect(page.getByTestId("connection-status")).toHaveText(/Live/, { timeout: 8000 });

    const { body: liveOrder } = await createOrder(
      getDb(),
      {
        channel: "WHATSAPP",
        fulfilment: "PICKUP",
        customerName: `Realtime ${tag}`,
        items: [{ productId, quantity: 1 }],
      },
      ownerActor,
      `wp07e2e-rt-${tag}-${randomUUID().slice(0, 4)}`,
    );

    await expect(page.getByTestId(`order-card-${liveOrder.orderNumber}`)).toBeVisible({
      timeout: 5000,
    });
  });

  test("falls back to 10s polling when Realtime WebSocket is blocked", async ({ page }) => {
    await page.routeWebSocket(/realtime/, (ws) => {
      void ws.close();
    });
    await page.route("**/realtime/**", (route) => route.abort());

    await signIn(page, ownerEmail);
    await page.goto("/orders");
    await expect(page.getByTestId("connection-status")).toHaveText(/Polling \(10s\)/, {
      timeout: 10000,
    });

    const { body: polledOrder } = await createOrder(
      getDb(),
      {
        channel: "PHONE",
        fulfilment: "PICKUP",
        customerName: `Polled ${tag}`,
        items: [{ productId, quantity: 1 }],
      },
      ownerActor,
      `wp07e2e-poll-${tag}-${randomUUID().slice(0, 4)}`,
    );

    await expect(page.getByTestId(`order-card-${polledOrder.orderNumber}`)).toBeVisible({
      timeout: 18000,
    });
  });
});
