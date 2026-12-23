import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { createClient } from "@supabase/supabase-js";
import { eq } from "drizzle-orm";
import { expect, test } from "@playwright/test";
import { closeDatabase, getDb } from "@/server/db";
import { products, users } from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";
import { seedUnitConversions } from "@/server/db/seed-inventory";
import { createCategory, createProduct } from "@/server/services/menu";
import { addTaxRate, createTaxCategory } from "@/server/services/settings";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Missing local Supabase env vars");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

test.describe("WP-12 inventory & recipes UI and RBAC", () => {
  const tag = randomUUID().slice(0, 6).toUpperCase();
  const managerEmail = `wp12-mgr-${tag.toLowerCase()}@autumnroom.local`;
  const kitchenEmail = `wp12-kit-${tag.toLowerCase()}@autumnroom.local`;
  const testPassword = `TestPass!${tag}`;
  const createdAuthIds: string[] = [];
  const ingSku = `E2E-ING-${tag}`;
  const prodSku = `E2E-PRD-${tag}`;
  let prodId = "";

  test.beforeAll(async () => {
    const db = getDb();
    const admin = getAdminClient();
    const seeded = await seedIdentity(db);
    await seedUnitConversions(db);

    async function ensureAuthUser(email: string, fullName: string, roleKey: "manager" | "kitchen") {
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

    const managerId = await ensureAuthUser(managerEmail, `WP12 Mgr ${tag}`, "manager");
    await ensureAuthUser(kitchenEmail, `WP12 Kit ${tag}`, "kitchen");

    const ownerActor = {
      id: managerId,
      businessId: DEFAULT_BUSINESS_ID,
      fullName: `WP12 Mgr ${tag}`,
      email: managerEmail,
      roleId: seeded.roleIds.owner,
      roleKey: "owner" as const,
      roleName: "Owner",
      permissions: new Set([
        "settings.manage" as const,
        "menu.manage" as const,
        "menu.view" as const,
      ]),
      isActive: true,
      onShift: true,
      lastSeenAt: null,
    };

    const taxCat = await createTaxCategory(db, ownerActor, {
      code: `WP12E_${tag}`,
      name: `WP12 E2E Tax ${tag}`,
    });
    await addTaxRate(db, ownerActor, {
      taxCategoryId: taxCat.id,
      component: "CGST",
      rateBps: 500,
      effectiveFrom: "2020-01-01",
      effectiveTo: null,
    });
    const cat = await createCategory(db, ownerActor, { name: `WP12 E2E Cat ${tag}` });
    const prod = await createProduct(db, ownerActor, {
      name: `WP12 E2E Tart ${tag}`,
      sku: prodSku,
      categoryId: cat.id,
      basePricePaise: 18000n,
      taxCategoryId: taxCat.id,
    });
    prodId = prod.id;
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
    if (prodId) {
      await db.update(products).set({ isActive: false }).where(eq(products.id, prodId));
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

  test("manager creates ingredient, posts opening stock, saves recipe v1, no horizontal scroll", async ({
    page,
  }) => {
    await signIn(page, managerEmail);
    await page.goto("/inventory");
    await expect(page.getByRole("heading", { name: /Ingredients/i })).toBeVisible();

    const dims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(dims.scrollWidth).toBeLessThanOrEqual(dims.clientWidth);

    // Create ingredient
    await page.getByLabel("SKU").fill(ingSku);
    await page.getByLabel("Name").fill(`E2E Flour ${tag}`);
    await page.getByLabel("Base unit").selectOption("g");
    await page.getByRole("button", { name: "Create ingredient" }).click();

    const row = page.getByTestId(`ingredient-row-${ingSku}`);
    await expect(row).toBeVisible();
    await expect(page.getByTestId(`stock-status-${ingSku}`)).toHaveText("OUT");

    // Record opening stock 1 kg -> 1000 g -> HEALTHY
    await row.getByRole("button", { name: /Ledger & actions/i }).click();
    await page.getByLabel("Opening stock quantity").fill("1");
    await page.getByLabel("Opening stock unit").selectOption("kg");
    await page.getByRole("button", { name: "Record opening stock" }).click();
    await expect(page.getByTestId(`stock-status-${ingSku}`)).toHaveText("HEALTHY");
    await expect(row).toContainText("1000 g");

    // Open recipes page, save v1
    await page.goto("/recipes");
    await expect(page.getByRole("heading", { name: /Product Recipes/i })).toBeVisible();
    const recDims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(recDims.scrollWidth).toBeLessThanOrEqual(recDims.clientWidth);

    const pRow = page.getByTestId(`recipe-product-${prodSku}`);
    await pRow.getByRole("button", { name: /Edit recipe/i }).click();
    await page.getByLabel("Line 1 ingredient").selectOption({ label: `E2E Flour ${tag} (g)` });
    await page.getByLabel("Line 1 quantity").fill("120");
    await page.getByLabel("Line 1 unit").selectOption("g");
    await page.getByRole("button", { name: "Save new recipe version" }).click();
    await expect(page.getByText(/Saved recipe version v1/i)).toBeVisible();
    await expect(pRow).toContainText("v1");
  });

  test("kitchen role receives 403 on /api/inventory/ingredients and /api/recipes", async ({
    page,
  }) => {
    await signIn(page, kitchenEmail);
    const invRes = await page.request.get("/api/inventory/ingredients");
    expect(invRes.status()).toBe(403);
    const recRes = await page.request.get("/api/recipes");
    expect(recRes.status()).toBe(403);
  });
});
