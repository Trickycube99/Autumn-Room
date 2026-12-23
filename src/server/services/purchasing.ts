import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import {
  computeReceiptLineCosts,
  computeSuggestedLowStockOrderMillis,
  isManualPoTransitionAllowed,
  PURCHASE_ORDER_STATUSES,
  type PurchaseOrderStatus,
} from "@/lib/purchasing";
import { formatQtyMillis, parseQtyMillis, type BaseUnit, type StockStatus } from "@/lib/quantity";
import { AppError } from "@/server/auth/errors";
import { requirePermission, type AuthenticatedUser } from "@/server/auth/session";
import type { Database, DbTransaction } from "@/server/db";
import {
  goodsReceiptItems,
  goodsReceipts,
  ingredientBatches,
  ingredients,
  ingredientStock,
  purchaseOrderItems,
  purchaseOrders,
  stockMovements,
  suppliers,
} from "@/server/db/schema";
import { writeAudit } from "./audit";
import { runIdempotent } from "./idempotency";
import { convertUnitWithDb } from "./inventory";

type Executor = Database | DbTransaction;

function canReadPurchasing(actor: AuthenticatedUser): boolean {
  return (
    actor.permissions.has("purchase.manage") ||
    actor.permissions.has("purchase.receive") ||
    actor.permissions.has("inventory.view")
  );
}

function assertCanReadPurchasing(actor: AuthenticatedUser): void {
  if (!canReadPurchasing(actor)) {
    throw new AppError(
      403,
      "FORBIDDEN",
      "Permission purchase.manage, purchase.receive, or inventory.view is required.",
    );
  }
}

// ---------------------------------------------------------------------------
// Suppliers (PUR-01, deactivate only, never delete)
// ---------------------------------------------------------------------------

export interface CreateSupplierInput {
  name: string;
  contactName?: string | null;
  phone?: string | null;
  email?: string | null;
  gstin?: string | null;
  address?: string | null;
}

export interface UpdateSupplierInput extends Partial<CreateSupplierInput> {
  isActive?: boolean;
}

export async function listSuppliers(
  db: Executor,
  actor: AuthenticatedUser,
  options?: { includeInactive?: boolean },
) {
  assertCanReadPurchasing(actor);

  const conditions = [eq(suppliers.businessId, actor.businessId)];
  if (!options?.includeInactive) {
    conditions.push(eq(suppliers.isActive, true));
  }

  return db
    .select()
    .from(suppliers)
    .where(and(...conditions))
    .orderBy(desc(suppliers.isActive), asc(suppliers.name));
}

export async function createSupplier(
  db: Database,
  actor: AuthenticatedUser,
  input: CreateSupplierInput,
) {
  requirePermission(actor, "purchase.manage");
  const name = input.name.trim();
  if (!name) {
    throw new AppError(400, "VALIDATION_ERROR", "Supplier name is required.");
  }

  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(suppliers)
      .values({
        businessId: actor.businessId,
        name,
        contactName: input.contactName?.trim() || null,
        phone: input.phone?.trim() || null,
        email: input.email?.trim() || null,
        gstin: input.gstin?.trim() || null,
        address: input.address?.trim() || null,
        isActive: true,
      })
      .returning();

    if (!created) {
      throw new AppError(500, "SUPPLIER_CREATE_FAILED", "Could not create supplier.");
    }

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "supplier.created",
      entityType: "supplier",
      entityId: created.id,
      before: null,
      after: { name: created.name, isActive: created.isActive },
    });

    return created;
  });
}

export async function updateSupplier(
  db: Database,
  actor: AuthenticatedUser,
  supplierId: string,
  input: UpdateSupplierInput,
) {
  requirePermission(actor, "purchase.manage");

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(suppliers)
      .where(and(eq(suppliers.id, supplierId), eq(suppliers.businessId, actor.businessId)))
      .limit(1);

    if (!existing) {
      throw new AppError(404, "SUPPLIER_NOT_FOUND", "Supplier not found.");
    }

    const patch: Partial<typeof suppliers.$inferInsert> = {};
    if (input.name !== undefined) {
      const trimmed = input.name.trim();
      if (!trimmed) throw new AppError(400, "VALIDATION_ERROR", "Supplier name cannot be empty.");
      patch.name = trimmed;
    }
    if (input.contactName !== undefined) patch.contactName = input.contactName?.trim() || null;
    if (input.phone !== undefined) patch.phone = input.phone?.trim() || null;
    if (input.email !== undefined) patch.email = input.email?.trim() || null;
    if (input.gstin !== undefined) patch.gstin = input.gstin?.trim() || null;
    if (input.address !== undefined) patch.address = input.address?.trim() || null;
    if (input.isActive !== undefined) patch.isActive = input.isActive;

    const [updated] = await tx
      .update(suppliers)
      .set(patch)
      .where(eq(suppliers.id, supplierId))
      .returning();

    if (!updated) {
      throw new AppError(500, "SUPPLIER_UPDATE_FAILED", "Could not update supplier.");
    }

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: input.isActive === false ? "supplier.deactivated" : "supplier.updated",
      entityType: "supplier",
      entityId: updated.id,
      before: { name: existing.name, isActive: existing.isActive },
      after: { name: updated.name, isActive: updated.isActive },
    });

    return updated;
  });
}

// ---------------------------------------------------------------------------
// Low-stock list (reuses WP-12 `v_stock_status` directly — PRD 5.5)
// ---------------------------------------------------------------------------

export interface LowStockItemDTO {
  ingredientId: string;
  sku: string;
  name: string;
  baseUnit: BaseUnit;
  onHandBase: string;
  reorderLevelBase: string;
  stockStatus: StockStatus;
  suggestedOrderQtyBase: string;
  isPerishable: boolean;
  preferredSupplierId: string | null;
  defaultUnitCostPaise?: string | null;
}

export async function getLowStockIngredients(
  db: Executor,
  actor: AuthenticatedUser,
): Promise<LowStockItemDTO[]> {
  assertCanReadPurchasing(actor);
  const canViewCost = actor.permissions.has("inventory.view_cost");

  const rows = await db.execute<{
    ingredient_id: string;
    sku: string;
    name: string;
    base_unit: BaseUnit;
    on_hand_base: string;
    reorder_level_base: string;
    stock_status: StockStatus;
    is_perishable: boolean;
    preferred_supplier_id: string | null;
    default_unit_cost_paise: string | null;
  }>(sql`
    SELECT
      v.ingredient_id,
      v.sku,
      v.name,
      v.base_unit,
      v.on_hand_base::text,
      v.reorder_level_base::text,
      v.stock_status,
      v.is_perishable,
      i.preferred_supplier_id,
      i.default_unit_cost_paise::text
    FROM public.v_stock_status v
    JOIN public.ingredients i ON i.id = v.ingredient_id
    WHERE v.business_id = ${actor.businessId}::uuid
      AND v.is_active = true
      AND v.stock_status IN ('OUT', 'LOW')
    ORDER BY
      CASE v.stock_status WHEN 'OUT' THEN 0 ELSE 1 END,
      v.name ASC
  `);

  return rows.map((r) => {
    const suggestedMillis = computeSuggestedLowStockOrderMillis({
      onHandMillis: parseQtyMillis(r.on_hand_base),
      reorderLevelMillis: parseQtyMillis(r.reorder_level_base),
    });
    return {
      ingredientId: r.ingredient_id,
      sku: r.sku,
      name: r.name,
      baseUnit: r.base_unit,
      onHandBase: r.on_hand_base,
      reorderLevelBase: r.reorder_level_base,
      stockStatus: r.stock_status,
      suggestedOrderQtyBase: formatQtyMillis(suggestedMillis),
      isPerishable: r.is_perishable,
      preferredSupplierId: r.preferred_supplier_id,
      ...(canViewCost ? { defaultUnitCostPaise: r.default_unit_cost_paise } : {}),
    };
  });
}

// ---------------------------------------------------------------------------
// Purchase orders (PUR-02)
// ---------------------------------------------------------------------------

export interface CreatePoLineInput {
  ingredientId: string;
  quantity: string;
  unit: string;
  unitCostPaise: bigint;
}

export interface CreatePurchaseOrderInput {
  supplierId: string;
  expectedAt?: string | null;
  notes?: string | null;
  status?: "DRAFT" | "SENT";
  items: CreatePoLineInput[];
}

export async function listPurchaseOrders(
  db: Executor,
  actor: AuthenticatedUser,
  options?: { status?: PurchaseOrderStatus; supplierId?: string },
) {
  assertCanReadPurchasing(actor);
  const canViewCost = actor.permissions.has("inventory.view_cost");

  const conditions = [eq(purchaseOrders.businessId, actor.businessId)];
  if (options?.status) conditions.push(eq(purchaseOrders.status, options.status));
  if (options?.supplierId) conditions.push(eq(purchaseOrders.supplierId, options.supplierId));

  const pos = await db
    .select({
      id: purchaseOrders.id,
      poNumber: purchaseOrders.poNumber,
      supplierId: purchaseOrders.supplierId,
      supplierName: suppliers.name,
      status: purchaseOrders.status,
      orderedAt: purchaseOrders.orderedAt,
      expectedAt: purchaseOrders.expectedAt,
      notes: purchaseOrders.notes,
      createdAt: purchaseOrders.createdAt,
    })
    .from(purchaseOrders)
    .innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
    .where(and(...conditions))
    .orderBy(desc(purchaseOrders.createdAt));

  if (pos.length === 0) return [];

  const poIds = pos.map((p) => p.id);
  const allItems = await db
    .select({
      id: purchaseOrderItems.id,
      purchaseOrderId: purchaseOrderItems.purchaseOrderId,
      ingredientId: purchaseOrderItems.ingredientId,
      ingredientName: ingredients.name,
      baseUnit: ingredients.baseUnit,
      isPerishable: ingredients.isPerishable,
      quantity: purchaseOrderItems.quantity,
      unit: purchaseOrderItems.unit,
      unitCostPaise: purchaseOrderItems.unitCostPaise,
    })
    .from(purchaseOrderItems)
    .innerJoin(ingredients, eq(ingredients.id, purchaseOrderItems.ingredientId))
    .where(inArray(purchaseOrderItems.purchaseOrderId, poIds));

  // Sum received quantities per (po_id, ingredient_id)
  const receivedRows = await db
    .select({
      purchase_order_id: goodsReceipts.purchaseOrderId,
      ingredient_id: goodsReceiptItems.ingredientId,
      received_base: sql<string>`SUM(${goodsReceiptItems.quantityBase})::text`,
    })
    .from(goodsReceipts)
    .innerJoin(goodsReceiptItems, eq(goodsReceiptItems.goodsReceiptId, goodsReceipts.id))
    .where(inArray(goodsReceipts.purchaseOrderId, poIds))
    .groupBy(goodsReceipts.purchaseOrderId, goodsReceiptItems.ingredientId);

  const receivedMap = new Map<string, string>();
  for (const r of receivedRows) {
    receivedMap.set(`${r.purchase_order_id}:${r.ingredient_id}`, r.received_base);
  }

  return pos.map((po) => {
    const items = allItems
      .filter((i) => i.purchaseOrderId === po.id)
      .map((i) => ({
        id: i.id,
        ingredientId: i.ingredientId,
        ingredientName: i.ingredientName,
        baseUnit: i.baseUnit,
        isPerishable: i.isPerishable,
        quantity: i.quantity,
        unit: i.unit,
        receivedQtyBase: receivedMap.get(`${po.id}:${i.ingredientId}`) ?? "0.000",
        ...(canViewCost ? { unitCostPaise: i.unitCostPaise.toString() } : {}),
      }));

    return {
      id: po.id,
      poNumber: po.poNumber,
      supplierId: po.supplierId,
      supplierName: po.supplierName,
      status: po.status as PurchaseOrderStatus,
      orderedAt: po.orderedAt?.toISOString() ?? null,
      expectedAt: po.expectedAt,
      notes: po.notes,
      createdAt: po.createdAt.toISOString(),
      items,
    };
  });
}

export async function getPurchaseOrderDetail(db: Executor, actor: AuthenticatedUser, poId: string) {
  assertCanReadPurchasing(actor);
  const canViewCost = actor.permissions.has("inventory.view_cost");

  const [po] = await db
    .select({
      id: purchaseOrders.id,
      poNumber: purchaseOrders.poNumber,
      supplierId: purchaseOrders.supplierId,
      supplierName: suppliers.name,
      status: purchaseOrders.status,
      orderedAt: purchaseOrders.orderedAt,
      expectedAt: purchaseOrders.expectedAt,
      notes: purchaseOrders.notes,
      createdAt: purchaseOrders.createdAt,
    })
    .from(purchaseOrders)
    .innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
    .where(and(eq(purchaseOrders.id, poId), eq(purchaseOrders.businessId, actor.businessId)))
    .limit(1);

  if (!po) {
    throw new AppError(404, "PO_NOT_FOUND", "Purchase order not found.");
  }

  const items = await db
    .select({
      id: purchaseOrderItems.id,
      ingredientId: purchaseOrderItems.ingredientId,
      ingredientName: ingredients.name,
      baseUnit: ingredients.baseUnit,
      isPerishable: ingredients.isPerishable,
      quantity: purchaseOrderItems.quantity,
      unit: purchaseOrderItems.unit,
      unitCostPaise: purchaseOrderItems.unitCostPaise,
    })
    .from(purchaseOrderItems)
    .innerJoin(ingredients, eq(ingredients.id, purchaseOrderItems.ingredientId))
    .where(eq(purchaseOrderItems.purchaseOrderId, po.id));

  const receivedRows = await db.execute<{ ingredient_id: string; received_base: string }>(sql`
    SELECT gri.ingredient_id, SUM(gri.quantity_base)::text AS received_base
    FROM public.goods_receipts gr
    JOIN public.goods_receipt_items gri ON gri.goods_receipt_id = gr.id
    WHERE gr.purchase_order_id = ${po.id}::uuid
    GROUP BY gri.ingredient_id
  `);
  const receivedMap = new Map(receivedRows.map((r) => [r.ingredient_id, r.received_base]));

  return {
    id: po.id,
    poNumber: po.poNumber,
    supplierId: po.supplierId,
    supplierName: po.supplierName,
    status: po.status as PurchaseOrderStatus,
    orderedAt: po.orderedAt?.toISOString() ?? null,
    expectedAt: po.expectedAt,
    notes: po.notes,
    createdAt: po.createdAt.toISOString(),
    items: items.map((i) => ({
      id: i.id,
      ingredientId: i.ingredientId,
      ingredientName: i.ingredientName,
      baseUnit: i.baseUnit,
      isPerishable: i.isPerishable,
      quantity: i.quantity,
      unit: i.unit,
      receivedQtyBase: receivedMap.get(i.ingredientId) ?? "0.000",
      ...(canViewCost ? { unitCostPaise: i.unitCostPaise.toString() } : {}),
    })),
  };
}

export async function createPurchaseOrder(
  db: Database,
  actor: AuthenticatedUser,
  input: CreatePurchaseOrderInput,
) {
  requirePermission(actor, "purchase.manage");

  if (!input.items.length) {
    throw new AppError(400, "PO_EMPTY", "A purchase order must have at least one item.");
  }

  return db.transaction(async (tx) => {
    const [supplier] = await tx
      .select()
      .from(suppliers)
      .where(and(eq(suppliers.id, input.supplierId), eq(suppliers.businessId, actor.businessId)))
      .limit(1);

    if (!supplier) {
      throw new AppError(404, "SUPPLIER_NOT_FOUND", "Supplier not found.");
    }
    if (!supplier.isActive) {
      throw new AppError(
        400,
        "SUPPLIER_INACTIVE",
        "Cannot create a PO for a deactivated supplier.",
      );
    }

    const validatedLines: Array<{
      ingredientId: string;
      quantity: string;
      unit: string;
      unitCostPaise: bigint;
    }> = [];

    for (const line of input.items) {
      const [ing] = await tx
        .select({ id: ingredients.id, name: ingredients.name, baseUnit: ingredients.baseUnit })
        .from(ingredients)
        .where(
          and(eq(ingredients.id, line.ingredientId), eq(ingredients.businessId, actor.businessId)),
        )
        .limit(1);
      if (!ing) {
        throw new AppError(404, "INGREDIENT_NOT_FOUND", "Ingredient not found.");
      }

      const qtyMillis = parseQtyMillis(line.quantity);
      if (qtyMillis <= 0n) {
        throw new AppError(400, "INVALID_QUANTITY", `Quantity for ${ing.name} must be positive.`);
      }
      if (line.unitCostPaise < 0n) {
        throw new AppError(400, "INVALID_COST", "Unit cost cannot be negative.");
      }

      // Validates unit compatibility against ingredient base unit (rejects litre -> g, etc.).
      await convertUnitWithDb(tx, line.quantity, line.unit, ing.baseUnit);

      validatedLines.push({
        ingredientId: ing.id,
        quantity: formatQtyMillis(qtyMillis),
        unit: line.unit.trim().toLowerCase(),
        unitCostPaise: line.unitCostPaise,
      });
    }

    const seqRows = await tx.execute<{ seq: string }>(
      sql`SELECT nextval('po_number_seq')::text AS seq`,
    );
    const seq = seqRows[0]?.seq;
    if (!seq) {
      throw new AppError(500, "PO_SEQUENCE_ERROR", "Could not allocate PO number.");
    }
    const poNumber = `PO-${seq}`;
    const initialStatus = input.status === "SENT" ? "SENT" : "DRAFT";

    const [createdPo] = await tx
      .insert(purchaseOrders)
      .values({
        businessId: actor.businessId,
        supplierId: supplier.id,
        poNumber,
        status: initialStatus,
        orderedAt: initialStatus === "SENT" ? new Date() : null,
        expectedAt: input.expectedAt || null,
        notes: input.notes?.trim() || null,
        createdBy: actor.id,
      })
      .returning();

    if (!createdPo) {
      throw new AppError(500, "PO_CREATE_FAILED", "Could not create purchase order.");
    }

    await tx.insert(purchaseOrderItems).values(
      validatedLines.map((l) => ({
        purchaseOrderId: createdPo.id,
        ingredientId: l.ingredientId,
        quantity: l.quantity,
        unit: l.unit,
        unitCostPaise: l.unitCostPaise,
      })),
    );

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "purchase_order.created",
      entityType: "purchase_order",
      entityId: createdPo.id,
      before: null,
      after: {
        poNumber: createdPo.poNumber,
        supplierId: supplier.id,
        status: createdPo.status,
        lineCount: validatedLines.length,
      },
    });

    return getPurchaseOrderDetail(tx, actor, createdPo.id);
  });
}

export async function updatePurchaseOrderStatus(
  db: Database,
  actor: AuthenticatedUser,
  poId: string,
  toStatus: PurchaseOrderStatus,
) {
  requirePermission(actor, "purchase.manage");
  if (!PURCHASE_ORDER_STATUSES.includes(toStatus)) {
    throw new AppError(400, "VALIDATION_ERROR", "Invalid purchase order status.");
  }

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(purchaseOrders)
      .where(and(eq(purchaseOrders.id, poId), eq(purchaseOrders.businessId, actor.businessId)))
      .for("update");

    if (!existing) {
      throw new AppError(404, "PO_NOT_FOUND", "Purchase order not found.");
    }

    const from = existing.status as PurchaseOrderStatus;
    if (!isManualPoTransitionAllowed(from, toStatus)) {
      throw new AppError(
        409,
        "INVALID_PO_TRANSITION",
        `Cannot manually change PO status from ${from} to ${toStatus}.`,
      );
    }

    const [updated] = await tx
      .update(purchaseOrders)
      .set({
        status: toStatus,
        ...(toStatus === "SENT" && !existing.orderedAt ? { orderedAt: new Date() } : {}),
      })
      .where(eq(purchaseOrders.id, poId))
      .returning();

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "purchase_order.status_changed",
      entityType: "purchase_order",
      entityId: updated!.id,
      before: { status: from },
      after: { status: toStatus },
    });

    return getPurchaseOrderDetail(tx, actor, poId);
  });
}

// ---------------------------------------------------------------------------
// Goods receipts (PUR-03, PUR-04 — append-only, atomic stock ledger updates)
// ---------------------------------------------------------------------------

export interface PostGoodsReceiptLineInput {
  ingredientId: string;
  quantity: string;
  unit: string;
  unitCostPaise: bigint;
  batchCode?: string | null;
  expiryDate?: string | null;
}

export interface PostGoodsReceiptInput {
  purchaseOrderId?: string | null;
  supplierId: string;
  supplierInvoiceRef?: string | null;
  notes?: string | null;
  items: PostGoodsReceiptLineInput[];
}

export async function postGoodsReceipt(
  db: Database,
  actor: AuthenticatedUser,
  input: PostGoodsReceiptInput,
  idempotencyKey?: string | null,
) {
  requirePermission(actor, "purchase.receive");

  if (!input.items.length) {
    throw new AppError(400, "RECEIPT_EMPTY", "A goods receipt must have at least one item.");
  }

  const normalizedKey = idempotencyKey?.trim() || null;

  const execute = async () =>
    runIdempotent({
      db,
      key: normalizedKey ?? `auto-${crypto.randomUUID()}`,
      userId: actor.id,
      route: "POST /api/purchasing/receipts",
      requestBody: {
        purchaseOrderId: input.purchaseOrderId ?? null,
        supplierId: input.supplierId,
        supplierInvoiceRef: input.supplierInvoiceRef ?? null,
        notes: input.notes ?? null,
        items: input.items.map((i) => ({
          ingredientId: i.ingredientId,
          quantity: i.quantity,
          unit: i.unit,
          unitCostPaise: i.unitCostPaise.toString(),
          batchCode: i.batchCode ?? null,
          expiryDate: i.expiryDate ?? null,
        })),
      },
      execute: async (tx) => {
        const [supplier] = await tx
          .select()
          .from(suppliers)
          .where(
            and(eq(suppliers.id, input.supplierId), eq(suppliers.businessId, actor.businessId)),
          )
          .limit(1);
        if (!supplier) {
          throw new AppError(404, "SUPPLIER_NOT_FOUND", "Supplier not found.");
        }

        let linkedPo: typeof purchaseOrders.$inferSelect | null = null;
        if (input.purchaseOrderId) {
          const [poRow] = await tx
            .select()
            .from(purchaseOrders)
            .where(
              and(
                eq(purchaseOrders.id, input.purchaseOrderId),
                eq(purchaseOrders.businessId, actor.businessId),
              ),
            )
            .for("update");
          if (!poRow) {
            throw new AppError(404, "PO_NOT_FOUND", "Purchase order not found.");
          }
          if (poRow.status === "CANCELLED") {
            throw new AppError(409, "PO_CANCELLED", "Cannot receive goods against a cancelled PO.");
          }
          if (poRow.status === "RECEIVED") {
            throw new AppError(
              409,
              "PO_ALREADY_RECEIVED",
              "Purchase order is already fully received.",
            );
          }
          if (poRow.supplierId !== supplier.id) {
            throw new AppError(
              400,
              "PO_SUPPLIER_MISMATCH",
              "Receipt supplier must match the purchase order supplier.",
            );
          }
          linkedPo = poRow;
        }

        // Validate every line before inserting any rows.
        const preparedLines: Array<{
          ingredientId: string;
          quantityStr: string;
          unit: string;
          quantityBaseMillis: bigint;
          quantityBaseStr: string;
          unitCostPaise: bigint;
          unitCostBasePaise: bigint;
          lineTotalPaise: bigint;
          batchCode: string | null;
          expiryDate: string | null;
        }> = [];

        for (const line of input.items) {
          const [ing] = await tx
            .select()
            .from(ingredients)
            .where(
              and(
                eq(ingredients.id, line.ingredientId),
                eq(ingredients.businessId, actor.businessId),
              ),
            )
            .limit(1);
          if (!ing) {
            throw new AppError(404, "INGREDIENT_NOT_FOUND", "Ingredient not found.");
          }

          if (ing.isPerishable && !line.expiryDate?.trim()) {
            throw new AppError(
              400,
              "EXPIRY_DATE_REQUIRED",
              `Expiry date is required for perishable ingredient ${ing.name}.`,
            );
          }

          const converted = await convertUnitWithDb(tx, line.quantity, line.unit, ing.baseUnit);
          if (converted.quantityBaseMillis <= 0n) {
            throw new AppError(400, "INVALID_QUANTITY", "Received quantity must be positive.");
          }

          const costs = computeReceiptLineCosts({
            quantityEntered: line.quantity,
            quantityBaseMillis: converted.quantityBaseMillis,
            unitCostPerEnteredUnitPaise: line.unitCostPaise,
          });

          preparedLines.push({
            ingredientId: ing.id,
            quantityStr: formatQtyMillis(parseQtyMillis(line.quantity)),
            unit: line.unit.trim().toLowerCase(),
            quantityBaseMillis: converted.quantityBaseMillis,
            quantityBaseStr: converted.quantityBaseStr,
            unitCostPaise: line.unitCostPaise,
            unitCostBasePaise: costs.unitCostBasePaise,
            lineTotalPaise: costs.lineTotalPaise,
            batchCode: line.batchCode?.trim() || null,
            expiryDate: line.expiryDate?.trim() || null,
          });
        }

        const [receipt] = await tx
          .insert(goodsReceipts)
          .values({
            businessId: actor.businessId,
            purchaseOrderId: linkedPo?.id ?? null,
            supplierId: supplier.id,
            supplierInvoiceRef: input.supplierInvoiceRef?.trim() || null,
            idempotencyKey: normalizedKey,
            receivedBy: actor.id,
            notes: input.notes?.trim() || null,
          })
          .returning();

        if (!receipt) {
          throw new AppError(500, "RECEIPT_CREATE_FAILED", "Could not create goods receipt.");
        }

        const insertedItems = [];
        for (const line of preparedLines) {
          const [grItem] = await tx
            .insert(goodsReceiptItems)
            .values({
              goodsReceiptId: receipt.id,
              ingredientId: line.ingredientId,
              quantity: line.quantityStr,
              unit: line.unit,
              quantityBase: line.quantityBaseStr,
              unitCostPaise: line.unitCostPaise,
              unitCostBasePaise: line.unitCostBasePaise,
              lineTotalPaise: line.lineTotalPaise,
              batchCode: line.batchCode,
              expiryDate: line.expiryDate,
            })
            .returning();

          if (!grItem) {
            throw new AppError(500, "RECEIPT_ITEM_FAILED", "Could not create goods receipt item.");
          }

          // Create batch carrying base-unit cost & received/remaining base quantities (PUR-04).
          const [batch] = await tx
            .insert(ingredientBatches)
            .values({
              ingredientId: line.ingredientId,
              batchCode: line.batchCode,
              receivedQtyBase: line.quantityBaseStr,
              remainingQtyBase: line.quantityBaseStr,
              unitCostPaise: line.unitCostBasePaise,
              expiryDate: line.expiryDate,
              goodsReceiptItemId: grItem.id,
            })
            .returning({ id: ingredientBatches.id });

          await tx.insert(stockMovements).values({
            businessId: actor.businessId,
            ingredientId: line.ingredientId,
            batchId: batch!.id,
            movementType: "RECEIPT",
            quantityDeltaBase: line.quantityBaseStr,
            unitCostPaise: line.unitCostBasePaise,
            referenceType: "goods_receipt",
            referenceId: receipt.id,
            reason: input.supplierInvoiceRef?.trim()
              ? `Goods receipt (Invoice ${input.supplierInvoiceRef.trim()})`
              : "Goods receipt",
            createdBy: actor.id,
          });

          await tx
            .insert(ingredientStock)
            .values({ ingredientId: line.ingredientId, onHandBase: "0.000" })
            .onConflictDoNothing();

          await tx
            .update(ingredientStock)
            .set({
              onHandBase: sql`${ingredientStock.onHandBase} + ${line.quantityBaseStr}::numeric(14,3)`,
              updatedAt: new Date(),
            })
            .where(eq(ingredientStock.ingredientId, line.ingredientId));

          insertedItems.push({
            id: grItem.id,
            ingredientId: grItem.ingredientId,
            batchId: batch!.id,
            quantity: grItem.quantity,
            unit: grItem.unit,
            quantityBase: grItem.quantityBase,
            unitCostPaise: grItem.unitCostPaise.toString(),
            unitCostBasePaise: grItem.unitCostBasePaise.toString(),
            lineTotalPaise: grItem.lineTotalPaise.toString(),
            batchCode: grItem.batchCode,
            expiryDate: grItem.expiryDate,
          });
        }

        let updatedPoStatus: PurchaseOrderStatus | null = null;
        if (linkedPo) {
          const poLines = await tx
            .select({
              ingredientId: purchaseOrderItems.ingredientId,
              quantity: purchaseOrderItems.quantity,
              unit: purchaseOrderItems.unit,
              baseUnit: ingredients.baseUnit,
            })
            .from(purchaseOrderItems)
            .innerJoin(ingredients, eq(ingredients.id, purchaseOrderItems.ingredientId))
            .where(eq(purchaseOrderItems.purchaseOrderId, linkedPo.id));

          const receivedTotals = await tx.execute<{
            ingredient_id: string;
            received_base: string;
          }>(sql`
            SELECT gri.ingredient_id, SUM(gri.quantity_base)::text AS received_base
            FROM public.goods_receipts gr
            JOIN public.goods_receipt_items gri ON gri.goods_receipt_id = gr.id
            WHERE gr.purchase_order_id = ${linkedPo.id}::uuid
            GROUP BY gri.ingredient_id
          `);
          const receivedMap = new Map(
            receivedTotals.map((r) => [r.ingredient_id, parseQtyMillis(r.received_base)]),
          );

          let allComplete = poLines.length > 0;
          for (const poLine of poLines) {
            const orderedConv = await convertUnitWithDb(
              tx,
              poLine.quantity,
              poLine.unit,
              poLine.baseUnit,
            );
            const recMillis = receivedMap.get(poLine.ingredientId) ?? 0n;
            if (recMillis < orderedConv.quantityBaseMillis) {
              allComplete = false;
              break;
            }
          }

          updatedPoStatus = allComplete ? "RECEIVED" : "PARTIALLY_RECEIVED";
          await tx
            .update(purchaseOrders)
            .set({ status: updatedPoStatus })
            .where(eq(purchaseOrders.id, linkedPo.id));
        }

        await writeAudit(tx, {
          businessId: actor.businessId,
          actorUserId: actor.id,
          action: "goods_receipt.posted",
          entityType: "goods_receipt",
          entityId: receipt.id,
          before: linkedPo ? { poStatus: linkedPo.status } : null,
          after: {
            supplierId: supplier.id,
            purchaseOrderId: linkedPo?.id ?? null,
            poStatus: updatedPoStatus,
            supplierInvoiceRef: receipt.supplierInvoiceRef,
            lineCount: insertedItems.length,
          },
        });

        return {
          status: 201,
          body: {
            id: receipt.id,
            purchaseOrderId: receipt.purchaseOrderId,
            poStatus: updatedPoStatus,
            supplierId: receipt.supplierId,
            supplierInvoiceRef: receipt.supplierInvoiceRef,
            receivedAt: receipt.receivedAt.toISOString(),
            items: insertedItems,
          },
        };
      },
    });

  const result = await execute();
  const canViewCost = actor.permissions.has("inventory.view_cost");
  if (!canViewCost) {
    return {
      ...result,
      body: {
        ...result.body,
        items: result.body.items.map(
          ({ unitCostPaise: _u, unitCostBasePaise: _b, lineTotalPaise: _l, ...rest }) => rest,
        ),
      },
    };
  }
  return result;
}

// ---------------------------------------------------------------------------
// Purchase history & supplier price history (PUR-05)
// ---------------------------------------------------------------------------

export async function getPurchaseHistory(
  db: Executor,
  actor: AuthenticatedUser,
  filters?: { supplierId?: string; ingredientId?: string },
) {
  assertCanReadPurchasing(actor);
  const canViewCost = actor.permissions.has("inventory.view_cost");

  const conditions = [sql`gr.business_id = ${actor.businessId}::uuid`];
  if (filters?.supplierId) {
    conditions.push(sql`gr.supplier_id = ${filters.supplierId}::uuid`);
  }
  if (filters?.ingredientId) {
    conditions.push(sql`gri.ingredient_id = ${filters.ingredientId}::uuid`);
  }

  const rows = await db.execute<{
    receipt_id: string;
    receipt_item_id: string;
    received_at: Date;
    supplier_id: string;
    supplier_name: string;
    po_number: string | null;
    supplier_invoice_ref: string | null;
    ingredient_id: string;
    ingredient_name: string;
    base_unit: string;
    quantity: string;
    unit: string;
    quantity_base: string;
    unit_cost_paise: string;
    unit_cost_base_paise: string;
    line_total_paise: string;
    batch_code: string | null;
    expiry_date: string | null;
  }>(sql`
    SELECT
      gr.id AS receipt_id,
      gri.id AS receipt_item_id,
      gr.received_at,
      gr.supplier_id,
      s.name AS supplier_name,
      po.po_number,
      gr.supplier_invoice_ref,
      gri.ingredient_id,
      i.name AS ingredient_name,
      i.base_unit,
      gri.quantity::text,
      gri.unit,
      gri.quantity_base::text,
      gri.unit_cost_paise::text,
      gri.unit_cost_base_paise::text,
      gri.line_total_paise::text,
      gri.batch_code,
      gri.expiry_date::text
    FROM public.goods_receipts gr
    JOIN public.goods_receipt_items gri ON gri.goods_receipt_id = gr.id
    JOIN public.suppliers s ON s.id = gr.supplier_id
    JOIN public.ingredients i ON i.id = gri.ingredient_id
    LEFT JOIN public.purchase_orders po ON po.id = gr.purchase_order_id
    WHERE ${sql.join(conditions, sql` AND `)}
    ORDER BY gr.received_at DESC, gri.id ASC
    LIMIT 200
  `);

  return rows.map((r) => ({
    receiptId: r.receipt_id,
    receiptItemId: r.receipt_item_id,
    receivedAt: r.received_at instanceof Date ? r.received_at.toISOString() : String(r.received_at),
    supplierId: r.supplier_id,
    supplierName: r.supplier_name,
    poNumber: r.po_number,
    supplierInvoiceRef: r.supplier_invoice_ref,
    ingredientId: r.ingredient_id,
    ingredientName: r.ingredient_name,
    baseUnit: r.base_unit,
    quantity: r.quantity,
    unit: r.unit,
    quantityBase: r.quantity_base,
    batchCode: r.batch_code,
    expiryDate: r.expiry_date,
    ...(canViewCost
      ? {
          unitCostPaise: r.unit_cost_paise,
          unitCostBasePaise: r.unit_cost_base_paise,
          lineTotalPaise: r.line_total_paise,
        }
      : {}),
  }));
}

export async function getGoodsReceiptDetail(
  db: Executor,
  actor: AuthenticatedUser,
  receiptId: string,
) {
  assertCanReadPurchasing(actor);
  const canViewCost = actor.permissions.has("inventory.view_cost");

  const [gr] = await db
    .select({
      id: goodsReceipts.id,
      purchaseOrderId: goodsReceipts.purchaseOrderId,
      supplierId: goodsReceipts.supplierId,
      supplierName: suppliers.name,
      supplierInvoiceRef: goodsReceipts.supplierInvoiceRef,
      receivedAt: goodsReceipts.receivedAt,
      notes: goodsReceipts.notes,
    })
    .from(goodsReceipts)
    .innerJoin(suppliers, eq(suppliers.id, goodsReceipts.supplierId))
    .where(and(eq(goodsReceipts.id, receiptId), eq(goodsReceipts.businessId, actor.businessId)))
    .limit(1);

  if (!gr) {
    throw new AppError(404, "RECEIPT_NOT_FOUND", "Goods receipt not found.");
  }

  const lines = await db
    .select({
      id: goodsReceiptItems.id,
      ingredientId: goodsReceiptItems.ingredientId,
      ingredientName: ingredients.name,
      baseUnit: ingredients.baseUnit,
      quantity: goodsReceiptItems.quantity,
      unit: goodsReceiptItems.unit,
      quantityBase: goodsReceiptItems.quantityBase,
      unitCostPaise: goodsReceiptItems.unitCostPaise,
      unitCostBasePaise: goodsReceiptItems.unitCostBasePaise,
      lineTotalPaise: goodsReceiptItems.lineTotalPaise,
      batchCode: goodsReceiptItems.batchCode,
      expiryDate: goodsReceiptItems.expiryDate,
    })
    .from(goodsReceiptItems)
    .innerJoin(ingredients, eq(ingredients.id, goodsReceiptItems.ingredientId))
    .where(eq(goodsReceiptItems.goodsReceiptId, gr.id));

  return {
    id: gr.id,
    purchaseOrderId: gr.purchaseOrderId,
    supplierId: gr.supplierId,
    supplierName: gr.supplierName,
    supplierInvoiceRef: gr.supplierInvoiceRef,
    receivedAt: gr.receivedAt.toISOString(),
    notes: gr.notes,
    items: lines.map((l) => ({
      id: l.id,
      ingredientId: l.ingredientId,
      ingredientName: l.ingredientName,
      baseUnit: l.baseUnit,
      quantity: l.quantity,
      unit: l.unit,
      quantityBase: l.quantityBase,
      batchCode: l.batchCode,
      expiryDate: l.expiryDate,
      ...(canViewCost
        ? {
            unitCostPaise: l.unitCostPaise.toString(),
            unitCostBasePaise: l.unitCostBasePaise.toString(),
            lineTotalPaise: l.lineTotalPaise.toString(),
          }
        : {}),
    })),
  };
}
