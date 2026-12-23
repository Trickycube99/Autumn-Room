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

test.describe("WP-14 dashboard, reports, printable report, CSV exports, and RBAC", () => {
  const tag = randomUUID().slice(0, 6).toUpperCase();
  const managerEmail = `wp14-mgr-${tag.toLowerCase()}@autumnroom.local`;
  const cashierEmail = `wp14-csh-${tag.toLowerCase()}@autumnroom.local`;
  const kitchenEmail = `wp14-kit-${tag.toLowerCase()}@autumnroom.local`;
  const dispatchEmail = `wp14-dsp-${tag.toLowerCase()}@autumnroom.local`;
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

    await ensureUser(managerEmail, `WP14 Mgr ${tag}`, "manager");
    await ensureUser(cashierEmail, `WP14 Csh ${tag}`, "cashier");
    await ensureUser(kitchenEmail, `WP14 Kit ${tag}`, "kitchen");
    await ensureUser(dispatchEmail, `WP14 Dsp ${tag}`, "dispatch");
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

  test("manager views dashboard, reports, printable report, and downloads sales CSV with zero horizontal scroll", async ({
    page,
  }) => {
    await signIn(page, managerEmail);
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { name: /Kitchen Dashboard/i })).toBeVisible();
    await expect(page.getByTestId("kpi-orders-today")).toBeVisible();
    await expect(page.getByTestId("kpi-gross-sales")).toBeVisible();
    await expect(page.getByTestId("kpi-in-kitchen")).toBeVisible();
    await expect(page.getByTestId("kpi-low-stock")).toBeVisible();

    const dashDims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(dashDims.scrollWidth).toBeLessThanOrEqual(dashDims.clientWidth);

    await page.goto("/reports");
    await expect(page.getByRole("heading", { name: /Operations, Sales/i })).toBeVisible();
    await expect(page.getByText(/Channel mix/i)).toBeVisible();

    const repDims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(repDims.scrollWidth).toBeLessThanOrEqual(repDims.clientWidth);

    const csvRes = await page.request.get("/api/exports/csv?kind=sales&preset=today");
    expect(csvRes.status()).toBe(200);
    expect(csvRes.headers()["content-type"]).toContain("text/csv");

    await page.goto("/print/report?preset=today");
    await expect(page.getByRole("heading", { name: /Operations Report/i })).toBeVisible();
  });

  test("enforces 403 on financial & cost reports for cashier, kitchen, and dispatch", async ({
    page,
  }) => {
    await signIn(page, cashierEmail);
    expect((await page.request.get("/api/reports/overview?preset=today")).status()).toBe(200);
    expect((await page.request.get("/api/reports/financial?preset=today")).status()).toBe(403);
    expect((await page.request.get("/api/reports/costs")).status()).toBe(403);

    await page.context().clearCookies();
    await signIn(page, kitchenEmail);
    expect((await page.request.get("/api/reports/financial?preset=today")).status()).toBe(403);
    expect((await page.request.get("/api/reports/costs")).status()).toBe(403);

    await page.context().clearCookies();
    await signIn(page, dispatchEmail);
    expect((await page.request.get("/api/reports/financial?preset=today")).status()).toBe(403);
    expect((await page.request.get("/api/reports/costs")).status()).toBe(403);
  });
});
