import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { expect, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import { createClient } from "@supabase/supabase-js";
import { closeDatabase, getDb } from "@/server/db";
import { customerAddresses, customers, users } from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("Local Supabase env vars are required for WP-04 E2E tests");
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

test.describe("WP-04 customer management and privacy flows", () => {
  const testPassword = `TestPass!${randomUUID().slice(0, 8)}`;
  const createdAuthIds: string[] = [];
  let cashierEmail = "";
  let kitchenEmail = "";
  let dispatchEmail = "";
  let customerName = "";
  let phoneDigits = "";
  let customerId = "";

  test.beforeAll(async ({}, testInfo) => {
    const db = getDb();
    const seeded = await seedIdentity(db);
    const admin = getAdminClient();
    const tag = `${testInfo.project.name}-${randomUUID().slice(0, 6)}`;
    customerName = `E2E Customer ${tag}`;
    phoneDigits = `95${String(Math.floor(10000000 + Math.random() * 89999999))}`;

    async function provision(label: string, roleId: string) {
      const email = `wp04-${label}-${tag}@autumnroom.local`;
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
        fullName: `WP04 ${label}`,
        email,
        roleId,
      });
      return email;
    }

    cashierEmail = await provision("cashier", seeded.roleIds.cashier);
    kitchenEmail = await provision("kitchen", seeded.roleIds.kitchen);
    dispatchEmail = await provision("dispatch", seeded.roleIds.dispatch);
  });

  test.afterAll(async () => {
    const db = getDb();
    const admin = getAdminClient();
    if (customerId) {
      await db.delete(customerAddresses).where(eq(customerAddresses.customerId, customerId));
      await db.delete(customers).where(eq(customers.id, customerId));
    }
    for (const id of createdAuthIds) {
      await db
        .update(users)
        .set({ isActive: false, deactivatedAt: new Date() })
        .where(eq(users.id, id));
      await admin.auth.admin.deleteUser(id).catch(() => {});
    }
    await closeDatabase();
  });

  test("cashier creates customer & profile renders; kitchen masked/403; dispatch delivery-only", async ({
    page,
  }) => {
    await page.goto("/sign-in");
    await page.getByLabel("Email address").fill(cashierEmail);
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("link", { name: "Customers" }).click();

    await expect(
      page.getByRole("heading", { name: "Customers", exact: true }).first(),
    ).toBeVisible();
    const dims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(dims.scrollWidth).toBeLessThanOrEqual(dims.clientWidth);

    // Create customer with spaced phone
    const spaced = `${phoneDigits.slice(0, 5)} ${phoneDigits.slice(5)}`;
    await page.getByLabel("Customer name").fill(customerName);
    await page.getByLabel("Phone (+91 default)").fill(spaced);
    await page.getByRole("button", { name: "Add customer" }).click();
    await expect(page.getByText("Customer created.")).toBeVisible();

    // Open customer profile and add address
    const row = page.locator("li").filter({ hasText: customerName });
    await row.getByRole("link", { name: "View profile" }).click();
    await expect(page.getByRole("heading", { name: "Customer profile" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Order history" })).toBeVisible();
    const profDims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(profDims.scrollWidth).toBeLessThanOrEqual(profDims.clientWidth);

    customerId = page.url().split("/").pop() ?? "";
    await page.getByLabel("Address line 1").fill("101 Autumn Lane");
    await page.getByRole("button", { name: "Add address" }).click();
    await expect(page.getByText("Address added.")).toBeVisible();

    // Lookup via 0-prefixed format resolves to same customer
    const lookupRes = await page.request.get(
      `/api/customers?phone=${encodeURIComponent(`0${phoneDigits}`)}`,
    );
    expect(lookupRes.status()).toBe(200);
    const lookupBody = await lookupRes.json();
    expect(lookupBody.customers[0].id).toBe(customerId);

    // Kitchen: masked on profile AND 403 on strict /contact
    await page.goto("/");
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.getByLabel("Email address").fill(kitchenEmail);
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("WP04 kitchen")).toBeVisible();

    const kProfile = await page.request.get(`/api/customers/${customerId}`);
    expect(kProfile.status()).toBe(200);
    const kBody = await kProfile.json();
    expect(kBody.customer.phone).toBe(`+91 XXXXXX${phoneDigits.slice(-4)}`);
    expect(kBody.customer.addresses[0].line1).toBe("Address hidden");

    const kContact = await page.request.get(`/api/customers/${customerId}/contact`);
    expect(kContact.status()).toBe(403);

    // Dispatch: unmasked on DELIVERY, 403 on PICKUP
    await page.goto("/");
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.getByLabel("Email address").fill(dispatchEmail);
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("WP04 dispatch")).toBeVisible();

    const dDelivery = await page.request.get(
      `/api/customers/${customerId}/contact?fulfilment=DELIVERY`,
    );
    expect(dDelivery.status()).toBe(200);
    expect((await dDelivery.json()).phoneE164).toBe(`+91${phoneDigits}`);

    const dPickup = await page.request.get(
      `/api/customers/${customerId}/contact?fulfilment=PICKUP`,
    );
    expect(dPickup.status()).toBe(403);
  });
});
