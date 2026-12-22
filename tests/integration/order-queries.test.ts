import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ORDER_STATUSES, type OrderStatus } from "@/lib/order-state";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import type { AuthenticatedUser } from "@/server/auth/session";
import { closeDatabase, getDb } from "@/server/db";
import { aggregatorOrders, orders, orderTargets, users } from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";
import { createCategory, createProduct } from "@/server/services/menu";
import { getOrderDetail, listOrders } from "@/server/services/order-queries";
import { createOrder, transitionOrder } from "@/server/services/orders";
import { addTaxRate, createTaxCategory } from "@/server/services/settings";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

describe("WP-07 unified order queue & detail queries (v_order_list)", () => {
  const tag = randomUUID().slice(0, 8).toUpperCase();
  const createdUserIds: string[] = [];
  const phoneDigits = `94${String(Math.floor(10000000 + Math.random() * 89999999))}`;
  const phoneE164 = `+91${phoneDigits}`;
  const aggRef = `ZOM-${tag}`;
  const customerName = `Kavita WP07 ${tag}`;

  let owner: AuthenticatedUser;
  let manager: AuthenticatedUser;
  let kitchen: AuthenticatedUser;
  let dispatch: AuthenticatedUser;
  let productId = "";
  let deliveryOrderId = "";
  let pickupOrderId = "";
  let overdueOrderId = "";
  let istBoundaryOrderId = "";
  let aggOrderId = "";

  beforeAll(async () => {
    const db = getDb();
    const seeded = await seedIdentity(db);

    async function makeActor(
      label: string,
      roleKey: "owner" | "manager" | "cashier" | "kitchen" | "dispatch",
    ): Promise<AuthenticatedUser> {
      const id = randomUUID();
      createdUserIds.push(id);
      const email = `wp07-${label}-${tag.toLowerCase()}@autumnroom.local`;
      await db.insert(users).values({
        id,
        businessId: DEFAULT_BUSINESS_ID,
        fullName: `WP07 ${label} ${tag}`,
        email,
        roleId: seeded.roleIds[roleKey],
      });
      return {
        id,
        businessId: DEFAULT_BUSINESS_ID,
        fullName: `WP07 ${label} ${tag}`,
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
    manager = await makeActor("manager", "manager");
    kitchen = await makeActor("kitchen", "kitchen");
    dispatch = await makeActor("dispatch", "dispatch");

    const taxCat = await createTaxCategory(db, owner, {
      code: `WP07_TAX_${tag}`,
      name: `WP07 Tax ${tag}`,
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

    const cat = await createCategory(db, owner, { name: `WP07 Cat ${tag}` });
    await db.insert(orderTargets).values({
      businessId: DEFAULT_BUSINESS_ID,
      categoryId: cat.id,
      targetMinutes: 10,
    });

    const prod = await createProduct(db, owner, {
      name: `WP07 Bowl ${tag}`,
      sku: `WP07-BOWL-${tag}`,
      categoryId: cat.id,
      basePricePaise: 25000n,
      taxCategoryId: taxCat.id,
      station: "HOT",
      isAvailable: true,
    });
    productId = prod.id;

    // 1. Delivery phone order transitioned NEW -> ACCEPTED -> PREPARING -> READY (timeline test)
    const { body: o1 } = await createOrder(
      db,
      {
        channel: "PHONE",
        fulfilment: "DELIVERY",
        customerName,
        customerPhone: `${phoneDigits.slice(0, 5)} ${phoneDigits.slice(5)}`,
        deliveryAddress: "14 Autumn Lane, Indiranagar",
        deliveryFeePaise: 4000n,
        paymentState: "PAID",
        items: [{ productId, quantity: 2, notes: "Less spicy" }],
      },
      owner,
      `wp07-o1-${tag}`,
    );
    deliveryOrderId = o1.id;
    await transitionOrder(db, deliveryOrderId, "ACCEPTED", kitchen);
    await transitionOrder(db, deliveryOrderId, "PREPARING", kitchen);
    await transitionOrder(db, deliveryOrderId, "READY", kitchen);

    // 2. Pickup WhatsApp order (NEW) — used for Dispatch masking check
    const { body: o2 } = await createOrder(
      db,
      {
        channel: "WHATSAPP",
        fulfilment: "PICKUP",
        customerName,
        customerPhone: phoneDigits,
        items: [{ productId, quantity: 1 }],
      },
      owner,
      `wp07-o2-${tag}`,
    );
    pickupOrderId = o2.id;

    // 3. Overdue NEW order (received 25 mins ago against 10 min target)
    const { body: o3 } = await createOrder(
      db,
      {
        channel: "WALK_IN",
        fulfilment: "PICKUP",
        customerName: `Overdue ${tag}`,
        items: [{ productId, quantity: 3 }],
      },
      owner,
      `wp07-o3-${tag}`,
    );
    overdueOrderId = o3.id;
    await db
      .update(orders)
      .set({ receivedAt: new Date(Date.now() - 25 * 60 * 1000) })
      .where(eq(orders.id, overdueOrderId));

    // 4. Aggregator order (ZOMATO) with external reference
    const { body: o4 } = await createOrder(
      db,
      {
        channel: "ZOMATO",
        externalReference: aggRef,
        fulfilment: "DELIVERY",
        customerName: `Agg ${tag}`,
        deliveryAddress: "Partner Pickup",
        items: [{ productId, quantity: 1 }],
      },
      owner,
      `wp07-o4-${tag}`,
    );
    aggOrderId = o4.id;
    await db.insert(aggregatorOrders).values({
      orderId: aggOrderId,
      channel: "ZOMATO",
      aggregatorOrderRef: aggRef,
      aggregatorReportedTotalPaise: 26250n,
    });
    await transitionOrder(db, aggOrderId, "CANCELLED", manager, "Customer cancelled");

    // 5. IST boundary order: 2026-06-15T19:00:00Z == 2026-06-16 00:30 IST
    const { body: o5 } = await createOrder(
      db,
      {
        channel: "OTHER",
        fulfilment: "PICKUP",
        customerName: `IST ${tag}`,
        items: [{ productId, quantity: 1 }],
      },
      owner,
      `wp07-o5-${tag}`,
    );
    istBoundaryOrderId = o5.id;
    await db
      .update(orders)
      .set({ receivedAt: new Date("2026-06-15T19:00:00.000Z") })
      .where(eq(orders.id, istBoundaryOrderId));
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

  it("matches ORD-09 filter counts to exact result counts for every status tab", async () => {
    const db = getDb();
    const allRes = await listOrders(db, owner, { q: tag, limit: 500 });
    expect(allRes.totalCount).toBe(allRes.orders.length);
    expect(allRes.statusCounts.ALL).toBe(allRes.orders.length);

    let sumTabs = 0;
    for (const status of ORDER_STATUSES) {
      const tabRes = await listOrders(db, owner, { q: tag, status, limit: 500 });
      expect(tabRes.orders.length).toBe(allRes.statusCounts[status]);
      expect(tabRes.statusCounts[status]).toBe(allRes.statusCounts[status]);
      sumTabs += allRes.statusCounts[status];
    }
    expect(sumTabs).toBe(allRes.statusCounts.ALL);

    // Also verify ORD-09 with a channel filter applied
    const phoneOnly = await listOrders(db, owner, { channel: "PHONE", limit: 500 });
    for (const status of ["NEW", "READY", "CANCELLED"] as OrderStatus[]) {
      const tab = await listOrders(db, owner, { channel: "PHONE", status, limit: 500 });
      expect(tab.orders.length).toBe(phoneOnly.statusCounts[status]);
    }
  });

  it("supports phone search across all WP-04 normalized formats and aggregator refs", async () => {
    const db = getDb();
    const variants = [
      phoneDigits,
      `${phoneDigits.slice(0, 5)} ${phoneDigits.slice(5)}`,
      `+91 ${phoneDigits.slice(0, 5)} ${phoneDigits.slice(5)}`,
      `0${phoneDigits}`,
      `91${phoneDigits}`,
    ];

    for (const v of variants) {
      const res = await listOrders(db, owner, { q: v });
      const ids = res.orders.map((o) => o.id);
      expect(ids).toContain(deliveryOrderId);
      expect(ids).toContain(pickupOrderId);
    }

    const byAggRef = await listOrders(db, owner, { q: aggRef });
    expect(byAggRef.orders.map((o) => o.id)).toEqual([aggOrderId]);
  });

  it("filters dates by Asia/Kolkata (IST) boundary", async () => {
    const db = getDb();
    const onIst16 = await listOrders(db, owner, {
      dateFrom: "2026-06-16",
      dateTo: "2026-06-16",
      q: `IST ${tag}`,
    });
    expect(onIst16.orders.map((o) => o.id)).toContain(istBoundaryOrderId);

    const onIst15 = await listOrders(db, owner, {
      dateFrom: "2026-06-15",
      dateTo: "2026-06-15",
      q: `IST ${tag}`,
    });
    expect(onIst15.orders.map((o) => o.id)).not.toContain(istBoundaryOrderId);
  });

  it("computes item_count sum, overdue flag from order_targets, and chronological timeline", async () => {
    const db = getDb();
    const overdueRes = await listOrders(db, owner, { q: `Overdue ${tag}` });
    const overdueRow = overdueRes.orders.find((o) => o.id === overdueOrderId);
    expect(overdueRow).toBeDefined();
    expect(overdueRow?.itemCount).toBe(3);
    expect(overdueRow?.targetMinutes).toBe(10);
    expect(overdueRow?.ageMinutes).toBeGreaterThanOrEqual(24);
    expect(overdueRow?.isOverdue).toBe(true);

    const detail = await getOrderDetail(db, owner, deliveryOrderId);
    expect(detail.timeline.map((ev) => ev.toStatus)).toEqual([
      "NEW",
      "ACCEPTED",
      "PREPARING",
      "READY",
    ]);
    // Verify chronological ordering strictly non-decreasing
    for (let i = 1; i < detail.timeline.length; i += 1) {
      const prev = new Date(detail.timeline[i - 1]!.createdAt).getTime();
      const curr = new Date(detail.timeline[i]!.createdAt).getTime();
      expect(curr).toBeGreaterThanOrEqual(prev);
    }

    // Cancelled order carries audit history for Owner/Manager
    const cancelledDetail = await getOrderDetail(db, manager, aggOrderId);
    expect(cancelledDetail.auditHistory?.some((a) => a.action === "order.cancelled")).toBe(true);
  });

  it("redacts totals, paymentState, phone, address, and audit for Kitchen and gates Dispatch to delivery only", async () => {
    const db = getDb();

    // Kitchen: MUST omit all financial, contact, and audit fields from response objects
    const kitchenList = await listOrders(db, kitchen, { q: customerName });
    expect(kitchenList.canViewFinancial).toBe(false);
    expect(kitchenList.canViewContact).toBe(false);
    const kRow = kitchenList.orders.find((o) => o.id === deliveryOrderId)!;
    expect(kRow).toBeDefined();
    expect("totalPaise" in kRow).toBe(false);
    expect("paymentState" in kRow).toBe(false);
    expect("customerPhone" in kRow).toBe(false);

    // Kitchen phone search must NOT act as an oracle
    const kitchenPhoneSearch = await listOrders(db, kitchen, { q: phoneE164 });
    expect(kitchenPhoneSearch.orders.length).toBe(0);

    const kitchenDetail = await getOrderDetail(db, kitchen, deliveryOrderId);
    expect("totalPaise" in kitchenDetail).toBe(false);
    expect("subtotalPaise" in kitchenDetail).toBe(false);
    expect("paymentState" in kitchenDetail).toBe(false);
    expect("customerPhone" in kitchenDetail).toBe(false);
    expect("deliveryAddress" in kitchenDetail).toBe(false);
    expect("auditHistory" in kitchenDetail).toBe(false);
    expect("unitPricePaise" in kitchenDetail.items[0]!).toBe(false);
    expect("lineSubtotalPaise" in kitchenDetail.items[0]!).toBe(false);

    // Dispatch: unmasked contact ONLY on DELIVERY, masked on PICKUP, NO financials
    const dispatchDelivery = await getOrderDetail(db, dispatch, deliveryOrderId);
    expect(dispatchDelivery.customerPhone).toBe(phoneE164);
    expect(dispatchDelivery.phoneMasked).toBe(false);
    expect(dispatchDelivery.deliveryAddress).toBe("14 Autumn Lane, Indiranagar");
    expect("totalPaise" in dispatchDelivery).toBe(false);
    expect("paymentState" in dispatchDelivery).toBe(false);

    const dispatchPickup = await getOrderDetail(db, dispatch, pickupOrderId);
    expect(dispatchPickup.phoneMasked).toBe(true);
    expect(dispatchPickup.customerPhone).toContain("X");
    expect(dispatchPickup.customerPhone?.endsWith(phoneDigits.slice(-4))).toBe(true);
    expect("totalPaise" in dispatchPickup).toBe(false);
  });
});
