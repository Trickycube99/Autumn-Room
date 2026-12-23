import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { expect, test, type Page } from "@playwright/test";
import { and, desc, eq } from "drizzle-orm";
import { createClient } from "@supabase/supabase-js";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import type { AuthenticatedUser } from "@/server/auth/session";
import { closeDatabase, getDb } from "@/server/db";
import {
  auditLogs,
  ingredients,
  ingredientStock,
  orders,
  orderTargets,
  products,
  stockMovements,
  users,
} from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";
import { seedUnitConversions } from "@/server/db/seed-inventory";
import {
  createIngredient,
  recordOpeningStock,
  saveRecipeVersion,
} from "@/server/services/inventory";
import { createCategory, createProduct } from "@/server/services/menu";
import { createOrder, transitionOrder } from "@/server/services/orders";
import { createSupplier, postGoodsReceipt } from "@/server/services/purchasing";
import { addTaxRate, createTaxCategory } from "@/server/services/settings";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("Local Supabase env vars are required for WP-20 acceptance E2E tests");
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

test.describe("WP-20 PRD acceptance suite", () => {
  const testPassword = `AccPass!${randomUUID().slice(0, 8)}`;
  const createdAuthIds: string[] = [];

  let tag = "";
  let ownerEmail = "";
  let cashierEmail = "";
  let kitchenEmail = "";
  let ownerActor: AuthenticatedUser;
  let kitchenActor: AuthenticatedUser;

  let productId = "";
  let productName = "";
  let recipeProductId = "";
  let recipeIngredientId = "";
  let recipeIngredientSku = "";
  let lowStockIngredientId = "";
  let lowStockIngredientSku = "";
  let supplierId = "";
  let zomatoRef = "";
  let overdueOrderNumber = "";
  let kitchenOrderNumber = "";

  test.beforeAll(async ({}, testInfo) => {
    const db = getDb();
    const seeded = await seedIdentity(db);
    await seedUnitConversions(db);
    const admin = getAdminClient();
    tag = `${testInfo.project.name}-${randomUUID().slice(0, 5)}`.toUpperCase();

    async function provision(label: string, roleKey: "owner" | "cashier" | "kitchen") {
      const email = `wp20-${label}-${tag.toLowerCase()}@autumnroom.local`;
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
        fullName: `WP20 ${label}`,
        email,
        roleId: seeded.roleIds[roleKey],
      });
      return {
        email,
        actor: {
          id: data.user.id,
          businessId: DEFAULT_BUSINESS_ID,
          fullName: `WP20 ${label}`,
          email,
          roleId: seeded.roleIds[roleKey],
          roleKey,
          roleName: roleKey,
          permissions: new Set(DEFAULT_ROLE_PERMISSIONS[roleKey]),
          isActive: true,
          onShift: true,
          lastSeenAt: null,
        } satisfies AuthenticatedUser,
      };
    }

    const ownerUser = await provision("owner", "owner");
    const cashierUser = await provision("cashier", "cashier");
    const kitchenUser = await provision("kitchen", "kitchen");
    ownerEmail = ownerUser.email;
    ownerActor = ownerUser.actor;
    cashierEmail = cashierUser.email;
    kitchenEmail = kitchenUser.email;
    kitchenActor = kitchenUser.actor;

    const taxCat = await createTaxCategory(db, ownerActor, {
      code: `WP20_${tag.replaceAll("-", "_")}`,
      name: `WP20 Tax ${tag}`,
    });
    await addTaxRate(db, ownerActor, {
      taxCategoryId: taxCat.id,
      component: "CGST",
      rateBps: 250,
      effectiveFrom: "2020-01-01",
      effectiveTo: null,
    });
    await addTaxRate(db, ownerActor, {
      taxCategoryId: taxCat.id,
      component: "SGST",
      rateBps: 250,
      effectiveFrom: "2020-01-01",
      effectiveTo: null,
    });

    const cat = await createCategory(db, ownerActor, { name: `WP20 Cat ${tag}` });
    await db.insert(orderTargets).values({
      businessId: DEFAULT_BUSINESS_ID,
      categoryId: cat.id,
      targetMinutes: 10,
    });

    productName = `WP20 Kebab ${tag}`;
    const prod = await createProduct(db, ownerActor, {
      name: productName,
      sku: `WP20-P1-${tag}`,
      categoryId: cat.id,
      basePricePaise: 20000n,
      taxCategoryId: taxCat.id,
      station: "GRILL",
      requiresItemCompletion: false,
      isAvailable: true,
    });
    productId = prod.id;

    // Recipe ingredient (500g opening stock) + recipe product (uses 150g)
    recipeIngredientSku = `WP20-ING-${tag}`;
    const ing = await createIngredient(db, ownerActor, {
      sku: recipeIngredientSku,
      name: `WP20 Paneer ${tag}`,
      baseUnit: "g",
      reorderLevelBase: "200",
      defaultUnitCostPaise: 40n,
      isPerishable: false,
    });
    recipeIngredientId = ing.id;
    await recordOpeningStock(db, ownerActor, {
      ingredientId: ing.id,
      quantity: "500",
      unit: "g",
      reason: "WP-20 acceptance test opening stock",
    });

    const recProd = await createProduct(db, ownerActor, {
      name: `WP20 Paneer Bowl ${tag}`,
      sku: `WP20-REC-${tag}`,
      categoryId: cat.id,
      basePricePaise: 30000n,
      taxCategoryId: taxCat.id,
      station: "CURRY",
      isAvailable: true,
    });
    recipeProductId = recProd.id;
    await saveRecipeVersion(db, ownerActor, {
      productId: recProd.id,
      yieldQuantity: "1",
      items: [{ ingredientId: ing.id, quantity: "150", unit: "g", wasteFactorPct: "0" }],
    });

    // Low-stock ingredient (100g on hand vs 500g reorder level)
    lowStockIngredientSku = `WP20-LOW-${tag}`;
    const lowIng = await createIngredient(db, ownerActor, {
      sku: lowStockIngredientSku,
      name: `WP20 Cream ${tag}`,
      baseUnit: "ml",
      reorderLevelBase: "500",
      defaultUnitCostPaise: 20n,
      isPerishable: false,
    });
    lowStockIngredientId = lowIng.id;
    await recordOpeningStock(db, ownerActor, {
      ingredientId: lowIng.id,
      quantity: "100",
      unit: "ml",
      reason: "WP-20 low stock fixture",
    });

    const sup = await createSupplier(db, ownerActor, { name: `WP20 Supplier ${tag}` });
    supplierId = sup.id;

    // Channel separation fixture: Zomato order with external reference & commission metadata
    zomatoRef = `ZOM-WP20-${tag}`;
    await createOrder(
      db,
      {
        channel: "ZOMATO",
        externalReference: zomatoRef,
        fulfilment: "DELIVERY",
        customerName: `Zom Guest ${tag}`,
        deliveryAddress: "42 Park View",
        aggregator: {
          aggregatorOrderRef: zomatoRef,
          commissionBps: 1800,
          aggregatorReportedTotalPaise: 21000n,
          settlementStatus: "PENDING",
        },
        items: [{ productId, quantity: 1 }],
      },
      ownerActor,
      `wp20-zom-${tag}`,
    );

    // Kitchen status fixture (starts in NEW)
    const { body: kitOrd } = await createOrder(
      db,
      {
        channel: "PHONE",
        fulfilment: "PICKUP",
        customerName: `Kit Guest ${tag}`,
        items: [{ productId, quantity: 1 }],
      },
      ownerActor,
      `wp20-kit-${tag}`,
    );
    kitchenOrderNumber = kitOrd.orderNumber;

    // Delayed order fixture (PREPARING started 25 min ago, target is 10 min)
    const { body: delayedOrd } = await createOrder(
      db,
      {
        channel: "PHONE",
        fulfilment: "PICKUP",
        customerName: `Delayed Guest ${tag}`,
        items: [{ productId, quantity: 1 }],
      },
      ownerActor,
      `wp20-del-${tag}`,
    );
    overdueOrderNumber = delayedOrd.orderNumber;
    await transitionOrder(db, delayedOrd.id, "ACCEPTED", kitchenActor);
    await transitionOrder(db, delayedOrd.id, "PREPARING", kitchenActor);
    await db
      .update(orders)
      .set({ prepStartedAt: new Date(Date.now() - 25 * 60 * 1000) })
      .where(eq(orders.id, delayedOrd.id));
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
    if (productId) {
      await db.update(products).set({ isActive: false }).where(eq(products.id, productId));
    }
    if (recipeProductId) {
      await db.update(products).set({ isActive: false }).where(eq(products.id, recipeProductId));
    }
    if (recipeIngredientId) {
      await db
        .update(ingredients)
        .set({ isActive: false })
        .where(eq(ingredients.id, recipeIngredientId));
    }
    if (lowStockIngredientId) {
      await db
        .update(ingredients)
        .set({ isActive: false })
        .where(eq(ingredients.id, lowStockIngredientId));
    }
    await closeDatabase();
  });

  async function signIn(page: Page, email: string) {
    await page.goto("/sign-in");
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("link", { name: "Orders queue" })).toBeVisible();
  }

  test("Manual phone order", async ({ page }) => {
    await signIn(page, cashierEmail);
    await page.goto("/orders/new?source=PHONE");
    await expect(page.getByRole("heading", { name: /New order/i })).toBeVisible();

    const search = page.getByLabel("Search menu");
    await search.fill(productName);
    await page
      .getByRole("button", { name: new RegExp(productName) })
      .first()
      .click();

    await page.getByLabel("Customer name").fill(`Phone Buyer ${tag}`);
    await page.getByRole("button", { name: "Create order" }).click();

    await expect(page.getByText(/Order confirmed|Order created/i)).toBeVisible();
    const orderNumText = await page
      .getByText(/AR-\d+/)
      .first()
      .textContent();
    expect(orderNumText).toMatch(/AR-\d+/);

    const db = getDb();
    const [row] = await db
      .select({
        channel: orders.channel,
        fulfilment: orders.fulfilment,
        subtotalPaise: orders.subtotalPaise,
        taxPaise: orders.taxPaise,
        totalPaise: orders.totalPaise,
      })
      .from(orders)
      .where(eq(orders.orderNumber, orderNumText!.trim()))
      .limit(1);
    expect(row).toBeDefined();
    expect(row!.channel).toBe("PHONE");
    expect(row!.totalPaise).toBe(row!.subtotalPaise + row!.taxPaise);
  });

  test("Channel separation", async ({ page }) => {
    await signIn(page, ownerEmail);
    await page.goto("/orders");
    await expect(page.getByText(zomatoRef)).toBeVisible();
    await expect(page.locator("span", { hasText: /^ZOMATO$/ }).first()).toBeVisible();
    await expect(page.locator("span", { hasText: /^PHONE$/ }).first()).toBeVisible();

    // Verify reporting API separates aggregator commission from direct sales
    const res = await page.request.get("/api/reports/financial?preset=today");
    expect(res.status()).toBe(200);
    const body = (await res.json()) as {
      channelMix?: Array<{ channel: string; aggregatorCommissionPaise?: string }>;
    };
    const zomRow = body.channelMix?.find((r) => r.channel === "ZOMATO");
    expect(zomRow).toBeDefined();
  });

  test("Kitchen status", async ({ page }) => {
    await signIn(page, kitchenEmail);
    await page.goto("/kds");

    const ticket = page.getByTestId(`kds-ticket-${kitchenOrderNumber}`);
    await expect(ticket).toBeVisible();
    await ticket.getByRole("button", { name: "Accept" }).click();
    await expect(ticket.getByRole("button", { name: "Start preparing" })).toBeVisible();

    await ticket.getByRole("button", { name: "Start preparing" }).click();
    await expect(ticket.getByRole("button", { name: "Mark ready" })).toBeVisible();

    await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/transition") && res.request().method() === "POST" && res.ok(),
      ),
      ticket.getByRole("button", { name: "Mark ready" }).click(),
    ]);

    const db = getDb();
    const [row] = await db
      .select({ status: orders.status })
      .from(orders)
      .where(eq(orders.orderNumber, kitchenOrderNumber))
      .limit(1);
    expect(row?.status).toBe("READY");
  });

  test("Delayed order", async ({ page }) => {
    await signIn(page, kitchenEmail);
    await page.goto("/kds");
    const ticket = page.getByTestId(`kds-ticket-${overdueOrderNumber}`);
    await expect(ticket).toBeVisible();
    await expect(ticket).toContainText(/OVERDUE|Past target/i);
  });

  test("Recipe deduction", async ({ page }) => {
    const db = getDb();
    const { body: ord } = await createOrder(
      db,
      {
        channel: "WALK_IN",
        fulfilment: "PICKUP",
        customerName: `Recipe Guest ${tag}`,
        items: [{ productId: recipeProductId, quantity: 1 }],
      },
      ownerActor,
      `wp20-recded-${tag}`,
    );

    const [beforeStock] = await db
      .select({ onHandBase: ingredientStock.onHandBase })
      .from(ingredientStock)
      .where(eq(ingredientStock.ingredientId, recipeIngredientId));
    const startQty = Number(beforeStock?.onHandBase ?? 0);

    await transitionOrder(db, ord.id, "ACCEPTED", ownerActor);

    const [afterStock] = await db
      .select({ onHandBase: ingredientStock.onHandBase })
      .from(ingredientStock)
      .where(eq(ingredientStock.ingredientId, recipeIngredientId));
    expect(Number(afterStock?.onHandBase ?? 0)).toBeCloseTo(startQty - 150, 3);

    const [mov] = await db
      .select({
        movementType: stockMovements.movementType,
        delta: stockMovements.quantityDeltaBase,
      })
      .from(stockMovements)
      .where(
        and(
          eq(stockMovements.ingredientId, recipeIngredientId),
          eq(stockMovements.movementType, "RECIPE_CONSUMPTION"),
        ),
      )
      .orderBy(desc(stockMovements.id))
      .limit(1);
    expect(mov?.movementType).toBe("RECIPE_CONSUMPTION");
    expect(Number(mov?.delta ?? 0)).toBeCloseTo(-150, 3);

    // Quick UI visibility check on /inventory at this viewport
    await signIn(page, ownerEmail);
    await page.goto("/inventory");
    await expect(page.getByTestId(`ingredient-row-${recipeIngredientSku}`)).toBeVisible();
  });

  test("Cancellation reversal", async ({ page }) => {
    const db = getDb();
    const { body: ord } = await createOrder(
      db,
      {
        channel: "PHONE",
        fulfilment: "PICKUP",
        customerName: `Cancel Guest ${tag}`,
        items: [{ productId: recipeProductId, quantity: 1 }],
      },
      ownerActor,
      `wp20-canrev-${tag}`,
    );
    const [startRow] = await db
      .select({ onHandBase: ingredientStock.onHandBase })
      .from(ingredientStock)
      .where(eq(ingredientStock.ingredientId, recipeIngredientId));
    const startQty = Number(startRow?.onHandBase ?? 0);

    await transitionOrder(db, ord.id, "ACCEPTED", ownerActor);
    await transitionOrder(db, ord.id, "CANCELLED", ownerActor, `WP-20 reversal test ${tag}`);

    const [restoredRow] = await db
      .select({ onHandBase: ingredientStock.onHandBase })
      .from(ingredientStock)
      .where(eq(ingredientStock.ingredientId, recipeIngredientId));
    expect(Number(restoredRow?.onHandBase ?? 0)).toBeCloseTo(startQty, 3);

    const [restoreMov] = await db
      .select({
        movementType: stockMovements.movementType,
        delta: stockMovements.quantityDeltaBase,
      })
      .from(stockMovements)
      .where(
        and(
          eq(stockMovements.ingredientId, recipeIngredientId),
          eq(stockMovements.movementType, "RECIPE_RESTORE"),
        ),
      )
      .orderBy(desc(stockMovements.id))
      .limit(1);
    expect(restoreMov?.movementType).toBe("RECIPE_RESTORE");
    expect(Number(restoreMov?.delta ?? 0)).toBeCloseTo(150, 3);

    await signIn(page, ownerEmail);
    await page.goto("/orders");
    await expect(page.getByText(ord.orderNumber)).toBeVisible();
  });

  test("Low stock", async ({ page }) => {
    await signIn(page, ownerEmail);
    await page.goto("/inventory");
    await expect(page.getByTestId(`stock-status-${lowStockIngredientSku}`)).toHaveText("LOW");

    await page.goto("/purchasing");
    await page.getByRole("button", { name: /Low stock/i }).click();
    await expect(page.getByTestId(`low-stock-row-${lowStockIngredientSku}`)).toBeVisible();
  });

  test("Purchase receipt", async ({ page }) => {
    const db = getDb();
    const [beforeRow] = await db
      .select({ onHandBase: ingredientStock.onHandBase })
      .from(ingredientStock)
      .where(eq(ingredientStock.ingredientId, lowStockIngredientId));
    const beforeQty = Number(beforeRow?.onHandBase ?? 0);

    await postGoodsReceipt(
      db,
      ownerActor,
      {
        supplierId,
        supplierInvoiceRef: `INV-WP20-${tag}`,
        items: [
          {
            ingredientId: lowStockIngredientId,
            quantity: "1",
            unit: "litre",
            unitCostPaise: 20000n,
          },
        ],
      },
      `wp20-grn-${tag}`,
    );

    const [afterRow] = await db
      .select({ onHandBase: ingredientStock.onHandBase })
      .from(ingredientStock)
      .where(eq(ingredientStock.ingredientId, lowStockIngredientId));
    expect(Number(afterRow?.onHandBase ?? 0)).toBeCloseTo(beforeQty + 1000, 3);

    await signIn(page, ownerEmail);
    await page.goto("/purchasing");
    await page.getByRole("button", { name: /History/i }).click();
    await expect(page.getByText(`INV-WP20-${tag}`)).toBeVisible();
  });

  test("Permissions", async ({ page }) => {
    // Kitchen role must be blocked from financial & admin routes and redacted on /api/orders
    await signIn(page, kitchenEmail);
    const reportsRes = await page.request.get("/api/reports/financial?preset=today");
    expect(reportsRes.status()).toBe(403);
    const invRes = await page.request.get("/api/inventory/ingredients");
    expect(invRes.status()).toBe(403);
    const settingsRes = await page.request.get("/api/settings");
    expect(settingsRes.status()).toBe(403);
    const ordersRes = await page.request.get("/api/orders");
    expect(ordersRes.status()).toBe(200);
    const ordJson = (await ordersRes.json()) as {
      orders?: Array<{ totalPaise?: unknown; customerPhone?: unknown }>;
    };
    for (const o of ordJson.orders ?? []) {
      expect(o.totalPaise).toBeUndefined();
      expect(o.customerPhone).toBeUndefined();
    }

    // Cashier sees financial totals (DEC-22)
    await page.context().clearCookies();
    await signIn(page, cashierEmail);
    const cashierOrdersRes = await page.request.get("/api/orders");
    expect(cashierOrdersRes.status()).toBe(200);
    const cashierJson = (await cashierOrdersRes.json()) as {
      orders?: Array<{ totalPaise?: unknown }>;
    };
    expect((cashierJson.orders?.length ?? 0) > 0).toBe(true);
    expect(cashierJson.orders?.[0]?.totalPaise).toBeDefined();
  });

  test("Audit log", async ({ page }) => {
    const db = getDb();
    const { body: ord } = await createOrder(
      db,
      {
        channel: "WALK_IN",
        fulfilment: "PICKUP",
        customerName: `Audit Guest ${tag}`,
        items: [{ productId, quantity: 1 }],
      },
      ownerActor,
      `wp20-aud-${tag}`,
    );
    const reason = `WP-20 audit verify ${tag}`;
    await transitionOrder(db, ord.id, "CANCELLED", ownerActor, reason);

    const [auditRow] = await db
      .select({ action: auditLogs.action, reason: auditLogs.reason, entityId: auditLogs.entityId })
      .from(auditLogs)
      .where(eq(auditLogs.entityId, ord.id))
      .orderBy(desc(auditLogs.id))
      .limit(1);
    expect(auditRow).toBeDefined();
    expect(auditRow?.reason).toBe(reason);

    await signIn(page, ownerEmail);
    await page.goto("/audit");
    await expect(page.getByText(reason)).toBeVisible();
  });
});
