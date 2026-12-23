import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { createClient } from "@supabase/supabase-js";
import { and, eq } from "drizzle-orm";
import { expect, test } from "@playwright/test";
import { closeDatabase, getDb } from "@/server/db";
import { businessSettings, tillPrinterSettings, users } from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Missing local Supabase env vars");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

test.describe("WP-17 printers, order statuses, integrations status, and feature flags", () => {
  const testPassword = `TestPass!${randomUUID().slice(0, 8)}`;
  const createdAuthIds: string[] = [];
  let ownerEmail = "";
  let managerEmail = "";
  let cashierEmail = "";
  let kitchenEmail = "";
  let tillName = "";

  test.beforeAll(async ({}, testInfo) => {
    const db = getDb();
    const admin = getAdminClient();
    const seeded = await seedIdentity(db);
    const tag = `${testInfo.project.name}-${randomUUID().slice(0, 5)}`.toUpperCase();
    tillName = `Till-${tag}`;

    async function provision(label: string, roleKey: "owner" | "manager" | "cashier" | "kitchen") {
      const email = `wp17-${label}-${tag.toLowerCase()}@autumnroom.local`;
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
        fullName: `WP17 ${label}`,
        email,
        roleId: seeded.roleIds[roleKey],
      });
      return email;
    }

    ownerEmail = await provision("owner", "owner");
    managerEmail = await provision("manager", "manager");
    cashierEmail = await provision("cashier", "cashier");
    kitchenEmail = await provision("kitchen", "kitchen");
  });

  test.afterAll(async () => {
    const db = getDb();
    const admin = getAdminClient();
    await db
      .delete(tillPrinterSettings)
      .where(
        and(
          eq(tillPrinterSettings.businessId, DEFAULT_BUSINESS_ID),
          eq(tillPrinterSettings.tillName, tillName),
        ),
      );
    // Always restore default NULL override (falls back to env false)
    await db
      .update(businessSettings)
      .set({ aggregatorApiEnabled: null })
      .where(eq(businessSettings.businessId, DEFAULT_BUSINESS_ID));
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

  async function assertNoHorizontalScroll(page: import("@playwright/test").Page) {
    const dims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(dims.scrollWidth).toBeLessThanOrEqual(dims.clientWidth);
  }

  test("owner navigates WP-17 settings pages, persists till printer settings, toggles flag with audit", async ({
    page,
  }) => {
    await signIn(page, ownerEmail);

    // Printers page: persist new till setting across reload
    await page.goto("/settings/printers");
    await expect(page.getByRole("heading", { name: "Printer Settings" })).toBeVisible();
    await assertNoHorizontalScroll(page);
    await page.getByRole("button", { name: "Add till" }).click();
    await page.getByLabel("Till name").fill(tillName);
    await page.getByLabel("Paper width").selectOption("58mm");
    await page.getByLabel(/Default printer label/i).fill("Counter Compact");
    await page.getByLabel(/Enable kitchen ticket printing/i).check();
    await page.getByRole("button", { name: "Save printer settings" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: `"${tillName}" (58mm)` }),
    ).toBeVisible();

    await page.reload();
    await expect(page.getByRole("cell", { name: tillName })).toBeVisible();
    await expect(page.getByRole("cell", { name: "Counter Compact" })).toBeVisible();

    // Print test page link exists and navigates to WP-11 /print/test
    await expect(page.getByRole("link", { name: /Print test page/i })).toHaveAttribute(
      "href",
      "/print/test",
    );

    // Order statuses & targets (read-only 7 statuses + link to WP-02)
    await page.goto("/settings/statuses");
    await expect(
      page.getByRole("heading", { name: "Order Statuses & Targets", level: 1 }),
    ).toBeVisible();
    await assertNoHorizontalScroll(page);
    for (const status of [
      "NEW",
      "ACCEPTED",
      "PREPARING",
      "READY",
      "DISPATCHED",
      "COMPLETED",
      "CANCELLED",
    ]) {
      await expect(page.locator("code", { hasText: status }).first()).toBeVisible();
    }
    await expect(page.getByRole("link", { name: "Edit targets" })).toHaveAttribute(
      "href",
      "/settings#order-targets",
    );

    // Integrations status page & API response show Zomato/Swiggy manual fallback active
    await page.goto("/settings/integrations");
    await expect(page.getByRole("heading", { name: "Integrations Status" })).toBeVisible();
    await assertNoHorizontalScroll(page);
    await expect(page.getByTestId("integration-zomato")).toContainText(/Manual fallback active/i);
    await expect(page.getByTestId("integration-swiggy")).toContainText(/Manual fallback active/i);
    await expect(page.getByTestId("integration-flag-zomato")).toHaveText("false");

    const intApi = await page.request.get("/api/settings/integrations");
    expect(intApi.status()).toBe(200);
    const intJson = await intApi.json();
    expect(intJson.integrations.find((i: { id: string }) => i.id === "zomato").mode).toBe(
      "manual_fallback_active",
    );
    expect(intJson.integrations.find((i: { id: string }) => i.id === "swiggy").mode).toBe(
      "manual_fallback_active",
    );

    // Feature flags page: Owner toggles AGGREGATOR_API_ENABLED true then back to false
    await page.goto("/settings/feature-flags");
    await expect(page.getByRole("heading", { name: "Feature Flags" })).toBeVisible();
    await assertNoHorizontalScroll(page);
    await expect(page.getByTestId("feature-flag-value-AGGREGATOR_API_ENABLED")).toContainText(
      "false",
    );
    await page.getByRole("button", { name: "Enable flag" }).click();
    await expect(page.getByTestId("feature-flag-value-AGGREGATOR_API_ENABLED")).toContainText(
      "true",
    );
    await page.getByRole("button", { name: "Disable flag" }).click();
    await expect(page.getByTestId("feature-flag-value-AGGREGATOR_API_ENABLED")).toContainText(
      "false",
    );
  });

  test("enforces RBAC: Manager edits printers but gets 403 on feature flags; Cashier and Kitchen get 403", async ({
    page,
  }) => {
    await signIn(page, managerEmail);

    const mgrPrinterRes = await page.request.put("/api/settings/printers", {
      data: {
        tillName,
        paperWidth: "80mm",
        printerLabel: "Manager Wide",
        kitchenTicketEnabled: false,
      },
    });
    expect(mgrPrinterRes.status()).toBe(200);

    const mgrFlagRes = await page.request.patch("/api/settings/feature-flags", {
      data: { key: "AGGREGATOR_API_ENABLED", enabled: true },
    });
    expect(mgrFlagRes.status()).toBe(403);

    await page.goto("/settings/feature-flags");
    await expect(page.getByText(/Owner only/i).first()).toBeVisible();
    await expect(page.getByRole("button", { name: /Enable flag|Disable flag/i })).toBeDisabled();

    // Cashier cannot change printers or feature flags
    await page.context().clearCookies();
    await signIn(page, cashierEmail);
    expect(
      (
        await page.request.put("/api/settings/printers", {
          data: { tillName, paperWidth: "58mm", kitchenTicketEnabled: false },
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await page.request.patch("/api/settings/feature-flags", {
          data: { key: "AGGREGATOR_API_ENABLED", enabled: true },
        })
      ).status(),
    ).toBe(403);

    // Kitchen cannot change printers or feature flags
    await page.context().clearCookies();
    await signIn(page, kitchenEmail);
    expect(
      (
        await page.request.put("/api/settings/printers", {
          data: { tillName, paperWidth: "58mm", kitchenTicketEnabled: false },
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await page.request.patch("/api/settings/feature-flags", {
          data: { key: "AGGREGATOR_API_ENABLED", enabled: true },
        })
      ).status(),
    ).toBe(403);
  });
});
