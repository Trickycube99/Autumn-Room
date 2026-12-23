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
import { createOrder } from "@/server/services/orders";
import { addTaxRate, createTaxCategory } from "@/server/services/settings";
import { openCashSession } from "@/server/services/cash";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("Local Supabase env vars are required for WP-10 E2E tests");
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

test.describe("WP-10 billing, split payments, refunds, and RBAC", () => {
  const testPassword = `TestPass!${randomUUID().slice(0, 8)}`;
  const createdAuthIds: string[] = [];
  let ownerEmail = "";
  let managerEmail = "";
  let cashierEmail = "";
  let kitchenEmail = "";
  let dispatchEmail = "";
  let orderId = "";
  let orderNumber = "";

  test.beforeAll(async ({}, testInfo) => {
    const db = getDb();
    const seeded = await seedIdentity(db);
    const admin = getAdminClient();
    const tag = `${testInfo.project.name}-${randomUUID().slice(0, 5)}`.toUpperCase();

    async function provision(
      label: string,
      roleKey: "owner" | "manager" | "cashier" | "kitchen" | "dispatch",
    ) {
      const email = `wp10-${label}-${tag.toLowerCase()}@autumnroom.local`;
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
        fullName: `WP10 ${label}`,
        email,
        roleId: seeded.roleIds[roleKey],
      });
      return {
        email,
        actor: {
          id: data.user.id,
          businessId: DEFAULT_BUSINESS_ID,
          fullName: `WP10 ${label}`,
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
    ownerEmail = ownerUser.email;
    managerEmail = (await provision("manager", "manager")).email;
    cashierEmail = (await provision("cashier", "cashier")).email;
    kitchenEmail = (await provision("kitchen", "kitchen")).email;
    dispatchEmail = (await provision("dispatch", "dispatch")).email;

    const taxCat = await createTaxCategory(db, ownerUser.actor, {
      code: `WP10E2E_${tag.replaceAll("-", "_")}`,
      name: `WP10 E2E Tax ${tag}`,
    });
    await addTaxRate(db, ownerUser.actor, {
      taxCategoryId: taxCat.id,
      component: "CGST",
      rateBps: 500,
      effectiveFrom: "2020-01-01",
      effectiveTo: null,
    });
    const cat = await createCategory(db, ownerUser.actor, { name: `WP10 E2E Cat ${tag}` });
    const prod = await createProduct(db, ownerUser.actor, {
      name: `WP10 Feast ${tag}`,
      sku: `WP10E2E-${tag}`,
      categoryId: cat.id,
      basePricePaise: 100000n, // ₹1,000 + 5% = ₹1,050.00
      taxCategoryId: taxCat.id,
      isAvailable: true,
    });

    const { body: ord } = await createOrder(
      db,
      {
        channel: "WALK_IN",
        fulfilment: "PICKUP",
        customerName: `Billing E2E ${tag}`,
        items: [{ productId: prod.id, quantity: 1 }],
      },
      ownerUser.actor,
      `wp10e2e-${tag}`,
    );
    orderId = ord.id;
    orderNumber = ord.orderNumber;

    // WP-15: Ensure an open cash session exists on till "Main" for CASH payment tests.
    try {
      await openCashSession(db, ownerUser.actor, { tillName: "Main", openingCashPaise: 100000n });
    } catch (err) {
      if ((err as { code?: string })?.code !== "CASH_SESSION_ALREADY_OPEN") throw err;
    }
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

  test("cashier records split CASH+UPI payment, manager refunds >₹500 with owner approval, kitchen/dispatch get 403", async ({
    page,
  }) => {
    // Cashier split payment on order detail page
    await signIn(page, cashierEmail);
    await page.goto(`/orders/${orderId}`);
    await expect(page.getByTestId("billing-panel")).toBeVisible();

    await page.getByLabel("Payment method").selectOption("CASH");
    await page.getByLabel("Payment amount (₹)").fill("500");
    await page.getByRole("button", { name: "Record" }).click();
    await expect(page.getByTestId("ledger-paid-amount")).toHaveText("₹500.00");
    await expect(page.getByTestId("ledger-remaining-amount")).toHaveText("₹550.00");

    await page.getByLabel("Payment method").selectOption("UPI");
    await page.getByLabel("Payment amount (₹)").fill("550");
    await page.getByRole("button", { name: "Record" }).click();
    await expect(page.getByTestId("ledger-paid-amount")).toHaveText("₹1,050.00");
    await expect(page.getByTestId("ledger-remaining-amount")).toHaveText("₹0.00");
    await expect(page.getByText(new RegExp(`^AR/\\d{4}-\\d{2}/\\d{6}$`))).toBeVisible();

    // Manager attempts refund > ₹500 limit on the UPI ₹550.00 payment
    await page.context().clearCookies();
    await signIn(page, managerEmail);
    await page.goto(`/orders/${orderId}`);
    await page.getByRole("button", { name: "Issue refund" }).click();
    await page.getByLabel("Original payment").selectOption({ label: "UPI ₹550.00" });
    await page.getByLabel("Refund amount (₹)").fill("550");
    await page.getByLabel("Refund reason").fill("Overcharged side item");
    // Blocked without owner credentials
    await page.getByRole("button", { name: "Confirm refund" }).click();
    await expect(page.getByTestId("billing-panel").getByRole("alert")).toContainText(
      /owner|credential|approval/i,
    );
    // Succeeds WITH owner approval credentials
    await page.getByLabel("Owner approval email").fill(ownerEmail);
    await page.getByLabel("Owner approval password").fill(testPassword);
    await page.getByRole("button", { name: "Confirm refund" }).click();
    await expect(page.getByTestId("ledger-paid-amount")).toHaveText("₹500.00");
    await expect(page.getByText("REFUND", { exact: true })).toBeVisible();

    // Kitchen and Dispatch receive 403 on payment endpoints
    for (const email of [kitchenEmail, dispatchEmail]) {
      await page.context().clearCookies();
      await signIn(page, email);
      const res = await page.request.post(`/api/orders/${orderId}/payments`, {
        headers: { "Idempotency-Key": randomUUID() },
        data: { method: "CASH", amountPaise: "100" },
      });
      expect(res.status()).toBe(403);
    }

    expect(orderNumber).toMatch(/^AR-\d+$/);
  });
});
