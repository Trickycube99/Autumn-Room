import { and, asc, eq, isNull, lte, or, gt } from "drizzle-orm";
import { toIstDateString } from "@/lib/ist";
import { requirePermission, type AuthenticatedUser } from "@/server/auth/session";
import type { Database } from "@/server/db";
import {
  businessSettings,
  categories,
  deliveryAreas,
  modifierGroups,
  modifiers,
  productModifierGroups,
  products,
  productVariants,
  taxCategories,
  taxRates,
} from "@/server/db/schema";

export interface OrderEntryProduct {
  id: string;
  categoryId: string;
  categoryName: string;
  sku: string;
  name: string;
  description: string | null;
  basePricePaise: string;
  taxCategoryId: string;
  variants: Array<{
    id: string;
    name: string;
    priceDeltaPaise: string;
  }>;
  modifierGroupIds: string[];
}

export interface OrderEntryModifierGroup {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  modifiers: Array<{
    id: string;
    name: string;
    kind: "ADD_ON" | "REMOVE" | "PREP_NOTE";
    priceDeltaPaise: string;
  }>;
}

export interface OrderEntryTaxCategory {
  id: string;
  code: string;
  name: string;
  rates: Array<{
    component: string;
    rateBps: number;
    effectiveFrom: string;
    effectiveTo: string | null;
  }>;
}

export interface OrderEntryCatalog {
  categories: Array<{ id: string; name: string }>;
  products: OrderEntryProduct[];
  modifierGroups: OrderEntryModifierGroup[];
  taxCategories: OrderEntryTaxCategory[];
  deliveryAreas: Array<{ id: string; name: string; deliveryFeePaise: string }>;
  settings: {
    defaultSource: string;
    maxDiscountPercent: string;
  };
  orderDateIst: string;
}

/**
 * Loads active, available catalog data for manual order entry (WP-06).
 * Guarded by `order.create` (Cashier holds `order.create` without `menu.view`).
 * Unavailable and deactivated products are excluded here and ALSO rejected
 * server-side by WP-03 `assertProductAvailableForOrder`.
 */
export async function getOrderEntryCatalog(
  db: Database,
  actor: AuthenticatedUser,
  asOfDate: Date = new Date(),
): Promise<OrderEntryCatalog> {
  requirePermission(actor, "order.create");
  const todayIst = toIstDateString(asOfDate);

  const [catRows, prodRows, variantRows, linkRows, groupRows, modRows, taxCatRows, taxRateRows, areaRows, [settingsRow]] =
    await Promise.all([
      db
        .select({ id: categories.id, name: categories.name })
        .from(categories)
        .where(and(eq(categories.businessId, actor.businessId), eq(categories.isActive, true)))
        .orderBy(asc(categories.sortOrder), asc(categories.name)),
      db
        .select({
          id: products.id,
          categoryId: products.categoryId,
          categoryName: categories.name,
          sku: products.sku,
          name: products.name,
          description: products.description,
          basePricePaise: products.basePricePaise,
          taxCategoryId: products.taxCategoryId,
        })
        .from(products)
        .innerJoin(categories, eq(categories.id, products.categoryId))
        .where(
          and(
            eq(products.businessId, actor.businessId),
            eq(products.isActive, true),
            eq(products.isAvailable, true),
            eq(categories.isActive, true),
          ),
        )
        .orderBy(asc(categories.sortOrder), asc(products.name)),
      db
        .select({
          id: productVariants.id,
          productId: productVariants.productId,
          name: productVariants.name,
          priceDeltaPaise: productVariants.priceDeltaPaise,
        })
        .from(productVariants)
        .innerJoin(products, eq(products.id, productVariants.productId))
        .where(
          and(eq(products.businessId, actor.businessId), eq(productVariants.isActive, true)),
        )
        .orderBy(asc(productVariants.sortOrder), asc(productVariants.name)),
      db
        .select({
          productId: productModifierGroups.productId,
          modifierGroupId: productModifierGroups.modifierGroupId,
        })
        .from(productModifierGroups)
        .innerJoin(products, eq(products.id, productModifierGroups.productId))
        .where(eq(products.businessId, actor.businessId))
        .orderBy(asc(productModifierGroups.sortOrder)),
      db
        .select()
        .from(modifierGroups)
        .where(eq(modifierGroups.businessId, actor.businessId))
        .orderBy(asc(modifierGroups.name)),
      db
        .select({
          id: modifiers.id,
          modifierGroupId: modifiers.modifierGroupId,
          name: modifiers.name,
          kind: modifiers.kind,
          priceDeltaPaise: modifiers.priceDeltaPaise,
        })
        .from(modifiers)
        .innerJoin(modifierGroups, eq(modifierGroups.id, modifiers.modifierGroupId))
        .where(
          and(
            eq(modifierGroups.businessId, actor.businessId),
            eq(modifiers.isActive, true),
            lte(modifiers.effectiveFrom, todayIst),
            or(isNull(modifiers.effectiveTo), gt(modifiers.effectiveTo, todayIst)),
          ),
        )
        .orderBy(asc(modifiers.name)),
      db
        .select({ id: taxCategories.id, code: taxCategories.code, name: taxCategories.name })
        .from(taxCategories)
        .where(eq(taxCategories.businessId, actor.businessId))
        .orderBy(asc(taxCategories.code)),
      db
        .select({
          taxCategoryId: taxRates.taxCategoryId,
          component: taxRates.component,
          rateBps: taxRates.rateBps,
          effectiveFrom: taxRates.effectiveFrom,
          effectiveTo: taxRates.effectiveTo,
        })
        .from(taxRates)
        .innerJoin(taxCategories, eq(taxCategories.id, taxRates.taxCategoryId))
        .where(eq(taxCategories.businessId, actor.businessId))
        .orderBy(asc(taxRates.component), asc(taxRates.effectiveFrom)),
      db
        .select({
          id: deliveryAreas.id,
          name: deliveryAreas.name,
          deliveryFeePaise: deliveryAreas.deliveryFeePaise,
        })
        .from(deliveryAreas)
        .where(and(eq(deliveryAreas.businessId, actor.businessId), eq(deliveryAreas.isActive, true)))
        .orderBy(asc(deliveryAreas.name)),
      db
        .select({
          defaultSource: businessSettings.defaultSource,
          maxDiscountPercent: businessSettings.maxDiscountPercent,
        })
        .from(businessSettings)
        .where(eq(businessSettings.businessId, actor.businessId))
        .limit(1),
    ]);

  const variantsByProduct = new Map<string, OrderEntryProduct["variants"]>();
  for (const v of variantRows) {
    const list = variantsByProduct.get(v.productId) ?? [];
    list.push({ id: v.id, name: v.name, priceDeltaPaise: v.priceDeltaPaise.toString() });
    variantsByProduct.set(v.productId, list);
  }

  const linksByProduct = new Map<string, string[]>();
  for (const l of linkRows) {
    const list = linksByProduct.get(l.productId) ?? [];
    list.push(l.modifierGroupId);
    linksByProduct.set(l.productId, list);
  }

  const modsByGroup = new Map<string, OrderEntryModifierGroup["modifiers"]>();
  for (const m of modRows) {
    const list = modsByGroup.get(m.modifierGroupId) ?? [];
    list.push({
      id: m.id,
      name: m.name,
      kind: m.kind as "ADD_ON" | "REMOVE" | "PREP_NOTE",
      priceDeltaPaise: m.priceDeltaPaise.toString(),
    });
    modsByGroup.set(m.modifierGroupId, list);
  }

  const ratesByTaxCat = new Map<string, OrderEntryTaxCategory["rates"]>();
  for (const r of taxRateRows) {
    const list = ratesByTaxCat.get(r.taxCategoryId) ?? [];
    list.push({
      component: r.component,
      rateBps: r.rateBps,
      effectiveFrom: r.effectiveFrom,
      effectiveTo: r.effectiveTo,
    });
    ratesByTaxCat.set(r.taxCategoryId, list);
  }

  return {
    categories: catRows,
    products: prodRows.map((p) => ({
      ...p,
      basePricePaise: p.basePricePaise.toString(),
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
    taxCategories: taxCatRows.map((c) => ({
      ...c,
      rates: ratesByTaxCat.get(c.id) ?? [],
    })),
    deliveryAreas: areaRows.map((a) => ({
      id: a.id,
      name: a.name,
      deliveryFeePaise: a.deliveryFeePaise.toString(),
    })),
    settings: {
      defaultSource: settingsRow?.defaultSource ?? "WALK_IN",
      maxDiscountPercent: settingsRow?.maxDiscountPercent ?? "10.00",
    },
    orderDateIst: todayIst,
  };
}
