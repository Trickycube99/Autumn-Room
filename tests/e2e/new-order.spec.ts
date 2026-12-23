import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { expect, test } from "@playwright/test";
import { and, eq, sql } from "drizzle-orm";
import { createClient } from "@supabase/supabase-js";
import { closeDatabase, getDb } from "@/server/db";
import { orders, users } from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";
import {
  createCategory,
  createModifier,
  createModifierGroup,
  createProduct,
  setProductModifierGroups,
} from "@/server/services/menu";
import { addTaxRate, createTaxCategory } from "@/server/services/settings";
import type { AuthenticatedUser } from "@/server/auth/session";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("Local Supabase env vars are required for WP-06 E2E tests");
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

test.describe("WP-06 manual order entry flows", () => {
  const testPassword = `TestPass!${randomUUID().slice(0, 8)}`;
  const createdAuthIds: string[] = [];
  let cashierEmail = "";
  let cashierId = "";
  let availSkuA = "";
  let availNameA = "";
  let availSkuB = "";
  let availNameB = "";
  let soldOutSku = "";
  let phoneDigits = "";

  test.beforeAll(async ({}, testInfo) => {
    const db = getDb();
    const seeded = await seedIdentity(db);
    const admin = getAdminClient();
    const tag = `${testInfo.project.name}-${randomUUID().slice(0, 5)}`.toUpperCase();
    phoneDigits = `93${String(Math.floor(10000000 + Math.random() * 89999999))}`;

    async function provision(label: string, roleKey: "owner" | "manager" | "cashier") {
      const email = `wp06-${label}-${tag.toLowerCase()}@autumnroom.local`;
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
        fullName: `WP06 ${label}`,
        email,
        roleId: seeded.roleIds[roleKey],
      });
      return {
        email,
        actor: {
          id: data.user.id,
          businessId: DEFAULT_BUSINESS_ID,
          fullName: `WP06 ${label}`,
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
    const cashierUser = await provision("cashier", "cashier");
    cashierEmail = cashierUser.email;
    cashierId = cashierUser.actor.id;

    const taxCat = await createTaxCategory(db, ownerUser.actor, {
      code: `WP06_TAX_${tag.replaceAll("-", "_")}`,
      name: "WP06 Tax 5%",
    });
    await addTaxRate(db, ownerUser.actor, {
      taxCategoryId: taxCat.id,
      component: "CGST",
      rateBps: 250,
      effectiveFrom: "2020-01-01",
      effectiveTo: null,
    });
    await addTaxRate(db, ownerUser.actor, {
      taxCategoryId: taxCat.id,
      component: "SGST",
      rateBps: 250,
      effectiveFrom: "2020-01-01",
      effectiveTo: null,
    });

    const cat = await createCategory(db, ownerUser.actor, { name: `WP06 Cat ${tag}` });
    availSkuA = `WP06-A-${tag}`;
    availNameA = `Masala Burger ${tag}`;
    availSkuB = `WP06-B-${tag}`;
    availNameB = `Iced Tea ${tag}`;
    soldOutSku = `WP06-OUT-${tag}`;

    const prodA = await createProduct(db, ownerUser.actor, {
      categoryId: cat.id,
      taxCategoryId: taxCat.id,
      sku: availSkuA,
      name: availNameA,
      basePricePaise: 20000n,
      isAvailable: true,
    });
    await createProduct(db, ownerUser.actor, {
      categoryId: cat.id,
      taxCategoryId: taxCat.id,
      sku: availSkuB,
      name: availNameB,
      basePricePaise: 10000n,
      isAvailable: true,
    });
    await createProduct(db, ownerUser.actor, {
      categoryId: cat.id,
      taxCategoryId: taxCat.id,
      sku: soldOutSku,
      name: `Sold Out ${tag}`,
      basePricePaise: 15000n,
      isAvailable: false,
    });

    const group = await createModifierGroup(db, ownerUser.actor, {
      name: `WP06 Mods ${tag}`,
      minSelect: 0,
      maxSelect: 2,
    });
    await createModifier(db, ownerUser.actor, {
      modifierGroupId: group.id,
      name: "Extra Cheese",
      kind: "ADD_ON",
      priceDeltaPaise: 3000n,
      effectiveFrom: "2020-01-01",
    });
    await setProductModifierGroups(db, ownerUser.actor, prodA.id, [group.id]);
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

  test("creates phone order with delivery, two items, modifier, UPI in <60s; hides unavailable items", async ({
    page,
  }, testInfo) => {
    await page.goto("/sign-in");
    await page.getByLabel("Email address").fill(cashierEmail);
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("link", { name: "New phone order" })).toBeVisible();

    const startedAt = Date.now();
    await page.getByRole("link", { name: "New phone order" }).click();
    await expect(page.getByRole("heading", { name: "New order" })).toBeVisible();

    // No horizontal scroll at 390px or 1366px
    const dims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(dims.scrollWidth).toBeLessThanOrEqual(dims.clientWidth);

    // Unavailable product MUST NOT appear in the picker
    await expect(page.getByTestId(`picker-product-${soldOutSku}`)).toHaveCount(0);

    // Customer & Delivery
    await page.getByLabel("Phone (+91 default)").fill(phoneDigits);
    await page.getByLabel("Customer name").fill("Meera Nair");
    await page.getByRole("button", { name: "Delivery" }).click();
    await page.getByLabel("Delivery address").fill("22 Oak Residency");

    // Two items, one with modifier (Extra Cheese +₹30.00)
    const cardA = page.getByTestId(`picker-product-${availSkuA}`);
    await cardA.getByLabel(/Extra Cheese/i).check();
    await cardA.getByRole("button", { name: `Add ${availNameA}` }).click();

    const cardB = page.getByTestId(`picker-product-${availSkuB}`);
    await cardB.getByRole("button", { name: `Add ${availNameB}` }).click();

    // Preview total: (200 + 30 + 100) = 330.00 + 5% tax (16.50) = ₹346.50
    await expect(page.getByTestId("order-summary-total")).toHaveText("₹346.50");

    // Payment state PAID + UPI
    await page.getByLabel("Payment state").selectOption("PAID");
    await page.getByLabel("Payment method (ledger in WP-10)").selectOption("UPI");

    // Submit order
    await page.getByRole("button", { name: "Create order" }).click();
    await expect(page.getByText("Order created")).toBeVisible();
    await expect(page.getByText(/^AR-\d+$/)).toBeVisible();
    // WP-11: Print receipt button is now enabled and links to /print/receipt/[orderId]
    const printLink = page.getByRole("link", { name: "Print receipt" });
    await expect(printLink).toBeVisible();
    await expect(printLink).toHaveAttribute("href", /^\/print\/receipt\/[0-9a-f-]+$/i);

    const elapsedMs = Date.now() - startedAt;
    console.log(`[WP-06 ${testInfo.project.name}] Phone order scripted time: ${elapsedMs}ms`);
    expect(elapsedMs).toBeLessThan(60_000);
  });

  test("restores draft on reload, allows changing source, and double-tap creates one order", async ({
    page,
  }) => {
    await page.goto("/sign-in");
    await page.getByLabel("Email address").fill(cashierEmail);
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("link", { name: "New phone order" })).toBeVisible();
    await page.goto("/orders/new?source=PHONE");

    // Change source to WhatsApp before saving
    await page.getByRole("button", { name: "WhatsApp" }).click();
    await page.getByLabel("Customer name").fill("Draft Tester");
    await page.getByTestId(`picker-product-${availSkuB}`).getByRole("button").click();

    // Wait for 3-second IndexedDB auto-save
    await page.waitForTimeout(3500);
    await page.reload();

    // WP-18: Draft must be offered explicitly for restore/discard, NOT restored silently
    await expect(page.getByTestId("draft-recovery-notice")).toBeVisible();
    await expect(page.getByLabel("Customer name")).toHaveValue("");
    await page.getByRole("button", { name: "Restore draft" }).click();

    await expect(page.getByText(/Draft restored from/i)).toBeVisible();
    await expect(page.getByLabel("Customer name")).toHaveValue("Draft Tester");

    // Double-tap guard produces one order (scoped to this worker's cashierId!)
    const db = getDb();
    const createBtn = page.getByRole("button", { name: "Create order" });
    await createBtn.dblclick();

    await expect(page.getByText("Order created")).toBeVisible();
    await expect(page.getByText(/WHATSAPP/)).toBeVisible();

    const [createdRows] = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(orders)
      .where(and(eq(orders.createdBy, cashierId), eq(orders.channel, "WHATSAPP")));
    expect(createdRows?.cnt).toBe(1);
  });
});
