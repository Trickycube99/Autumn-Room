import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { toIstDateString } from "@/lib/ist";
import { AppError } from "@/server/auth/errors";
import { requirePermission, type AuthenticatedUser } from "@/server/auth/session";
import type { Database } from "@/server/db";
import {
  categories,
  modifierGroups,
  modifiers,
  productModifierGroups,
  products,
  productVariants,
  taxCategories,
} from "@/server/db/schema";
import { writeAudit } from "./audit";

export type ModifierKind = "ADD_ON" | "REMOVE" | "PREP_NOTE";

export interface SerializedVariant {
  id: string;
  productId: string;
  name: string;
  priceDeltaPaise: string;
  isActive: boolean;
  sortOrder: number;
}

export interface SerializedModifier {
  id: string;
  modifierGroupId: string;
  logicalId: string;
  version: number;
  name: string;
  kind: ModifierKind;
  priceDeltaPaise: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  isActive: boolean;
}

export interface SerializedModifierGroup {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  modifiers: SerializedModifier[];
}

export interface SerializedProduct {
  id: string;
  categoryId: string;
  categoryName: string;
  sku: string;
  name: string;
  description: string | null;
  basePricePaise: string;
  taxCategoryId: string;
  taxCategoryCode: string;
  hsnCode: string | null;
  isAvailable: boolean;
  isActive: boolean;
  imageUrl: string | null;
  station: string | null;
  requiresItemCompletion: boolean;
  variants: SerializedVariant[];
  modifierGroupIds: string[];
}

export interface SerializedMenuSnapshot {
  categories: Array<{
    id: string;
    name: string;
    sortOrder: number;
    isActive: boolean;
  }>;
  taxCategories: Array<{
    id: string;
    code: string;
    name: string;
  }>;
  products: SerializedProduct[];
  modifierGroups: SerializedModifierGroup[];
}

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

export async function getMenuSnapshot(
  db: Database,
  actor: AuthenticatedUser,
  options?: { search?: string; includeInactive?: boolean },
): Promise<SerializedMenuSnapshot> {
  requirePermission(actor, "menu.view");

  const categoryRows = await db
    .select()
    .from(categories)
    .where(eq(categories.businessId, actor.businessId))
    .orderBy(asc(categories.sortOrder), asc(categories.name));

  const taxRows = await db
    .select({ id: taxCategories.id, code: taxCategories.code, name: taxCategories.name })
    .from(taxCategories)
    .where(eq(taxCategories.businessId, actor.businessId))
    .orderBy(asc(taxCategories.code));

  const productRows = await db
    .select({
      id: products.id,
      categoryId: products.categoryId,
      categoryName: categories.name,
      sku: products.sku,
      name: products.name,
      description: products.description,
      basePricePaise: products.basePricePaise,
      taxCategoryId: products.taxCategoryId,
      taxCategoryCode: taxCategories.code,
      hsnCode: products.hsnCode,
      isAvailable: products.isAvailable,
      isActive: products.isActive,
      imageUrl: products.imageUrl,
      station: products.station,
      requiresItemCompletion: products.requiresItemCompletion,
    })
    .from(products)
    .innerJoin(categories, eq(categories.id, products.categoryId))
    .innerJoin(taxCategories, eq(taxCategories.id, products.taxCategoryId))
    .where(eq(products.businessId, actor.businessId))
    .orderBy(asc(categories.sortOrder), asc(products.name));

  const searchLower = options?.search?.trim().toLowerCase() ?? "";
  const includeInactive = options?.includeInactive ?? true;

  const filteredProducts = productRows.filter((p) => {
    if (!includeInactive && !p.isActive) return false;
    if (!searchLower) return true;
    return (
      p.name.toLowerCase().includes(searchLower) ||
      p.sku.toLowerCase().includes(searchLower) ||
      p.categoryName.toLowerCase().includes(searchLower)
    );
  });

  const variantRows = await db
    .select({
      id: productVariants.id,
      productId: productVariants.productId,
      name: productVariants.name,
      priceDeltaPaise: productVariants.priceDeltaPaise,
      isActive: productVariants.isActive,
      sortOrder: productVariants.sortOrder,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(eq(products.businessId, actor.businessId))
    .orderBy(asc(productVariants.sortOrder), asc(productVariants.name));

  const variantsByProduct = new Map<string, SerializedVariant[]>();
  for (const v of variantRows) {
    const list = variantsByProduct.get(v.productId) ?? [];
    list.push({
      id: v.id,
      productId: v.productId,
      name: v.name,
      priceDeltaPaise: v.priceDeltaPaise.toString(),
      isActive: v.isActive,
      sortOrder: v.sortOrder,
    });
    variantsByProduct.set(v.productId, list);
  }

  const linkRows = await db
    .select({
      productId: productModifierGroups.productId,
      modifierGroupId: productModifierGroups.modifierGroupId,
      sortOrder: productModifierGroups.sortOrder,
    })
    .from(productModifierGroups)
    .innerJoin(products, eq(products.id, productModifierGroups.productId))
    .where(eq(products.businessId, actor.businessId))
    .orderBy(asc(productModifierGroups.sortOrder));

  const linksByProduct = new Map<string, string[]>();
  for (const l of linkRows) {
    const list = linksByProduct.get(l.productId) ?? [];
    list.push(l.modifierGroupId);
    linksByProduct.set(l.productId, list);
  }

  const groupRows = await db
    .select()
    .from(modifierGroups)
    .where(eq(modifierGroups.businessId, actor.businessId))
    .orderBy(asc(modifierGroups.name));

  const modifierRows = await db
    .select({
      id: modifiers.id,
      modifierGroupId: modifiers.modifierGroupId,
      logicalId: modifiers.logicalId,
      version: modifiers.version,
      name: modifiers.name,
      kind: modifiers.kind,
      priceDeltaPaise: modifiers.priceDeltaPaise,
      effectiveFrom: modifiers.effectiveFrom,
      effectiveTo: modifiers.effectiveTo,
      isActive: modifiers.isActive,
    })
    .from(modifiers)
    .innerJoin(modifierGroups, eq(modifierGroups.id, modifiers.modifierGroupId))
    .where(eq(modifierGroups.businessId, actor.businessId))
    .orderBy(asc(modifiers.name), asc(modifiers.version));

  const modsByGroup = new Map<string, SerializedModifier[]>();
  for (const m of modifierRows) {
    const list = modsByGroup.get(m.modifierGroupId) ?? [];
    list.push({
      id: m.id,
      modifierGroupId: m.modifierGroupId,
      logicalId: m.logicalId,
      version: m.version,
      name: m.name,
      kind: m.kind as ModifierKind,
      priceDeltaPaise: m.priceDeltaPaise.toString(),
      effectiveFrom: m.effectiveFrom,
      effectiveTo: m.effectiveTo,
      isActive: m.isActive,
    });
    modsByGroup.set(m.modifierGroupId, list);
  }

  return {
    categories: categoryRows.map((c) => ({
      id: c.id,
      name: c.name,
      sortOrder: c.sortOrder,
      isActive: c.isActive,
    })),
    taxCategories: taxRows,
    products: filteredProducts.map((p) => ({
      id: p.id,
      categoryId: p.categoryId,
      categoryName: p.categoryName,
      sku: p.sku,
      name: p.name,
      description: p.description,
      basePricePaise: p.basePricePaise.toString(),
      taxCategoryId: p.taxCategoryId,
      taxCategoryCode: p.taxCategoryCode,
      hsnCode: p.hsnCode,
      isAvailable: p.isAvailable,
      isActive: p.isActive,
      imageUrl: p.imageUrl,
      station: p.station,
      requiresItemCompletion: p.requiresItemCompletion,
      variants: variantsByProduct.get(p.id) ?? [],
      modifierGroupIds: linksByProduct.get(p.id) ?? [],
    })),
    modifierGroups: groupRows.map((g) => ({
      id: g.id,
      name: g.name,
      minSelect: g.minSelect,
      maxSelect: g.maxSelect,
      modifiers: modsByGroup.get(g.id) ?? [],
    })),
  };
}

// ---------------------------------------------------------------------------
// Categories (no delete path; deactivate only)
// ---------------------------------------------------------------------------

export async function createCategory(
  db: Database,
  actor: AuthenticatedUser,
  input: { name: string; sortOrder?: number },
) {
  requirePermission(actor, "menu.manage");
  const name = input.name.trim();

  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(categories)
      .values({
        businessId: actor.businessId,
        name,
        sortOrder: input.sortOrder ?? 0,
        isActive: true,
      })
      .returning();

    if (!created) {
      throw new AppError(500, "CATEGORY_CREATE_FAILED", "Could not create category.");
    }

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "menu.category_created",
      entityType: "category",
      entityId: created.id,
      before: null,
      after: { name: created.name, sortOrder: created.sortOrder, isActive: created.isActive },
    });

    return created;
  });
}

export async function updateCategory(
  db: Database,
  actor: AuthenticatedUser,
  categoryId: string,
  input: { name?: string; sortOrder?: number; isActive?: boolean },
) {
  requirePermission(actor, "menu.manage");

  return db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(categories)
      .where(and(eq(categories.id, categoryId), eq(categories.businessId, actor.businessId)))
      .limit(1);

    if (!before) {
      throw new AppError(404, "CATEGORY_NOT_FOUND", "Category not found.");
    }

    const [updated] = await tx
      .update(categories)
      .set({
        name: input.name !== undefined ? input.name.trim() : before.name,
        sortOrder: input.sortOrder ?? before.sortOrder,
        isActive: input.isActive ?? before.isActive,
      })
      .where(eq(categories.id, categoryId))
      .returning();

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "menu.category_updated",
      entityType: "category",
      entityId: categoryId,
      before: { name: before.name, sortOrder: before.sortOrder, isActive: before.isActive },
      after: { name: updated?.name, sortOrder: updated?.sortOrder, isActive: updated?.isActive },
    });

    return updated;
  });
}

// ---------------------------------------------------------------------------
// Products (no delete path; deactivate & availability toggle only)
// ---------------------------------------------------------------------------

export interface CreateProductInput {
  categoryId: string;
  taxCategoryId: string;
  sku: string;
  name: string;
  description?: string | null;
  basePricePaise: bigint;
  hsnCode?: string | null;
  imageUrl?: string | null;
  station?: string | null;
  requiresItemCompletion?: boolean;
  isAvailable?: boolean;
}

export async function createProduct(
  db: Database,
  actor: AuthenticatedUser,
  input: CreateProductInput,
) {
  requirePermission(actor, "menu.manage");

  if (input.basePricePaise < 0n) {
    throw new AppError(400, "INVALID_PRICE", "Base price cannot be negative.");
  }

  const sku = input.sku.trim().toUpperCase();
  const name = input.name.trim();

  try {
    return await db.transaction(async (tx) => {
      const [category] = await tx
        .select({ id: categories.id })
        .from(categories)
        .where(and(eq(categories.id, input.categoryId), eq(categories.businessId, actor.businessId)))
        .limit(1);
      if (!category) {
        throw new AppError(404, "CATEGORY_NOT_FOUND", "Category not found.");
      }

      const [taxCategory] = await tx
        .select({ id: taxCategories.id })
        .from(taxCategories)
        .where(
          and(
            eq(taxCategories.id, input.taxCategoryId),
            eq(taxCategories.businessId, actor.businessId),
          ),
        )
        .limit(1);
      if (!taxCategory) {
        throw new AppError(404, "TAX_CATEGORY_NOT_FOUND", "Tax category not found.");
      }

      const [created] = await tx
        .insert(products)
        .values({
          businessId: actor.businessId,
          categoryId: category.id,
          taxCategoryId: taxCategory.id,
          sku,
          name,
          description: input.description?.trim() || null,
          basePricePaise: input.basePricePaise,
          hsnCode: input.hsnCode?.trim() || null,
          imageUrl: input.imageUrl?.trim() || null,
          station: input.station?.trim().toUpperCase() || null,
          requiresItemCompletion: input.requiresItemCompletion ?? false,
          isAvailable: input.isAvailable ?? true,
          isActive: true,
        })
        .returning();

      if (!created) {
        throw new AppError(500, "PRODUCT_CREATE_FAILED", "Could not create product.");
      }

      await writeAudit(tx, {
        businessId: actor.businessId,
        actorUserId: actor.id,
        action: "menu.product_created",
        entityType: "product",
        entityId: created.id,
        before: null,
        after: {
          sku: created.sku,
          name: created.name,
          categoryId: created.categoryId,
          taxCategoryId: created.taxCategoryId,
          basePricePaise: created.basePricePaise.toString(),
          isAvailable: created.isAvailable,
          isActive: created.isActive,
        },
      });

      return created;
    });
  } catch (err) {
    if (getPgErrorCode(err) === "23505") {
      throw new AppError(
        409,
        "PRODUCT_DUPLICATE_SKU",
        `A product with SKU "${sku}" already exists.`,
      );
    }
    throw err;
  }
}

export interface UpdateProductInput {
  categoryId?: string;
  taxCategoryId?: string;
  sku?: string;
  name?: string;
  description?: string | null;
  basePricePaise?: bigint;
  hsnCode?: string | null;
  imageUrl?: string | null;
  station?: string | null;
  requiresItemCompletion?: boolean;
  isAvailable?: boolean;
  isActive?: boolean;
  reason?: string | null;
}

export async function updateProduct(
  db: Database,
  actor: AuthenticatedUser,
  productId: string,
  input: UpdateProductInput,
) {
  requirePermission(actor, "menu.manage");

  if (input.basePricePaise !== undefined && input.basePricePaise < 0n) {
    throw new AppError(400, "INVALID_PRICE", "Base price cannot be negative.");
  }

  const nextSku = input.sku !== undefined ? input.sku.trim().toUpperCase() : undefined;

  try {
    return await db.transaction(async (tx) => {
      const [before] = await tx
        .select()
        .from(products)
        .where(and(eq(products.id, productId), eq(products.businessId, actor.businessId)))
        .limit(1);

      if (!before) {
        throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found.");
      }

      const [updated] = await tx
        .update(products)
        .set({
          categoryId: input.categoryId ?? before.categoryId,
          taxCategoryId: input.taxCategoryId ?? before.taxCategoryId,
          sku: nextSku ?? before.sku,
          name: input.name !== undefined ? input.name.trim() : before.name,
          description:
            input.description !== undefined
              ? input.description?.trim() || null
              : before.description,
          basePricePaise: input.basePricePaise ?? before.basePricePaise,
          hsnCode:
            input.hsnCode !== undefined ? input.hsnCode?.trim() || null : before.hsnCode,
          imageUrl:
            input.imageUrl !== undefined ? input.imageUrl?.trim() || null : before.imageUrl,
          station:
            input.station !== undefined
              ? input.station?.trim().toUpperCase() || null
              : before.station,
          requiresItemCompletion: input.requiresItemCompletion ?? before.requiresItemCompletion,
          isAvailable: input.isAvailable ?? before.isAvailable,
          isActive: input.isActive ?? before.isActive,
          updatedAt: new Date(),
        })
        .where(eq(products.id, productId))
        .returning();

      const priceChanged =
        input.basePricePaise !== undefined && input.basePricePaise !== before.basePricePaise;
      const action = priceChanged ? "menu.product_price_changed" : "menu.product_updated";

      await writeAudit(tx, {
        businessId: actor.businessId,
        actorUserId: actor.id,
        action,
        entityType: "product",
        entityId: productId,
        before: {
          sku: before.sku,
          name: before.name,
          basePricePaise: before.basePricePaise.toString(),
          isAvailable: before.isAvailable,
          isActive: before.isActive,
        },
        after: {
          sku: updated?.sku,
          name: updated?.name,
          basePricePaise: updated?.basePricePaise.toString(),
          isAvailable: updated?.isAvailable,
          isActive: updated?.isActive,
        },
        reason: input.reason ?? null,
      });

      return updated;
    });
  } catch (err) {
    if (getPgErrorCode(err) === "23505") {
      throw new AppError(
        409,
        "PRODUCT_DUPLICATE_SKU",
        `A product with SKU "${nextSku}" already exists.`,
      );
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Variants
// ---------------------------------------------------------------------------

export async function createVariant(
  db: Database,
  actor: AuthenticatedUser,
  input: { productId: string; name: string; priceDeltaPaise: bigint; sortOrder?: number },
) {
  requirePermission(actor, "menu.manage");

  return db.transaction(async (tx) => {
    const [product] = await tx
      .select({ id: products.id })
      .from(products)
      .where(and(eq(products.id, input.productId), eq(products.businessId, actor.businessId)))
      .limit(1);
    if (!product) {
      throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found.");
    }

    const [created] = await tx
      .insert(productVariants)
      .values({
        productId: product.id,
        name: input.name.trim(),
        priceDeltaPaise: input.priceDeltaPaise,
        sortOrder: input.sortOrder ?? 0,
        isActive: true,
      })
      .returning();

    if (!created) {
      throw new AppError(500, "VARIANT_CREATE_FAILED", "Could not create variant.");
    }

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "menu.variant_created",
      entityType: "product_variant",
      entityId: created.id,
      before: null,
      after: {
        productId: created.productId,
        name: created.name,
        priceDeltaPaise: created.priceDeltaPaise.toString(),
        isActive: created.isActive,
      },
    });

    return created;
  });
}

export async function updateVariant(
  db: Database,
  actor: AuthenticatedUser,
  variantId: string,
  input: { name?: string; priceDeltaPaise?: bigint; sortOrder?: number; isActive?: boolean },
) {
  requirePermission(actor, "menu.manage");

  return db.transaction(async (tx) => {
    const [before] = await tx
      .select({
        id: productVariants.id,
        productId: productVariants.productId,
        name: productVariants.name,
        priceDeltaPaise: productVariants.priceDeltaPaise,
        sortOrder: productVariants.sortOrder,
        isActive: productVariants.isActive,
      })
      .from(productVariants)
      .innerJoin(products, eq(products.id, productVariants.productId))
      .where(and(eq(productVariants.id, variantId), eq(products.businessId, actor.businessId)))
      .limit(1);

    if (!before) {
      throw new AppError(404, "VARIANT_NOT_FOUND", "Variant not found.");
    }

    const [updated] = await tx
      .update(productVariants)
      .set({
        name: input.name !== undefined ? input.name.trim() : before.name,
        priceDeltaPaise: input.priceDeltaPaise ?? before.priceDeltaPaise,
        sortOrder: input.sortOrder ?? before.sortOrder,
        isActive: input.isActive ?? before.isActive,
      })
      .where(eq(productVariants.id, variantId))
      .returning();

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action:
        input.priceDeltaPaise !== undefined && input.priceDeltaPaise !== before.priceDeltaPaise
          ? "menu.variant_price_changed"
          : "menu.variant_updated",
      entityType: "product_variant",
      entityId: variantId,
      before: {
        name: before.name,
        priceDeltaPaise: before.priceDeltaPaise.toString(),
        isActive: before.isActive,
      },
      after: {
        name: updated?.name,
        priceDeltaPaise: updated?.priceDeltaPaise.toString(),
        isActive: updated?.isActive,
      },
    });

    return updated;
  });
}

// ---------------------------------------------------------------------------
// Modifier groups & versioned modifiers (MEN-03 / DEC-08)
// ---------------------------------------------------------------------------

export async function createModifierGroup(
  db: Database,
  actor: AuthenticatedUser,
  input: { name: string; minSelect: number; maxSelect: number },
) {
  requirePermission(actor, "menu.manage");

  if (input.maxSelect < input.minSelect) {
    throw new AppError(400, "INVALID_SELECT_RANGE", "maxSelect must be >= minSelect.");
  }

  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(modifierGroups)
      .values({
        businessId: actor.businessId,
        name: input.name.trim(),
        minSelect: input.minSelect,
        maxSelect: input.maxSelect,
      })
      .returning();

    if (!created) {
      throw new AppError(500, "MODIFIER_GROUP_CREATE_FAILED", "Could not create modifier group.");
    }

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "menu.modifier_group_created",
      entityType: "modifier_group",
      entityId: created.id,
      before: null,
      after: {
        name: created.name,
        minSelect: created.minSelect,
        maxSelect: created.maxSelect,
      },
    });

    return created;
  });
}

export async function setProductModifierGroups(
  db: Database,
  actor: AuthenticatedUser,
  productId: string,
  modifierGroupIds: string[],
) {
  requirePermission(actor, "menu.manage");

  return db.transaction(async (tx) => {
    const [product] = await tx
      .select({ id: products.id })
      .from(products)
      .where(and(eq(products.id, productId), eq(products.businessId, actor.businessId)))
      .limit(1);

    if (!product) {
      throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found.");
    }

    const before = await tx
      .select({ modifierGroupId: productModifierGroups.modifierGroupId })
      .from(productModifierGroups)
      .where(eq(productModifierGroups.productId, productId));

    await tx.delete(productModifierGroups).where(eq(productModifierGroups.productId, productId));

    const uniqueIds = Array.from(new Set(modifierGroupIds));
    if (uniqueIds.length > 0) {
      await tx.insert(productModifierGroups).values(
        uniqueIds.map((groupId, idx) => ({
          productId,
          modifierGroupId: groupId,
          sortOrder: idx,
        })),
      );
    }

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "menu.product_modifier_groups_updated",
      entityType: "product",
      entityId: productId,
      before: { modifierGroupIds: before.map((b) => b.modifierGroupId) },
      after: { modifierGroupIds: uniqueIds },
    });

    return uniqueIds;
  });
}

export async function createModifier(
  db: Database,
  actor: AuthenticatedUser,
  input: {
    modifierGroupId: string;
    name: string;
    kind: ModifierKind;
    priceDeltaPaise: bigint;
    effectiveFrom?: string;
  },
) {
  requirePermission(actor, "menu.manage");
  const effectiveFrom = input.effectiveFrom?.trim() || toIstDateString(new Date());

  return db.transaction(async (tx) => {
    const [group] = await tx
      .select({ id: modifierGroups.id })
      .from(modifierGroups)
      .where(
        and(
          eq(modifierGroups.id, input.modifierGroupId),
          eq(modifierGroups.businessId, actor.businessId),
        ),
      )
      .limit(1);

    if (!group) {
      throw new AppError(404, "MODIFIER_GROUP_NOT_FOUND", "Modifier group not found.");
    }

    const [created] = await tx
      .insert(modifiers)
      .values({
        modifierGroupId: group.id,
        version: 1,
        name: input.name.trim(),
        kind: input.kind,
        priceDeltaPaise: input.priceDeltaPaise,
        effectiveFrom,
        effectiveTo: null,
        isActive: true,
      })
      .returning();

    if (!created) {
      throw new AppError(500, "MODIFIER_CREATE_FAILED", "Could not create modifier.");
    }

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "menu.modifier_created",
      entityType: "modifier",
      entityId: created.id,
      before: null,
      after: {
        logicalId: created.logicalId,
        version: created.version,
        name: created.name,
        kind: created.kind,
        priceDeltaPaise: created.priceDeltaPaise.toString(),
        effectiveFrom: created.effectiveFrom,
      },
    });

    return created;
  });
}

/**
 * MEN-03 / DEC-08: Explicit effective-dated modifier price change.
 * Closes the current open version (`effective_to = effectiveFrom`) and inserts a
 * new version row (`version + 1`) sharing `logical_id`, so past orders are never mutated.
 */
export async function changeModifierPrice(
  db: Database,
  actor: AuthenticatedUser,
  modifierId: string,
  input: { priceDeltaPaise: bigint; effectiveFrom: string; reason?: string | null },
) {
  requirePermission(actor, "menu.manage");
  const effectiveFrom = toIstDateString(input.effectiveFrom);

  return db.transaction(async (tx) => {
    const [current] = await tx
      .select({
        id: modifiers.id,
        modifierGroupId: modifiers.modifierGroupId,
        logicalId: modifiers.logicalId,
        version: modifiers.version,
        name: modifiers.name,
        kind: modifiers.kind,
        priceDeltaPaise: modifiers.priceDeltaPaise,
        ingredientId: modifiers.ingredientId,
        qtyDelta: modifiers.qtyDelta,
        effectiveFrom: modifiers.effectiveFrom,
        effectiveTo: modifiers.effectiveTo,
        isActive: modifiers.isActive,
      })
      .from(modifiers)
      .innerJoin(modifierGroups, eq(modifierGroups.id, modifiers.modifierGroupId))
      .where(
        and(
          eq(modifiers.id, modifierId),
          eq(modifierGroups.businessId, actor.businessId),
          isNull(modifiers.effectiveTo),
        ),
      )
      .limit(1);

    if (!current) {
      throw new AppError(
        404,
        "MODIFIER_NOT_FOUND",
        "Current open version of modifier not found.",
      );
    }

    if (effectiveFrom <= current.effectiveFrom) {
      throw new AppError(
        400,
        "INVALID_EFFECTIVE_DATE",
        `Effective date must be after the current version start date (${current.effectiveFrom}).`,
      );
    }

    await tx
      .update(modifiers)
      .set({ effectiveTo: effectiveFrom })
      .where(eq(modifiers.id, current.id));

    const [created] = await tx
      .insert(modifiers)
      .values({
        modifierGroupId: current.modifierGroupId,
        logicalId: current.logicalId,
        version: current.version + 1,
        name: current.name,
        kind: current.kind,
        priceDeltaPaise: input.priceDeltaPaise,
        ingredientId: current.ingredientId,
        qtyDelta: current.qtyDelta,
        effectiveFrom,
        effectiveTo: null,
        isActive: current.isActive,
      })
      .returning();

    if (!created) {
      throw new AppError(500, "MODIFIER_VERSION_FAILED", "Could not create modifier version.");
    }

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "menu.modifier_price_changed",
      entityType: "modifier",
      entityId: created.id,
      before: {
        id: current.id,
        logicalId: current.logicalId,
        version: current.version,
        priceDeltaPaise: current.priceDeltaPaise.toString(),
        effectiveFrom: current.effectiveFrom,
        effectiveTo: effectiveFrom,
      },
      after: {
        id: created.id,
        logicalId: created.logicalId,
        version: created.version,
        priceDeltaPaise: created.priceDeltaPaise.toString(),
        effectiveFrom: created.effectiveFrom,
        effectiveTo: null,
      },
      reason: input.reason ?? null,
    });

    return created;
  });
}

export async function setModifierActive(
  db: Database,
  actor: AuthenticatedUser,
  modifierId: string,
  isActive: boolean,
) {
  requirePermission(actor, "menu.manage");

  return db.transaction(async (tx) => {
    const [before] = await tx
      .select({
        id: modifiers.id,
        name: modifiers.name,
        isActive: modifiers.isActive,
      })
      .from(modifiers)
      .innerJoin(modifierGroups, eq(modifierGroups.id, modifiers.modifierGroupId))
      .where(and(eq(modifiers.id, modifierId), eq(modifierGroups.businessId, actor.businessId)))
      .limit(1);

    if (!before) {
      throw new AppError(404, "MODIFIER_NOT_FOUND", "Modifier not found.");
    }

    const [updated] = await tx
      .update(modifiers)
      .set({ isActive })
      .where(eq(modifiers.id, modifierId))
      .returning();

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "menu.modifier_status_updated",
      entityType: "modifier",
      entityId: modifierId,
      before: { isActive: before.isActive },
      after: { isActive: updated?.isActive },
    });

    return updated;
  });
}

// ---------------------------------------------------------------------------
// Orderability check (consumed by WP-05 order creation)
// ---------------------------------------------------------------------------

export interface OrderableProductSnapshot {
  productId: string;
  productName: string;
  sku: string;
  taxCategoryId: string;
  station: string | null;
  requiresItemCompletion: boolean;
  basePricePaise: bigint;
  variantId: string | null;
  variantName: string | null;
  variantPriceDeltaPaise: bigint;
  modifiers: Array<{
    modifierId: string;
    name: string;
    kind: ModifierKind;
    priceDeltaPaise: bigint;
  }>;
  unitTotalPaise: bigint;
}

/**
 * Server-side guard verifying a product (and optional variant/modifiers) can be
 * added to an order right now (MEN-02). Intended to be called inside WP-05's
 * `createOrder` transaction.
 */
export async function assertProductAvailableForOrder(
  db: Database,
  input: {
    businessId: string;
    productId: string;
    variantId?: string | null;
    modifierIds?: string[];
    asOfDate?: Date | string;
  },
): Promise<OrderableProductSnapshot> {
  const asOf = toIstDateString(input.asOfDate ?? new Date());

  const [row] = await db
    .select({
      id: products.id,
      name: products.name,
      sku: products.sku,
      basePricePaise: products.basePricePaise,
      taxCategoryId: products.taxCategoryId,
      station: products.station,
      requiresItemCompletion: products.requiresItemCompletion,
      isAvailable: products.isAvailable,
      isActive: products.isActive,
      categoryIsActive: categories.isActive,
    })
    .from(products)
    .innerJoin(categories, eq(categories.id, products.categoryId))
    .where(and(eq(products.id, input.productId), eq(products.businessId, input.businessId)))
    .limit(1);

  if (!row) {
    throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found.");
  }
  if (!row.isActive || !row.categoryIsActive) {
    throw new AppError(409, "PRODUCT_INACTIVE", `${row.name} is inactive and cannot be ordered.`);
  }
  if (!row.isAvailable) {
    throw new AppError(
      409,
      "PRODUCT_UNAVAILABLE",
      `${row.name} is currently unavailable and cannot be ordered.`,
    );
  }

  let variantId: string | null = null;
  let variantName: string | null = null;
  let variantPriceDeltaPaise = 0n;

  if (input.variantId) {
    const [variant] = await db
      .select()
      .from(productVariants)
      .where(
        and(eq(productVariants.id, input.variantId), eq(productVariants.productId, row.id)),
      )
      .limit(1);
    if (!variant || !variant.isActive) {
      throw new AppError(409, "VARIANT_UNAVAILABLE", "Selected variant is unavailable.");
    }
    variantId = variant.id;
    variantName = variant.name;
    variantPriceDeltaPaise = variant.priceDeltaPaise;
  }

  const chosenModifiers: OrderableProductSnapshot["modifiers"] = [];
  if (input.modifierIds && input.modifierIds.length > 0) {
    const modRows = await db
      .select()
      .from(modifiers)
      .where(inArray(modifiers.id, input.modifierIds));

    if (modRows.length !== input.modifierIds.length) {
      throw new AppError(404, "MODIFIER_NOT_FOUND", "One or more selected modifiers do not exist.");
    }

    const linkedGroups = await db
      .select({ modifierGroupId: productModifierGroups.modifierGroupId })
      .from(productModifierGroups)
      .where(eq(productModifierGroups.productId, row.id));
    const allowedGroupIds = new Set(linkedGroups.map((g) => g.modifierGroupId));

    for (const mod of modRows) {
      if (!allowedGroupIds.has(mod.modifierGroupId)) {
        throw new AppError(
          400,
          "MODIFIER_NOT_LINKED",
          `Modifier "${mod.name}" is not available for ${row.name}.`,
        );
      }
      const inRange =
        mod.effectiveFrom <= asOf && (mod.effectiveTo === null || asOf < mod.effectiveTo);
      if (!mod.isActive || !inRange) {
        throw new AppError(
          409,
          "MODIFIER_UNAVAILABLE",
          `Modifier "${mod.name}" is not active on ${asOf}.`,
        );
      }
      chosenModifiers.push({
        modifierId: mod.id,
        name: mod.name,
        kind: mod.kind as ModifierKind,
        priceDeltaPaise: mod.priceDeltaPaise,
      });
    }
  }

  const modDeltaSum = chosenModifiers.reduce((acc, m) => acc + m.priceDeltaPaise, 0n);

  return {
    productId: row.id,
    productName: row.name,
    sku: row.sku,
    taxCategoryId: row.taxCategoryId,
    station: row.station,
    requiresItemCompletion: row.requiresItemCompletion,
    basePricePaise: row.basePricePaise,
    variantId,
    variantName,
    variantPriceDeltaPaise,
    modifiers: chosenModifiers,
    unitTotalPaise: row.basePricePaise + variantPriceDeltaPaise + modDeltaSum,
  };
}
