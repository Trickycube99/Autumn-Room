import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import type { AuthenticatedUser } from "@/server/auth/session";
import { closeDatabase, getDb } from "@/server/db";
import {
  auditLogs,
  categories,
  modifierGroups,
  modifiers,
  productModifierGroups,
  products,
  productVariants,
  taxCategories,
  users,
} from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";
import {
  assertProductAvailableForOrder,
  changeModifierPrice,
  createCategory,
  createModifier,
  createModifierGroup,
  createProduct,
  createVariant,
  getMenuSnapshot,
  setProductModifierGroups,
  updateCategory,
  updateProduct,
} from "@/server/services/menu";
import { createTaxCategory } from "@/server/services/settings";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

const describeDb = process.env.DATABASE_URL ? describe : describe.skip;

describeDb("WP-03 DB integration: menu, SKU uniqueness, availability, versioning, RBAC", () => {
  const suffix = randomUUID().slice(0, 8).toUpperCase();
  let owner: AuthenticatedUser;
  let manager: AuthenticatedUser;
  let cashier: AuthenticatedUser;
  let taxCategoryId = "";
  let categoryId = "";
  const createdProductIds: string[] = [];
  const createdGroupIds: string[] = [];
  const createdCategoryIds: string[] = [];

  beforeAll(async () => {
    const db = getDb();
    const seeded = await seedIdentity(db);

    const makeActor = async (roleKey: "owner" | "manager" | "cashier") => {
      const id = randomUUID();
      const email = `wp03-${roleKey}-${suffix.toLowerCase()}@autumnroom.local`;
      await db.insert(users).values({
        id,
        businessId: DEFAULT_BUSINESS_ID,
        fullName: `WP03 ${roleKey}`,
        email,
        roleId: seeded.roleIds[roleKey],
      });
      return {
        id,
        businessId: DEFAULT_BUSINESS_ID,
        fullName: `WP03 ${roleKey}`,
        email,
        roleId: seeded.roleIds[roleKey],
        roleKey,
        roleName: roleKey,
        permissions: new Set(DEFAULT_ROLE_PERMISSIONS[roleKey]),
        isActive: true,
        onShift: true,
        lastSeenAt: null,
      } satisfies AuthenticatedUser;
    };

    owner = await makeActor("owner");
    manager = await makeActor("manager");
    cashier = await makeActor("cashier");

    const taxCat = await createTaxCategory(db, owner, {
      code: `MENU_TAX_${suffix}`,
      name: "Menu Test Tax",
    });
    taxCategoryId = taxCat.id;

    const cat = await createCategory(db, manager, {
      name: `Burgers ${suffix}`,
      sortOrder: 1,
    });
    categoryId = cat.id;
    createdCategoryIds.push(cat.id);
  });

  afterAll(async () => {
    const db = getDb();
    for (const pid of createdProductIds) {
      await db.delete(productModifierGroups).where(eq(productModifierGroups.productId, pid));
      await db.delete(productVariants).where(eq(productVariants.productId, pid));
      await db.delete(products).where(eq(products.id, pid));
    }
    for (const gid of createdGroupIds) {
      await db.delete(modifiers).where(eq(modifiers.modifierGroupId, gid));
      await db.delete(modifierGroups).where(eq(modifierGroups.id, gid));
    }
    for (const cid of createdCategoryIds) {
      await db.delete(categories).where(eq(categories.id, cid));
    }
    if (taxCategoryId) {
      await db.delete(taxCategories).where(eq(taxCategories.id, taxCategoryId));
    }
    await closeDatabase();
  });

  it("rejects duplicate SKU in the same business with a readable 409 error", async () => {
    const db = getDb();
    const sku = `SKU-${suffix}-DUP`;

    const first = await createProduct(db, manager, {
      categoryId,
      taxCategoryId,
      sku,
      name: "Classic Burger",
      basePricePaise: 19900n,
    });
    createdProductIds.push(first.id);

    await expect(
      createProduct(db, owner, {
        categoryId,
        taxCategoryId,
        sku: sku.toLowerCase(),
        name: "Duplicate Burger",
        basePricePaise: 24900n,
      }),
    ).rejects.toMatchObject({ status: 409, code: "PRODUCT_DUPLICATE_SKU" });
  });

  it("blocks unavailable and deactivated products via assertProductAvailableForOrder", async () => {
    const db = getDb();
    const prod = await createProduct(db, manager, {
      categoryId,
      taxCategoryId,
      sku: `SKU-${suffix}-AVAIL`,
      name: "Smoked Paneer Burger",
      basePricePaise: 24900n,
      isAvailable: true,
    });
    createdProductIds.push(prod.id);

    const okSnap = await assertProductAvailableForOrder(db, {
      businessId: DEFAULT_BUSINESS_ID,
      productId: prod.id,
    });
    expect(okSnap.unitTotalPaise).toBe(24900n);

    // Temporarily unavailable -> rejected server-side
    await updateProduct(db, manager, prod.id, { isAvailable: false });
    await expect(
      assertProductAvailableForOrder(db, {
        businessId: DEFAULT_BUSINESS_ID,
        productId: prod.id,
      }),
    ).rejects.toMatchObject({ status: 409, code: "PRODUCT_UNAVAILABLE" });

    // Re-enable availability, then deactivate -> rejected server-side and hidden from active list
    await updateProduct(db, manager, prod.id, { isAvailable: true, isActive: false });
    await expect(
      assertProductAvailableForOrder(db, {
        businessId: DEFAULT_BUSINESS_ID,
        productId: prod.id,
      }),
    ).rejects.toMatchObject({ status: 409, code: "PRODUCT_INACTIVE" });

    const activeOnly = await getMenuSnapshot(db, manager, { includeInactive: false });
    expect(activeOnly.products.some((p) => p.id === prod.id)).toBe(false);

    const withHistory = await getMenuSnapshot(db, manager, { includeInactive: true });
    expect(withHistory.products.some((p) => p.id === prod.id)).toBe(true);

    // Deactivating the category also blocks ordering
    const tempCat = await createCategory(db, manager, { name: `TempCat ${suffix}` });
    createdCategoryIds.push(tempCat.id);
    const tempProd = await createProduct(db, manager, {
      categoryId: tempCat.id,
      taxCategoryId,
      sku: `SKU-${suffix}-CAT`,
      name: "Cat Blocked Item",
      basePricePaise: 10000n,
    });
    createdProductIds.push(tempProd.id);
    await updateCategory(db, manager, tempCat.id, { isActive: false });
    await expect(
      assertProductAvailableForOrder(db, {
        businessId: DEFAULT_BUSINESS_ID,
        productId: tempProd.id,
      }),
    ).rejects.toMatchObject({ status: 409, code: "PRODUCT_INACTIVE" });
  });

  it("keeps order line snapshot unchanged after product and versioned modifier price changes", async () => {
    const db = getDb();
    const prod = await createProduct(db, manager, {
      categoryId,
      taxCategoryId,
      sku: `SKU-${suffix}-SNAP`,
      name: "Truffle Burger",
      basePricePaise: 30000n,
    });
    createdProductIds.push(prod.id);

    const variant = await createVariant(db, manager, {
      productId: prod.id,
      name: "Double Patty",
      priceDeltaPaise: 8000n,
    });

    const group = await createModifierGroup(db, manager, {
      name: `Add-ons ${suffix}`,
      minSelect: 0,
      maxSelect: 2,
    });
    createdGroupIds.push(group.id);
    await setProductModifierGroups(db, manager, prod.id, [group.id]);

    const modV1 = await createModifier(db, manager, {
      modifierGroupId: group.id,
      name: "Extra Cheese",
      kind: "ADD_ON",
      priceDeltaPaise: 3000n,
      effectiveFrom: "2026-04-01",
    });

    // Simulate WP-05 order line snapshot captured on 2026-05-01
    const orderLineSnapshot = await assertProductAvailableForOrder(db, {
      businessId: DEFAULT_BUSINESS_ID,
      productId: prod.id,
      variantId: variant.id,
      modifierIds: [modV1.id],
      asOfDate: "2026-05-01",
    });
    expect(orderLineSnapshot.unitTotalPaise).toBe(41000n); // 300 + 80 + 30

    // Change product price and create modifier v2 effective 2026-06-01
    await updateProduct(db, manager, prod.id, {
      basePricePaise: 35000n,
      reason: "Ingredient cost update",
    });
    const modV2 = await changeModifierPrice(db, manager, modV1.id, {
      priceDeltaPaise: 4500n,
      effectiveFrom: "2026-06-01",
      reason: "Cheese revision",
    });

    expect(modV2.version).toBe(2);
    expect(modV2.logicalId).toBe(modV1.logicalId);
    expect(modV2.priceDeltaPaise).toBe(4500n);

    // Earlier captured snapshot stays at original paise
    expect(orderLineSnapshot.basePricePaise).toBe(30000n);
    expect(orderLineSnapshot.modifiers[0]?.priceDeltaPaise).toBe(3000n);
    expect(orderLineSnapshot.unitTotalPaise).toBe(41000n);

    // New orders on 2026-06-01 use the updated price & modifier v2; v1 is rejected on 2026-06-01
    const futureSnap = await assertProductAvailableForOrder(db, {
      businessId: DEFAULT_BUSINESS_ID,
      productId: prod.id,
      variantId: variant.id,
      modifierIds: [modV2.id],
      asOfDate: "2026-06-01",
    });
    expect(futureSnap.unitTotalPaise).toBe(47500n); // 350 + 80 + 45

    await expect(
      assertProductAvailableForOrder(db, {
        businessId: DEFAULT_BUSINESS_ID,
        productId: prod.id,
        modifierIds: [modV1.id],
        asOfDate: "2026-06-01",
      }),
    ).rejects.toMatchObject({ status: 409, code: "MODIFIER_UNAVAILABLE" });

    // Verify audit logs recorded both price changes with before/after JSON
    const [prodAudit] = await db
      .select()
      .from(auditLogs)
      .where(
        and(eq(auditLogs.entityId, prod.id), eq(auditLogs.action, "menu.product_price_changed")),
      )
      .orderBy(desc(auditLogs.id))
      .limit(1);
    expect((prodAudit?.beforeJson as { basePricePaise?: string })?.basePricePaise).toBe("30000");
    expect((prodAudit?.afterJson as { basePricePaise?: string })?.basePricePaise).toBe("35000");

    const [modAudit] = await db
      .select()
      .from(auditLogs)
      .where(
        and(eq(auditLogs.entityId, modV2.id), eq(auditLogs.action, "menu.modifier_price_changed")),
      )
      .orderBy(desc(auditLogs.id))
      .limit(1);
    expect((modAudit?.beforeJson as { priceDeltaPaise?: string })?.priceDeltaPaise).toBe("3000");
    expect((modAudit?.afterJson as { priceDeltaPaise?: string })?.priceDeltaPaise).toBe("4500");
  });

  it("blocks cashier from editing menu/prices and allows manager", async () => {
    const db = getDb();
    const prod = await createProduct(db, manager, {
      categoryId,
      taxCategoryId,
      sku: `SKU-${suffix}-RBAC`,
      name: "RBAC Fries",
      basePricePaise: 12000n,
    });
    createdProductIds.push(prod.id);

    await expect(
      updateProduct(db, cashier, prod.id, { basePricePaise: 100n }),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

    await expect(getMenuSnapshot(db, cashier)).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    });

    const updated = await updateProduct(db, manager, prod.id, { basePricePaise: 13500n });
    expect(updated?.basePricePaise).toBe(13500n);
  });
});
