import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import type { AuthenticatedUser } from "@/server/auth/session";
import { closeDatabase, getDb } from "@/server/db";
import { auditLogs, orders, orderTargets, users } from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";
import { getDispatchOrders } from "@/server/services/dispatch";
import { getKdsTickets, markOrderItemPrepared } from "@/server/services/kds";
import { createCategory, createProduct } from "@/server/services/menu";
import { createOrder, transitionOrder } from "@/server/services/orders";
import { addTaxRate, createTaxCategory } from "@/server/services/settings";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

describe("WP-09 KDS, item completion, dispatch masking, and unpaid completion override", () => {
  const tag = randomUUID().slice(0, 8).toUpperCase();
  const createdUserIds: string[] = [];
  let owner: AuthenticatedUser;
  let manager: AuthenticatedUser;
  let cashier: AuthenticatedUser;
  let kitchen: AuthenticatedUser;
  let dispatch: AuthenticatedUser;
  let requiredProdId = "";
  let simpleProdId = "";

  beforeAll(async () => {
    const db = getDb();
    const seeded = await seedIdentity(db);

    async function makeActor(
      label: string,
      roleKey: "owner" | "manager" | "cashier" | "kitchen" | "dispatch",
    ): Promise<AuthenticatedUser> {
      const id = randomUUID();
      createdUserIds.push(id);
      const email = `wp09-${label}-${tag.toLowerCase()}@autumnroom.local`;
      await db.insert(users).values({
        id,
        businessId: DEFAULT_BUSINESS_ID,
        fullName: `WP09 ${label} ${tag}`,
        email,
        roleId: seeded.roleIds[roleKey],
      });
      return {
        id,
        businessId: DEFAULT_BUSINESS_ID,
        fullName: `WP09 ${label} ${tag}`,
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
    cashier = await makeActor("cashier", "cashier");
    kitchen = await makeActor("kitchen", "kitchen");
    dispatch = await makeActor("dispatch", "dispatch");

    const taxCat = await createTaxCategory(db, owner, {
      code: `WP09_TAX_${tag}`,
      name: `WP09 Tax ${tag}`,
    });
    await addTaxRate(db, owner, {
      taxCategoryId: taxCat.id,
      component: "CGST",
      rateBps: 250,
      effectiveFrom: "2020-01-01",
      effectiveTo: null,
    });

    const cat = await createCategory(db, owner, { name: `WP09 Cat ${tag}` });
    await db.insert(orderTargets).values({
      businessId: DEFAULT_BUSINESS_ID,
      categoryId: cat.id,
      targetMinutes: 12,
    });

    const reqProd = await createProduct(db, owner, {
      name: `WP09 Steak ${tag}`,
      sku: `WP09-STK-${tag}`,
      categoryId: cat.id,
      basePricePaise: 50000n,
      taxCategoryId: taxCat.id,
      station: "GRILL",
      requiresItemCompletion: true,
      isAvailable: true,
    });
    requiredProdId = reqProd.id;

    const simpProd = await createProduct(db, owner, {
      name: `WP09 Soda ${tag}`,
      sku: `WP09-SOD-${tag}`,
      categoryId: cat.id,
      basePricePaise: 8000n,
      taxCategoryId: taxCat.id,
      station: "COLD",
      requiresItemCompletion: false,
      isAvailable: true,
    });
    simpleProdId = simpProd.id;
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

  it("blocks READY until all requires_item_completion items are prepared, then allows READY (KDS-04)", async () => {
    const db = getDb();
    const { body: order } = await createOrder(
      db,
      {
        channel: "PHONE",
        fulfilment: "PICKUP",
        customerName: `KDS04 ${tag}`,
        customerPhone: "9812345678",
        items: [
          { productId: requiredProdId, quantity: 1 },
          { productId: simpleProdId, quantity: 1 },
        ],
      },
      owner,
      `wp09-kds04-${tag}`,
    );

    await transitionOrder(db, order.id, "ACCEPTED", kitchen);
    await transitionOrder(db, order.id, "PREPARING", kitchen);

    // Backdate prep_started_at to verify v_kds_tickets overdue timer uses prep_started_at
    await db
      .update(orders)
      .set({ prepStartedAt: new Date(Date.now() - 20 * 60 * 1000) })
      .where(eq(orders.id, order.id));

    const kdsRes = await getKdsTickets(db, kitchen);
    const ticket = kdsRes.tickets.find((t) => t.id === order.id)!;
    expect(ticket).toBeDefined();
    expect(ticket.isOverdue).toBe(true);
    expect(ticket.targetMinutes).toBe(12);
    expect(ticket.pendingRequiredCount).toBe(1);

    // Kitchen response contains NO totals, paymentState, phone, or address
    expect("totalPaise" in ticket).toBe(false);
    expect("paymentState" in ticket).toBe(false);
    expect("customerPhone" in ticket).toBe(false);
    expect("deliveryAddress" in ticket).toBe(false);

    // Blocked before required item is prepared
    await expect(transitionOrder(db, order.id, "READY", kitchen)).rejects.toMatchObject({
      status: 409,
      code: "ITEMS_NOT_PREPARED",
    });

    // Mark required item prepared
    const reqItem = ticket.items.find((i) => i.requiresItemCompletion)!;
    const prepResult = await markOrderItemPrepared(db, kitchen, order.id, reqItem.id, true);
    expect(prepResult.allRequiredItemsPrepared).toBe(true);
    expect(prepResult.pendingRequiredCount).toBe(0);

    // Now READY succeeds
    const readyOrder = await transitionOrder(db, order.id, "READY", kitchen);
    expect(readyOrder.status).toBe("READY");
  });

  it("enforces PRD 4.1 delivery-only contact on dispatch API and blocks unauthorized roles", async () => {
    const db = getDb();
    await expect(getKdsTickets(db, cashier)).rejects.toMatchObject({ status: 403 });
    await expect(getKdsTickets(db, dispatch)).rejects.toMatchObject({ status: 403 });
    await expect(getDispatchOrders(db, kitchen)).rejects.toMatchObject({ status: 403 });
    await expect(getDispatchOrders(db, cashier)).rejects.toMatchObject({ status: 403 });

    const { body: deliveryOrder } = await createOrder(
      db,
      {
        channel: "PHONE",
        fulfilment: "DELIVERY",
        customerName: `Deliv ${tag}`,
        customerPhone: "9876543210",
        deliveryAddress: "99 Garden Road",
        paymentState: "PAID",
        items: [{ productId: simpleProdId, quantity: 1 }],
      },
      owner,
      `wp09-deliv-${tag}`,
    );
    const { body: pickupOrder } = await createOrder(
      db,
      {
        channel: "WALK_IN",
        fulfilment: "PICKUP",
        customerName: `Pick ${tag}`,
        customerPhone: "9876500001",
        paymentState: "UNPAID",
        items: [{ productId: simpleProdId, quantity: 1 }],
      },
      owner,
      `wp09-pick-${tag}`,
    );

    for (const oId of [deliveryOrder.id, pickupOrder.id]) {
      await transitionOrder(db, oId, "ACCEPTED", kitchen);
      await transitionOrder(db, oId, "PREPARING", kitchen);
      await transitionOrder(db, oId, "READY", kitchen);
    }

    const dispRes = await getDispatchOrders(db, dispatch);
    const dRow = dispRes.orders.find((o) => o.id === deliveryOrder.id)!;
    const pRow = dispRes.orders.find((o) => o.id === pickupOrder.id)!;

    expect(dRow.customerPhone).toBe("+919876543210");
    expect(dRow.deliveryAddress).toBe("99 Garden Road");
    expect("totalPaise" in dRow).toBe(false);

    expect("customerPhone" in pRow).toBe(false);
    expect("deliveryAddress" in pRow).toBe(false);
    expect("totalPaise" in pRow).toBe(false);

    // PAID order completes directly by Dispatch
    await transitionOrder(db, deliveryOrder.id, "DISPATCHED", dispatch);
    const donePaid = await transitionOrder(db, deliveryOrder.id, "COMPLETED", dispatch);
    expect(donePaid.status).toBe("COMPLETED");

    // Non-PAID order requires Manager confirmation + reason (audited)
    await transitionOrder(db, pickupOrder.id, "DISPATCHED", dispatch);

    await expect(
      transitionOrder(db, pickupOrder.id, "COMPLETED", dispatch, "handed over", {
        managerConfirmed: true,
      }),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

    await expect(
      transitionOrder(db, pickupOrder.id, "COMPLETED", cashier, "handed over", {
        managerConfirmed: true,
      }),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

    await expect(transitionOrder(db, pickupOrder.id, "COMPLETED", manager)).rejects.toMatchObject({
      status: 400,
      code: "UNPAID_CONFIRMATION_REQUIRED",
    });

    const completedOverride = await transitionOrder(
      db,
      pickupOrder.id,
      "COMPLETED",
      manager,
      "Customer settled via cash drawer later",
      { managerConfirmed: true },
    );
    expect(completedOverride.status).toBe("COMPLETED");

    const [audit] = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.entityId, pickupOrder.id),
          eq(auditLogs.action, "order.completed_unpaid_override"),
        ),
      )
      .limit(1);
    expect(audit).toBeDefined();
    expect(audit?.reason).toBe("Customer settled via cash drawer later");
  });
});
