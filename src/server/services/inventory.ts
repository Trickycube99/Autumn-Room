import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import {
  BASE_UNITS,
  type BaseUnit,
  computeCostPaise,
  computeRecipeConsumptionMillis,
  convertQtyToBaseMillis,
  ENTRY_UNITS,
  type EntryUnit,
  formatQtyMillis,
  type ManualMovementType,
  parseQtyMillis,
  QTY_FACTOR,
  type StockStatus,
} from "@/lib/quantity";
import { AppError } from "@/server/auth/errors";

function getPgErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const direct = (err as { code?: unknown }).code;
  if (typeof direct === "string") return direct;
  const cause = (err as { cause?: unknown }).cause;
  if (cause && typeof cause === "object") {
    const nested = (cause as { code?: unknown }).code;
    if (typeof nested === "string") return nested;
  }
  return undefined;
}
import { requirePermission, type AuthenticatedUser } from "@/server/auth/session";
import type { Database, DbTransaction } from "@/server/db";
import { writeAudit } from "./audit";
import {
  businessSettings,
  ingredientBatches,
  ingredients,
  ingredientStock,
  modifiers,
  orderItemModifiers,
  orderItems,
  products,
  recipeItems,
  recipes,
  stockMovements,
  unitConversions,
} from "@/server/db/schema";

type Executor = Database | DbTransaction;

export interface ConversionResult {
  factor: string;
  quantityBaseMillis: bigint;
  quantityBaseStr: string;
}

export async function getConversionFactor(
  tx: Executor,
  fromUnit: string,
  toUnit: string,
): Promise<string> {
  const from = fromUnit.trim().toLowerCase();
  const to = toUnit.trim().toLowerCase();
  if (from === to) {
    return "1.000000";
  }

  const [row] = await tx
    .select({ factor: unitConversions.factor })
    .from(unitConversions)
    .where(and(eq(unitConversions.unitFrom, from), eq(unitConversions.unitTo, to)))
    .limit(1);

  if (!row) {
    throw new AppError(
      400,
      "INCOMPATIBLE_UNIT_CONVERSION",
      `Cannot convert unit "${fromUnit}" to "${toUnit}".`,
    );
  }

  return row.factor;
}

export async function convertUnitWithDb(
  tx: Executor,
  quantityRaw: string | number,
  fromUnit: string,
  toUnit: string,
): Promise<ConversionResult> {
  const factor = await getConversionFactor(tx, fromUnit, toUnit);
  const qtyMillis = convertQtyToBaseMillis(quantityRaw, factor);
  return {
    factor,
    quantityBaseMillis: qtyMillis,
    quantityBaseStr: formatQtyMillis(qtyMillis),
  };
}

async function ensureAndLockStock(tx: DbTransaction, ingredientId: string): Promise<bigint> {
  await tx
    .insert(ingredientStock)
    .values({ ingredientId, onHandBase: "0.000" })
    .onConflictDoNothing();

  const [row] = await tx
    .select({ onHandBase: ingredientStock.onHandBase })
    .from(ingredientStock)
    .where(eq(ingredientStock.ingredientId, ingredientId))
    .for("update");

  return row ? parseQtyMillis(row.onHandBase) : 0n;
}

async function updateStockBalance(
  tx: DbTransaction,
  ingredientId: string,
  deltaMillis: bigint,
): Promise<bigint> {
  await tx
    .insert(ingredientStock)
    .values({ ingredientId, onHandBase: "0.000" })
    .onConflictDoNothing();

  const deltaStr = formatQtyMillis(deltaMillis);
  const [updated] = await tx
    .update(ingredientStock)
    .set({
      onHandBase: sql`${ingredientStock.onHandBase} + ${deltaStr}::numeric(14,3)`,
      updatedAt: new Date(),
    })
    .where(eq(ingredientStock.ingredientId, ingredientId))
    .returning({ onHandBase: ingredientStock.onHandBase });

  return updated ? parseQtyMillis(updated.onHandBase) : deltaMillis;
}

async function getLatestUnitCostPaise(tx: Executor, ingredientId: string): Promise<bigint> {
  // Prefer most recent positive-cost batch, then most recent positive-cost receipt/opening movement, then default_unit_cost_paise.
  const [batch] = await tx
    .select({ unitCostPaise: ingredientBatches.unitCostPaise })
    .from(ingredientBatches)
    .where(
      and(
        eq(ingredientBatches.ingredientId, ingredientId),
        sql`${ingredientBatches.unitCostPaise} IS NOT NULL`,
      ),
    )
    .orderBy(desc(ingredientBatches.createdAt))
    .limit(1);

  if (batch?.unitCostPaise !== null && batch?.unitCostPaise !== undefined) {
    return batch.unitCostPaise;
  }

  const [mv] = await tx
    .select({ unitCostPaise: stockMovements.unitCostPaise })
    .from(stockMovements)
    .where(
      and(
        eq(stockMovements.ingredientId, ingredientId),
        inArray(stockMovements.movementType, ["OPENING", "RECEIPT"]),
        sql`${stockMovements.unitCostPaise} IS NOT NULL`,
      ),
    )
    .orderBy(desc(stockMovements.createdAt))
    .limit(1);

  if (mv?.unitCostPaise !== null && mv?.unitCostPaise !== undefined) {
    return mv.unitCostPaise;
  }

  const [ing] = await tx
    .select({ defaultUnitCostPaise: ingredients.defaultUnitCostPaise })
    .from(ingredients)
    .where(eq(ingredients.id, ingredientId))
    .limit(1);

  return ing?.defaultUnitCostPaise ?? 0n;
}

interface BatchAllocation {
  batchId: string | null;
  qtyMillis: bigint;
  unitCostPaise: bigint;
}

async function allocateFifoBatches(
  tx: DbTransaction,
  ingredientId: string,
  neededMillis: bigint,
  fallbackUnitCostPaise: bigint,
  specificBatchId?: string | null,
): Promise<BatchAllocation[]> {
  if (neededMillis <= 0n) return [];

  const allocations: BatchAllocation[] = [];
  let remainingToAllocate = neededMillis;

  if (specificBatchId) {
    const [batch] = await tx
      .select()
      .from(ingredientBatches)
      .where(
        and(
          eq(ingredientBatches.id, specificBatchId),
          eq(ingredientBatches.ingredientId, ingredientId),
        ),
      )
      .for("update");

    if (!batch) {
      throw new AppError(404, "BATCH_NOT_FOUND", "Specified ingredient batch not found.");
    }

    const available = parseQtyMillis(batch.remainingQtyBase);
    const take = available < remainingToAllocate ? available : remainingToAllocate;
    if (take > 0n) {
      await tx
        .update(ingredientBatches)
        .set({ remainingQtyBase: formatQtyMillis(available - take) })
        .where(eq(ingredientBatches.id, batch.id));

      allocations.push({
        batchId: batch.id,
        qtyMillis: take,
        unitCostPaise: batch.unitCostPaise ?? fallbackUnitCostPaise,
      });
      remainingToAllocate -= take;
    }

    if (remainingToAllocate > 0n) {
      allocations.push({
        batchId: null,
        qtyMillis: remainingToAllocate,
        unitCostPaise: fallbackUnitCostPaise,
      });
    }
    return allocations;
  }

  // FIFO: earliest expiry date first (nulls last), then earliest created_at, then id.
  const batches = await tx
    .select()
    .from(ingredientBatches)
    .where(
      and(
        eq(ingredientBatches.ingredientId, ingredientId),
        sql`${ingredientBatches.remainingQtyBase} > 0`,
      ),
    )
    .orderBy(
      sql`${ingredientBatches.expiryDate} ASC NULLS LAST`,
      asc(ingredientBatches.createdAt),
      asc(ingredientBatches.id),
    )
    .for("update");

  for (const batch of batches) {
    if (remainingToAllocate <= 0n) break;
    const available = parseQtyMillis(batch.remainingQtyBase);
    if (available <= 0n) continue;

    const take = available < remainingToAllocate ? available : remainingToAllocate;
    await tx
      .update(ingredientBatches)
      .set({ remainingQtyBase: formatQtyMillis(available - take) })
      .where(eq(ingredientBatches.id, batch.id));

    allocations.push({
      batchId: batch.id,
      qtyMillis: take,
      unitCostPaise: batch.unitCostPaise ?? fallbackUnitCostPaise,
    });
    remainingToAllocate -= take;
  }

  if (remainingToAllocate > 0n) {
    allocations.push({
      batchId: null,
      qtyMillis: remainingToAllocate,
      unitCostPaise: fallbackUnitCostPaise,
    });
  }

  return allocations;
}

async function resolveNegativeStockGuard(
  tx: DbTransaction,
  params: {
    businessId: string;
    ingredientName: string;
    currentOnHandMillis: bigint;
    deltaMillis: bigint;
    actorUserId: string;
    actorCanOverride: boolean;
    allowNegativeOverride: boolean;
  },
): Promise<{ overrideBy: string | null }> {
  const projected = params.currentOnHandMillis + params.deltaMillis;
  if (projected >= 0n) {
    return { overrideBy: null };
  }

  const [settings] = await tx
    .select({ negativeStockPolicy: businessSettings.negativeStockPolicy })
    .from(businessSettings)
    .where(eq(businessSettings.businessId, params.businessId))
    .limit(1);

  const policy = settings?.negativeStockPolicy ?? "WARN_OVERRIDE";
  if (policy === "BLOCK") {
    throw new AppError(
      409,
      "NEGATIVE_STOCK_BLOCKED",
      `Insufficient stock for ${params.ingredientName}. Current: ${formatQtyMillis(params.currentOnHandMillis)}, projected: ${formatQtyMillis(projected)}.`,
    );
  }

  // WARN_OVERRIDE policy (D3 default)
  if (!params.actorCanOverride) {
    throw new AppError(
      params.allowNegativeOverride ? 403 : 409,
      "NEGATIVE_STOCK_OVERRIDE_REQUIRED",
      `Insufficient stock for ${params.ingredientName}. Manager override (inventory.negative_override) is required.`,
      {
        ingredientName: params.ingredientName,
        onHandBase: formatQtyMillis(params.currentOnHandMillis),
        projectedBase: formatQtyMillis(projected),
      },
    );
  }

  if (!params.allowNegativeOverride) {
    throw new AppError(
      409,
      "NEGATIVE_STOCK_WARNING",
      `Warning: ${params.ingredientName} will drop below zero (${formatQtyMillis(projected)}). Confirm override to proceed.`,
      {
        ingredientName: params.ingredientName,
        onHandBase: formatQtyMillis(params.currentOnHandMillis),
        projectedBase: formatQtyMillis(projected),
      },
    );
  }

  return { overrideBy: params.actorUserId };
}

// ---------------------------------------------------------------------------
// Ingredient CRUD (deactivate only, never delete; base unit immutable)
// ---------------------------------------------------------------------------

export interface IngredientViewDTO {
  id: string;
  sku: string;
  name: string;
  baseUnit: BaseUnit;
  reorderLevelBase: string;
  onHandBase: string;
  stockStatus: StockStatus;
  earliestExpiryDate: string | null;
  hasExpiringBatch: boolean;
  isPerishable: boolean;
  isActive: boolean;
  unitCostPaise?: string;
  defaultUnitCostPaise?: string | null;
}

export async function listIngredients(
  db: Executor,
  actor: AuthenticatedUser,
  options?: { includeInactive?: boolean; status?: StockStatus },
): Promise<IngredientViewDTO[]> {
  requirePermission(actor, "inventory.view");
  const canViewCost = actor.permissions.has("inventory.view_cost");

  const conditions = [sql`v.business_id = ${actor.businessId}::uuid`];
  if (!options?.includeInactive) {
    conditions.push(sql`v.is_active = true`);
  }
  if (options?.status) {
    conditions.push(sql`v.stock_status = ${options.status}`);
  }

  const rows = await db.execute<{
    ingredient_id: string;
    sku: string;
    name: string;
    base_unit: BaseUnit;
    reorder_level_base: string;
    on_hand_base: string;
    stock_status: StockStatus;
    earliest_expiry_date: string | null;
    has_expiring_batch: boolean;
    is_perishable: boolean;
    is_active: boolean;
    default_unit_cost_paise: string | null;
  }>(sql`
    SELECT
      v.ingredient_id,
      v.sku,
      v.name,
      v.base_unit,
      v.reorder_level_base::text,
      v.on_hand_base::text,
      v.stock_status,
      v.earliest_expiry_date::text,
      v.has_expiring_batch,
      v.is_perishable,
      v.is_active,
      i.default_unit_cost_paise::text
    FROM public.v_stock_status v
    JOIN public.ingredients i ON i.id = v.ingredient_id
    WHERE ${sql.join(conditions, sql` AND `)}
    ORDER BY v.is_active DESC, v.name ASC
  `);

  const results: IngredientViewDTO[] = [];
  for (const r of rows) {
    const dto: IngredientViewDTO = {
      id: r.ingredient_id,
      sku: r.sku,
      name: r.name,
      baseUnit: r.base_unit,
      reorderLevelBase: r.reorder_level_base,
      onHandBase: r.on_hand_base,
      stockStatus: r.stock_status,
      earliestExpiryDate: r.earliest_expiry_date,
      hasExpiringBatch: r.has_expiring_batch,
      isPerishable: r.is_perishable,
      isActive: r.is_active,
    };
    if (canViewCost) {
      const latestCost = await getLatestUnitCostPaise(db, r.ingredient_id);
      dto.unitCostPaise = latestCost.toString();
      dto.defaultUnitCostPaise = r.default_unit_cost_paise;
    }
    results.push(dto);
  }
  return results;
}

export async function getIngredientDetail(
  db: Executor,
  actor: AuthenticatedUser,
  ingredientId: string,
) {
  requirePermission(actor, "inventory.view");
  const canViewCost = actor.permissions.has("inventory.view_cost");

  const statusRows = await db.execute<{
    ingredient_id: string;
    sku: string;
    name: string;
    base_unit: BaseUnit;
    reorder_level_base: string;
    on_hand_base: string;
    stock_status: StockStatus;
    earliest_expiry_date: string | null;
    has_expiring_batch: boolean;
    is_perishable: boolean;
    is_active: boolean;
    default_unit_cost_paise: string | null;
  }>(sql`
    SELECT
      v.ingredient_id,
      v.sku,
      v.name,
      v.base_unit,
      v.reorder_level_base::text,
      v.on_hand_base::text,
      v.stock_status,
      v.earliest_expiry_date::text,
      v.has_expiring_batch,
      v.is_perishable,
      v.is_active,
      i.default_unit_cost_paise::text
    FROM public.v_stock_status v
    JOIN public.ingredients i ON i.id = v.ingredient_id
    WHERE v.business_id = ${actor.businessId}::uuid
      AND v.ingredient_id = ${ingredientId}::uuid
    LIMIT 1
  `);

  const row = statusRows[0];
  if (!row) {
    throw new AppError(404, "INGREDIENT_NOT_FOUND", "Ingredient not found.");
  }

  const ingredient: IngredientViewDTO = {
    id: row.ingredient_id,
    sku: row.sku,
    name: row.name,
    baseUnit: row.base_unit,
    reorderLevelBase: row.reorder_level_base,
    onHandBase: row.on_hand_base,
    stockStatus: row.stock_status,
    earliestExpiryDate: row.earliest_expiry_date,
    hasExpiringBatch: row.has_expiring_batch,
    isPerishable: row.is_perishable,
    isActive: row.is_active,
  };
  if (canViewCost) {
    const latestCost = await getLatestUnitCostPaise(db, row.ingredient_id);
    ingredient.unitCostPaise = latestCost.toString();
    ingredient.defaultUnitCostPaise = row.default_unit_cost_paise;
  }

  const rawBatches = await db
    .select()
    .from(ingredientBatches)
    .where(eq(ingredientBatches.ingredientId, ingredientId))
    .orderBy(
      sql`${ingredientBatches.expiryDate} ASC NULLS LAST`,
      desc(ingredientBatches.createdAt),
    );

  const batches = rawBatches.map((b) => ({
    id: b.id,
    batchCode: b.batchCode,
    receivedQtyBase: b.receivedQtyBase,
    remainingQtyBase: b.remainingQtyBase,
    expiryDate: b.expiryDate,
    createdAt: b.createdAt.toISOString(),
    ...(canViewCost ? { unitCostPaise: b.unitCostPaise?.toString() ?? null } : {}),
  }));

  const rawMovements = await db
    .select()
    .from(stockMovements)
    .where(
      and(
        eq(stockMovements.businessId, actor.businessId),
        eq(stockMovements.ingredientId, ingredientId),
      ),
    )
    .orderBy(desc(stockMovements.createdAt), desc(stockMovements.id))
    .limit(100);

  const movements = rawMovements.map((m) => ({
    id: m.id.toString(),
    batchId: m.batchId,
    movementType: m.movementType,
    quantityDeltaBase: m.quantityDeltaBase,
    referenceType: m.referenceType,
    referenceId: m.referenceId,
    reason: m.reason,
    createdBy: m.createdBy,
    overrideBy: m.overrideBy,
    createdAt: m.createdAt.toISOString(),
    ...(canViewCost ? { unitCostPaise: m.unitCostPaise?.toString() ?? null } : {}),
  }));

  return { ingredient, batches, movements };
}

export interface CreateIngredientInput {
  sku: string;
  name: string;
  baseUnit: BaseUnit;
  reorderLevelBase?: string;
  isPerishable?: boolean;
  defaultUnitCostPaise?: bigint | null;
}

export async function createIngredient(
  db: Database,
  actor: AuthenticatedUser,
  input: CreateIngredientInput,
) {
  requirePermission(actor, "inventory.adjust");

  const sku = input.sku.trim().toUpperCase();
  const name = input.name.trim();
  if (!sku || !name) {
    throw new AppError(400, "VALIDATION_ERROR", "Ingredient SKU and name are required.");
  }
  if (!BASE_UNITS.includes(input.baseUnit)) {
    throw new AppError(400, "INVALID_BASE_UNIT", "Base unit must be g, ml, or pcs.");
  }

  const reorderMillis = parseQtyMillis(input.reorderLevelBase ?? "0");
  if (reorderMillis < 0n) {
    throw new AppError(400, "INVALID_REORDER_LEVEL", "Reorder level cannot be negative.");
  }
  if (
    input.defaultUnitCostPaise !== undefined &&
    input.defaultUnitCostPaise !== null &&
    input.defaultUnitCostPaise < 0n
  ) {
    throw new AppError(400, "INVALID_COST", "Unit cost cannot be negative.");
  }

  try {
    return await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(ingredients)
        .values({
          businessId: actor.businessId,
          sku,
          name,
          baseUnit: input.baseUnit,
          reorderLevelBase: formatQtyMillis(reorderMillis),
          isPerishable: Boolean(input.isPerishable),
          defaultUnitCostPaise: input.defaultUnitCostPaise ?? null,
          isActive: true,
        })
        .returning();

      if (!created) {
        throw new AppError(500, "INGREDIENT_CREATE_FAILED", "Could not create ingredient.");
      }

      await tx
        .insert(ingredientStock)
        .values({ ingredientId: created.id, onHandBase: "0.000" })
        .onConflictDoNothing();

      await writeAudit(tx, {
        businessId: actor.businessId,
        actorUserId: actor.id,
        action: "inventory.ingredient_created",
        entityType: "ingredient",
        entityId: created.id,
        before: null,
        after: {
          sku: created.sku,
          name: created.name,
          baseUnit: created.baseUnit,
          reorderLevelBase: created.reorderLevelBase,
          isPerishable: created.isPerishable,
        },
      });

      return {
        id: created.id,
        sku: created.sku,
        name: created.name,
        baseUnit: created.baseUnit as BaseUnit,
        reorderLevelBase: created.reorderLevelBase,
        isPerishable: created.isPerishable,
        isActive: created.isActive,
        ...(actor.permissions.has("inventory.view_cost")
          ? { defaultUnitCostPaise: created.defaultUnitCostPaise?.toString() ?? null }
          : {}),
      };
    });
  } catch (err) {
    if (getPgErrorCode(err) === "23505") {
      throw new AppError(
        409,
        "INGREDIENT_DUPLICATE_SKU",
        `An ingredient with SKU "${sku}" already exists.`,
      );
    }
    throw err;
  }
}

export interface UpdateIngredientInput {
  name?: string;
  baseUnit?: string;
  reorderLevelBase?: string;
  isPerishable?: boolean;
  isActive?: boolean;
  defaultUnitCostPaise?: bigint | null;
}

export async function updateIngredient(
  db: Database,
  actor: AuthenticatedUser,
  ingredientId: string,
  input: UpdateIngredientInput,
) {
  requirePermission(actor, "inventory.adjust");

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(ingredients)
      .where(and(eq(ingredients.id, ingredientId), eq(ingredients.businessId, actor.businessId)))
      .limit(1);

    if (!existing) {
      throw new AppError(404, "INGREDIENT_NOT_FOUND", "Ingredient not found.");
    }

    if (input.baseUnit !== undefined && input.baseUnit !== existing.baseUnit) {
      throw new AppError(
        400,
        "BASE_UNIT_IMMUTABLE",
        "An ingredient's base unit cannot be changed after creation.",
      );
    }

    const patch: Partial<typeof ingredients.$inferInsert> = {};
    if (input.name !== undefined) {
      const trimmed = input.name.trim();
      if (!trimmed) throw new AppError(400, "VALIDATION_ERROR", "Name cannot be empty.");
      patch.name = trimmed;
    }
    if (input.reorderLevelBase !== undefined) {
      const m = parseQtyMillis(input.reorderLevelBase);
      if (m < 0n) {
        throw new AppError(400, "INVALID_REORDER_LEVEL", "Reorder level cannot be negative.");
      }
      patch.reorderLevelBase = formatQtyMillis(m);
    }
    if (input.isPerishable !== undefined) patch.isPerishable = input.isPerishable;
    if (input.isActive !== undefined) patch.isActive = input.isActive;
    if (input.defaultUnitCostPaise !== undefined) {
      if (input.defaultUnitCostPaise !== null && input.defaultUnitCostPaise < 0n) {
        throw new AppError(400, "INVALID_COST", "Unit cost cannot be negative.");
      }
      patch.defaultUnitCostPaise = input.defaultUnitCostPaise;
    }

    const [updated] = await tx
      .update(ingredients)
      .set(patch)
      .where(eq(ingredients.id, ingredientId))
      .returning();

    if (!updated) {
      throw new AppError(500, "INGREDIENT_UPDATE_FAILED", "Could not update ingredient.");
    }

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action:
        input.isActive === false
          ? "inventory.ingredient_deactivated"
          : "inventory.ingredient_updated",
      entityType: "ingredient",
      entityId: updated.id,
      before: {
        name: existing.name,
        reorderLevelBase: existing.reorderLevelBase,
        isPerishable: existing.isPerishable,
        isActive: existing.isActive,
        defaultUnitCostPaise: existing.defaultUnitCostPaise?.toString() ?? null,
      },
      after: {
        name: updated.name,
        reorderLevelBase: updated.reorderLevelBase,
        isPerishable: updated.isPerishable,
        isActive: updated.isActive,
        defaultUnitCostPaise: updated.defaultUnitCostPaise?.toString() ?? null,
      },
    });

    return {
      id: updated.id,
      sku: updated.sku,
      name: updated.name,
      baseUnit: updated.baseUnit as BaseUnit,
      reorderLevelBase: updated.reorderLevelBase,
      isPerishable: updated.isPerishable,
      isActive: updated.isActive,
      ...(actor.permissions.has("inventory.view_cost")
        ? { defaultUnitCostPaise: updated.defaultUnitCostPaise?.toString() ?? null }
        : {}),
    };
  });
}

// ---------------------------------------------------------------------------
// Opening stock & manual movements
// ---------------------------------------------------------------------------

export interface OpeningStockInput {
  ingredientId: string;
  quantity: string;
  unit: string;
  unitCostPaise?: bigint | null;
  batchCode?: string | null;
  expiryDate?: string | null;
  reason?: string | null;
}

export async function recordOpeningStock(
  db: Database,
  actor: AuthenticatedUser,
  input: OpeningStockInput,
) {
  requirePermission(actor, "inventory.adjust");

  return db.transaction(async (tx) => {
    const [ing] = await tx
      .select()
      .from(ingredients)
      .where(
        and(eq(ingredients.id, input.ingredientId), eq(ingredients.businessId, actor.businessId)),
      )
      .limit(1);

    if (!ing) {
      throw new AppError(404, "INGREDIENT_NOT_FOUND", "Ingredient not found.");
    }

    const converted = await convertUnitWithDb(tx, input.quantity, input.unit, ing.baseUnit);
    if (converted.quantityBaseMillis <= 0n) {
      throw new AppError(400, "INVALID_QUANTITY", "Opening stock quantity must be positive.");
    }

    if (
      input.unitCostPaise !== undefined &&
      input.unitCostPaise !== null &&
      input.unitCostPaise < 0n
    ) {
      throw new AppError(400, "INVALID_COST", "Unit cost cannot be negative.");
    }

    if (ing.isPerishable && !input.expiryDate) {
      throw new AppError(
        400,
        "EXPIRY_DATE_REQUIRED",
        `Expiry date is required for perishable ingredient ${ing.name}.`,
      );
    }

    const shouldCreateBatch =
      ing.isPerishable || Boolean(input.batchCode) || Boolean(input.expiryDate);
    let batchId: string | null = null;
    const effectiveCost = input.unitCostPaise ?? ing.defaultUnitCostPaise ?? null;

    if (shouldCreateBatch) {
      const [batch] = await tx
        .insert(ingredientBatches)
        .values({
          ingredientId: ing.id,
          batchCode: input.batchCode?.trim() || null,
          receivedQtyBase: converted.quantityBaseStr,
          remainingQtyBase: converted.quantityBaseStr,
          unitCostPaise: effectiveCost,
          expiryDate: input.expiryDate || null,
        })
        .returning({ id: ingredientBatches.id });
      batchId = batch?.id ?? null;
    }

    const beforeStock = await ensureAndLockStock(tx, ing.id);

    const [mv] = await tx
      .insert(stockMovements)
      .values({
        businessId: actor.businessId,
        ingredientId: ing.id,
        batchId,
        movementType: "OPENING",
        quantityDeltaBase: converted.quantityBaseStr,
        unitCostPaise: effectiveCost,
        referenceType: "opening_stock",
        referenceId: batchId ?? ing.id,
        reason: input.reason?.trim() || "Opening stock entry",
        createdBy: actor.id,
      })
      .returning();

    const afterStock = await updateStockBalance(tx, ing.id, converted.quantityBaseMillis);

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "inventory.opening_stock_recorded",
      entityType: "ingredient",
      entityId: ing.id,
      before: { onHandBase: formatQtyMillis(beforeStock) },
      after: {
        onHandBase: formatQtyMillis(afterStock),
        quantityDeltaBase: converted.quantityBaseStr,
        batchId,
        expiryDate: input.expiryDate || null,
      },
      reason: input.reason?.trim() || "Opening stock entry",
    });

    return {
      movementId: mv!.id.toString(),
      batchId,
      quantityDeltaBase: converted.quantityBaseStr,
      onHandBase: formatQtyMillis(afterStock),
    };
  });
}

export interface ManualMovementInput {
  ingredientId: string;
  movementType: ManualMovementType;
  quantity: string;
  unit: string;
  direction?: "IN" | "OUT";
  batchId?: string | null;
  reason: string;
  allowNegativeOverride?: boolean;
}

export async function recordManualMovement(
  db: Database,
  actor: AuthenticatedUser,
  input: ManualMovementInput,
) {
  requirePermission(actor, "inventory.adjust");

  const reason = input.reason.trim();
  if (!reason) {
    throw new AppError(400, "REASON_REQUIRED", "A reason is required for stock movements.");
  }

  return db.transaction(async (tx) => {
    const [ing] = await tx
      .select()
      .from(ingredients)
      .where(
        and(eq(ingredients.id, input.ingredientId), eq(ingredients.businessId, actor.businessId)),
      )
      .limit(1);

    if (!ing) {
      throw new AppError(404, "INGREDIENT_NOT_FOUND", "Ingredient not found.");
    }

    const converted = await convertUnitWithDb(tx, input.quantity, input.unit, ing.baseUnit);
    if (converted.quantityBaseMillis <= 0n) {
      throw new AppError(400, "INVALID_QUANTITY", "Movement quantity must be greater than zero.");
    }

    let isOutflow: boolean;
    if (input.movementType === "RETURN") {
      isOutflow = false;
    } else if (
      input.movementType === "WASTAGE" ||
      input.movementType === "SPOILAGE" ||
      input.movementType === "EXPIRY_WRITE_OFF"
    ) {
      isOutflow = true;
    } else {
      // ADJUSTMENT uses explicit direction (defaults to OUT when negative or specified)
      isOutflow = (input.direction ?? "OUT") === "OUT";
    }

    const totalDeltaMillis = isOutflow
      ? -converted.quantityBaseMillis
      : converted.quantityBaseMillis;

    const currentOnHand = await ensureAndLockStock(tx, ing.id);
    const { overrideBy } = await resolveNegativeStockGuard(tx, {
      businessId: actor.businessId,
      ingredientName: ing.name,
      currentOnHandMillis: currentOnHand,
      deltaMillis: totalDeltaMillis,
      actorUserId: actor.id,
      actorCanOverride: actor.permissions.has("inventory.negative_override"),
      allowNegativeOverride: Boolean(input.allowNegativeOverride),
    });

    const fallbackCost = await getLatestUnitCostPaise(tx, ing.id);
    const createdMovementIds: string[] = [];

    if (isOutflow) {
      const allocations = await allocateFifoBatches(
        tx,
        ing.id,
        converted.quantityBaseMillis,
        fallbackCost,
        input.batchId,
      );
      for (const alloc of allocations) {
        const [mv] = await tx
          .insert(stockMovements)
          .values({
            businessId: actor.businessId,
            ingredientId: ing.id,
            batchId: alloc.batchId,
            movementType: input.movementType,
            quantityDeltaBase: formatQtyMillis(-alloc.qtyMillis),
            unitCostPaise: alloc.unitCostPaise,
            referenceType: input.movementType.toLowerCase(),
            referenceId: alloc.batchId ?? ing.id,
            reason,
            createdBy: actor.id,
            overrideBy,
          })
          .returning({ id: stockMovements.id });
        if (mv) createdMovementIds.push(mv.id.toString());
      }
    } else {
      const targetBatchId: string | null = input.batchId ?? null;
      if (targetBatchId) {
        const [batch] = await tx
          .select()
          .from(ingredientBatches)
          .where(
            and(
              eq(ingredientBatches.id, targetBatchId),
              eq(ingredientBatches.ingredientId, ing.id),
            ),
          )
          .for("update");
        if (!batch) {
          throw new AppError(404, "BATCH_NOT_FOUND", "Specified ingredient batch not found.");
        }
        await tx
          .update(ingredientBatches)
          .set({
            remainingQtyBase: sql`${ingredientBatches.remainingQtyBase} + ${converted.quantityBaseStr}::numeric(14,3)`,
          })
          .where(eq(ingredientBatches.id, batch.id));
      }

      const [mv] = await tx
        .insert(stockMovements)
        .values({
          businessId: actor.businessId,
          ingredientId: ing.id,
          batchId: targetBatchId,
          movementType: input.movementType,
          quantityDeltaBase: converted.quantityBaseStr,
          unitCostPaise: fallbackCost,
          referenceType: input.movementType.toLowerCase(),
          referenceId: targetBatchId ?? ing.id,
          reason,
          createdBy: actor.id,
          overrideBy: null,
        })
        .returning({ id: stockMovements.id });
      if (mv) createdMovementIds.push(mv.id.toString());
    }

    const afterOnHand = await updateStockBalance(tx, ing.id, totalDeltaMillis);

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: overrideBy ? "inventory.negative_stock_override" : "inventory.movement_recorded",
      entityType: "ingredient",
      entityId: ing.id,
      before: { onHandBase: formatQtyMillis(currentOnHand) },
      after: {
        movementType: input.movementType,
        quantityDeltaBase: formatQtyMillis(totalDeltaMillis),
        onHandBase: formatQtyMillis(afterOnHand),
        overrideBy,
      },
      reason,
    });

    return {
      movementIds: createdMovementIds,
      quantityDeltaBase: formatQtyMillis(totalDeltaMillis),
      onHandBase: formatQtyMillis(afterOnHand),
      overrideBy,
    };
  });
}

// ---------------------------------------------------------------------------
// Recipes (versioned BOMs, REC-01..REC-03)
// ---------------------------------------------------------------------------

export interface RecipeLineInput {
  ingredientId: string;
  quantity: string;
  unit: string;
  wasteFactorPct?: string;
}

export interface SaveRecipeInput {
  productId: string;
  yieldQuantity?: string;
  items: RecipeLineInput[];
}

export async function listRecipes(db: Executor, actor: AuthenticatedUser) {
  if (!actor.permissions.has("inventory.view") && !actor.permissions.has("recipe.manage")) {
    throw new AppError(403, "FORBIDDEN", "Permission inventory.view or recipe.manage is required.");
  }
  const canViewCost = actor.permissions.has("inventory.view_cost");

  const productRows = await db
    .select({
      id: products.id,
      sku: products.sku,
      name: products.name,
      isActive: products.isActive,
    })
    .from(products)
    .where(eq(products.businessId, actor.businessId))
    .orderBy(asc(products.name));

  const results = [];
  for (const prod of productRows) {
    const active = await loadProductActiveRecipe(db, prod.id, canViewCost);
    results.push({
      productId: prod.id,
      sku: prod.sku,
      name: prod.name,
      isActive: prod.isActive,
      activeRecipe: active,
    });
  }
  return results;
}

async function loadProductActiveRecipe(db: Executor, productId: string, includeCost: boolean) {
  const [recipe] = await db
    .select()
    .from(recipes)
    .where(and(eq(recipes.productId, productId), isNull(recipes.effectiveTo)))
    .limit(1);

  if (!recipe) return null;

  const lines = await db
    .select({
      id: recipeItems.id,
      ingredientId: recipeItems.ingredientId,
      ingredientName: ingredients.name,
      ingredientSku: ingredients.sku,
      baseUnit: ingredients.baseUnit,
      quantity: recipeItems.quantity,
      unit: recipeItems.unit,
      wasteFactorPct: recipeItems.wasteFactorPct,
    })
    .from(recipeItems)
    .innerJoin(ingredients, eq(ingredients.id, recipeItems.ingredientId))
    .where(eq(recipeItems.recipeId, recipe.id));

  let totalCostPaise = 0n;
  const formattedLines = [];
  for (const line of lines) {
    const baseMillis = computeRecipeConsumptionMillis({
      recipeQuantity: line.quantity,
      conversionFactor: await getConversionFactor(db, line.unit, line.baseUnit),
      wasteFactorPct: line.wasteFactorPct,
      orderItemQuantity: 1,
      yieldQuantity: recipe.yieldQuantity,
    });

    const entry: {
      id: string;
      ingredientId: string;
      ingredientName: string;
      ingredientSku: string;
      baseUnit: string;
      quantity: string;
      unit: string;
      quantityBase: string;
      wasteFactorPct: string;
      unitCostPaise?: string;
      lineCostPaise?: string;
    } = {
      id: line.id,
      ingredientId: line.ingredientId,
      ingredientName: line.ingredientName,
      ingredientSku: line.ingredientSku,
      baseUnit: line.baseUnit,
      quantity: line.quantity,
      unit: line.unit,
      quantityBase: formatQtyMillis(baseMillis),
      wasteFactorPct: line.wasteFactorPct,
    };

    if (includeCost) {
      const unitCost = await getLatestUnitCostPaise(db, line.ingredientId);
      const lineCost = computeCostPaise(baseMillis, unitCost);
      totalCostPaise += lineCost;
      entry.unitCostPaise = unitCost.toString();
      entry.lineCostPaise = lineCost.toString();
    }

    formattedLines.push(entry);
  }

  return {
    id: recipe.id,
    productId: recipe.productId,
    version: recipe.version,
    yieldQuantity: recipe.yieldQuantity,
    effectiveFrom: recipe.effectiveFrom.toISOString(),
    effectiveTo: recipe.effectiveTo?.toISOString() ?? null,
    items: formattedLines,
    ...(includeCost ? { estimatedCostPaise: totalCostPaise.toString() } : {}),
  };
}

export async function getProductRecipe(db: Executor, actor: AuthenticatedUser, productId: string) {
  if (!actor.permissions.has("inventory.view") && !actor.permissions.has("recipe.manage")) {
    throw new AppError(403, "FORBIDDEN", "Permission inventory.view or recipe.manage is required.");
  }
  const canViewCost = actor.permissions.has("inventory.view_cost");

  const [prod] = await db
    .select({ id: products.id, sku: products.sku, name: products.name })
    .from(products)
    .where(and(eq(products.id, productId), eq(products.businessId, actor.businessId)))
    .limit(1);

  if (!prod) {
    throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found.");
  }

  const activeRecipe = await loadProductActiveRecipe(db, productId, canViewCost);
  const versions = await db
    .select({
      id: recipes.id,
      version: recipes.version,
      yieldQuantity: recipes.yieldQuantity,
      effectiveFrom: recipes.effectiveFrom,
      effectiveTo: recipes.effectiveTo,
    })
    .from(recipes)
    .where(eq(recipes.productId, productId))
    .orderBy(desc(recipes.version));

  return {
    product: prod,
    activeRecipe,
    versions: versions.map((v) => ({
      id: v.id,
      version: v.version,
      yieldQuantity: v.yieldQuantity,
      effectiveFrom: v.effectiveFrom.toISOString(),
      effectiveTo: v.effectiveTo?.toISOString() ?? null,
    })),
  };
}

export async function saveRecipeVersion(
  db: Database,
  actor: AuthenticatedUser,
  input: SaveRecipeInput,
) {
  requirePermission(actor, "recipe.manage");

  if (!input.items.length) {
    throw new AppError(400, "RECIPE_EMPTY", "A recipe must have at least one ingredient line.");
  }

  return db.transaction(async (tx) => {
    const [prod] = await tx
      .select({ id: products.id, name: products.name })
      .from(products)
      .where(and(eq(products.id, input.productId), eq(products.businessId, actor.businessId)))
      .limit(1);

    if (!prod) {
      throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found.");
    }

    const yieldMillis = parseQtyMillis(input.yieldQuantity ?? "1");
    if (yieldMillis <= 0n) {
      throw new AppError(400, "INVALID_YIELD", "Recipe yield quantity must be positive.");
    }

    // Validate all lines and unit conversions before modifying any rows.
    const seenIngredients = new Set<string>();
    const validatedLines: Array<{
      ingredientId: string;
      quantity: string;
      unit: string;
      wasteFactorPct: string;
    }> = [];

    for (const line of input.items) {
      if (seenIngredients.has(line.ingredientId)) {
        throw new AppError(
          400,
          "DUPLICATE_RECIPE_INGREDIENT",
          "Each ingredient may appear only once per recipe.",
        );
      }
      seenIngredients.add(line.ingredientId);

      const [ing] = await tx
        .select({ id: ingredients.id, name: ingredients.name, baseUnit: ingredients.baseUnit })
        .from(ingredients)
        .where(
          and(eq(ingredients.id, line.ingredientId), eq(ingredients.businessId, actor.businessId)),
        )
        .limit(1);

      if (!ing) {
        throw new AppError(404, "INGREDIENT_NOT_FOUND", "Recipe ingredient not found.");
      }

      const qtyMillis = parseQtyMillis(line.quantity);
      if (qtyMillis <= 0n) {
        throw new AppError(400, "INVALID_QUANTITY", `Quantity for ${ing.name} must be positive.`);
      }

      const unitNormalized = line.unit.trim().toLowerCase();
      if (!ENTRY_UNITS.includes(unitNormalized as EntryUnit)) {
        throw new AppError(400, "INVALID_UNIT", `Unsupported unit "${line.unit}".`);
      }

      // Throws 400 INCOMPATIBLE_UNIT_CONVERSION if incompatible (e.g., litre -> g).
      await getConversionFactor(tx, unitNormalized, ing.baseUnit);

      const wasteNum = Number(line.wasteFactorPct ?? "0");
      if (!Number.isFinite(wasteNum) || wasteNum < 0 || wasteNum > 100) {
        throw new AppError(
          400,
          "INVALID_WASTE_FACTOR",
          "Waste factor percent must be between 0 and 100.",
        );
      }

      validatedLines.push({
        ingredientId: ing.id,
        quantity: formatQtyMillis(qtyMillis),
        unit: unitNormalized,
        wasteFactorPct: wasteNum.toFixed(2),
      });
    }

    const now = new Date();
    const [currentActive] = await tx
      .select()
      .from(recipes)
      .where(and(eq(recipes.productId, prod.id), isNull(recipes.effectiveTo)))
      .for("update");

    const nextVersion = currentActive ? currentActive.version + 1 : 1;
    if (currentActive) {
      await tx.update(recipes).set({ effectiveTo: now }).where(eq(recipes.id, currentActive.id));
    }

    const [created] = await tx
      .insert(recipes)
      .values({
        productId: prod.id,
        version: nextVersion,
        effectiveFrom: now,
        effectiveTo: null,
        yieldQuantity: formatQtyMillis(yieldMillis),
        createdBy: actor.id,
      })
      .returning();

    if (!created) {
      throw new AppError(500, "RECIPE_CREATE_FAILED", "Could not create recipe version.");
    }

    await tx.insert(recipeItems).values(
      validatedLines.map((l) => ({
        recipeId: created.id,
        ingredientId: l.ingredientId,
        quantity: l.quantity,
        unit: l.unit,
        wasteFactorPct: l.wasteFactorPct,
      })),
    );

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "recipe.version_created",
      entityType: "recipe",
      entityId: created.id,
      before: currentActive ? { version: currentActive.version, recipeId: currentActive.id } : null,
      after: {
        version: created.version,
        productId: prod.id,
        lineCount: validatedLines.length,
      },
    });

    return loadProductActiveRecipe(tx, prod.id, actor.permissions.has("inventory.view_cost"));
  });
}

// ---------------------------------------------------------------------------
// Order lifecycle hooks: D1 deduction on ACCEPTED, D2 restore on pre-prep cancel
// ---------------------------------------------------------------------------

export interface DeductOrderStockInput {
  orderId: string;
  businessId: string;
  actorUserId: string;
  actorCanNegativeOverride: boolean;
  allowNegativeOverride: boolean;
}

export async function deductStockForAcceptedOrder(
  tx: DbTransaction,
  event: DeductOrderStockInput,
): Promise<{ movementsCreated: number; itemsProcessed: number }> {
  const items = await tx
    .select({
      id: orderItems.id,
      productId: orderItems.productId,
      quantity: orderItems.quantity,
    })
    .from(orderItems)
    .where(eq(orderItems.orderId, event.orderId))
    .orderBy(asc(orderItems.id));

  let movementsCreated = 0;
  let itemsProcessed = 0;

  for (const item of items) {
    if (!item.productId) continue;
    itemsProcessed += 1;

    let itemCostPaise = 0n;
    let itemMovementsCreated = 0;
    let usedRecipeId: string | null = null;

    // 1. Recipe consumption (D1) — idempotent per (order_item, ingredient)
    const [activeRecipe] = await tx
      .select()
      .from(recipes)
      .where(and(eq(recipes.productId, item.productId), isNull(recipes.effectiveTo)))
      .limit(1);

    if (activeRecipe) {
      usedRecipeId = activeRecipe.id;
      const rLines = await tx
        .select({
          ingredientId: recipeItems.ingredientId,
          ingredientName: ingredients.name,
          baseUnit: ingredients.baseUnit,
          quantity: recipeItems.quantity,
          unit: recipeItems.unit,
          wasteFactorPct: recipeItems.wasteFactorPct,
        })
        .from(recipeItems)
        .innerJoin(ingredients, eq(ingredients.id, recipeItems.ingredientId))
        .where(eq(recipeItems.recipeId, activeRecipe.id));

      for (const line of rLines) {
        // Idempotency guard: if RECIPE_CONSUMPTION already exists for this (order_item, ingredient), skip.
        const [existingMv] = await tx
          .select({ id: stockMovements.id })
          .from(stockMovements)
          .where(
            and(
              eq(stockMovements.referenceType, "order_item"),
              eq(stockMovements.referenceId, item.id),
              eq(stockMovements.ingredientId, line.ingredientId),
              eq(stockMovements.movementType, "RECIPE_CONSUMPTION"),
            ),
          )
          .limit(1);

        if (existingMv) continue;

        const factor = await getConversionFactor(tx, line.unit, line.baseUnit);
        const neededMillis = computeRecipeConsumptionMillis({
          recipeQuantity: line.quantity,
          conversionFactor: factor,
          wasteFactorPct: line.wasteFactorPct,
          orderItemQuantity: item.quantity,
          yieldQuantity: activeRecipe.yieldQuantity,
        });

        if (neededMillis <= 0n) continue;

        const currentOnHand = await ensureAndLockStock(tx, line.ingredientId);
        const { overrideBy } = await resolveNegativeStockGuard(tx, {
          businessId: event.businessId,
          ingredientName: line.ingredientName,
          currentOnHandMillis: currentOnHand,
          deltaMillis: -neededMillis,
          actorUserId: event.actorUserId,
          actorCanOverride: event.actorCanNegativeOverride,
          allowNegativeOverride: event.allowNegativeOverride,
        });

        const fallbackCost = await getLatestUnitCostPaise(tx, line.ingredientId);
        const allocations = await allocateFifoBatches(
          tx,
          line.ingredientId,
          neededMillis,
          fallbackCost,
        );

        for (let idx = 0; idx < allocations.length; idx++) {
          const alloc = allocations[idx]!;
          const refType = idx === 0 ? "order_item" : "order_item_batch_split";
          const refId = idx === 0 ? item.id : `${item.id}:${alloc.batchId ?? "deficit"}`;

          await tx.insert(stockMovements).values({
            businessId: event.businessId,
            ingredientId: line.ingredientId,
            batchId: alloc.batchId,
            movementType: "RECIPE_CONSUMPTION",
            quantityDeltaBase: formatQtyMillis(-alloc.qtyMillis),
            unitCostPaise: alloc.unitCostPaise,
            referenceType: refType,
            referenceId: refId,
            reason: `Order accepted consumption (${activeRecipe.version})`,
            createdBy: event.actorUserId,
            overrideBy,
          });
          movementsCreated += 1;
          itemMovementsCreated += 1;
          itemCostPaise += computeCostPaise(alloc.qtyMillis, alloc.unitCostPaise);
        }

        const afterOnHand = await updateStockBalance(tx, line.ingredientId, -neededMillis);

        if (overrideBy) {
          await writeAudit(tx, {
            businessId: event.businessId,
            actorUserId: overrideBy,
            action: "inventory.negative_stock_override",
            entityType: "ingredient",
            entityId: line.ingredientId,
            before: { onHandBase: formatQtyMillis(currentOnHand) },
            after: {
              onHandBase: formatQtyMillis(afterOnHand),
              orderId: event.orderId,
              orderItemId: item.id,
            },
            reason: "Negative stock override on order acceptance",
          });
        }
      }
    }

    // 2. Modifier consumption (ADD_ON modifiers with linked ingredient_id and positive qty_delta)
    const modRows = await tx
      .select({
        oimId: orderItemModifiers.id,
        oimQuantity: orderItemModifiers.quantity,
        modifierKind: modifiers.kind,
        ingredientId: modifiers.ingredientId,
        qtyDelta: modifiers.qtyDelta,
        ingredientName: ingredients.name,
      })
      .from(orderItemModifiers)
      .innerJoin(modifiers, eq(modifiers.id, orderItemModifiers.modifierId))
      .innerJoin(ingredients, eq(ingredients.id, modifiers.ingredientId))
      .where(
        and(
          eq(orderItemModifiers.orderItemId, item.id),
          sql`${modifiers.ingredientId} IS NOT NULL`,
          sql`${modifiers.qtyDelta} IS NOT NULL`,
          sql`${modifiers.qtyDelta} > 0`,
          eq(modifiers.kind, "ADD_ON"),
        ),
      );

    for (const mod of modRows) {
      if (!mod.ingredientId || !mod.qtyDelta) continue;

      const [existingModMv] = await tx
        .select({ id: stockMovements.id })
        .from(stockMovements)
        .where(
          and(
            eq(stockMovements.referenceType, "order_item_modifier"),
            eq(stockMovements.referenceId, mod.oimId),
            eq(stockMovements.ingredientId, mod.ingredientId),
            eq(stockMovements.movementType, "MODIFIER_CONSUMPTION"),
          ),
        )
        .limit(1);

      if (existingModMv) continue;

      const neededMillis =
        parseQtyMillis(mod.qtyDelta) * BigInt(mod.oimQuantity) * BigInt(item.quantity);
      if (neededMillis <= 0n) continue;

      const currentOnHand = await ensureAndLockStock(tx, mod.ingredientId);
      const { overrideBy } = await resolveNegativeStockGuard(tx, {
        businessId: event.businessId,
        ingredientName: mod.ingredientName,
        currentOnHandMillis: currentOnHand,
        deltaMillis: -neededMillis,
        actorUserId: event.actorUserId,
        actorCanOverride: event.actorCanNegativeOverride,
        allowNegativeOverride: event.allowNegativeOverride,
      });

      const fallbackCost = await getLatestUnitCostPaise(tx, mod.ingredientId);
      const allocations = await allocateFifoBatches(
        tx,
        mod.ingredientId,
        neededMillis,
        fallbackCost,
      );

      for (let idx = 0; idx < allocations.length; idx++) {
        const alloc = allocations[idx]!;
        const refType = idx === 0 ? "order_item_modifier" : "order_item_modifier_batch_split";
        const refId = idx === 0 ? mod.oimId : `${mod.oimId}:${alloc.batchId ?? "deficit"}`;

        await tx.insert(stockMovements).values({
          businessId: event.businessId,
          ingredientId: mod.ingredientId,
          batchId: alloc.batchId,
          movementType: "MODIFIER_CONSUMPTION",
          quantityDeltaBase: formatQtyMillis(-alloc.qtyMillis),
          unitCostPaise: alloc.unitCostPaise,
          referenceType: refType,
          referenceId: refId,
          reason: "Order accepted modifier consumption",
          createdBy: event.actorUserId,
          overrideBy,
        });
        movementsCreated += 1;
        itemMovementsCreated += 1;
        itemCostPaise += computeCostPaise(alloc.qtyMillis, alloc.unitCostPaise);
      }

      const afterOnHand = await updateStockBalance(tx, mod.ingredientId, -neededMillis);

      if (overrideBy) {
        await writeAudit(tx, {
          businessId: event.businessId,
          actorUserId: overrideBy,
          action: "inventory.negative_stock_override",
          entityType: "ingredient",
          entityId: mod.ingredientId,
          before: { onHandBase: formatQtyMillis(currentOnHand) },
          after: {
            onHandBase: formatQtyMillis(afterOnHand),
            orderId: event.orderId,
            orderItemId: item.id,
          },
          reason: "Negative stock override on modifier consumption",
        });
      }
    }

    // Only write recipe_id and cost_snapshot_paise when new movements were created,
    // so repeat idempotent calls NEVER overwrite an existing cost snapshot with 0.
    if (itemMovementsCreated > 0) {
      await tx
        .update(orderItems)
        .set({
          ...(usedRecipeId ? { recipeId: usedRecipeId } : {}),
          costSnapshotPaise: itemCostPaise,
        })
        .where(eq(orderItems.id, item.id));
    }
  }

  return { movementsCreated, itemsProcessed };
}

/**
 * D2: Restores exact deducted recipe and modifier quantities when an order is
 * cancelled BEFORE `PREPARING` (i.e. from `ACCEPTED`).
 * Never called for post-PREPARING cancellations.
 */
export async function restoreStockForCancelledOrder(
  tx: DbTransaction,
  event: { orderId: string; businessId: string; actorUserId: string; reason: string | null },
): Promise<{ movementsCreated: number }> {
  const items = await tx
    .select({ id: orderItems.id })
    .from(orderItems)
    .where(eq(orderItems.orderId, event.orderId));

  if (items.length === 0) return { movementsCreated: 0 };

  const itemIds = items.map((i) => i.id);
  const modRows = await tx
    .select({ id: orderItemModifiers.id })
    .from(orderItemModifiers)
    .where(inArray(orderItemModifiers.orderItemId, itemIds));
  const modIds = modRows.map((m) => m.id);

  const matchClauses = [
    and(
      eq(stockMovements.referenceType, "order_item"),
      inArray(stockMovements.referenceId, itemIds),
    ),
    ...itemIds.map((id) =>
      and(
        eq(stockMovements.referenceType, "order_item_batch_split"),
        sql`${stockMovements.referenceId} LIKE ${`${id}:%`}`,
      ),
    ),
  ];

  if (modIds.length > 0) {
    matchClauses.push(
      and(
        eq(stockMovements.referenceType, "order_item_modifier"),
        inArray(stockMovements.referenceId, modIds),
      ),
    );
    for (const id of modIds) {
      matchClauses.push(
        and(
          eq(stockMovements.referenceType, "order_item_modifier_batch_split"),
          sql`${stockMovements.referenceId} LIKE ${`${id}:%`}`,
        ),
      );
    }
  }

  const consumptions = await tx
    .select()
    .from(stockMovements)
    .where(
      and(
        eq(stockMovements.businessId, event.businessId),
        inArray(stockMovements.movementType, ["RECIPE_CONSUMPTION", "MODIFIER_CONSUMPTION"]),
        or(...matchClauses),
      ),
    )
    .orderBy(asc(stockMovements.id));

  let movementsCreated = 0;

  for (const c of consumptions) {
    const restoreType =
      c.movementType === "RECIPE_CONSUMPTION" ? "RECIPE_RESTORE" : "MODIFIER_RESTORE";

    // Idempotency guard: never restore the same consumption twice.
    const [existingRestore] = await tx
      .select({ id: stockMovements.id })
      .from(stockMovements)
      .where(
        and(
          eq(stockMovements.businessId, event.businessId),
          eq(stockMovements.referenceType, c.referenceType ?? ""),
          eq(stockMovements.referenceId, c.referenceId ?? ""),
          eq(stockMovements.ingredientId, c.ingredientId),
          eq(stockMovements.movementType, restoreType),
          c.batchId ? eq(stockMovements.batchId, c.batchId) : isNull(stockMovements.batchId),
        ),
      )
      .limit(1);

    if (existingRestore) continue;

    const consumedMillis = parseQtyMillis(c.quantityDeltaBase); // negative
    const restoreMillis = -consumedMillis; // positive
    if (restoreMillis <= 0n) continue;

    const restoreStr = formatQtyMillis(restoreMillis);

    if (c.batchId) {
      await tx
        .update(ingredientBatches)
        .set({
          remainingQtyBase: sql`${ingredientBatches.remainingQtyBase} + ${restoreStr}::numeric(14,3)`,
        })
        .where(eq(ingredientBatches.id, c.batchId));
    }

    await tx.insert(stockMovements).values({
      businessId: event.businessId,
      ingredientId: c.ingredientId,
      batchId: c.batchId,
      movementType: restoreType,
      quantityDeltaBase: restoreStr,
      unitCostPaise: c.unitCostPaise,
      referenceType: c.referenceType,
      referenceId: c.referenceId,
      reason: event.reason?.trim() || "Cancelled before preparation (D2 restore)",
      createdBy: event.actorUserId,
    });

    await updateStockBalance(tx, c.ingredientId, restoreMillis);
    movementsCreated += 1;
  }

  return { movementsCreated };
}

/**
 * Helper to check if stock reconciliation passes cleanly (`ingredient_stock === SUM(stock_movements)`).
 */
export async function checkStockReconciliation(db: Executor, businessId: string) {
  const rows = await db.execute<{
    ingredient_id: string;
    name: string;
    cached: string;
    ledger_sum: string;
  }>(sql`
    SELECT
      i.id AS ingredient_id,
      i.name,
      COALESCE(s.on_hand_base, 0::numeric(14,3))::text AS cached,
      COALESCE((
        SELECT SUM(m.quantity_delta_base)
        FROM public.stock_movements m
        WHERE m.ingredient_id = i.id
      ), 0::numeric(14,3))::text AS ledger_sum
    FROM public.ingredients i
    LEFT JOIN public.ingredient_stock s ON s.ingredient_id = i.id
    WHERE i.business_id = ${businessId}::uuid
  `);

  const mismatches = rows.filter((r) => parseQtyMillis(r.cached) !== parseQtyMillis(r.ledger_sum));
  return { totalChecked: rows.length, mismatches };
}

/**
 * Unused constant reference safeguard for QTY_FACTOR export parity.
 */
export { QTY_FACTOR };
