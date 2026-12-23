import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { expect, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import { createClient } from "@supabase/supabase-js";
import { closeDatabase, getDb } from "@/server/db";
import {
  categories,
  modifierGroups,
  modifiers,
  productModifierGroups,
  products,
  productVariants,
  taxCategories,
  users,
} from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("Local Supabase env vars are required for WP-03 E2E tests");
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

test.describe("WP-03 menu management flows", () => {
  const testPassword = `TestPass!${randomUUID().slice(0, 8)}`;
  const createdAuthIds: string[] = [];
  let managerEmail = "";
  let cashierEmail = "";
  let runTag = "";
  let taxCode = "";
  let catName = "";
  let sku = "";
  let groupName = "";

  test.beforeAll(async ({}, testInfo) => {
    const db = getDb();
    const seeded = await seedIdentity(db);
    const admin = getAdminClient();
    runTag = `${testInfo.project.name}-${randomUUID().slice(0, 6)}`.toUpperCase();
    taxCode = `E2E_MENU_${runTag.replaceAll("-", "_")}`;
    catName = `E2E Cat ${runTag}`;
    sku = `E2E-SKU-${runTag}`;
    groupName = `E2E Extras ${runTag}`;

    async function provision(label: string, roleId: string) {
      const email = `wp03-${label}-${runTag.toLowerCase()}@autumnroom.local`;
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
        fullName: `WP03 ${label}`,
        email,
        roleId,
      });
      return email;
    }

    managerEmail = await provision("manager", seeded.roleIds.manager);
    cashierEmail = await provision("cashier", seeded.roleIds.cashier);

    await db.insert(taxCategories).values({
      businessId: DEFAULT_BUSINESS_ID,
      code: taxCode,
      name: `E2E Menu Tax ${runTag}`,
    });
  });

  test.afterAll(async () => {
    const db = getDb();
    const admin = getAdminClient();

    const [prod] = await db.select().from(products).where(eq(products.sku, sku));
    if (prod) {
      await db.delete(productModifierGroups).where(eq(productModifierGroups.productId, prod.id));
      await db.delete(productVariants).where(eq(productVariants.productId, prod.id));
      await db.delete(products).where(eq(products.id, prod.id));
    }
    const [group] = await db
      .select()
      .from(modifierGroups)
      .where(eq(modifierGroups.name, groupName));
    if (group) {
      await db.delete(modifiers).where(eq(modifiers.modifierGroupId, group.id));
      await db.delete(modifierGroups).where(eq(modifierGroups.id, group.id));
    }
    const [cat] = await db.select().from(categories).where(eq(categories.name, catName));
    if (cat) {
      await db.delete(categories).where(eq(categories.id, cat.id));
    }
    await db.delete(taxCategories).where(eq(taxCategories.code, taxCode));

    for (const id of createdAuthIds) {
      await db
        .update(users)
        .set({ isActive: false, deactivatedAt: new Date() })
        .where(eq(users.id, id));
      await admin.auth.admin.deleteUser(id).catch(() => {});
    }
    await closeDatabase();
  });

  test("manager manages menu without delete path, duplicate SKU rejected, cashier gets 403", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.goto("/sign-in");
    await page.getByLabel("Email address").fill(managerEmail);
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("link", { name: "Menu" }).click();

    await expect(page.getByRole("heading", { name: "Menu catalog" })).toBeVisible();
    const dims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(dims.scrollWidth).toBeLessThanOrEqual(dims.clientWidth);

    // No delete buttons anywhere on the menu screen
    await expect(page.getByRole("button", { name: /delete/i })).toHaveCount(0);

    // Create category
    await page.getByLabel("Category name").fill(catName);
    await page.getByRole("button", { name: "Add category" }).click();
    await expect(page.getByText("Category created.")).toBeVisible();

    // Create product
    await page.getByLabel("Product name").fill(`Menu Burger ${runTag}`);
    await page.getByLabel("SKU").fill(sku);
    await page.getByLabel("Category", { exact: true }).selectOption({ label: catName });
    await page
      .getByLabel("Tax category")
      .selectOption({ label: `${taxCode} — E2E Menu Tax ${runTag}` });
    await page.getByLabel("Base price (₹)").fill("249.00");
    await page.getByRole("button", { name: "Create product" }).click();
    await expect(page.getByText("Product created.")).toBeVisible();
    const prodCard = page.locator("article").filter({ hasText: sku });
    await expect(prodCard.getByText("₹249.00")).toBeVisible();

    // Duplicate SKU rejected with readable message
    await page.getByLabel("Product name").fill("Dup Burger");
    await page.getByLabel("SKU").fill(sku);
    await page.getByLabel("Category", { exact: true }).selectOption({ label: catName });
    await page
      .getByLabel("Tax category")
      .selectOption({ label: `${taxCode} — E2E Menu Tax ${runTag}` });
    await page.getByLabel("Base price (₹)").fill("199.00");
    await page.getByRole("button", { name: "Create product" }).click();
    await expect(page.getByRole("alert").filter({ hasText: /already exists/i })).toBeVisible();

    // Verify modifier group + modifier with explicit paise delta
    await page.getByLabel("Group name").fill(groupName);
    await page.getByRole("button", { name: "Add group" }).click();
    await expect(page.getByText("Modifier group created.")).toBeVisible();

    await page.getByLabel("Modifier name").fill("Extra Cheese");
    await page.locator("#mod-delta").fill("30.00");
    await page.getByRole("button", { name: "Add modifier" }).click();
    await expect(page.getByText("Modifier added.")).toBeVisible();
    const modSection = page.locator("section").filter({ hasText: "Modifier groups & modifiers" });
    const groupCard = modSection
      .locator("div")
      .filter({ hasText: `select 0–1` })
      .filter({ hasText: groupName });
    await expect(groupCard.getByText("₹30.00").first()).toBeVisible();

    // Verify DELETE API endpoint is absent (405 Method Not Allowed)
    const menuRes = await page.request.get(`/api/menu?search=${encodeURIComponent(sku)}`);
    const menuJson = await menuRes.json();
    const productId = menuJson.products[0].id as string;
    const deleteRes = await page.request.delete(`/api/menu/products/${productId}`);
    expect(deleteRes.status()).toBe(405);

    // Deactivate product works and keeps it visible in history
    await prodCard.getByRole("button", { name: "Deactivate" }).click();
    await expect(prodCard.getByText("Inactive", { exact: true })).toBeVisible();

    // Sign out and verify cashier cannot access /menu or edit prices
    await page.goto("/");
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.getByLabel("Email address").fill(cashierEmail);
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("WP03 cashier")).toBeVisible();

    await page.goto("/menu");
    await expect(page.getByRole("heading", { name: "Not authorized" })).toBeVisible();

    const cashierPatch = await page.request.patch(`/api/menu/products/${productId}`, {
      data: { basePricePaise: "100" },
    });
    expect(cashierPatch.status()).toBe(403);
  });
});
