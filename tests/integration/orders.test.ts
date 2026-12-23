import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { calculateOrderSummary } from "@/lib/order-pricing";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import type { AuthenticatedUser } from "@/server/auth/session";
import { closeDatabase, getDb } from "@/server/db";
import { auditLogs, orderItems, orders, orderStatusEvents, users } from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";
import { createCustomer, getCustomerProfile } from "@/server/services/customers";
import { markOrderItemPrepared } from "@/server/services/kds";
import { createCategory, createProduct, updateProduct } from "@/server/services/menu";
import { orderHooks } from "@/server/services/order-hooks";
import {
  createOrder,
  editOrder,
  requestOrderCorrection,
  transitionOrder,
} from "@/server/services/orders";
import { addTaxRate, createTaxCategory } from "@/server/services/settings";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

const describeDb = process.env.DATABASE_URL ? describe : describe.skip;

async function expectDbErrorMatching(promise: Promise<unknown>, pattern: RegExp) {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeDefined();
  const msg =
    caught instanceof Error
      ? `${caught.message} ${(caught as { cause?: { message?: string } }).cause?.message ?? ""}`
      : String(caught);
  expect(msg).toMatch(pattern);
}

describeDb("WP-05 DB integration: order core, state machine, concurrency, DEC-12", () => {
  const tag = randomUUID().slice(0, 8).toUpperCase();
  let owner: AuthenticatedUser;
  let manager: AuthenticatedUser;
  let cashier: AuthenticatedUser;
  let kitchen: AuthenticatedUser;
  let dispatch: AuthenticatedUser;
  let taxCategoryId = "";
  let categoryId = "";
  let availableProductId = "";
  let unavailableProductId = "";
  let customerId = "";

  beforeAll(async () => {
    const db = getDb();
    const seeded = await seedIdentity(db);

    const makeActor = async (roleKey: "owner" | "manager" | "cashier" | "kitchen" | "dispatch") => {
      const id = randomUUID();
      const email = `wp05-${roleKey}-${tag.toLowerCase()}@autumnroom.local`;
      await db.insert(users).values({
        id,
        businessId: DEFAULT_BUSINESS_ID,
        fullName: `WP05 ${roleKey}`,
        email,
        roleId: seeded.roleIds[roleKey],
      });
      return {
        id,
        businessId: DEFAULT_BUSINESS_ID,
        fullName: `WP05 ${roleKey}`,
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
    kitchen = await makeActor("kitchen");
    dispatch = await makeActor("dispatch");

    const taxCat = await createTaxCategory(db, owner, {
      code: `ORD_TAX_${tag}`,
      name: "Order Test Tax 5%",
    });
    taxCategoryId = taxCat.id;
    await addTaxRate(db, owner, {
      taxCategoryId,
      component: "CGST",
      rateBps: 250,
      effectiveFrom: "2020-01-01",
      effectiveTo: null,
    });
    await addTaxRate(db, owner, {
      taxCategoryId,
      component: "SGST",
      rateBps: 250,
      effectiveFrom: "2020-01-01",
      effectiveTo: null,
    });

    const cat = await createCategory(db, manager, { name: `Order Cat ${tag}` });
    categoryId = cat.id;

    const p1 = await createProduct(db, manager, {
      categoryId,
      taxCategoryId,
      sku: `ORD-${tag}-1`,
      name: "Autumn Wrap",
      basePricePaise: 20000n,
      station: "GRILL",
      requiresItemCompletion: true,
      isAvailable: true,
    });
    availableProductId = p1.id;

    const p2 = await createProduct(db, manager, {
      categoryId,
      taxCategoryId,
      sku: `ORD-${tag}-OUT`,
      name: "Sold Out Bowl",
      basePricePaise: 30000n,
      isAvailable: false,
    });
    unavailableProductId = p2.id;

    const cust = await createCustomer(db, cashier, {
      name: `Order Customer ${tag}`,
      phone: `94${String(Math.floor(10000000 + Math.random() * 89999999))}`,
    });
    customerId = cust.id;
  });

  afterAll(async () => {
    await closeDatabase();
  });

  it("rejects creating an order with an unavailable item and writes zero rows", async () => {
    const db = getDb();
    const beforeCount = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(orders)
      .where(eq(orders.createdBy, cashier.id));

    await expect(
      createOrder(
        db,
        {
          channel: "PHONE",
          fulfilment: "PICKUP",
          items: [{ productId: unavailableProductId, quantity: 1 }],
        },
        cashier,
        `soldout-${tag}`,
      ),
    ).rejects.toMatchObject({ status: 409, code: "PRODUCT_UNAVAILABLE" });

    const afterCount = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(orders)
      .where(eq(orders.createdBy, cashier.id));
    expect(afterCount[0]?.cnt).toBe(beforeCount[0]?.cnt);
  });

  it("creates one order on idempotent replay, populates AR-xxxx, tax, and customer history", async () => {
    const db = getDb();
    const key = `idem-order-${tag}`;
    const input = {
      channel: "PHONE" as const,
      customerId,
      fulfilment: "PICKUP" as const,
      items: [{ productId: availableProductId, quantity: 1 }],
    };

    const first = await createOrder(db, input, cashier, key);
    const second = await createOrder(db, input, cashier, key);

    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.body.id).toBe(first.body.id);
    expect(first.body.orderNumber).toMatch(/^AR-\d+$/);
    expect(Number(first.body.orderNumber.slice(3))).toBeGreaterThanOrEqual(1001);
    expect(first.body.subtotalPaise).toBe("20000");
    expect(first.body.taxPaise).toBe("1000"); // 2.5% CGST (500) + 2.5% SGST (500)
    expect(first.body.totalPaise).toBe("21000");

    // DEC-12 resolved: real customer order history query returns the order
    const profile = await getCustomerProfile(db, cashier, customerId);
    expect(profile.orderHistory.some((h) => h.orderId === first.body.id)).toBe(true);
  });

  it("fires onOrderAccepted once, allows all PRD 5.1 edges, and blocks invalid DB transitions", async () => {
    const db = getDb();
    const hookSpy = vi.spyOn(orderHooks, "onOrderAccepted");

    const { body: order } = await createOrder(
      db,
      {
        channel: "WHATSAPP",
        fulfilment: "DELIVERY",
        deliveryAddress: "12 Maple Street",
        paymentState: "PAID",
        items: [{ productId: availableProductId, quantity: 1 }],
      },
      cashier,
      `lifecycle-${tag}`,
    );

    const accepted = await transitionOrder(db, order.id, "ACCEPTED", kitchen);
    expect(accepted.status).toBe("ACCEPTED");
    expect(hookSpy).toHaveBeenCalledTimes(1);
    expect(hookSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        orderId: order.id,
        businessId: DEFAULT_BUSINESS_ID,
        actorUserId: kitchen.id,
      }),
    );
    hookSpy.mockRestore();

    const prep = await transitionOrder(db, order.id, "PREPARING", kitchen);
    expect(prep.status).toBe("PREPARING");

    // KDS-04 (WP-09): mark required item prepared before transitioning to READY
    const [reqLine] = await db
      .select({ id: orderItems.id })
      .from(orderItems)
      .where(eq(orderItems.orderId, order.id))
      .limit(1);
    await markOrderItemPrepared(db, kitchen, order.id, reqLine!.id, true);

    const ready = await transitionOrder(db, order.id, "READY", kitchen);
    expect(ready.status).toBe("READY");

    // Reopen READY -> PREPARING requires order.reopen + reason
    await expect(
      transitionOrder(db, order.id, "PREPARING", cashier, "wrong item"),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
    await expect(transitionOrder(db, order.id, "PREPARING", manager, "  ")).rejects.toMatchObject({
      status: 400,
      code: "REASON_REQUIRED",
    });

    const reopened = await transitionOrder(db, order.id, "PREPARING", manager, "Missing sauce");
    expect(reopened.status).toBe("PREPARING");

    const ready2 = await transitionOrder(db, order.id, "READY", kitchen);
    const dispatched = await transitionOrder(db, ready2.id, "DISPATCHED", dispatch);
    const completed = await transitionOrder(db, dispatched.id, "COMPLETED", dispatch);
    expect(completed.status).toBe("COMPLETED");

    // Disallowed transitions blocked directly at DB trigger layer
    await expectDbErrorMatching(
      db.execute(sql`UPDATE orders SET status = 'NEW' WHERE id = ${order.id}`),
      /Invalid order status transition/i,
    );
    await expectDbErrorMatching(
      db.execute(sql`UPDATE orders SET status = 'CANCELLED' WHERE id = ${order.id}`),
      /Invalid order status transition/i,
    );

    // Append-only trigger on order_status_events blocks UPDATE and DELETE
    const [evt] = await db
      .select()
      .from(orderStatusEvents)
      .where(eq(orderStatusEvents.orderId, order.id))
      .limit(1);
    expect(evt).toBeDefined();

    await expectDbErrorMatching(
      db.execute(sql`UPDATE order_status_events SET reason = 'hack' WHERE id = ${evt!.id}`),
      /append-only/i,
    );
    await expectDbErrorMatching(
      db.execute(sql`DELETE FROM order_status_events WHERE id = ${evt!.id}`),
      /append-only/i,
    );

    // Terminal order edit rejected; correction stub returns 501
    await expect(
      editOrder(db, order.id, { notes: "late edit", expectedVersion: completed.version }, owner),
    ).rejects.toMatchObject({ status: 409, code: "CORRECTION_WORKFLOW_REQUIRED" });

    await expect(requestOrderCorrection(db, order.id, owner, "Fix total")).rejects.toMatchObject({
      status: 501,
      code: "CORRECTION_WORKFLOW_NOT_AVAILABLE",
    });
  });

  it("rejects post-prep cancel without reason, enforces discount limit, and preserves price snapshot", async () => {
    const db = getDb();

    // Discount above business_settings.max_discount_percent (10%) blocked for cashier
    await expect(
      createOrder(
        db,
        {
          channel: "WALK_IN",
          fulfilment: "PICKUP",
          discountPaise: 3000n, // 15% of 20000
          items: [{ productId: availableProductId, quantity: 1 }],
        },
        cashier,
        `disc-block-${tag}`,
      ),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

    // Manager overrides discount > 10% and creates order
    const { body: order } = await createOrder(
      db,
      {
        channel: "WALK_IN",
        fulfilment: "PICKUP",
        discountPaise: 3000n,
        items: [{ productId: availableProductId, quantity: 1 }],
      },
      manager,
      `disc-ok-${tag}`,
    );
    expect(order.totalPaise).toBe("18000"); // 20000 - 3000 + 1000

    const [discAudit] = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.entityId, order.id))
      .limit(1);
    expect(discAudit?.action).toBe("order.discount_override");

    // Price change on product must NOT affect existing order total or item snapshot
    await updateProduct(db, manager, availableProductId, { basePricePaise: 35000n });
    const [storedOrder] = await db.select().from(orders).where(eq(orders.id, order.id));
    const [storedItem] = await db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
    expect(storedOrder?.totalPaise).toBe(18000n);
    expect(storedItem?.unitPriceSnapshotPaise).toBe(20000n);

    // Restore product price for subsequent tests
    await updateProduct(db, manager, availableProductId, { basePricePaise: 20000n });

    // Post-prep cancel requires order.cancel_post_prep + non-empty reason
    await transitionOrder(db, order.id, "ACCEPTED", kitchen);
    await transitionOrder(db, order.id, "PREPARING", kitchen);

    await expect(transitionOrder(db, order.id, "CANCELLED", manager, "   ")).rejects.toMatchObject({
      status: 400,
      code: "REASON_REQUIRED",
    });
    await expect(
      transitionOrder(db, order.id, "CANCELLED", cashier, "customer left"),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

    const cancelled = await transitionOrder(db, order.id, "CANCELLED", manager, "Burnt batch");
    expect(cancelled.status).toBe("CANCELLED");
  });

  it("handles concurrent transitions with optimistic locking (exactly one succeeds)", async () => {
    const db = getDb();
    const { body: order } = await createOrder(
      db,
      {
        channel: "PHONE",
        fulfilment: "PICKUP",
        items: [{ productId: availableProductId, quantity: 1 }],
      },
      cashier,
      `race-${tag}`,
    );

    const results = await Promise.allSettled([
      transitionOrder(db, order.id, "ACCEPTED", kitchen, null, { expectedVersion: 1 }),
      transitionOrder(db, order.id, "CANCELLED", manager, "race cancel", { expectedVersion: 1 }),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      status: 409,
      code: "ORDER_VERSION_CONFLICT",
    });
  });

  it("allocates 50 unique order numbers under 50 parallel creates", async () => {
    const db = getDb();
    const creates = Array.from({ length: 50 }, (_, idx) =>
      createOrder(
        db,
        {
          channel: "WALK_IN",
          fulfilment: "PICKUP",
          items: [{ productId: availableProductId, quantity: 1 }],
        },
        cashier,
        `parallel-${tag}-${idx}`,
      ),
    );

    const results = await Promise.all(creates);
    const orderNumbers = results.map((r) => r.body.orderNumber);

    expect(orderNumbers).toHaveLength(50);
    expect(new Set(orderNumbers).size).toBe(50);
    for (const num of orderNumbers) {
      expect(num).toMatch(/^AR-\d+$/);
    }
  });

  it("matches shared calculateOrderSummary preview exactly to stored order totals", async () => {
    const db = getDb();
    const preview = calculateOrderSummary({
      lines: [
        {
          unitTotalPaise: 20000n,
          quantity: 2,
          taxCategory: {
            code: `ORD_TAX_${tag}`,
            rates: [
              { component: "CGST", rateBps: 250, effectiveFrom: "2020-01-01", effectiveTo: null },
              { component: "SGST", rateBps: 250, effectiveFrom: "2020-01-01", effectiveTo: null },
            ],
          },
        },
      ],
      discountPaise: 4000n,
      deliveryFeePaise: 3000n,
      orderDate: new Date(),
    });

    const { body: stored } = await createOrder(
      db,
      {
        channel: "PHONE",
        fulfilment: "DELIVERY",
        deliveryAddress: "77 Preview Street",
        deliveryFeePaise: 3000n,
        discountPaise: 4000n,
        paymentState: "PAID",
        paymentMethod: "UPI",
        items: [{ productId: availableProductId, quantity: 2 }],
      },
      cashier,
      `preview-match-${tag}`,
    );

    expect(stored.subtotalPaise).toBe(preview.subtotalPaise.toString());
    expect(stored.discountPaise).toBe(preview.discountPaise.toString());
    expect(stored.deliveryFeePaise).toBe(preview.deliveryFeePaise.toString());
    expect(stored.taxPaise).toBe(preview.taxPaise.toString());
    expect(stored.totalPaise).toBe(preview.totalPaise.toString());
    expect(stored.paymentState).toBe("PAID");
    expect(stored.amountPaidPaise).toBe("0"); // DEC-18 until WP-10 payments ledger
  });
});
