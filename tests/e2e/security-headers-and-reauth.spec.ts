import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { createClient } from "@supabase/supabase-js";
import { eq } from "drizzle-orm";
import { expect, test } from "@playwright/test";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import type { AuthenticatedUser } from "@/server/auth/session";
import { closeDatabase, getDb } from "@/server/db";
import { users } from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";
import { createCategory, createProduct } from "@/server/services/menu";
import { createOrder, transitionOrder } from "@/server/services/orders";
import { addTaxRate, createTaxCategory } from "@/server/services/settings";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Missing local Supabase env vars");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

test.describe("WP-19 security headers & sensitive action re-auth prompts", () => {
  const testPassword = `TestPass!${randomUUID().slice(0, 8)}`;
  const createdAuthIds: string[] = [];
  let ownerEmail = "";
  let cashierRoleId = "";
  let preparingOrderId = "";

  test.beforeAll(async ({}, testInfo) => {
    const db = getDb();
    const admin = getAdminClient();
    const seeded = await seedIdentity(db);
    cashierRoleId = seeded.roleIds.cashier;
    const tag = `${testInfo.project.name}-${randomUUID().slice(0, 5)}`.toUpperCase();

    ownerEmail = `wp19-own-${tag.toLowerCase()}@autumnroom.local`;
    const { data, error } = await admin.auth.admin.createUser({
      email: ownerEmail,
      password: testPassword,
      email_confirm: true,
    });
    if (error || !data.user) throw new Error(error?.message ?? "createUser failed");
    createdAuthIds.push(data.user.id);

    await db.insert(users).values({
      id: data.user.id,
      businessId: DEFAULT_BUSINESS_ID,
      fullName: `WP19 Owner ${tag}`,
      email: ownerEmail,
      roleId: seeded.roleIds.owner,
    });

    const ownerActor: AuthenticatedUser = {
      id: data.user.id,
      businessId: DEFAULT_BUSINESS_ID,
      fullName: `WP19 Owner ${tag}`,
      email: ownerEmail,
      roleId: seeded.roleIds.owner,
      roleKey: "owner",
      roleName: "Owner",
      permissions: new Set(DEFAULT_ROLE_PERMISSIONS.owner),
      isActive: true,
      onShift: true,
      lastSeenAt: null,
    };

    const taxCat = await createTaxCategory(db, ownerActor, {
      code: `WP19E2E_${tag.replaceAll("-", "_")}`,
      name: `WP19 Tax ${tag}`,
    });
    await addTaxRate(db, ownerActor, {
      taxCategoryId: taxCat.id,
      component: "CGST",
      rateBps: 250,
      effectiveFrom: "2020-01-01",
      effectiveTo: null,
    });
    const cat = await createCategory(db, ownerActor, { name: `WP19 Cat ${tag}` });
    const prod = await createProduct(db, ownerActor, {
      name: `WP19 Item ${tag}`,
      sku: `WP19E2E-${tag}`,
      categoryId: cat.id,
      basePricePaise: 10000n,
      taxCategoryId: taxCat.id,
      station: "HOT",
      isAvailable: true,
    });

    const { body: ord } = await createOrder(
      db,
      {
        channel: "WALK_IN",
        fulfilment: "PICKUP",
        customerName: `Reauth Test ${tag}`,
        items: [{ productId: prod.id, quantity: 1 }],
      },
      ownerActor,
      `wp19e2e-${tag}`,
    );
    preparingOrderId = ord.id;
    await transitionOrder(db, preparingOrderId, "ACCEPTED", ownerActor, null);
    await transitionOrder(db, preparingOrderId, "PREPARING", ownerActor, null);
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

  test("serves required security headers on production routes", async ({ request }) => {
    for (const route of ["/", "/sign-in", "/install"]) {
      const res = await request.get(route);
      expect(res.status()).toBe(200);
      const headers = res.headers();
      expect(headers["content-security-policy"], route).toContain("frame-ancestors 'none'");
      expect(headers["strict-transport-security"], route).toContain("max-age=");
      expect(headers["x-frame-options"], route).toBe("DENY");
      expect(headers["referrer-policy"], route).toBe("strict-origin-when-cross-origin");
      expect(headers["permissions-policy"], route).toContain("camera=()");
      expect(headers["x-content-type-options"], route).toBe("nosniff");
    }
  });

  test("requires password re-auth for refund, post-prep cancel, and role permission changes", async ({
    page,
    context,
  }) => {
    await page.goto("/sign-in");
    await page.getByLabel("Email address").fill(ownerEmail);
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("link", { name: "Orders queue" })).toBeVisible();

    // Remove ar_reauth_at cookie to simulate expired 5-minute re-auth window on active session
    const cookies = await context.cookies();
    await context.clearCookies();
    await context.addCookies(cookies.filter((c) => c.name !== "ar_reauth_at"));

    // 1. Refund API returns 403 REAUTH_REQUIRED
    const refundRes = await page.request.post(`/api/orders/${preparingOrderId}/refunds`, {
      headers: { "Idempotency-Key": `wp19-reauth-${randomUUID()}` },
      data: { amountPaise: "1000", method: "CASH", reason: "Reauth check" },
    });
    expect(refundRes.status()).toBe(403);
    expect((await refundRes.json()).code).toBe("REAUTH_REQUIRED");

    // 2. Post-prep cancellation API returns 403 REAUTH_REQUIRED
    const cancelRes = await page.request.post(`/api/orders/${preparingOrderId}/transition`, {
      data: { to: "CANCELLED", reason: "Customer left" },
    });
    expect(cancelRes.status()).toBe(403);
    expect((await cancelRes.json()).code).toBe("REAUTH_REQUIRED");

    // 3. Role permission update API returns 403 REAUTH_REQUIRED
    const roleRes = await page.request.patch(`/api/roles/${cashierRoleId}`, {
      data: { permissionKeys: ["order.create"] },
    });
    expect(roleRes.status()).toBe(403);
    expect((await roleRes.json()).code).toBe("REAUTH_REQUIRED");

    // 4. UI shows ReauthDialog prompt when cancelling post-prep order on /orders/[id]
    await page.goto(`/orders/${preparingOrderId}`);
    await page.getByRole("button", { name: "Cancel order" }).click();
    await page.getByLabel(/Reason required for: Cancel/i).fill("Reauth dialog UI test");
    await page.getByRole("button", { name: /Confirm/i }).click();
    await expect(
      page.getByRole("heading", { name: /Confirm identity for post-prep cancellation/i }),
    ).toBeVisible();
  });
});
