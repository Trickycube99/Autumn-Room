import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import type { AuthenticatedUser } from "@/server/auth/session";
import { closeDatabase, getDb } from "@/server/db";
import { aggregatorOrders, users } from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";
import { createCategory, createProduct } from "@/server/services/menu";
import { getOrderDetail, listOrders } from "@/server/services/order-queries";
import { createOrder } from "@/server/services/orders";
import { addTaxRate, createTaxCategory } from "@/server/services/settings";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

describe("WP-08 aggregator manual-entry orders & DEC-22 cashier financials", () => {
  const tag = randomUUID().slice(0, 8).toUpperCase();
  const createdUserIds: string[] = [];
  let owner: AuthenticatedUser;
  let cashier: AuthenticatedUser;
  let kitchen: AuthenticatedUser;
  let dispatch: AuthenticatedUser;
  let productId = "";

  beforeAll(async () => {
    const db = getDb();
    const seeded = await seedIdentity(db);

    async function makeActor(
      label: string,
      roleKey: "owner" | "cashier" | "kitchen" | "dispatch",
    ): Promise<AuthenticatedUser> {
      const id = randomUUID();
      createdUserIds.push(id);
      const email = `wp08-${label}-${tag.toLowerCase()}@autumnroom.local`;
      await db.insert(users).values({
        id,
        businessId: DEFAULT_BUSINESS_ID,
        fullName: `WP08 ${label} ${tag}`,
        email,
        roleId: seeded.roleIds[roleKey],
      });
      return {
        id,
        businessId: DEFAULT_BUSINESS_ID,
        fullName: `WP08 ${label} ${tag}`,
        email,
        roleId: seeded.roleIds[roleKey],
        roleKey,
        roleName: roleKey,
        permissions: new Set(DEFAULT_ROLE_PERMISSIONS[roleKey]),
        isActive: true,
        onShift: true,
        lastSeenAt: null,
      };
    }

    owner = await makeActor("owner", "owner");
    cashier = await makeActor("cashier", "cashier");
    kitchen = await makeActor("kitchen", "kitchen");
    dispatch = await makeActor("dispatch", "dispatch");

    const taxCat = await createTaxCategory(db, owner, {
      code: `WP08_TAX_${tag}`,
      name: `WP08 Tax ${tag}`,
    });
    await addTaxRate(db, owner, {
      taxCategoryId: taxCat.id,
      component: "CGST",
      rateBps: 250,
      effectiveFrom: "2020-01-01",
      effectiveTo: null,
    });
    await addTaxRate(db, owner, {
      taxCategoryId: taxCat.id,
      component: "SGST",
      rateBps: 250,
      effectiveFrom: "2020-01-01",
      effectiveTo: null,
    });

    const cat = await createCategory(db, owner, { name: `WP08 Cat ${tag}` });
    const prod = await createProduct(db, owner, {
      name: `WP08 Biryani ${tag}`,
      sku: `WP08-BIR-${tag}`,
      categoryId: cat.id,
      basePricePaise: 40000n,
      taxCategoryId: taxCat.id,
      station: "HOT",
      isAvailable: true,
    });
    productId = prod.id;
  });

  afterAll(async () => {
    const db = getDb();
    for (const id of createdUserIds) {
      await db
        .update(users)
        .set({ isActive: false, deactivatedAt: new Date() })
        .where(eq(users.id, id));
    }
    await closeDatabase();
  });

  it("stores exact commission (18% of ₹420 = 7560 paise), rejects duplicate (channel, ref) via DB constraint with link metadata, and allows same ref on other channel", async () => {
    const db = getDb();
    const sharedRef = `ZOM-REF-${tag}`;

    const { body: zomatoOrder } = await createOrder(
      db,
      {
        channel: "ZOMATO",
        fulfilment: "PICKUP",
        customerName: `Zomato Guest ${tag}`,
        aggregator: {
          aggregatorOrderRef: sharedRef,
          aggregatorReportedTotalPaise: 42000n,
          commissionPercent: "18",
          settlementStatus: "PENDING",
        },
        items: [{ productId, quantity: 1 }],
      },
      cashier,
      `wp08-zom-1-${tag}`,
    );

    const [aggRow] = await db
      .select()
      .from(aggregatorOrders)
      .where(eq(aggregatorOrders.orderId, zomatoOrder.id));
    expect(aggRow).toBeDefined();
    expect(aggRow?.aggregatorOrderRef).toBe(sharedRef);
    expect(aggRow?.aggregatorReportedTotalPaise).toBe(42000n);
    expect(aggRow?.commissionBps).toBe(1800);
    expect(aggRow?.commissionPaise).toBe(7560n);
    expect(aggRow?.settlementStatus).toBe("PENDING");
    expect(aggRow?.createdByManual).toBe(true);

    // Duplicate on same channel fails via DB unique constraint and returns existingOrder metadata
    await expect(
      createOrder(
        db,
        {
          channel: "ZOMATO",
          fulfilment: "PICKUP",
          aggregator: { aggregatorOrderRef: sharedRef },
          items: [{ productId, quantity: 1 }],
        },
        cashier,
        `wp08-zom-dup-${tag}`,
      ),
    ).rejects.toMatchObject({
      status: 409,
      code: "DUPLICATE_EXTERNAL_REFERENCE",
      metadata: {
        existingOrder: {
          id: zomatoOrder.id,
          orderNumber: zomatoOrder.orderNumber,
        },
      },
    });

    // Same reference string on SWIGGY succeeds with explicit amount commission
    const { body: swiggyOrder } = await createOrder(
      db,
      {
        channel: "SWIGGY",
        fulfilment: "PICKUP",
        aggregator: {
          aggregatorOrderRef: sharedRef,
          aggregatorReportedTotalPaise: 42000n,
          commissionPaise: 6500n,
          settlementStatus: "SETTLED",
        },
        items: [{ productId, quantity: 1 }],
      },
      cashier,
      `wp08-swg-1-${tag}`,
    );
    const [swgRow] = await db
      .select()
      .from(aggregatorOrders)
      .where(eq(aggregatorOrders.orderId, swiggyOrder.id));
    expect(swgRow?.commissionPaise).toBe(6500n);
    expect(swgRow?.commissionBps).toBeNull();
    expect(swgRow?.settlementStatus).toBe("SETTLED");

    // DEC-22: Cashier sees totals, paymentState, and aggregator financials in list and detail
    const cashierList = await listOrders(db, cashier, { q: sharedRef });
    expect(cashierList.canViewFinancial).toBe(true);
    const cRow = cashierList.orders.find((o) => o.id === zomatoOrder.id)!;
    expect(cRow.totalPaise).toBe(zomatoOrder.totalPaise);
    expect(cRow.aggregatorRef).toBe(sharedRef);

    const cashierDetail = await getOrderDetail(db, cashier, zomatoOrder.id);
    expect(cashierDetail.canViewFinancial).toBe(true);
    expect(cashierDetail.totalPaise).toBe(zomatoOrder.totalPaise);
    expect(cashierDetail.commissionPaise).toBe("7560");
    expect(cashierDetail.commissionBps).toBe(1800);

    // Kitchen and Dispatch still CANNOT see totals or paymentState
    const kitchenDetail = await getOrderDetail(db, kitchen, zomatoOrder.id);
    expect("totalPaise" in kitchenDetail).toBe(false);
    expect("paymentState" in kitchenDetail).toBe(false);
    expect("commissionPaise" in kitchenDetail).toBe(false);

    const dispatchDetail = await getOrderDetail(db, dispatch, zomatoOrder.id);
    expect("totalPaise" in dispatchDetail).toBe(false);
    expect("paymentState" in dispatchDetail).toBe(false);
    expect("commissionPaise" in dispatchDetail).toBe(false);
  });

  it("blocks Kitchen and Dispatch from creating aggregator orders (403)", async () => {
    const db = getDb();
    await expect(
      createOrder(
        db,
        {
          channel: "ZOMATO",
          fulfilment: "PICKUP",
          aggregator: { aggregatorOrderRef: `KITCHEN-DENY-${tag}` },
          items: [{ productId, quantity: 1 }],
        },
        kitchen,
        `wp08-k-deny-${tag}`,
      ),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

    await expect(
      createOrder(
        db,
        {
          channel: "SWIGGY",
          fulfilment: "PICKUP",
          aggregator: { aggregatorOrderRef: `DISPATCH-DENY-${tag}` },
          items: [{ productId, quantity: 1 }],
        },
        dispatch,
        `wp08-d-deny-${tag}`,
      ),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
  });
});
