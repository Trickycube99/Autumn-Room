import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { expect, test } from "@playwright/test";
import { and, eq } from "drizzle-orm";
import { createClient } from "@supabase/supabase-js";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import type { AuthenticatedUser } from "@/server/auth/session";
import { closeDatabase, getDb } from "@/server/db";
import { tillPrinterSettings, users } from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";
import { recordPayment } from "@/server/services/billing";
import { createCategory, createProduct } from "@/server/services/menu";
import { createOrder } from "@/server/services/orders";
import { addTaxRate, createTaxCategory } from "@/server/services/settings";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("Local Supabase env vars are required for WP-11 E2E tests");
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

test.describe("WP-11 receipts, kitchen tickets, test page, and RBAC", () => {
  const testPassword = `TestPass!${randomUUID().slice(0, 8)}`;
  const createdAuthIds: string[] = [];
  let managerEmail = "";
  let cashierEmail = "";
  let kitchenEmail = "";
  let dispatchEmail = "";
  let tillName = "";
  let unpaidOrderId = "";
  let paidOrderId = "";
  let paidInvoiceNumber = "";
  const phoneDigits = "9820012345";
  const deliveryAddr = "77 Secret Delivery Lane";

  test.beforeAll(async ({}, testInfo) => {
    const db = getDb();
    const seeded = await seedIdentity(db);
    const admin = getAdminClient();
    const tag = `${testInfo.project.name}-${randomUUID().slice(0, 5)}`.toUpperCase();

    async function provision(
      label: string,
      roleKey: "owner" | "manager" | "cashier" | "kitchen" | "dispatch",
    ) {
      const email = `wp11-${label}-${tag.toLowerCase()}@autumnroom.local`;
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
        fullName: `WP11 ${label}`,
        email,
        roleId: seeded.roleIds[roleKey],
      });
      return {
        email,
        actor: {
          id: data.user.id,
          businessId: DEFAULT_BUSINESS_ID,
          fullName: `WP11 ${label}`,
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
    managerEmail = (await provision("manager", "manager")).email;
    const cashierUser = await provision("cashier", "cashier");
    cashierEmail = cashierUser.email;
    kitchenEmail = (await provision("kitchen", "kitchen")).email;
    dispatchEmail = (await provision("dispatch", "dispatch")).email;
    tillName = `WP11-${tag}`;

    const taxCat = await createTaxCategory(db, ownerUser.actor, {
      code: `WP11E2E_${tag.replaceAll("-", "_")}`,
      name: `WP11 E2E Tax ${tag}`,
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
    const cat = await createCategory(db, ownerUser.actor, { name: `WP11 E2E Cat ${tag}` });
    const prod = await createProduct(db, ownerUser.actor, {
      name: `WP11 Pasta ${tag}`,
      sku: `WP11E2E-${tag}`,
      categoryId: cat.id,
      basePricePaise: 30000n, // ₹300 + 5% = ₹315.00
      taxCategoryId: taxCat.id,
      station: "HOT",
      isAvailable: true,
    });

    const { body: unpaid } = await createOrder(
      db,
      {
        channel: "PHONE",
        fulfilment: "DELIVERY",
        customerName: `Unpaid ${tag}`,
        customerPhone: phoneDigits,
        deliveryAddress: deliveryAddr,
        items: [{ productId: prod.id, quantity: 1 }],
      },
      cashierUser.actor,
      `wp11e2e-u-${tag}`,
    );
    unpaidOrderId = unpaid.id;

    const { body: paid } = await createOrder(
      db,
      {
        channel: "WALK_IN",
        fulfilment: "PICKUP",
        customerName: `Paid ${tag}`,
        customerPhone: phoneDigits,
        items: [{ productId: prod.id, quantity: 1 }],
      },
      cashierUser.actor,
      `wp11e2e-p-${tag}`,
    );
    paidOrderId = paid.id;
    const payRes = await recordPayment(
      db,
      cashierUser.actor,
      { orderId: paidOrderId, method: "UPI", amountPaise: 31500n },
      `wp11e2e-pay-${tag}`,
    );
    paidInvoiceNumber = payRes.body.invoice!.invoiceNumber;
  });

  test.afterAll(async () => {
    const db = getDb();
    const admin = getAdminClient();
    await db
      .delete(tillPrinterSettings)
      .where(
        and(
          eq(tillPrinterSettings.businessId, DEFAULT_BUSINESS_ID),
          eq(tillPrinterSettings.tillName, tillName),
        ),
      );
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

  test("uses DB till printer setting for 58mm and 80mm receipts (screenshots), unpaid vs paid invoice, and /print/test", async ({
    page,
  }, testInfo) => {
    // Manager configures till to 58mm in DB (replaces WP-11 temporary ?width=58)
    await signIn(page, managerEmail);
    const set58 = await page.request.put("/api/settings/printers", {
      data: {
        tillName,
        paperWidth: "58mm",
        printerLabel: "WP-11 Narrow Test",
        kitchenTicketEnabled: true,
      },
    });
    expect(set58.status()).toBe(200);

    // Cashier prints unpaid receipt using the saved 58mm till setting
    await page.context().clearCookies();
    await signIn(page, cashierEmail);

    await page.goto(`/print/receipt/${unpaidOrderId}?till=${encodeURIComponent(tillName)}`);
    const r58 = page.getByTestId("printable-receipt");
    await expect(r58).toHaveAttribute("data-paper-width", "58mm");
    await expect(page.getByTestId("print-till-meta")).toContainText(tillName);
    await expect(page.getByTestId("receipt-payment-state")).toHaveText("UNPAID");
    await expect(page.getByTestId("receipt-invoice-number")).toHaveCount(0);
    await expect(page.getByTestId("receipt-total")).toHaveText("₹315.00");
    await r58.screenshot({ path: testInfo.outputPath("receipt-58mm.png") });

    // Manager changes the same till setting to 80mm in DB (replaces WP-11 temporary ?width=80)
    await page.context().clearCookies();
    await signIn(page, managerEmail);
    const set80 = await page.request.put("/api/settings/printers", {
      data: {
        tillName,
        paperWidth: "80mm",
        printerLabel: "WP-11 Wide Test",
        kitchenTicketEnabled: true,
      },
    });
    expect(set80.status()).toBe(200);

    // Cashier reprints paid receipt and confirms width updated to 80mm
    await page.context().clearCookies();
    await signIn(page, cashierEmail);

    await page.goto(`/print/receipt/${paidOrderId}?till=${encodeURIComponent(tillName)}`);
    const r80 = page.getByTestId("printable-receipt");
    await expect(r80).toHaveAttribute("data-paper-width", "80mm");
    await expect(page.getByTestId("receipt-payment-state")).toHaveText("PAID");
    await expect(page.getByTestId("receipt-invoice-number")).toContainText(paidInvoiceNumber);
    await r80.screenshot({ path: testInfo.outputPath("receipt-80mm.png") });

    // Printer calibration test page
    await page.goto("/print/test");
    await expect(page.getByTestId("test-receipt-58mm")).toBeVisible();
    await expect(page.getByTestId("test-receipt-80mm")).toBeVisible();
  });

  test("kitchen ticket HTML has zero prices/phone/address; disallowed roles get 403 on receipt print API", async ({
    page,
  }) => {
    await signIn(page, kitchenEmail);

    // Disallowed role gets real HTTP 403 on receipt API & Not authorized screen on page
    const kitchenReceiptApi = await page.request.get(`/api/print/receipt/${paidOrderId}`);
    expect(kitchenReceiptApi.status()).toBe(403);
    await page.goto(`/print/receipt/${paidOrderId}`);
    await expect(page.getByTestId("print-forbidden")).toBeVisible();

    // Kitchen ticket rendered HTML contains NO prices, totals, phone, or delivery address
    await page.goto(`/print/kitchen/${unpaidOrderId}`);
    const ticketEl = page.getByTestId("printable-kitchen-ticket");
    await expect(ticketEl).toBeVisible();
    const html = await ticketEl.innerHTML();
    expect(html).not.toContain("₹");
    expect(html).not.toContain("315.00");
    expect(html).not.toContain("300.00");
    expect(html).not.toContain(phoneDigits);
    expect(html).not.toContain(deliveryAddr);

    // Dispatch also receives 403 on receipt print API
    await page.context().clearCookies();
    await signIn(page, dispatchEmail);
    const dispatchReceiptApi = await page.request.get(`/api/print/receipt/${paidOrderId}`);
    expect(dispatchReceiptApi.status()).toBe(403);
  });
});
