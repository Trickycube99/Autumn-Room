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

test.describe("WP-16 staff administration, live deactivation, shift privacy, and RBAC", () => {
  const tag = randomUUID().slice(0, 6).toUpperCase();
  const ownerEmail = `wp16-own-${tag.toLowerCase()}@autumnroom.local`;
  const managerEmail = `wp16-mgr-${tag.toLowerCase()}@autumnroom.local`;
  const cashierEmail = `wp16-csh-${tag.toLowerCase()}@autumnroom.local`;
  const kitchenEmail = `wp16-kit-${tag.toLowerCase()}@autumnroom.local`;
  const dispatchEmail = `wp16-dsp-${tag.toLowerCase()}@autumnroom.local`;
  const liveDeactEmail = `wp16-dea-${tag.toLowerCase()}@autumnroom.local`;
  const testPassword = `TestPass!${tag}`;
  const createdAuthIds: string[] = [];
  let liveDeactUserId = "";
  let ownerRoleId = "";
  let cashierRoleId = "";

  test.beforeAll(async () => {
    const db = getDb();
    const admin = getAdminClient();
    const seeded = await seedIdentity(db);
    ownerRoleId = seeded.roleIds.owner;
    cashierRoleId = seeded.roleIds.cashier;

    async function ensureUser(
      email: string,
      fullName: string,
      roleKey: "owner" | "manager" | "cashier" | "kitchen" | "dispatch",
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

    await ensureUser(ownerEmail, `WP16 Own ${tag}`, "owner");
    await ensureUser(managerEmail, `WP16 Mgr ${tag}`, "manager");
    await ensureUser(cashierEmail, `WP16 Csh ${tag}`, "cashier");
    await ensureUser(kitchenEmail, `WP16 Kit ${tag}`, "kitchen");
    await ensureUser(dispatchEmail, `WP16 Dsp ${tag}`, "dispatch");
    liveDeactUserId = await ensureUser(liveDeactEmail, `WP16 Deact ${tag}`, "cashier");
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

  test("owner views /staff and /audit with zero horizontal scroll; DELETE user returns 405; live deactivated session rejected", async ({
    page,
  }) => {
    await signIn(page, ownerEmail);

    await page.goto("/staff");
    await expect(page.getByRole("heading", { name: /Staff Administration/i })).toBeVisible();
    const staffDims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(staffDims.scrollWidth).toBeLessThanOrEqual(staffDims.clientWidth);

    await page.goto("/audit");
    await expect(page.getByRole("heading", { name: /Audit Log/i })).toBeVisible();
    const auditDims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(auditDims.scrollWidth).toBeLessThanOrEqual(auditDims.clientWidth);

    // DELETE user returns 405 Method Not Allowed
    const delRes = await page.request.delete(`/api/staff/${liveDeactUserId}`);
    expect(delRes.status()).toBe(405);

    // Sign in as victim cashier, verify /api/auth/me works, deactivate in DB, verify NEXT request fails 401!
    await page.context().clearCookies();
    await signIn(page, liveDeactEmail);
    expect((await page.request.get("/api/auth/me")).status()).toBe(200);

    await getDb()
      .update(users)
      .set({ isActive: false, deactivatedAt: new Date() })
      .where(eq(users.id, liveDeactUserId));

    const afterDeactRes = await page.request.get("/api/auth/me");
    expect(afterDeactRes.status()).toBe(401);
  });

  test("enforces DEC-03, shift privacy, and audit.view RBAC across Manager, Cashier, Kitchen, and Dispatch", async ({
    page,
  }) => {
    // Manager: can see shift list, CANNOT assign Owner or edit permissions
    await signIn(page, managerEmail);
    expect((await page.request.get("/api/staff/shift")).status()).toBe(200);
    expect(
      (
        await page.request.patch(`/api/roles/${cashierRoleId}`, {
          data: { permissionKeys: ["order.create"] },
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await page.request.post("/api/staff", {
          data: {
            email: `esc-${tag.toLowerCase()}@autumnroom.local`,
            fullName: "Escalate",
            roleId: ownerRoleId,
          },
        })
      ).status(),
    ).toBe(403);

    // Cashier: 403 on shift list and audit logs
    await page.context().clearCookies();
    await signIn(page, cashierEmail);
    expect((await page.request.get("/api/staff/shift")).status()).toBe(403);
    expect((await page.request.get("/api/audit-logs")).status()).toBe(403);

    // Kitchen & Dispatch: 403 on shift list and audit logs
    await page.context().clearCookies();
    await signIn(page, kitchenEmail);
    expect((await page.request.get("/api/staff/shift")).status()).toBe(403);
    expect((await page.request.get("/api/audit-logs")).status()).toBe(403);

    await page.context().clearCookies();
    await signIn(page, dispatchEmail);
    expect((await page.request.get("/api/staff/shift")).status()).toBe(403);
    expect((await page.request.get("/api/audit-logs")).status()).toBe(403);
  });
});
