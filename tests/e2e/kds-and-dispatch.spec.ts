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
    throw new Error("Local Supabase env vars are required for WP-09 E2E tests");
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

test.describe("WP-09 KDS & dispatch workflows", () => {
  const testPassword = `TestPass!${randomUUID().slice(0, 8)}`;
  const createdAuthIds: string[] = [];
  let ownerActor: AuthenticatedUser;
  let kitchenEmail = "";
  let kitchenActor: AuthenticatedUser;
  let dispatchEmail = "";
  let cashierEmail = "";
  let productId = "";
  let overdueOrderNumber = "";
  let deliveryOrderNumber = "";
  let pickupOrderNumber = "";
  let unpaidDispatchedId = "";
  let tag = "";

  test.beforeAll(async ({}, testInfo) => {
    const db = getDb();
    const seeded = await seedIdentity(db);
    const admin = getAdminClient();
    tag = `${testInfo.project.name}-${randomUUID().slice(0, 5)}`.toUpperCase();

    async function provision(label: string, roleKey: "owner" | "kitchen" | "dispatch" | "cashier") {
      const email = `wp09-${label}-${tag.toLowerCase()}@autumnroom.local`;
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
        fullName: `WP09 ${label}`,
        email,
        roleId: seeded.roleIds[roleKey],
      });
      return {
        email,
        actor: {
          id: data.user.id,
          businessId: DEFAULT_BUSINESS_ID,
          fullName: `WP09 ${label}`,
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

    ownerActor = (await provision("owner", "owner")).actor;
    const kitchenUser = await provision("kitchen", "kitchen");
    kitchenEmail = kitchenUser.email;
    kitchenActor = kitchenUser.actor;
    dispatchEmail = (await provision("dispatch", "dispatch")).email;
    cashierEmail = (await provision("cashier", "cashier")).email;

    const taxCat = await createTaxCategory(db, ownerActor, {
      code: `WP09E2E_${tag.replaceAll("-", "_")}`,
      name: `WP09 E2E Tax ${tag}`,
    });
    await addTaxRate(db, ownerActor, {
      taxCategoryId: taxCat.id,
      component: "CGST",
      rateBps: 250,
      effectiveFrom: "2020-01-01",
      effectiveTo: null,
    });
    const cat = await createCategory(db, ownerActor, { name: `WP09 E2E Cat ${tag}` });
    await db.insert(orderTargets).values({
      businessId: DEFAULT_BUSINESS_ID,
      categoryId: cat.id,
      targetMinutes: 10,
    });
    const prod = await createProduct(db, ownerActor, {
      name: `WP09 Wrap ${tag}`,
      sku: `WP09E2E-${tag}`,
      categoryId: cat.id,
      basePricePaise: 20000n,
      taxCategoryId: taxCat.id,
      station: "GRILL",
      isAvailable: true,
    });
    productId = prod.id;

    // Overdue PREPARING order for KDS-03 accessibility label check
    const { body: od } = await createOrder(
      db,
      {
        channel: "PHONE",
        fulfilment: "PICKUP",
        customerName: `OD ${tag}`,
        items: [{ productId, quantity: 1 }],
      },
      ownerActor,
      `wp09e2e-od-${tag}`,
    );
    overdueOrderNumber = od.orderNumber;
    await transitionOrder(db, od.id, "ACCEPTED", kitchenActor);
    await transitionOrder(db, od.id, "PREPARING", kitchenActor);
    await db
      .update(orders)
      .set({ prepStartedAt: new Date(Date.now() - 25 * 60 * 1000) })
      .where(eq(orders.id, od.id));

    // Delivery READY order + Pickup UNPAID DISPATCHED order for Dispatch checks
    const { body: del } = await createOrder(
      db,
      {
        channel: "PHONE",
        fulfilment: "DELIVERY",
        customerName: `Deliv ${tag}`,
        customerPhone: "9876543210",
        deliveryAddress: "12 Rose Lane",
        paymentState: "PAID",
        items: [{ productId, quantity: 1 }],
      },
      ownerActor,
      `wp09e2e-del-${tag}`,
    );
    deliveryOrderNumber = del.orderNumber;
    await transitionOrder(db, del.id, "ACCEPTED", kitchenActor);
    await transitionOrder(db, del.id, "PREPARING", kitchenActor);
    await transitionOrder(db, del.id, "READY", kitchenActor);

    const { body: pick } = await createOrder(
      db,
      {
        channel: "WALK_IN",
        fulfilment: "PICKUP",
        customerName: `Pick ${tag}`,
        customerPhone: "9876500009",
        paymentState: "UNPAID",
        items: [{ productId, quantity: 1 }],
      },
      ownerActor,
      `wp09e2e-pick-${tag}`,
    );
    pickupOrderNumber = pick.orderNumber;
    unpaidDispatchedId = pick.id;
    await transitionOrder(db, pick.id, "ACCEPTED", kitchenActor);
    await transitionOrder(db, pick.id, "PREPARING", kitchenActor);
    await transitionOrder(db, pick.id, "READY", kitchenActor);
    await transitionOrder(db, pick.id, "DISPATCHED", ownerActor);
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

  test("accepted order appears on KDS within 5s via Realtime, overdue label present, 48px targets, sound off, zero PII/financials", async ({
    page,
  }) => {
    await signIn(page, kitchenEmail);
    await page.goto("/kds");
    await expect(page.getByRole("heading", { name: "Kitchen Display (KDS)" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Sound: Off" })).toBeVisible();
    await expect(page.getByTestId("kds-connection-status")).toHaveText(/Connected/, {
      timeout: 8000,
    });

    // KDS-03: Overdue ticket shows explicit text label, not color alone
    const overdueCard = page.getByTestId(`kds-ticket-${overdueOrderNumber}`);
    await expect(overdueCard.getByTestId("kds-overdue-label")).toContainText("OVERDUE");

    // KDS-07: Action buttons >= 48px tall
    const markReadyBox = await overdueCard
      .getByRole("button", { name: "Mark ready" })
      .boundingBox();
    expect(markReadyBox?.height).toBeGreaterThanOrEqual(48);

    // Kitchen API omits totals, payment state, phone, and address
    const apiRes = await page.request.get("/api/kds/tickets");
    expect(apiRes.ok()).toBe(true);
    const apiJson = (await apiRes.json()) as { tickets: Array<Record<string, unknown>> };
    for (const t of apiJson.tickets) {
      expect("totalPaise" in t).toBe(false);
      expect("paymentState" in t).toBe(false);
      expect("customerPhone" in t).toBe(false);
      expect("deliveryAddress" in t).toBe(false);
    }

    // Create & accept a new order while KDS is open -> appears in NEW column w/ Accepted badge in <5s
    const { body: live } = await createOrder(
      getDb(),
      {
        channel: "WHATSAPP",
        fulfilment: "PICKUP",
        customerName: `LiveAcc ${tag}`,
        items: [{ productId, quantity: 1 }],
      },
      ownerActor,
      `wp09e2e-live-${tag}-${randomUUID().slice(0, 4)}`,
    );
    await transitionOrder(getDb(), live.id, "ACCEPTED", kitchenActor);

    const newCard = page
      .getByTestId("kds-column-NEW")
      .getByTestId(`kds-ticket-${live.orderNumber}`);
    await expect(newCard).toBeVisible({ timeout: 5000 });
    await expect(newCard).toContainText(/Accepted/i);
  });

  test("shows disconnected state on offline with last sync time, reconnects, and polls when realtime blocked", async ({
    page,
  }) => {
    await page.routeWebSocket(/realtime/, (ws) => void ws.close());
    await page.route("**/realtime/**", (route) => route.abort());

    await signIn(page, kitchenEmail);
    await page.goto("/kds");
    await expect(page.getByTestId("kds-connection-status")).toHaveText(/Polling \(5s\)/, {
      timeout: 8000,
    });

    // Polling fallback picks up a newly created order with Realtime blocked
    const { body: polled } = await createOrder(
      getDb(),
      {
        channel: "PHONE",
        fulfilment: "PICKUP",
        customerName: `PollKds ${tag}`,
        items: [{ productId, quantity: 1 }],
      },
      ownerActor,
      `wp09e2e-poll-${tag}-${randomUUID().slice(0, 4)}`,
    );
    await expect(page.getByTestId(`kds-ticket-${polled.orderNumber}`)).toBeVisible({
      timeout: 12000,
    });

    // Simulate network offline -> shows Disconnected with Last sync time
    await page.route("**/api/kds/tickets", (route) => route.abort());
    await page.getByRole("button", { name: "Reconnect" }).click();
    await expect(page.getByTestId("kds-connection-status")).toHaveText(/Disconnected/);
    await expect(page.getByTestId("kds-last-sync")).toContainText("Last sync:");

    // Restore network & reconnect -> resumes updates
    await page.unroute("**/api/kds/tickets");
    await page.getByRole("button", { name: "Reconnect" }).click();
    await expect(page.getByTestId("kds-connection-status")).not.toHaveText(/Disconnected/);
  });

  test("dispatch screen has zero horizontal scroll, hides pickup contact, and blocks unpaid completion for non-managers", async ({
    page,
  }) => {
    await signIn(page, dispatchEmail);

    // Check API contact enforcement (delivery YES, pickup NO)
    const dispApi = await page.request.get("/api/dispatch/orders");
    expect(dispApi.ok()).toBe(true);
    const dispJson = (await dispApi.json()) as { orders: Array<Record<string, unknown>> };
    const dRow = dispJson.orders.find((o) => o.orderNumber === deliveryOrderNumber)!;
    const pRow = dispJson.orders.find((o) => o.orderNumber === pickupOrderNumber)!;
    expect(dRow.customerPhone).toBe("+919876543210");
    expect(dRow.deliveryAddress).toBe("12 Rose Lane");
    expect("customerPhone" in pRow).toBe(false);
    expect("deliveryAddress" in pRow).toBe(false);

    // Dispatch UI responsive check
    await page.goto("/dispatch");
    await expect(page.getByTestId(`dispatch-card-${deliveryOrderNumber}`)).toBeVisible();
    await expect(page.getByTestId(`dispatch-card-${pickupOrderNumber}`)).toBeVisible();
    const dims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(dims.scrollWidth).toBeLessThanOrEqual(dims.clientWidth);

    // Non-PAID order cannot be completed by Dispatch
    await expect(page.getByTestId(`dispatch-card-${pickupOrderNumber}`)).toContainText(
      /Manager confirmation required/i,
    );
    const denyDisp = await page.request.post(`/api/orders/${unpaidDispatchedId}/transition`, {
      data: { to: "COMPLETED", managerConfirmed: true, reason: "trying override" },
    });
    expect(denyDisp.status()).toBe(403);

    // Cashier without permission also receives 403
    await page.context().clearCookies();
    await signIn(page, cashierEmail);
    const denyCashier = await page.request.post(`/api/orders/${unpaidDispatchedId}/transition`, {
      data: { to: "COMPLETED", managerConfirmed: true, reason: "trying override" },
    });
    expect(denyCashier.status()).toBe(403);
  });
});
