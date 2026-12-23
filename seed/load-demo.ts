import fs from "fs";
import path from "path";
import { and, eq } from "drizzle-orm";
import type { Database } from "@/server/db";
import {
  aggregatorOrders,
  categories,
  deliveryAreas,
  ingredientBatches,
  ingredients,
  ingredientStock,
  modifierGroups,
  modifiers,
  orderItems,
  orders,
  orderStatusEvents,
  orderTargets,
  payments,
  productModifierGroups,
  products,
  productVariants,
  recipeItems,
  recipes,
  stockMovements,
  suppliers,
  taxCategories,
  taxRates,
  users,
} from "@/server/db/schema";
import type { SystemRoleKey } from "@/lib/permissions";

export interface DemoSeedFixture {
  meta: { version: number; istDate: string; note: string };
  operator: {
    id: string;
    businessId: string;
    fullName: string;
    email: string;
    phone: string | null;
    roleKey: SystemRoleKey;
    isActive: boolean;
    onShift: boolean;
  };
  taxCategory: {
    id: string;
    businessId: string;
    code: string;
    name: string;
    rates: Array<{
      id: string;
      component: string;
      rateBps: number;
      effectiveFrom: string;
      effectiveTo: string | null;
    }>;
  };
  supplier: {
    id: string;
    businessId: string;
    name: string;
    contactName: string | null;
    phone: string | null;
    email: string | null;
    gstin: string | null;
    address: string | null;
    isActive: boolean;
  };
  deliveryArea: {
    id: string;
    businessId: string;
    name: string;
    deliveryFeePaise: number;
    isActive: boolean;
  };
  categories: Array<{
    id: string;
    businessId: string;
    key: string;
    name: string;
    sortOrder: number;
    isActive: boolean;
    targetMinutes: number;
  }>;
  products: Array<{
    id: string;
    businessId: string;
    categoryId: string;
    categoryKey: string;
    sku: string;
    name: string;
    description: string | null;
    basePricePaise: number;
    taxCategoryId: string;
    taxCategoryCode: string;
    hsnCode: string | null;
    station: string | null;
    requiresItemCompletion: boolean;
    isAvailable: boolean;
    isActive: boolean;
  }>;
  productVariants: Array<{
    id: string;
    productId: string;
    name: string;
    priceDeltaPaise: number;
    isActive: boolean;
    sortOrder: number;
  }>;
  modifierGroups: Array<{
    id: string;
    businessId: string;
    name: string;
    minSelect: number;
    maxSelect: number;
    modifiers: Array<{
      id: string;
      logicalId: string;
      name: string;
      kind: "ADD_ON" | "REMOVE" | "PREP_NOTE";
      priceDeltaPaise: number;
    }>;
  }>;
  productModifierGroups: Array<{
    productId: string;
    modifierGroupId: string;
    sortOrder: number;
  }>;
  ingredients: Array<{
    id: string;
    businessId: string;
    sku: string;
    name: string;
    baseUnit: "g" | "ml" | "pcs";
    reorderLevelBase: string;
    openingQtyBase: string;
    defaultUnitCostPaise: number;
    preferredSupplierId: string;
    isPerishable: boolean;
    expiryDate: string | null;
    isActive: boolean;
  }>;
  recipes: Array<{
    id: string;
    productId: string;
    productSku: string;
    version: number;
    effectiveFrom: string;
    effectiveTo: string | null;
    yieldQuantity: string;
    items: Array<{
      id: string;
      ingredientId: string;
      quantity: string;
      unit: string;
      wasteFactorPct: string;
    }>;
  }>;
  orders: Array<{
    id: string;
    businessId: string;
    orderNumber: string;
    channel: "PHONE" | "WHATSAPP" | "WALK_IN" | "ZOMATO" | "SWIGGY" | "OTHER";
    externalReference: string | null;
    customerNameSnapshot: string | null;
    customerPhoneSnapshot: string | null;
    fulfilment: "PICKUP" | "DELIVERY";
    deliveryAddressSnapshot: string | null;
    deliveryAreaId: string | null;
    status: "NEW" | "ACCEPTED" | "PREPARING" | "READY" | "DISPATCHED" | "COMPLETED" | "CANCELLED";
    paymentState: "UNPAID" | "PARTIAL" | "PAID";
    subtotalPaise: number;
    discountPaise: number;
    deliveryFeePaise: number;
    taxPaise: number;
    totalPaise: number;
    amountPaidPaise: number;
    notes: string | null;
    receivedAt: string;
    acceptedAt: string | null;
    prepStartedAt: string | null;
    readyAt: string | null;
    dispatchedAt: string | null;
    completedAt: string | null;
    cancelledAt: string | null;
    createdBy: string;
    items: Array<{
      id: string;
      productId: string;
      productNameSnapshot: string;
      skuSnapshot: string | null;
      variantId: string;
      variantNameSnapshot: string;
      quantity: number;
      unitPriceSnapshotPaise: number;
      lineDiscountPaise: number;
      taxCategorySnapshot: string;
      taxRateSnapshotBps: number;
      lineSubtotalPaise: number;
      stationSnapshot: string | null;
      requiresItemCompletion: boolean;
      itemStatus: "PENDING" | "PREPARED";
      preparedAt: string | null;
      notes: string | null;
      recipeId: string | null;
      costSnapshotPaise: number | null;
    }>;
    statusEvents: Array<{
      fromStatus:
        | "NEW"
        | "ACCEPTED"
        | "PREPARING"
        | "READY"
        | "DISPATCHED"
        | "COMPLETED"
        | "CANCELLED"
        | null;
      toStatus:
        | "NEW"
        | "ACCEPTED"
        | "PREPARING"
        | "READY"
        | "DISPATCHED"
        | "COMPLETED"
        | "CANCELLED";
      changedBy: string;
      reason: string | null;
      createdAt: string;
    }>;
    aggregatorOrder: {
      orderId: string;
      channel: "ZOMATO" | "SWIGGY";
      aggregatorOrderRef: string;
      aggregatorReportedTotalPaise: number;
      commissionBps: number;
      commissionPaise: number;
      settlementStatus: "PENDING" | "SETTLED" | "DISPUTED";
      createdByManual: boolean;
    } | null;
    payment: {
      id: string;
      businessId: string;
      orderId: string;
      method: "CASH" | "UPI" | "CARD" | "ONLINE_AGGREGATOR" | "OTHER";
      amountPaise: number;
      reference: string | null;
      idempotencyKey: string;
      recordedBy: string;
      createdAt: string;
    } | null;
  }>;
}

export interface LoadDemoSeedResult {
  categories: number;
  products: number;
  variants: number;
  modifierGroups: number;
  ingredients: number;
  recipes: number;
  orders: number;
  insertedOrders: number;
  insertedPayments: number;
  insertedMovements: number;
}

export function readDemoFixture(
  fixturePath = path.resolve(process.cwd(), "seed/demo-orders.json"),
): DemoSeedFixture {
  const raw = fs.readFileSync(fixturePath, "utf8");
  return JSON.parse(raw) as DemoSeedFixture;
}

/**
 * Idempotently loads `seed/demo-orders.json` (04-data-model.md section 11).
 * Pre-checks append-only tables (`order_status_events`, `payments`, `stock_movements`)
 * so running twice yields an identical database state with zero duplicate rows.
 */
export async function loadDemoSeed(
  db: Database,
  roleIds: Record<SystemRoleKey, string>,
  fixturePath?: string,
): Promise<LoadDemoSeedResult> {
  const fixture = readDemoFixture(fixturePath);

  return db.transaction(async (tx) => {
    // 1. Demo operator user (inactive, no Supabase Auth login)
    await tx
      .insert(users)
      .values({
        id: fixture.operator.id,
        businessId: fixture.operator.businessId,
        fullName: fixture.operator.fullName,
        email: fixture.operator.email,
        phone: fixture.operator.phone,
        roleId: roleIds[fixture.operator.roleKey],
        isActive: fixture.operator.isActive,
        onShift: fixture.operator.onShift,
      })
      .onConflictDoNothing({ target: users.id });

    // 2. Tax category & effective-dated rates
    await tx
      .insert(taxCategories)
      .values({
        id: fixture.taxCategory.id,
        businessId: fixture.taxCategory.businessId,
        code: fixture.taxCategory.code,
        name: fixture.taxCategory.name,
      })
      .onConflictDoNothing();

    for (const rate of fixture.taxCategory.rates) {
      await tx
        .insert(taxRates)
        .values({
          id: rate.id,
          taxCategoryId: fixture.taxCategory.id,
          component: rate.component,
          rateBps: rate.rateBps,
          effectiveFrom: rate.effectiveFrom,
          effectiveTo: rate.effectiveTo,
        })
        .onConflictDoNothing({ target: taxRates.id });
    }

    // 3. Supplier & delivery area
    await tx
      .insert(suppliers)
      .values({
        id: fixture.supplier.id,
        businessId: fixture.supplier.businessId,
        name: fixture.supplier.name,
        contactName: fixture.supplier.contactName,
        phone: fixture.supplier.phone,
        email: fixture.supplier.email,
        gstin: fixture.supplier.gstin,
        address: fixture.supplier.address,
        isActive: fixture.supplier.isActive,
      })
      .onConflictDoNothing({ target: suppliers.id });

    await tx
      .insert(deliveryAreas)
      .values({
        id: fixture.deliveryArea.id,
        businessId: fixture.deliveryArea.businessId,
        name: fixture.deliveryArea.name,
        deliveryFeePaise: BigInt(fixture.deliveryArea.deliveryFeePaise),
        isActive: fixture.deliveryArea.isActive,
      })
      .onConflictDoNothing({ target: deliveryAreas.id });

    // 4. Categories & order targets
    for (const cat of fixture.categories) {
      await tx
        .insert(categories)
        .values({
          id: cat.id,
          businessId: cat.businessId,
          name: cat.name,
          sortOrder: cat.sortOrder,
          isActive: cat.isActive,
        })
        .onConflictDoNothing({ target: categories.id });

      await tx
        .insert(orderTargets)
        .values({
          businessId: cat.businessId,
          categoryId: cat.id,
          targetMinutes: cat.targetMinutes,
        })
        .onConflictDoNothing();
    }

    // 5. Products, variants, modifier groups, modifiers
    for (const prod of fixture.products) {
      await tx
        .insert(products)
        .values({
          id: prod.id,
          businessId: prod.businessId,
          categoryId: prod.categoryId,
          sku: prod.sku,
          name: prod.name,
          description: prod.description,
          basePricePaise: BigInt(prod.basePricePaise),
          taxCategoryId: prod.taxCategoryId,
          hsnCode: prod.hsnCode,
          station: prod.station,
          requiresItemCompletion: prod.requiresItemCompletion,
          isAvailable: prod.isAvailable,
          isActive: prod.isActive,
        })
        .onConflictDoNothing();
    }

    for (const v of fixture.productVariants) {
      await tx
        .insert(productVariants)
        .values({
          id: v.id,
          productId: v.productId,
          name: v.name,
          priceDeltaPaise: BigInt(v.priceDeltaPaise),
          isActive: v.isActive,
          sortOrder: v.sortOrder,
        })
        .onConflictDoNothing({ target: productVariants.id });
    }

    for (const group of fixture.modifierGroups) {
      await tx
        .insert(modifierGroups)
        .values({
          id: group.id,
          businessId: group.businessId,
          name: group.name,
          minSelect: group.minSelect,
          maxSelect: group.maxSelect,
        })
        .onConflictDoNothing({ target: modifierGroups.id });

      for (const mod of group.modifiers) {
        await tx
          .insert(modifiers)
          .values({
            id: mod.id,
            modifierGroupId: group.id,
            logicalId: mod.logicalId,
            version: 1,
            name: mod.name,
            kind: mod.kind,
            priceDeltaPaise: BigInt(mod.priceDeltaPaise),
            effectiveFrom: "2020-01-01",
            effectiveTo: null,
            isActive: true,
          })
          .onConflictDoNothing();
      }
    }

    for (const pmg of fixture.productModifierGroups) {
      await tx
        .insert(productModifierGroups)
        .values({
          productId: pmg.productId,
          modifierGroupId: pmg.modifierGroupId,
          sortOrder: pmg.sortOrder,
        })
        .onConflictDoNothing();
    }

    // 6. Ingredients, opening batches (for perishables), opening movements & stock balance
    let insertedMovements = 0;
    for (const ing of fixture.ingredients) {
      await tx
        .insert(ingredients)
        .values({
          id: ing.id,
          businessId: ing.businessId,
          sku: ing.sku,
          name: ing.name,
          baseUnit: ing.baseUnit,
          reorderLevelBase: ing.reorderLevelBase,
          preferredSupplierId: ing.preferredSupplierId,
          defaultUnitCostPaise: BigInt(ing.defaultUnitCostPaise),
          isPerishable: ing.isPerishable,
          isActive: ing.isActive,
        })
        .onConflictDoNothing();

      await tx
        .insert(ingredientStock)
        .values({
          ingredientId: ing.id,
          onHandBase: ing.openingQtyBase,
        })
        .onConflictDoNothing({ target: ingredientStock.ingredientId });

      const qtyNum = Number(ing.openingQtyBase);
      if (qtyNum > 0) {
        const existingMov = await tx
          .select({ id: stockMovements.id })
          .from(stockMovements)
          .where(
            and(
              eq(stockMovements.referenceType, "seed_demo"),
              eq(stockMovements.referenceId, ing.sku),
              eq(stockMovements.ingredientId, ing.id),
            ),
          )
          .limit(1);

        if (existingMov.length === 0) {
          let batchId: string | null = null;
          if (ing.isPerishable && ing.expiryDate) {
            batchId = ing.id; // deterministic 1:1 batch ID for demo perishable opening batch
            await tx
              .insert(ingredientBatches)
              .values({
                id: batchId,
                ingredientId: ing.id,
                batchCode: `BATCH-${ing.sku}`,
                receivedQtyBase: ing.openingQtyBase,
                remainingQtyBase: ing.openingQtyBase,
                unitCostPaise: BigInt(ing.defaultUnitCostPaise),
                expiryDate: ing.expiryDate,
              })
              .onConflictDoNothing({ target: ingredientBatches.id });
          }

          await tx.insert(stockMovements).values({
            businessId: ing.businessId,
            ingredientId: ing.id,
            batchId,
            movementType: "OPENING",
            quantityDeltaBase: ing.openingQtyBase,
            unitCostPaise: BigInt(ing.defaultUnitCostPaise),
            referenceType: "seed_demo",
            referenceId: ing.sku,
            reason: "Demo seed opening stock",
            createdBy: fixture.operator.id,
            createdAt: new Date(`${fixture.meta.istDate}T02:30:00.000Z`),
          });
          insertedMovements += 1;
        }
      }
    }

    // 7. Recipes for top 10 products
    for (const rec of fixture.recipes) {
      await tx
        .insert(recipes)
        .values({
          id: rec.id,
          productId: rec.productId,
          version: rec.version,
          effectiveFrom: new Date(rec.effectiveFrom),
          effectiveTo: rec.effectiveTo ? new Date(rec.effectiveTo) : null,
          yieldQuantity: rec.yieldQuantity,
          createdBy: fixture.operator.id,
        })
        .onConflictDoNothing();

      for (const item of rec.items) {
        await tx
          .insert(recipeItems)
          .values({
            id: item.id,
            recipeId: rec.id,
            ingredientId: item.ingredientId,
            quantity: item.quantity,
            unit: item.unit,
            wasteFactorPct: item.wasteFactorPct,
          })
          .onConflictDoNothing({ target: recipeItems.id });
      }
    }

    // 8. 60 demo orders, items, status events, aggregator metadata & payments
    let insertedOrders = 0;
    let insertedPayments = 0;

    for (const ord of fixture.orders) {
      const existingOrder = await tx
        .select({ id: orders.id })
        .from(orders)
        .where(eq(orders.id, ord.id))
        .limit(1);

      if (existingOrder.length === 0) {
        await tx.insert(orders).values({
          id: ord.id,
          businessId: ord.businessId,
          orderNumber: ord.orderNumber,
          channel: ord.channel,
          externalReference: ord.externalReference,
          customerNameSnapshot: ord.customerNameSnapshot,
          customerPhoneSnapshot: ord.customerPhoneSnapshot,
          fulfilment: ord.fulfilment,
          deliveryAddressSnapshot: ord.deliveryAddressSnapshot,
          deliveryAreaId: ord.deliveryAreaId,
          status: ord.status,
          paymentState: ord.paymentState,
          subtotalPaise: BigInt(ord.subtotalPaise),
          discountPaise: BigInt(ord.discountPaise),
          deliveryFeePaise: BigInt(ord.deliveryFeePaise),
          taxPaise: BigInt(ord.taxPaise),
          totalPaise: BigInt(ord.totalPaise),
          amountPaidPaise: BigInt(ord.amountPaidPaise),
          notes: ord.notes,
          receivedAt: new Date(ord.receivedAt),
          acceptedAt: ord.acceptedAt ? new Date(ord.acceptedAt) : null,
          prepStartedAt: ord.prepStartedAt ? new Date(ord.prepStartedAt) : null,
          readyAt: ord.readyAt ? new Date(ord.readyAt) : null,
          dispatchedAt: ord.dispatchedAt ? new Date(ord.dispatchedAt) : null,
          completedAt: ord.completedAt ? new Date(ord.completedAt) : null,
          cancelledAt: ord.cancelledAt ? new Date(ord.cancelledAt) : null,
          createdBy: ord.createdBy,
          updatedAt: new Date(ord.completedAt ?? ord.cancelledAt ?? ord.receivedAt),
        });
        insertedOrders += 1;

        for (const item of ord.items) {
          await tx
            .insert(orderItems)
            .values({
              id: item.id,
              orderId: ord.id,
              productId: item.productId,
              productNameSnapshot: item.productNameSnapshot,
              skuSnapshot: item.skuSnapshot,
              variantId: item.variantId,
              variantNameSnapshot: item.variantNameSnapshot,
              quantity: item.quantity,
              unitPriceSnapshotPaise: BigInt(item.unitPriceSnapshotPaise),
              lineDiscountPaise: BigInt(item.lineDiscountPaise),
              taxCategorySnapshot: item.taxCategorySnapshot,
              taxRateSnapshotBps: item.taxRateSnapshotBps,
              lineSubtotalPaise: BigInt(item.lineSubtotalPaise),
              stationSnapshot: item.stationSnapshot,
              requiresItemCompletion: item.requiresItemCompletion,
              itemStatus: item.itemStatus,
              preparedAt: item.preparedAt ? new Date(item.preparedAt) : null,
              notes: item.notes,
              recipeId: item.recipeId,
              costSnapshotPaise: item.costSnapshotPaise !== null ? BigInt(item.costSnapshotPaise) : null,
            })
            .onConflictDoNothing({ target: orderItems.id });
        }

        for (const ev of ord.statusEvents) {
          await tx.insert(orderStatusEvents).values({
            orderId: ord.id,
            fromStatus: ev.fromStatus,
            toStatus: ev.toStatus,
            changedBy: ev.changedBy,
            reason: ev.reason,
            createdAt: new Date(ev.createdAt),
          });
        }

        if (ord.aggregatorOrder) {
          await tx
            .insert(aggregatorOrders)
            .values({
              orderId: ord.aggregatorOrder.orderId,
              channel: ord.aggregatorOrder.channel,
              aggregatorOrderRef: ord.aggregatorOrder.aggregatorOrderRef,
              aggregatorReportedTotalPaise: BigInt(
                ord.aggregatorOrder.aggregatorReportedTotalPaise,
              ),
              commissionBps: ord.aggregatorOrder.commissionBps,
              commissionPaise: BigInt(ord.aggregatorOrder.commissionPaise),
              settlementStatus: ord.aggregatorOrder.settlementStatus,
              createdByManual: ord.aggregatorOrder.createdByManual,
            })
            .onConflictDoNothing();
        }
      }

      if (ord.payment) {
        const existingPay = await tx
          .select({ id: payments.id })
          .from(payments)
          .where(eq(payments.id, ord.payment.id))
          .limit(1);

        if (existingPay.length === 0) {
          await tx.insert(payments).values({
            id: ord.payment.id,
            businessId: ord.payment.businessId,
            orderId: ord.payment.orderId,
            method: ord.payment.method,
            amountPaise: BigInt(ord.payment.amountPaise),
            reference: ord.payment.reference,
            idempotencyKey: ord.payment.idempotencyKey,
            recordedBy: ord.payment.recordedBy,
            createdAt: new Date(ord.payment.createdAt),
          });
          insertedPayments += 1;
        }
      }
    }

    return {
      categories: fixture.categories.length,
      products: fixture.products.length,
      variants: fixture.productVariants.length,
      modifierGroups: fixture.modifierGroups.length,
      ingredients: fixture.ingredients.length,
      recipes: fixture.recipes.length,
      orders: fixture.orders.length,
      insertedOrders,
      insertedPayments,
      insertedMovements,
    };
  });
}
