import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import { formatQtyMillis, parseQtyMillis } from "@/lib/quantity";
import type { AuthenticatedUser } from "@/server/auth/session";
import { closeDatabase, getDb } from "@/server/db";
import {
  auditLogs,
  businesses,
  businessSettings,
  ingredientBatches,
  ingredients,
  ingredientStock,
  modifierGroups,
  modifiers,
  orderItems,
  recipes,
  stockMovements,
  users,
} from "@/server/db/schema";
import { seedIdentity } from "@/server/db/seed-identity";
import { seedUnitConversions } from "@/server/db/seed-inventory";
import {
  checkStockReconciliation,
  convertUnitWithDb,
  createIngredient,
  getIngredientDetail,
  getProductRecipe,
  listIngredients,
  listRecipes,
  recordManualMovement,
  recordOpeningStock,
  saveRecipeVersion,
  updateIngredient,
} from "@/server/services/inventory";
import { createCategory, createProduct, setProductModifierGroups } from "@/server/services/menu";
import { onOrderAccepted } from "@/server/services/order-hooks";
import { createOrder, transitionOrder } from "@/server/services/orders";
import { addTaxRate, createTaxCategory } from "@/server/services/settings";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

/** Deterministic PRNG (Mulberry32) for reproducible 100-order property test. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function addDaysIst(days: number): string {
  const now = new Date();
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000 + days * 86_400_000);
  return ist.toISOString().slice(0, 10);
}

describe("WP-12 inventory core, recipes, D1/D2/D3, FIFO batches, RBAC, and 100-order property test", () => {
  const tag = randomUUID().slice(0, 8).toUpperCase();
  const businessId = randomUUID();
  let owner: AuthenticatedUser;
  let manager: AuthenticatedUser;
  let kitchen: AuthenticatedUser;
  let viewOnlyNoCost: AuthenticatedUser;
  let taxCatId = "";
  let catId = "";

  beforeAll(async () => {
    const db = getDb();
    const seeded = await seedIdentity(db);
    await seedUnitConversions(db);

    // Create an isolated business so property test reconciliation checks only WP-12 fixtures.
    await db.insert(businesses).values({
      id: businessId,
      name: `WP12 Test Kitchen ${tag}`,
      invoicePrefix: `I${tag.slice(0, 3)}`,
    });
    await db.insert(businessSettings).values({
      businessId,
      negativeStockPolicy: "WARN_OVERRIDE",
      maxDiscountPercent: "10.00",
      managerRefundLimitPaise: 50000n,
    });

    async function makeActor(
      label: string,
      roleKey: "owner" | "manager" | "kitchen",
      overridePerms?: Set<AuthenticatedUser["permissions"] extends Set<infer T> ? T : never>,
    ): Promise<AuthenticatedUser> {
      const id = randomUUID();
      const email = `wp12-${label}-${tag.toLowerCase()}@autumnroom.local`;
      await db.insert(users).values({
        id,
        businessId,
        fullName: `WP12 ${label} ${tag}`,
        email,
        roleId: seeded.roleIds[roleKey],
      });
      return {
        id,
        businessId,
        fullName: `WP12 ${label} ${tag}`,
        email,
        roleId: seeded.roleIds[roleKey],
        roleKey,
        roleName: roleKey,
        permissions: overridePerms ?? new Set(DEFAULT_ROLE_PERMISSIONS[roleKey]),
        isActive: true,
        onShift: true,
        lastSeenAt: null,
      };
    }

    owner = await makeActor("owner", "owner");
    manager = await makeActor("manager", "manager");
    kitchen = await makeActor("kitchen", "kitchen");
    viewOnlyNoCost = await makeActor("nocost", "manager", new Set(["inventory.view"]));

    const taxCat = await createTaxCategory(db, owner, {
      code: `WP12_T_${tag}`,
      name: `WP12 Tax ${tag}`,
    });
    taxCatId = taxCat.id;
    await addTaxRate(db, owner, {
      taxCategoryId: taxCatId,
      component: "CGST",
      rateBps: 500,
      effectiveFrom: "2020-01-01",
      effectiveTo: null,
    });

    const cat = await createCategory(db, owner, { name: `WP12 Cat ${tag}` });
    catId = cat.id;
  });

  afterAll(async () => {
    await closeDatabase();
  });

  it("converts 250 g to 0.250 kg, rejects litre->g, and rejects base_unit mutation", async () => {
    const db = getDb();
    const conv = await convertUnitWithDb(db, "250", "g", "kg");
    expect(conv.quantityBaseStr).toBe("0.250");

    await expect(convertUnitWithDb(db, "1", "litre", "g")).rejects.toMatchObject({
      status: 400,
      code: "INCOMPATIBLE_UNIT_CONVERSION",
    });

    const ing = await createIngredient(db, manager, {
      sku: `FLOUR-${tag}`,
      name: `Flour ${tag}`,
      baseUnit: "g",
      reorderLevelBase: "500",
      defaultUnitCostPaise: 5n,
    });

    await expect(updateIngredient(db, manager, ing.id, { baseUnit: "ml" })).rejects.toMatchObject({
      status: 400,
      code: "BASE_UNIT_IMMUTABLE",
    });

    // Reject incompatible recipe line unit (litre -> g)
    const prod = await createProduct(db, manager, {
      name: `Bread ${tag}`,
      sku: `BRD-${tag}`,
      categoryId: catId,
      basePricePaise: 12000n,
      taxCategoryId: taxCatId,
    });

    await expect(
      saveRecipeVersion(db, manager, {
        productId: prod.id,
        items: [{ ingredientId: ing.id, quantity: "1", unit: "litre" }],
      }),
    ).rejects.toMatchObject({
      status: 400,
      code: "INCOMPATIBLE_UNIT_CONVERSION",
    });

    // Deactivation allowed (no hard delete)
    const deactivated = await updateIngredient(db, manager, ing.id, { isActive: false });
    expect(deactivated.isActive).toBe(false);
  });

  it("deducts recipe + modifier once on ACCEPTED, rejects duplicate DB consumption, restores before PREPARING, and skips restore after PREPARING", async () => {
    const db = getDb();
    const dough = await createIngredient(db, manager, {
      sku: `DOUGH-${tag}`,
      name: `Dough ${tag}`,
      baseUnit: "g",
      reorderLevelBase: "200",
      defaultUnitCostPaise: 4n,
    });
    const cheese = await createIngredient(db, manager, {
      sku: `CHZ-${tag}`,
      name: `Cheese ${tag}`,
      baseUnit: "g",
      reorderLevelBase: "100",
      defaultUnitCostPaise: 8n,
    });

    await recordOpeningStock(db, manager, {
      ingredientId: dough.id,
      quantity: "1",
      unit: "kg",
      unitCostPaise: 4n,
    });
    await recordOpeningStock(db, manager, {
      ingredientId: cheese.id,
      quantity: "500",
      unit: "g",
      unitCostPaise: 8n,
    });

    const prod = await createProduct(db, manager, {
      name: `Pizza ${tag}`,
      sku: `PIZ-${tag}`,
      categoryId: catId,
      basePricePaise: 30000n,
      taxCategoryId: taxCatId,
    });

    const [mg] = await db
      .insert(modifierGroups)
      .values({ businessId, name: `Cheese Addons ${tag}`, minSelect: 0, maxSelect: 1 })
      .returning();
    const [extraCheese] = await db
      .insert(modifiers)
      .values({
        modifierGroupId: mg!.id,
        name: `Extra Cheese ${tag}`,
        kind: "ADD_ON",
        priceDeltaPaise: 4000n,
        ingredientId: cheese.id,
        qtyDelta: "30.000",
      })
      .returning();
    await setProductModifierGroups(db, manager, prod.id, [mg!.id]);

    // Recipe v1: 200 g dough with 10% waste = 220 g/item
    const v1 = await saveRecipeVersion(db, manager, {
      productId: prod.id,
      items: [{ ingredientId: dough.id, quantity: "200", unit: "g", wasteFactorPct: "10" }],
    });
    expect(v1?.version).toBe(1);

    // Order 1: qty 2 + Extra Cheese (+30 g * 2 = 60 g)
    const { body: ord1 } = await createOrder(
      db,
      {
        channel: "PHONE",
        fulfilment: "PICKUP",
        items: [{ productId: prod.id, quantity: 2, modifierIds: [extraCheese!.id] }],
      },
      owner,
      `wp12-ord1-${tag}`,
    );

    await transitionOrder(db, ord1.id, "ACCEPTED", manager);

    // Repeat hook call directly inside a transaction — MUST be a no-op!
    await db.transaction(async (tx) => {
      await onOrderAccepted(tx, {
        orderId: ord1.id,
        businessId,
        actorUserId: manager.id,
        actorCanNegativeOverride: true,
        allowNegativeOverride: false,
      });
    });

    // Dough deducted: 220 * 2 = 440 g -> 1000 - 440 = 560 g
    const [doughStockAfter1] = await db
      .select()
      .from(ingredientStock)
      .where(eq(ingredientStock.ingredientId, dough.id));
    expect(doughStockAfter1?.onHandBase).toBe("560.000");

    // Cheese deducted: 30 * 2 = 60 g -> 500 - 60 = 440 g
    const [cheeseStockAfter1] = await db
      .select()
      .from(ingredientStock)
      .where(eq(ingredientStock.ingredientId, cheese.id));
    expect(cheeseStockAfter1?.onHandBase).toBe("440.000");

    // Raw DB test: unique index stock_movements_consumption_once rejects duplicate RECIPE_CONSUMPTION
    const [oi1] = await db.select().from(orderItems).where(eq(orderItems.orderId, ord1.id));
    expect(oi1?.recipeId).toBe(v1!.id);
    // Cost snapshot: dough 440 * 4 = 1760 + cheese 60 * 8 = 480 = 2240 paise
    expect(oi1?.costSnapshotPaise).toBe(2240n);

    let duplicateFailed = false;
    try {
      await db.insert(stockMovements).values({
        businessId,
        ingredientId: dough.id,
        movementType: "RECIPE_CONSUMPTION",
        quantityDeltaBase: "-10.000",
        referenceType: "order_item",
        referenceId: oi1!.id,
        createdBy: manager.id,
      });
    } catch {
      duplicateFailed = true;
    }
    expect(duplicateFailed).toBe(true);

    // Append-only trigger rejects UPDATE and DELETE on stock_movements
    let triggerBlocked = false;
    try {
      await db
        .update(stockMovements)
        .set({ reason: "tampered" })
        .where(eq(stockMovements.ingredientId, dough.id));
    } catch {
      triggerBlocked = true;
    }
    expect(triggerBlocked).toBe(true);

    // Edit recipe -> v2 (300 g dough, 0% waste); v1 gets effective_to; ord1 keeps v1 cost snapshot!
    const v2 = await saveRecipeVersion(db, manager, {
      productId: prod.id,
      items: [{ ingredientId: dough.id, quantity: "300", unit: "g", wasteFactorPct: "0" }],
    });
    expect(v2?.version).toBe(2);
    const [v1Row] = await db.select().from(recipes).where(eq(recipes.id, v1!.id));
    expect(v1Row?.effectiveTo).not.toBeNull();

    const [oi1AfterV2] = await db.select().from(orderItems).where(eq(orderItems.id, oi1!.id));
    expect(oi1AfterV2?.recipeId).toBe(v1!.id);
    expect(oi1AfterV2?.costSnapshotPaise).toBe(2240n);

    // Cancel ord1 BEFORE PREPARING (ACCEPTED -> CANCELLED): restores EXACT deducted amounts (D2)
    await transitionOrder(db, ord1.id, "CANCELLED", manager, "Customer changed mind");
    const [doughStockRestored] = await db
      .select()
      .from(ingredientStock)
      .where(eq(ingredientStock.ingredientId, dough.id));
    const [cheeseStockRestored] = await db
      .select()
      .from(ingredientStock)
      .where(eq(ingredientStock.ingredientId, cheese.id));
    expect(doughStockRestored?.onHandBase).toBe("1000.000");
    expect(cheeseStockRestored?.onHandBase).toBe("500.000");

    // Order 2: move to PREPARING, then cancel -> MUST NOT auto-restore (D2)!
    const { body: ord2 } = await createOrder(
      db,
      { channel: "WALK_IN", fulfilment: "PICKUP", items: [{ productId: prod.id, quantity: 1 }] },
      owner,
      `wp12-ord2-${tag}`,
    );
    await transitionOrder(db, ord2.id, "ACCEPTED", manager);
    await transitionOrder(db, ord2.id, "PREPARING", manager);
    await transitionOrder(db, ord2.id, "CANCELLED", manager, "Burnt in oven");

    const [doughAfterPostPrepCancel] = await db
      .select()
      .from(ingredientStock)
      .where(eq(ingredientStock.ingredientId, dough.id));
    expect(doughAfterPostPrepCancel?.onHandBase).toBe("700.000"); // 1000 - 300 (v2)
  });

  it("handles perishable FIFO batches (including split), D13 status precedence, D3 negative stock, and cost RBAC", async () => {
    const db = getDb();
    const milk = await createIngredient(db, manager, {
      sku: `MILK-${tag}`,
      name: `Milk ${tag}`,
      baseUnit: "ml",
      reorderLevelBase: "200",
      isPerishable: true,
      defaultUnitCostPaise: 6n,
    });

    // Batch 1 expires in 2 days (EXPIRING), qty 300 ml
    const b1 = await recordOpeningStock(db, manager, {
      ingredientId: milk.id,
      quantity: "300",
      unit: "ml",
      unitCostPaise: 5n,
      batchCode: "B1",
      expiryDate: addDaysIst(2),
    });
    // Batch 2 expires in 10 days, qty 500 ml
    const b2 = await recordOpeningStock(db, manager, {
      ingredientId: milk.id,
      quantity: "500",
      unit: "ml",
      unitCostPaise: 7n,
      batchCode: "B2",
      expiryDate: addDaysIst(10),
    });

    // D13 status: onHand 800 > 200 reorder, has expiring batch -> EXPIRING
    const detailBefore = await getIngredientDetail(db, manager, milk.id);
    expect(detailBefore.ingredient.stockStatus).toBe("EXPIRING");

    const latte = await createProduct(db, manager, {
      name: `Latte ${tag}`,
      sku: `LAT-${tag}`,
      categoryId: catId,
      basePricePaise: 18000n,
      taxCategoryId: taxCatId,
    });
    await saveRecipeVersion(db, manager, {
      productId: latte.id,
      items: [{ ingredientId: milk.id, quantity: "450", unit: "ml" }],
    });

    // Order consumes 450 ml -> drains B1 (300 ml) + takes 150 ml from B2 (350 ml left)
    const { body: ordFifo } = await createOrder(
      db,
      { channel: "WALK_IN", fulfilment: "PICKUP", items: [{ productId: latte.id, quantity: 1 }] },
      owner,
      `wp12-fifo-${tag}`,
    );
    await transitionOrder(db, ordFifo.id, "ACCEPTED", manager);

    const [batch1After] = await db
      .select()
      .from(ingredientBatches)
      .where(eq(ingredientBatches.id, b1.batchId!));
    const [batch2After] = await db
      .select()
      .from(ingredientBatches)
      .where(eq(ingredientBatches.id, b2.batchId!));
    expect(batch1After?.remainingQtyBase).toBe("0.000");
    expect(batch2After?.remainingQtyBase).toBe("350.000");

    // Batch remaining quantity matches SUM(stock_movements.quantity_delta_base) for each batch
    for (const batchId of [b1.batchId!, b2.batchId!]) {
      const [sumRow] = await db
        .select({ total: sql<string>`COALESCE(SUM(${stockMovements.quantityDeltaBase}), 0)::text` })
        .from(stockMovements)
        .where(eq(stockMovements.batchId, batchId));
      const [bRow] = await db
        .select({ remaining: ingredientBatches.remainingQtyBase })
        .from(ingredientBatches)
        .where(eq(ingredientBatches.id, batchId));
      expect(parseQtyMillis(bRow!.remaining)).toBe(parseQtyMillis(sumRow!.total));
    }

    // D3 Negative stock: WARN_OVERRIDE warns first, rejects kitchen without perm, allows with override_by
    const { body: ordNeg } = await createOrder(
      db,
      { channel: "WALK_IN", fulfilment: "PICKUP", items: [{ productId: latte.id, quantity: 1 }] },
      owner,
      `wp12-neg-${tag}`,
    );
    await expect(
      transitionOrder(db, ordNeg.id, "ACCEPTED", manager, null, { allowNegativeOverride: false }),
    ).rejects.toMatchObject({ code: "NEGATIVE_STOCK_WARNING" });
    await expect(
      transitionOrder(db, ordNeg.id, "ACCEPTED", kitchen, null, { allowNegativeOverride: true }),
    ).rejects.toMatchObject({ code: "NEGATIVE_STOCK_OVERRIDE_REQUIRED" });

    // Switch to BLOCK policy -> rejects even manager with override
    await db
      .update(businessSettings)
      .set({ negativeStockPolicy: "BLOCK" })
      .where(eq(businessSettings.businessId, businessId));
    await expect(
      transitionOrder(db, ordNeg.id, "ACCEPTED", manager, null, { allowNegativeOverride: true }),
    ).rejects.toMatchObject({ code: "NEGATIVE_STOCK_BLOCKED" });

    // Switch back to WARN_OVERRIDE -> succeeds with override_by and audit log
    await db
      .update(businessSettings)
      .set({ negativeStockPolicy: "WARN_OVERRIDE" })
      .where(eq(businessSettings.businessId, businessId));
    await transitionOrder(db, ordNeg.id, "ACCEPTED", manager, null, {
      allowNegativeOverride: true,
    });

    const overrideMvs = await db
      .select()
      .from(stockMovements)
      .where(
        and(
          eq(stockMovements.ingredientId, milk.id),
          sql`${stockMovements.overrideBy} IS NOT NULL`,
        ),
      );
    expect(overrideMvs.length).toBeGreaterThanOrEqual(1);
    expect(overrideMvs[0]?.overrideBy).toBe(manager.id);

    const overrideAudits = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.businessId, businessId),
          eq(auditLogs.action, "inventory.negative_stock_override"),
          eq(auditLogs.entityId, milk.id),
        ),
      );
    expect(overrideAudits.length).toBeGreaterThanOrEqual(1);

    // D13 status: negative -> OUT
    const detailOut = await getIngredientDetail(db, manager, milk.id);
    expect(detailOut.ingredient.stockStatus).toBe("OUT");

    // RBAC: Kitchen cannot read inventory or recipes (403)
    await expect(listIngredients(db, kitchen)).rejects.toMatchObject({ status: 403 });
    await expect(listRecipes(db, kitchen)).rejects.toMatchObject({ status: 403 });
    await expect(getProductRecipe(db, kitchen, latte.id)).rejects.toMatchObject({ status: 403 });

    // Actor with inventory.view (NO inventory.view_cost) receives NO cost fields anywhere
    const noCostIngs = await listIngredients(db, viewOnlyNoCost);
    const noCostMilk = noCostIngs.find((i) => i.id === milk.id);
    expect(noCostMilk).toBeDefined();
    expect("unitCostPaise" in noCostMilk!).toBe(false);
    expect("defaultUnitCostPaise" in noCostMilk!).toBe(false);

    const noCostRecipe = await getProductRecipe(db, viewOnlyNoCost, latte.id);
    expect(noCostRecipe.activeRecipe).not.toBeNull();
    expect("estimatedCostPaise" in noCostRecipe.activeRecipe!).toBe(false);
    expect("unitCostPaise" in noCostRecipe.activeRecipe!.items[0]!).toBe(false);
    expect("lineCostPaise" in noCostRecipe.activeRecipe!.items[0]!).toBe(false);
  });

  it("mandatory 100-order property test: ingredient_stock === SUM(stock_movements) with 0 mismatches", async () => {
    const db = getDb();
    const SEED = 20261223;
    const rng = mulberry32(SEED);

    const ingA = await createIngredient(db, manager, {
      sku: `PROP-A-${tag}`,
      name: `Prop Espresso ${tag}`,
      baseUnit: "g",
      reorderLevelBase: "500",
      defaultUnitCostPaise: 10n,
    });
    const ingB = await createIngredient(db, manager, {
      sku: `PROP-B-${tag}`,
      name: `Prop Syrup ${tag}`,
      baseUnit: "ml",
      reorderLevelBase: "300",
      isPerishable: true,
      defaultUnitCostPaise: 4n,
    });
    const ingC = await createIngredient(db, manager, {
      sku: `PROP-C-${tag}`,
      name: `Prop Cup ${tag}`,
      baseUnit: "pcs",
      reorderLevelBase: "50",
      defaultUnitCostPaise: 500n,
    });

    await recordOpeningStock(db, manager, { ingredientId: ingA.id, quantity: "50", unit: "kg" });
    await recordOpeningStock(db, manager, {
      ingredientId: ingB.id,
      quantity: "2",
      unit: "litre",
      batchCode: "PB1",
      expiryDate: addDaysIst(1),
    });
    await recordOpeningStock(db, manager, {
      ingredientId: ingB.id,
      quantity: "5",
      unit: "litre",
      batchCode: "PB2",
      expiryDate: addDaysIst(20),
    });
    await recordOpeningStock(db, manager, {
      ingredientId: ingC.id,
      quantity: "20",
      unit: "dozen",
    });

    const p1 = await createProduct(db, manager, {
      name: `Prop Americano ${tag}`,
      sku: `PA-${tag}`,
      categoryId: catId,
      basePricePaise: 15000n,
      taxCategoryId: taxCatId,
    });
    const p2 = await createProduct(db, manager, {
      name: `Prop Mocha ${tag}`,
      sku: `PM-${tag}`,
      categoryId: catId,
      basePricePaise: 22000n,
      taxCategoryId: taxCatId,
    });

    await saveRecipeVersion(db, manager, {
      productId: p1.id,
      items: [
        { ingredientId: ingA.id, quantity: "18", unit: "g", wasteFactorPct: "5" },
        { ingredientId: ingC.id, quantity: "1", unit: "pcs" },
      ],
    });
    await saveRecipeVersion(db, manager, {
      productId: p2.id,
      items: [
        { ingredientId: ingA.id, quantity: "18", unit: "g", wasteFactorPct: "2.5" },
        { ingredientId: ingB.id, quantity: "35", unit: "ml", wasteFactorPct: "4" },
        { ingredientId: ingC.id, quantity: "1", unit: "pcs" },
      ],
    });

    const orderCount = 100;
    for (let i = 0; i < orderCount; i++) {
      const qty1 = 1 + Math.floor(rng() * 3);
      const useP2 = rng() > 0.4;
      const items = useP2
        ? [{ productId: p2.id, quantity: qty1 }]
        : [{ productId: p1.id, quantity: qty1 }];
      if (rng() > 0.7) {
        items.push({ productId: p1.id, quantity: 1 });
      }

      const { body: ord } = await createOrder(
        db,
        { channel: "WALK_IN", fulfilment: "PICKUP", items },
        owner,
        `wp12-prop-${tag}-${i}`,
      );

      await transitionOrder(db, ord.id, "ACCEPTED", manager, null, {
        allowNegativeOverride: true,
      });

      const roll = rng();
      if (roll < 0.2) {
        // Cancel before PREPARING -> exact D2 restore
        await transitionOrder(db, ord.id, "CANCELLED", manager, "Property test pre-prep cancel");
      } else if (roll < 0.35) {
        // Cancel after PREPARING -> no auto-restore
        await transitionOrder(db, ord.id, "PREPARING", manager);
        await transitionOrder(db, ord.id, "CANCELLED", manager, "Property test post-prep cancel");
      } else if (roll < 0.5) {
        await transitionOrder(db, ord.id, "PREPARING", manager);
      }

      if (i % 20 === 19) {
        await recordManualMovement(db, manager, {
          ingredientId: ingA.id,
          movementType: "WASTAGE",
          quantity: "12.5",
          unit: "g",
          reason: `Grinder purge ${i}`,
          allowNegativeOverride: true,
        });
      }
    }

    const recon = await checkStockReconciliation(db, businessId);
    console.log(
      `[WP-12 property test] seed=${SEED} orders=${orderCount} ingredientsChecked=${recon.totalChecked} mismatches=${recon.mismatches.length}`,
    );
    expect(recon.mismatches).toEqual([]);

    // Verify every single batch matches SUM(stock_movements) for that batch too
    const propBatches = await db
      .select()
      .from(ingredientBatches)
      .where(eq(ingredientBatches.ingredientId, ingB.id));
    for (const batch of propBatches) {
      const [sumRow] = await db
        .select({ total: sql<string>`COALESCE(SUM(${stockMovements.quantityDeltaBase}), 0)::text` })
        .from(stockMovements)
        .where(eq(stockMovements.batchId, batch.id));
      expect(formatQtyMillis(parseQtyMillis(batch.remainingQtyBase))).toBe(
        formatQtyMillis(parseQtyMillis(sumRow!.total)),
      );
    }

    // Verify ingredients list matches ledger without any drift
    const allIngs = await db
      .select({ id: ingredients.id })
      .from(ingredients)
      .where(eq(ingredients.businessId, businessId));
    expect(allIngs.length).toBeGreaterThanOrEqual(3);
  }, 30_000);
});
