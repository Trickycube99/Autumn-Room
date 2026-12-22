import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { expect, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import { createClient } from "@supabase/supabase-js";
import { closeDatabase, getDb } from "@/server/db";
import { taxCategories, taxRates, users } from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("Local Supabase env vars are required for WP-02 E2E tests");
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

test.describe("WP-02 settings, tax overlap, DEC-03/DEC-05 UI flows", () => {
  const testPassword = `TestPass!${randomUUID().slice(0, 8)}`;
  const createdAuthIds: string[] = [];
  const createdTaxCodes: string[] = [];
  let ownerEmail = "";
  let managerEmail = "";
  let cashierEmail = "";
  let taxCode = "";

  test.beforeAll(async ({}, testInfo) => {
    const db = getDb();
    const seeded = await seedIdentity(db);
    const admin = getAdminClient();
    const suffix = `${testInfo.project.name}-${randomUUID().slice(0, 6)}`;
    taxCode = `E2E_TAX_${testInfo.project.name.toUpperCase()}_${randomUUID().slice(0, 5).toUpperCase()}`;
    createdTaxCodes.push(taxCode);

    async function provision(label: string, roleId: string) {
      const email = `wp02-${label}-${suffix}@autumnroom.local`;
      const { data, error } = await admin.auth.admin.createUser({
        email,
        password: testPassword,
        email_confirm: true,
      });
      if (error || !data.user) {
        throw new Error(`Failed to create local user ${email}: ${error?.message}`);
      }
      createdAuthIds.push(data.user.id);
      await db.insert(users).values({
        id: data.user.id,
        businessId: DEFAULT_BUSINESS_ID,
        fullName: `WP02 ${label}`,
        email,
        roleId,
      });
      return email;
    }

    ownerEmail = await provision("owner", seeded.roleIds.owner);
    managerEmail = await provision("manager", seeded.roleIds.manager);
    cashierEmail = await provision("cashier", seeded.roleIds.cashier);
  });

  test.afterAll(async () => {
    const db = getDb();
    const admin = getAdminClient();
    for (const code of createdTaxCodes) {
      const [cat] = await db.select().from(taxCategories).where(eq(taxCategories.code, code));
      if (cat) {
        await db.delete(taxRates).where(eq(taxRates.taxCategoryId, cat.id));
        await db.delete(taxCategories).where(eq(taxCategories.id, cat.id));
      }
    }
    for (const id of createdAuthIds) {
      // Per build rule #4 & append-only audit_logs FK, deactivate rather than hard delete.
      await db
        .update(users)
        .set({ isActive: false, deactivatedAt: new Date() })
        .where(eq(users.id, id));
      await admin.auth.admin.deleteUser(id).catch(() => {});
    }
    await closeDatabase();
  });

  test("owner creates tax category, sees overlap error, and rejects invalid hours", async ({
    page,
  }) => {
    await page.goto("/sign-in");
    await page.getByLabel("Email address").fill(ownerEmail);
    await page.getByLabel("Password", { exact: true }).fill(testPassword);

    // DEC-05 checkbox visible when TRUSTED_DEVICE_SESSION_ENABLED=true
    const trustBox = page.getByRole("checkbox", { name: /Trust this device/i });
    await expect(trustBox).toBeVisible();
    await trustBox.check();

    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("link", { name: "Settings & Tax" }).click();

    await expect(page.getByRole("heading", { name: "Settings & Tax" })).toBeVisible();
    const dims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(dims.scrollWidth).toBeLessThanOrEqual(dims.clientWidth);

    // Create tax category
    await page.getByLabel("Category code").fill(taxCode);
    await page.getByLabel("Category name").fill("E2E Food Tax");
    await page.getByRole("button", { name: "Create category" }).click();
    await expect(page.getByText("Tax category created.")).toBeVisible();

    // Add initial rate (explicitly select the category created by this test)
    await page.getByLabel("Tax category").selectOption({ label: `${taxCode} — E2E Food Tax` });
    await page.getByLabel("Component").fill("CGST");
    await page.getByLabel("Rate (%)").fill("2.50");
    await page.getByLabel("Effective from").fill("2026-04-01");
    await page.getByLabel("Effective to (optional)").fill("2026-10-01");
    await page.getByRole("button", { name: "Add tax rate" }).click();
    await expect(page.getByText("Tax rate added.")).toBeVisible();

    // Add overlapping rate -> readable error alert
    await page.getByLabel("Effective from").fill("2026-07-01");
    await page.getByLabel("Effective to (optional)").fill("");
    await page.getByRole("button", { name: "Add tax rate" }).click();
    await expect(
      page.getByRole("alert").filter({ hasText: /overlaps an existing/i }),
    ).toBeVisible();

    // Operating hours UI rejects closes-before-opens
    await page.getByRole("button", { name: "Add hours row" }).click();
    await page.locator("#opens-0").fill("21:00");
    await page.locator("#closes-0").fill("09:00");
    await page.getByRole("button", { name: "Save operating hours" }).click();
    await expect(
      page.getByRole("alert").filter({ hasText: /closing time must be later/i }),
    ).toBeVisible();
  });

  test("manager sees owner-only badges and gets 403 on profile/tax APIs; cashier is denied", async ({
    page,
  }) => {
    await page.goto("/sign-in");
    await page.getByLabel("Email address").fill(managerEmail);
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("link", { name: "Settings & Tax" }).click();

    await expect(page.getByRole("heading", { name: "Settings & Tax" })).toBeVisible();
    await expect(page.getByText("Owner only").first()).toBeVisible();

    const profileRes = await page.request.patch("/api/settings/profile", {
      data: { name: "Hack", invoicePrefix: "ZZ" },
    });
    expect(profileRes.status()).toBe(403);

    const taxRes = await page.request.post("/api/tax/categories", {
      data: { code: "HACK_TAX", name: "Hack" },
    });
    expect(taxRes.status()).toBe(403);

    const refundLimitRes = await page.request.patch("/api/settings/operational", {
      data: { managerRefundLimitPaise: "999999" },
    });
    expect(refundLimitRes.status()).toBe(403);

    // Sign out and verify cashier cannot view /settings
    await page.goto("/");
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.getByLabel("Email address").fill(cashierEmail);
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("WP02 cashier")).toBeVisible();

    await page.goto("/settings");
    await expect(page.getByRole("heading", { name: "Not authorized" })).toBeVisible();

    const settingsApi = await page.request.get("/api/settings");
    expect(settingsApi.status()).toBe(403);
  });

  test("DEC-05 sign-in sets 30-day trusted cookie only when requested", async ({ request }) => {
    const trustedRes = await request.post("/api/auth/sign-in", {
      data: { email: ownerEmail, password: testPassword, trustDevice: true },
      headers: { "x-forwarded-for": `10.5.0.${randomUUID().slice(0, 1).charCodeAt(0)}` },
    });
    expect(trustedRes.status()).toBe(200);
    expect((await trustedRes.json()).trustedDevice).toBe(true);
    const trustedCookies = trustedRes
      .headersArray()
      .filter((h) => h.name.toLowerCase() === "set-cookie");
    expect(
      trustedCookies.some(
        (c) => c.value.startsWith("ar_device_trust=ey") || c.value.includes("ar_device_trust="),
      ),
    ).toBe(true);
    expect(
      trustedCookies.some(
        (c) => c.value.includes("ar_last_activity=") && c.value.includes("Max-Age=2592000"),
      ),
    ).toBe(true);
    expect(
      trustedCookies.some(
        (c) => c.value.includes("ar_reauth_at=") && c.value.includes("Max-Age=300"),
      ),
    ).toBe(true);

    const standardRes = await request.post("/api/auth/sign-in", {
      data: { email: managerEmail, password: testPassword, trustDevice: false },
      headers: { "x-forwarded-for": `10.6.0.${randomUUID().slice(0, 1).charCodeAt(0)}` },
    });
    expect(standardRes.status()).toBe(200);
    expect((await standardRes.json()).trustedDevice).toBe(false);
    const stdCookies = standardRes
      .headersArray()
      .filter((h) => h.name.toLowerCase() === "set-cookie");
    expect(
      stdCookies.some(
        (c) => c.value.includes("ar_last_activity=") && c.value.includes("Max-Age=43200"),
      ),
    ).toBe(true);
  });
});
