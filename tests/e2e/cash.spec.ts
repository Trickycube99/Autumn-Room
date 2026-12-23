import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { createClient } from "@supabase/supabase-js";
import { eq } from "drizzle-orm";
import { expect, test } from "@playwright/test";
import { closeDatabase, getDb } from "@/server/db";
import { users } from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Missing local Supabase env vars");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

test.describe("WP-15 cash drawer, daily close report, and RBAC", () => {
  const tag = randomUUID().slice(0, 6).toUpperCase();
  const managerEmail = `wp15-mgr-${tag.toLowerCase()}@autumnroom.local`;
  const cashierEmail = `wp15-csh-${tag.toLowerCase()}@autumnroom.local`;
  const kitchenEmail = `wp15-kit-${tag.toLowerCase()}@autumnroom.local`;
  const dispatchEmail = `wp15-dsp-${tag.toLowerCase()}@autumnroom.local`;
  const testPassword = `TestPass!${tag}`;
  const createdAuthIds: string[] = [];

  test.beforeAll(async () => {
    const db = getDb();
    const admin = getAdminClient();
    const seeded = await seedIdentity(db);

    async function ensureUser(
      email: string,
      fullName: string,
      roleKey: "manager" | "cashier" | "kitchen" | "dispatch",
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
    }

    await ensureUser(managerEmail, `WP15 Mgr ${tag}`, "manager");
    await ensureUser(cashierEmail, `WP15 Csh ${tag}`, "cashier");
    await ensureUser(kitchenEmail, `WP15 Kit ${tag}`, "kitchen");
    await ensureUser(dispatchEmail, `WP15 Dsp ${tag}`, "dispatch");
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
    await closeDatabase();
  });

  async function signIn(page: import("@playwright/test").Page, email: string) {
    await page.goto("/sign-in");
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("link", { name: "Orders queue" })).toBeVisible();
  }

  test("manager views /cash and /reports/cash without horizontal scroll", async ({ page }) => {
    await signIn(page, managerEmail);
    await page.goto("/cash");
    await expect(page.getByRole("heading", { name: /Cash Sessions/i })).toBeVisible();
    const cashDims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(cashDims.scrollWidth).toBeLessThanOrEqual(cashDims.clientWidth);

    await page.goto("/reports/cash");
    await expect(page.getByRole("heading", { name: /Daily Close/i })).toBeVisible();
    const repDims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(repDims.scrollWidth).toBeLessThanOrEqual(repDims.clientWidth);
  });

  test("cashier gets 403 on daily close report; kitchen and dispatch get 403 on all cash endpoints", async ({
    page,
  }) => {
    await signIn(page, cashierEmail);
    expect((await page.request.get("/api/cash/sessions")).status()).toBe(200);
    expect((await page.request.get("/api/reports/cash")).status()).toBe(403);

    await page.context().clearCookies();
    await signIn(page, kitchenEmail);
    expect((await page.request.get("/api/cash/sessions")).status()).toBe(403);
    expect(
      (
        await page.request.post("/api/cash/sessions", {
          data: { openingCashPaise: "0" },
        })
      ).status(),
    ).toBe(403);
    expect((await page.request.get("/api/reports/cash")).status()).toBe(403);

    await page.context().clearCookies();
    await signIn(page, dispatchEmail);
    expect((await page.request.get("/api/cash/sessions")).status()).toBe(403);
    expect((await page.request.get("/api/reports/cash")).status()).toBe(403);
  });
});
