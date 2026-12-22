import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { expect, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import { createClient } from "@supabase/supabase-js";
import { closeDatabase, getDb } from "@/server/db";
import { users } from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("Local Supabase env vars are required for auth E2E tests");
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

test.describe("WP-01 authentication and RBAC flows", () => {
  const testPassword = `TestPass!${randomUUID().slice(0, 8)}`;
  const createdAuthIds: string[] = [];
  let cashierEmail = "";
  let ownerEmail = "";
  let deactivatedEmail = "";

  test.beforeAll(async ({}, testInfo) => {
    const db = getDb();
    const seeded = await seedIdentity(db);
    const admin = getAdminClient();
    const suffix = `${testInfo.project.name}-${randomUUID().slice(0, 8)}`;

    async function provision(label: string, roleId: string, isActive: boolean) {
      const email = `wp01-${label}-${suffix}@autumnroom.local`;
      const { data, error } = await admin.auth.admin.createUser({
        email,
        password: testPassword,
        email_confirm: true,
      });
      if (error || !data.user) {
        throw new Error(`Failed to create local auth user ${email}: ${error?.message}`);
      }
      createdAuthIds.push(data.user.id);
      await db.insert(users).values({
        id: data.user.id,
        businessId: DEFAULT_BUSINESS_ID,
        fullName: `WP01 ${label}`,
        email,
        roleId,
        isActive,
      });
      return email;
    }

    cashierEmail = await provision("cashier", seeded.roleIds.cashier, true);
    ownerEmail = await provision("owner", seeded.roleIds.owner, true);
    deactivatedEmail = await provision("deactivated", seeded.roleIds.cashier, false);
  });

  test.afterAll(async () => {
    const db = getDb();
    const admin = getAdminClient();
    for (const id of createdAuthIds) {
      await db.delete(users).where(eq(users.id, id));
      await admin.auth.admin.deleteUser(id).catch(() => {});
    }
    await closeDatabase();
  });

  test("sign-in and not-authorized pages render without horizontal scroll", async ({ page }) => {
    await page.goto("/sign-in");
    await expect(page.getByRole("heading", { name: "Staff sign in" })).toBeVisible();
    const signInDims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(signInDims.scrollWidth).toBeLessThanOrEqual(signInDims.clientWidth);

    await page.goto("/not-authorized");
    await expect(page.getByRole("heading", { name: "Not authorized" })).toBeVisible();
    const deniedDims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(deniedDims.scrollWidth).toBeLessThanOrEqual(deniedDims.clientWidth);
  });

  test("cashier signs in, re-auths, gets 403 on refund.issue_unlimited, and signs out", async ({
    page,
  }) => {
    await page.goto("/sign-in");
    await page.getByLabel("Email address").fill(cashierEmail);
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Sign in" }).click();

    await expect(page.getByText("WP01 cashier")).toBeVisible();
    await expect(page.getByText("Cashier", { exact: true })).toBeVisible();

    const probe = await page.request.get("/api/auth/guard/refund-unlimited");
    expect(probe.status()).toBe(403);
    const probeBody = await probe.json();
    expect(probeBody.code).toBe("FORBIDDEN");

    // Verify re-auth dialog prompts and succeeds with the user's password.
    await page.getByRole("button", { name: "Verify password" }).click();
    await expect(page.getByRole("heading", { name: "Confirm your password" })).toBeVisible();
    await page.locator("#reauth-password").fill(testPassword);
    await page.locator("dialog button[type='submit']").click();
    await expect(page.getByText("Password re-confirmed.")).toBeVisible();

    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("heading", { name: "Staff sign in" })).toBeVisible();

    const meAfterSignOut = await page.request.get("/api/auth/me");
    expect(meAfterSignOut.status()).toBe(401);
  });

  test("owner passes refund.issue_unlimited guard and deactivated user is rejected", async ({
    request,
  }) => {
    const deactivatedRes = await request.post("/api/auth/sign-in", {
      data: { email: deactivatedEmail, password: testPassword },
      headers: { "x-forwarded-for": `10.1.0.${randomUUID().slice(0, 1).charCodeAt(0)}` },
    });
    expect(deactivatedRes.status()).toBe(401);
    expect((await deactivatedRes.json()).code).toBe("ACCOUNT_DEACTIVATED");

    const ownerLogin = await request.post("/api/auth/sign-in", {
      data: { email: ownerEmail, password: testPassword },
      headers: { "x-forwarded-for": `10.2.0.${randomUUID().slice(0, 1).charCodeAt(0)}` },
    });
    expect(ownerLogin.status()).toBe(200);

    const probe = await request.get("/api/auth/guard/refund-unlimited");
    expect(probe.status()).toBe(200);
    expect((await probe.json()).ok).toBe(true);
  });

  test("sign-in endpoint rate limits across 10 attempts", async ({ request }) => {
    const rateEmail = `ratelimit-${randomUUID()}@autumnroom.local`;
    const statuses: number[] = [];

    for (let i = 0; i < 10; i += 1) {
      const res = await request.post("/api/auth/sign-in", {
        data: { email: rateEmail, password: "wrong-password" },
        headers: { "x-forwarded-for": `10.9.0.${i + 1}` },
      });
      statuses.push(res.status());
      if (i >= 5) {
        expect(res.headers()["retry-after"]).toBeTruthy();
      }
    }

    expect(statuses.slice(0, 5).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(5).every((s) => s === 429)).toBe(true);
  });
});
