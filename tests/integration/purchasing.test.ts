import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import { parseQtyMillis } from "@/lib/quantity";
import type { AuthenticatedUser } from "@/server/auth/session";
import { closeDatabase, getDb } from "@/server/db";
import {
  businesses,
  businessSettings,
  goodsReceiptItems,
  goodsReceipts,
  ingredientBatches,
  ingredientStock,
  stockMovements,
  users,
} from "@/server/db/schema";
import { seedIdentity } from "@/server/db/seed-identity";
import { seedUnitConversions } from "@/server/db/seed-inventory";
import { createIngredient, recordOpeningStock } from "@/server/services/inventory";
import {
  createPurchaseOrder,
  createSupplier,
  getLowStockIngredients,
  getPurchaseHistory,
  getPurchaseOrderDetail,
  postGoodsReceipt,
  updateSupplier,
} from "@/server/services/purchasing";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

function futureDateIst(days: number): string {
  const now = new Date();
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000 + days * 86_400_000);
  return ist.toISOString().slice(0, 10);
}

describe("WP-13 purchasing: suppliers, low stock, POs, goods receipts, append-only, and RBAC", () => {
  const tag = randomUUID().slice(0, 8).toUpperCase();
  const businessId = randomUUID();
  let manager: AuthenticatedUser;
  let cashier: AuthenticatedUser;
  let kitchen: AuthenticatedUser;
  let receiveNoCost: AuthenticatedUser;

  beforeAll(async () => {
    const db = getDb();
    const seeded = await seedIdentity(db);
    await seedUnitConversions(db);

    await db.insert(businesses).values({
      id: businessId,
      name: `WP13 Test Kitchen ${tag}`,
      invoicePrefix: `P${tag.slice(0, 3)}`,
    });
    await db.insert(businessSettings).values({
      businessId,
      negativeStockPolicy: "WARN_OVERRIDE",
      maxDiscountPercent: "10.00",
      managerRefundLimitPaise: 50000n,
    });

    async function makeActor(
      label: string,
      roleKey: "manager" | "cashier" | "kitchen",
      overridePerms?: Set<AuthenticatedUser["permissions"] extends Set<infer T> ? T : never>,
    ): Promise<AuthenticatedUser> {
      const id = randomUUID();
      const email = `wp13-${label}-${tag.toLowerCase()}@autumnroom.local`;
      await db.insert(users).values({
        id,
        businessId,
        fullName: `WP13 ${label} ${tag}`,
        email,
        roleId: seeded.roleIds[roleKey],
      });
      return {
        id,
        businessId,
        fullName: `WP13 ${label} ${tag}`,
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

    manager = await makeActor("manager", "manager");
    cashier = await makeActor("cashier", "cashier");
    kitchen = await makeActor("kitchen", "kitchen");
    receiveNoCost = await makeActor(
      "nocost",
      "manager",
      new Set(["inventory.view", "purchase.receive"]),
    );
  });

  afterAll(async () => {
    await closeDatabase();
  });

  it("matches v_stock_status low-stock list, pre-fills PO at 2x reorder level, and converts 2 kg receipt to 2000 g with agreeing costs", async () => {
    const db = getDb();
    const sup = await createSupplier(db, manager, {
      name: `Fresh Poultry ${tag}`,
      phone: "9876543210",
    });

    const chicken = await createIngredient(db, manager, {
      sku: `CHK-${tag}`,
      name: `Chicken Breast ${tag}`,
      baseUnit: "g",
      reorderLevelBase: "500",
      isPerishable: true,
      defaultUnitCostPaise: 30n,
    });
    const sugar = await createIngredient(db, manager, {
      sku: `SUG-${tag}`,
      name: `Sugar ${tag}`,
      baseUnit: "g",
      reorderLevelBase: "1000",
      isPerishable: false,
      defaultUnitCostPaise: 5n,
    });

    // Give sugar 1500 g opening stock -> HEALTHY (not in low-stock list)
    await recordOpeningStock(db, manager, {
      ingredientId: sugar.id,
      quantity: "1500",
      unit: "g",
      unitCostPaise: 5n,
    });

    // Low stock list MUST match v_stock_status exactly
    const lowStock = await getLowStockIngredients(db, manager);
    const vRows = await db.execute<{ ingredient_id: string }>(sql`
      SELECT ingredient_id
      FROM public.v_stock_status
      WHERE business_id = ${businessId}::uuid
        AND is_active = true
        AND stock_status IN ('OUT', 'LOW')
    `);
    expect(lowStock.map((l) => l.ingredientId).sort()).toEqual(
      vRows.map((v) => v.ingredient_id).sort(),
    );

    const lowChicken = lowStock.find((l) => l.ingredientId === chicken.id);
    expect(lowChicken).toBeDefined();
    // Pre-filled to 2 × 500 - 0 = 1000.000 g
    expect(lowChicken!.suggestedOrderQtyBase).toBe("1000.000");

    // Create PO ordering 2 kg of chicken breast
    const po = await createPurchaseOrder(db, manager, {
      supplierId: sup.id,
      status: "SENT",
      items: [
        {
          ingredientId: chicken.id,
          quantity: "2",
          unit: "kg",
          unitCostPaise: 30000n, // ₹300/kg
        },
      ],
    });
    expect(po.poNumber).toMatch(/^PO-\d+$/);
    expect(po.status).toBe("SENT");

    // Perishable WITHOUT expiry MUST be rejected
    await expect(
      postGoodsReceipt(
        db,
        manager,
        {
          purchaseOrderId: po.id,
          supplierId: sup.id,
          items: [
            {
              ingredientId: chicken.id,
              quantity: "1",
              unit: "kg",
              unitCostPaise: 30000n,
              expiryDate: null,
            },
          ],
        },
        `wp13-noexp-${tag}`,
      ),
    ).rejects.toMatchObject({ status: 400, code: "EXPIRY_DATE_REQUIRED" });

    // Non-perishable WITHOUT expiry MUST be accepted (standalone)
    const sugarRes = await postGoodsReceipt(
      db,
      manager,
      {
        supplierId: sup.id,
        supplierInvoiceRef: `SUG-INV-${tag}`,
        items: [
          {
            ingredientId: sugar.id,
            quantity: "1",
            unit: "kg",
            unitCostPaise: 5000n,
            expiryDate: null,
          },
        ],
      },
      `wp13-sugar-${tag}`,
    );
    expect(sugarRes.status).toBe(201);

    // Partial receipt: 1 kg of chicken -> PO becomes PARTIALLY_RECEIVED
    const partRes = await postGoodsReceipt(
      db,
      manager,
      {
        purchaseOrderId: po.id,
        supplierId: sup.id,
        supplierInvoiceRef: `CHK-INV-1-${tag}`,
        items: [
          {
            ingredientId: chicken.id,
            quantity: "1",
            unit: "kg",
            unitCostPaise: 30000n,
            batchCode: "CB1",
            expiryDate: futureDateIst(5),
          },
        ],
      },
      `wp13-part-${tag}`,
    );
    expect(partRes.body.poStatus).toBe("PARTIALLY_RECEIVED");

    // Remaining receipt: 1 kg more -> PO becomes RECEIVED
    const fullKey = `wp13-full-${tag}`;
    const fullRes = await postGoodsReceipt(
      db,
      manager,
      {
        purchaseOrderId: po.id,
        supplierId: sup.id,
        supplierInvoiceRef: `CHK-INV-2-${tag}`,
        items: [
          {
            ingredientId: chicken.id,
            quantity: "1",
            unit: "kg",
            unitCostPaise: 30000n,
            batchCode: "CB2",
            expiryDate: futureDateIst(7),
          },
        ],
      },
      fullKey,
    );
    expect(fullRes.body.poStatus).toBe("RECEIVED");
    expect((await getPurchaseOrderDetail(db, manager, po.id)).status).toBe("RECEIVED");

    // Replay with same idempotency key -> returns SAME receipt ID, zero duplicate movements
    const replayRes = await postGoodsReceipt(
      db,
      manager,
      {
        purchaseOrderId: po.id,
        supplierId: sup.id,
        supplierInvoiceRef: `CHK-INV-2-${tag}`,
        items: [
          {
            ingredientId: chicken.id,
            quantity: "1",
            unit: "kg",
            unitCostPaise: 30000n,
            batchCode: "CB2",
            expiryDate: futureDateIst(7),
          },
        ],
      },
      fullKey,
    );
    expect(replayRes.replayed).toBe(true);
    expect(replayRes.body.id).toBe(fullRes.body.id);

    // Total chicken stock = 2000.000 g (2 kg converted to base unit)
    const [chickenStock] = await db
      .select()
      .from(ingredientStock)
      .where(eq(ingredientStock.ingredientId, chicken.id));
    expect(chickenStock?.onHandBase).toBe("2000.000");

    // Verify 2000 g in stock_movements RECEIPT rows and agreeing unit/base costs
    const mvs = await db
      .select()
      .from(stockMovements)
      .where(
        and(
          eq(stockMovements.ingredientId, chicken.id),
          eq(stockMovements.movementType, "RECEIPT"),
        ),
      );
    expect(mvs.length).toBe(2);
    const totalMv = mvs.reduce((acc, m) => acc + parseQtyMillis(m.quantityDeltaBase), 0n);
    expect(totalMv).toBe(2000000n);
    expect(mvs[0]?.unitCostPaise).toBe(30n); // 30000 paise/kg = 30 paise/g

    // Verify batch remaining equals receipt item quantityBase
    const [grItem] = await db
      .select()
      .from(goodsReceiptItems)
      .where(eq(goodsReceiptItems.goodsReceiptId, fullRes.body.id));
    expect(grItem?.unitCostPaise).toBe(30000n);
    expect(grItem?.unitCostBasePaise).toBe(30n);
    expect(grItem?.lineTotalPaise).toBe(30000n);
    const [batch] = await db
      .select()
      .from(ingredientBatches)
      .where(eq(ingredientBatches.goodsReceiptItemId, grItem!.id));
    expect(batch?.remainingQtyBase).toBe("1000.000");

    // Append-only triggers block UPDATE & DELETE on goods_receipts and goods_receipt_items
    let headerUpdateBlocked = false;
    try {
      await db
        .update(goodsReceipts)
        .set({ notes: "tampered" })
        .where(eq(goodsReceipts.id, fullRes.body.id));
    } catch {
      headerUpdateBlocked = true;
    }
    expect(headerUpdateBlocked).toBe(true);

    let lineDeleteBlocked = false;
    try {
      await db.delete(goodsReceiptItems).where(eq(goodsReceiptItems.id, grItem!.id));
    } catch {
      lineDeleteBlocked = true;
    }
    expect(lineDeleteBlocked).toBe(true);

    // Supplier deactivation (never hard delete)
    const deactivated = await updateSupplier(db, manager, sup.id, { isActive: false });
    expect(deactivated.isActive).toBe(false);

    // RBAC: Cashier & Kitchen get 403 recording receipts
    await expect(
      postGoodsReceipt(db, cashier, {
        supplierId: sup.id,
        items: [{ ingredientId: sugar.id, quantity: "1", unit: "kg", unitCostPaise: 5000n }],
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      postGoodsReceipt(db, kitchen, {
        supplierId: sup.id,
        items: [{ ingredientId: sugar.id, quantity: "1", unit: "kg", unitCostPaise: 5000n }],
      }),
    ).rejects.toMatchObject({ status: 403 });

    // Purchase history costs HIDDEN without inventory.view_cost
    const fullHistory = await getPurchaseHistory(db, manager, { ingredientId: chicken.id });
    expect(fullHistory.length).toBe(2);
    expect(fullHistory[0]?.unitCostBasePaise).toBe("30");

    const redactedHistory = await getPurchaseHistory(db, receiveNoCost, {
      ingredientId: chicken.id,
    });
    expect(redactedHistory.length).toBe(2);
    expect("unitCostPaise" in redactedHistory[0]!).toBe(false);
    expect("unitCostBasePaise" in redactedHistory[0]!).toBe(false);
    expect("lineTotalPaise" in redactedHistory[0]!).toBe(false);
  });
});
