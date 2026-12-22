import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { expect, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import { createClient } from "@supabase/supabase-js";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import type { AuthenticatedUser } from "@/server/auth/session";
import { closeDatabase, getDb } from "@/server/db";
import { users } from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";
import { createCategory, createProduct } from "@/server/services/menu";
import { addTaxRate, createTaxCategory } from "@/server/services/settings";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("Local Supabase env vars are required for WP-08 E2E tests");
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

test.describe("WP-08 aggregator manual entry & DEC-22 cashier financial access", () => {
  const testPassword = `TestPass!${randomUUID().slice(0, 8)}`;
  const createdAuthIds: string[] = [];
  let cashierEmail = "";
  let kitchenEmail = "";
  let dispatchEmail = "";
  let productSku = "";
  let productName = "";
  let productId = "";
  let aggRef = "";

  test.beforeAll(async ({}, testInfo) => {
    const db = getDb();
    const seeded = await seedIdentity(db);
    const admin = getAdminClient();
    const tag = `${testInfo.project.name}-${randomUUID().slice(0, 5)}`.toUpperCase();
    aggRef = `ZOM-E2E-${tag}`;

    async function provision(label: string, roleKey: "owner" | "cashier" | "kitchen" | "dispatch") {
      const email = `wp08-${label}-${tag.toLowerCase()}@autumnroom.local`;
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
        fullName: `WP08 ${label}`,
        email,
        roleId: seeded.roleIds[roleKey],
      });
      return {
        email,
        actor: {
          id: data.user.id,
          businessId: DEFAULT_BUSINESS_ID,
          fullName: `WP08 ${label}`,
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
    cashierEmail = (await provision("cashier", "cashier")).email;
    kitchenEmail = (await provision("kitchen", "kitchen")).email;
    dispatchEmail = (await provision("dispatch", "dispatch")).email;

    const taxCat = await createTaxCategory(db, ownerUser.actor, {
      code: `WP08E2E_${tag.replaceAll("-", "_")}`,
      name: `WP08 E2E Tax ${tag}`,
    });
    await addTaxRate(db, ownerUser.actor, {
      taxCategoryId: taxCat.id,
      component: "CGST",
      rateBps: 250,
      effectiveFrom: "2020-01-01",
      effectiveTo: null,
    });
    const cat = await createCategory(db, ownerUser.actor, { name: `WP08 E2E Cat ${tag}` });
    productSku = `WP08E2E-${tag}`;
    productName = `Tikka Roll ${tag}`;
    const prod = await createProduct(db, ownerUser.actor, {
      name: productName,
      sku: productSku,
      categoryId: cat.id,
      basePricePaise: 40000n,
      taxCategoryId: taxCat.id,
      station: "GRILL",
      isAvailable: true,
    });
    productId = prod.id;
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

  test("cashier creates Zomato order with 18% commission, duplicate links to existing order, list shows ref & total", async ({
    page,
  }) => {
    await signIn(page, cashierEmail);
    await page.goto("/orders/new?source=ZOMATO");
    await expect(page.getByRole("heading", { name: "ZOMATO manual entry" })).toBeVisible();

    await page.getByLabel("Aggregator order reference *").fill(aggRef);
    await page.getByLabel("Aggregator-reported total (₹)").fill("420");
    await page.getByLabel("Commission (%)").fill("18");
    await expect(page.getByTestId("commission-preview")).toContainText("₹75.60");
    await expect(page.getByTestId("commission-preview")).toContainText("18.00%");
    await page.getByLabel("Customer name").fill("Aarav Agg");

    await page.getByTestId(`picker-product-${productSku}`).getByRole("button").click();
    await page.getByRole("button", { name: "Create order" }).click();

    await expect(page.getByText("Order created")).toBeVisible();
    const orderNumber = (await page.locator("p.font-mono.text-5xl").innerText()).trim();
    expect(orderNumber).toMatch(/^AR-\d+$/);

    // Start a second order with the SAME Zomato ref -> rejected with link to existing order
    await page.getByRole("button", { name: "New order" }).click();
    await page.getByLabel("Aggregator order reference *").fill(aggRef);
    await page.getByTestId(`picker-product-${productSku}`).getByRole("button").click();
    await page.getByRole("button", { name: "Create order" }).click();

    const dupLink = page.getByTestId("duplicate-existing-order-link");
    await expect(dupLink).toBeVisible();
    await expect(dupLink).toContainText(orderNumber);

    // Orders list shows aggregator ref right next to internal order number AND Cashier sees total (DEC-22)
    await page.goto("/orders");
    await page.getByLabel("Search").fill(aggRef);
    await expect(page.getByTestId(`order-card-${orderNumber}`)).toBeVisible();
    await expect(page.getByTestId(`order-agg-ref-${orderNumber}`)).toHaveText(aggRef);
    await expect(page.getByTestId(`order-total-${orderNumber}`)).toBeVisible();
  });

  test("kitchen and dispatch receive 403 creating aggregator orders and see no totals", async ({
    page,
  }) => {
    for (const email of [kitchenEmail, dispatchEmail]) {
      await signIn(page, email);

      const postRes = await page.request.post("/api/orders", {
        headers: { "Idempotency-Key": randomUUID() },
        data: {
          channel: "ZOMATO",
          fulfilment: "PICKUP",
          aggregator: { aggregatorOrderRef: `DENY-${randomUUID().slice(0, 6)}` },
          items: [{ productId, quantity: 1 }],
        },
      });
      expect(postRes.status()).toBe(403);

      const listRes = await page.request.get("/api/orders");
      expect(listRes.ok()).toBe(true);
      const listJson = (await listRes.json()) as {
        canViewFinancial: boolean;
        orders: Array<Record<string, unknown>>;
      };
      expect(listJson.canViewFinancial).toBe(false);
      for (const row of listJson.orders) {
        expect("totalPaise" in row).toBe(false);
        expect("paymentState" in row).toBe(false);
      }

      await page.context().clearCookies();
    }
  });
});
