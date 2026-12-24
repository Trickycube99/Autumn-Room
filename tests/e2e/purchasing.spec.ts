import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { createClient } from "@supabase/supabase-js";
import { eq } from "drizzle-orm";
import { expect, test } from "@playwright/test";
import { closeDatabase, getDb } from "@/server/db";
import { ingredients, users } from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";
import { seedUnitConversions } from "@/server/db/seed-inventory";
import { createIngredient } from "@/server/services/inventory";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Missing local Supabase env vars");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

test.describe("WP-13 purchasing UI, immutability, and RBAC", () => {
  const tag = randomUUID().slice(0, 6).toUpperCase();
  const managerEmail = `wp13-mgr-${tag.toLowerCase()}@autumnroom.local`;
  const cashierEmail = `wp13-csh-${tag.toLowerCase()}@autumnroom.local`;
  const kitchenEmail = `wp13-kit-${tag.toLowerCase()}@autumnroom.local`;
  const testPassword = `TestPass!${tag}`;
  const createdAuthIds: string[] = [];
  let ingId = "";
  const ingSku = `E2E-P13-${tag}`;

  test.beforeAll(async () => {
    const db = getDb();
    const admin = getAdminClient();
    const seeded = await seedIdentity(db);
    await seedUnitConversions(db);

    async function ensureUser(
      email: string,
      fullName: string,
      roleKey: "manager" | "cashier" | "kitchen",
    ) {
      const { data, error } = await admin.auth.admin.createUser({
        email,
        password: testPassword,
        email_confirm: true,
      });
      if (error || !data.user) throw new Error(error?.message ?? "createUser failed");
      createdAuthIds.push(data.user.id);
      await db.insert(users).values({
        id: data.user.id,
        businessId: DEFAULT_BUSINESS_ID,
        fullName,
        email,
        roleId: seeded.roleIds[roleKey],
      });
      return data.user.id;
    }

    const mgrId = await ensureUser(managerEmail, `WP13 Mgr ${tag}`, "manager");
    await ensureUser(cashierEmail, `WP13 Csh ${tag}`, "cashier");
    await ensureUser(kitchenEmail, `WP13 Kit ${tag}`, "kitchen");

    const ing = await createIngredient(
      db,
      {
        id: mgrId,
        businessId: DEFAULT_BUSINESS_ID,
        fullName: `WP13 Mgr ${tag}`,
        email: managerEmail,
        roleId: seeded.roleIds.manager,
        roleKey: "manager",
        roleName: "Manager",
        permissions: new Set(["inventory.adjust" as const, "inventory.view_cost" as const]),
        isActive: true,
        onShift: true,
        lastSeenAt: null,
      },
      {
        sku: ingSku,
        name: `E2E Flour P13 ${tag}`,
        baseUnit: "g",
        reorderLevelBase: "500",
        isPerishable: false,
        defaultUnitCostPaise: 5n,
      },
    );
    ingId = ing.id;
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
    if (ingId) {
      await db.update(ingredients).set({ isActive: false }).where(eq(ingredients.id, ingId));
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

  test("manager creates supplier, creates PO from low stock, posts receipt, and receipt PATCH returns 409", async ({
    page,
  }) => {
    await signIn(page, managerEmail);
    await page.goto("/purchasing");
    await expect(page.getByRole("heading", { name: /Suppliers, Purchase Orders/i })).toBeVisible();

    const dims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(dims.scrollWidth).toBeLessThanOrEqual(dims.clientWidth);

    // Add supplier
    await page.getByRole("button", { name: /Suppliers/i }).click();
    await page.getByLabel("Supplier name").fill(`E2E Mill ${tag}`);
    await page.getByRole("button", { name: "Add supplier" }).click();
    await expect(page.getByText(`E2E Mill ${tag}`)).toBeVisible();

    // Low stock -> Create PO from low stock
    await page.getByRole("button", { name: /Low stock/i }).click();
    await expect(page.getByTestId(`low-stock-row-${ingSku}`)).toBeVisible();
    await page.getByRole("button", { name: "Create PO from low stock" }).click();
    await expect(page.getByText(/Pre-filled PO lines/i)).toBeVisible();
    await page.getByLabel("Supplier").selectOption({ label: `E2E Mill ${tag}` });
    await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes("/api/purchasing/purchase-orders") &&
          res.request().method() === "GET" &&
          res.ok(),
      ),
      page.getByRole("button", { name: "Create PO" }).click(),
    ]);
    await expect(page.getByText(/Created purchase order PO-/i)).toBeVisible();
    await expect(page.getByText(/Loading/i)).toHaveCount(0);

    // Wait for initial/create refreshes to settle so loadAll() does not unmount the receipt form mid-fill
    await page.waitForLoadState("networkidle");
    await expect(page.getByText(/Loading purchasing data/i)).toHaveCount(0);
    // Receive goods against this test's own newly created PO (avoid parallel collision)
    const poCard = page
      .locator("tr, article, li, div")
      .filter({ hasText: `E2E Mill ${tag}` })
      .filter({ has: page.getByRole("button", { name: "Receive goods" }) })
      .last();
    await poCard.getByRole("button", { name: "Receive goods" }).click();
    // Wait for pre-filled receipt lines to render, then fill expiry dates for perishable items
    const ingSelects = page.locator(
      'select[aria-label^="Receipt line "][aria-label$=" ingredient"]',
    );
    await expect(ingSelects.first()).toBeVisible();
    await expect.poll(() => ingSelects.count()).toBeGreaterThan(0);
    const perishableLineNumbers = await ingSelects.evaluateAll((selects) =>
      selects
        .map((sel, idx) => {
          const s = sel as HTMLSelectElement;
          const text = s.selectedOptions[0]?.textContent ?? "";
          return text.includes("perishable") ? idx + 1 : -1;
        })
        .filter((n) => n > 0),
    );
    for (const lineNo of perishableLineNumbers) {
      const expiryInput = page.locator(`input[aria-label="Receipt line ${lineNo} expiry date"]`);
      await expiryInput.fill("2027-01-15");
      await expect(expiryInput).toHaveValue("2027-01-15");
    }
    await page.getByRole("button", { name: "Post goods receipt" }).click();
    await expect(page.getByText(/Goods receipt posted/i)).toBeVisible();

    // Verify PATCH on posted receipt returns 409 RECEIPT_IMMUTABLE
    const histRes = await page.request.get("/api/purchasing/history");
    const histJson = (await histRes.json()) as { history: Array<{ receiptId: string }> };
    const receiptId = histJson.history[0]!.receiptId;
    const patchRes = await page.request.patch(`/api/purchasing/receipts/${receiptId}`, {
      data: { notes: "edit attempt" },
    });
    expect(patchRes.status()).toBe(409);
  });

  test("cashier and kitchen receive 403 on POST /api/purchasing/receipts", async ({ page }) => {
    await signIn(page, cashierEmail);
    const cshRes = await page.request.post("/api/purchasing/receipts", {
      data: {
        supplierId: randomUUID(),
        items: [{ ingredientId: ingId, quantity: "1", unit: "kg", unitCostPaise: 5000 }],
      },
    });
    expect(cshRes.status()).toBe(403);

    await page.context().clearCookies();
    await signIn(page, kitchenEmail);
    const kitRes = await page.request.post("/api/purchasing/receipts", {
      data: {
        supplierId: randomUUID(),
        items: [{ ingredientId: ingId, quantity: "1", unit: "kg", unitCostPaise: 5000 }],
      },
    });
    expect(kitRes.status()).toBe(403);
  });
});
