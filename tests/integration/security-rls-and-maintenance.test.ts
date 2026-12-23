import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import { consumeSharedAuthRateLimit, consumeWriteRateLimit } from "@/server/auth/rate-limit";
import type { AuthenticatedUser } from "@/server/auth/session";
import { closeDatabase, getDb } from "@/server/db";
import {
  auditLogs,
  businesses,
  businessSettings,
  cashMovements,
  cashSessions,
  customerAddresses,
  customers,
  idempotencyKeys,
  ingredients,
  orderItems,
  orders,
  payments,
  permissions,
  refunds,
  rolePermissions,
  roles,
  stockMovements,
  users,
} from "@/server/db/schema";
import { seedIdentity } from "@/server/db/seed-identity";
import { findRetentionCandidates } from "@/server/services/customers";
import {
  purgeExpiredIdempotencyKeys,
  purgeExpiredRateLimits,
  runCustomerRetentionJob,
} from "@/server/services/maintenance";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

describe("WP-19 RLS policies, D7 retention anonymization, idempotency purge, and shared Postgres rate limits", () => {
  const tag = randomUUID().slice(0, 8).toUpperCase();
  const bizA = randomUUID();
  const bizB = randomUUID();
  let ownerA: AuthenticatedUser;
  let kitchenA: AuthenticatedUser;
  let ownerB: AuthenticatedUser;
  let inactiveCustomerId = "";
  let activeCustomerId = "";
  let inactiveOrderId = "";

  async function seedBiz(bizId: string, label: string) {
    const db = getDb();
    await db.insert(businesses).values({
      id: bizId,
      name: `WP19 ${label} ${tag}`,
      invoicePrefix: `${label}${tag.slice(0, 2)}`,
    });
    await db.insert(businessSettings).values({
      businessId: bizId,
      customerRetentionMonths: 24,
    });

    const allPerms = await db.select().from(permissions);
    const permIdByKey = new Map(allPerms.map((p) => [p.key, p.id]));

    const createdRoles = await db
      .insert(roles)
      .values([
        { businessId: bizId, key: "owner", name: "Owner", isSystem: true },
        { businessId: bizId, key: "kitchen", name: "Kitchen staff", isSystem: true },
      ])
      .returning();
    const roleIdByKey = new Map(createdRoles.map((r) => [r.key, r.id]));

    for (const key of ["owner", "kitchen"] as const) {
      const roleId = roleIdByKey.get(key)!;
      const permRows = DEFAULT_ROLE_PERMISSIONS[key]
        .map((k) => permIdByKey.get(k))
        .filter((id): id is string => Boolean(id))
        .map((permissionId) => ({ roleId, permissionId }));
      if (permRows.length > 0) {
        await db.insert(rolePermissions).values(permRows);
      }
    }

    async function makeActor(roleKey: "owner" | "kitchen"): Promise<AuthenticatedUser> {
      const id = randomUUID();
      const email = `wp19-${label.toLowerCase()}-${roleKey}-${tag.toLowerCase()}@autumnroom.local`;
      await db.insert(users).values({
        id,
        businessId: bizId,
        fullName: `WP19 ${label} ${roleKey}`,
        email,
        roleId: roleIdByKey.get(roleKey)!,
      });
      return {
        id,
        businessId: bizId,
        fullName: `WP19 ${label} ${roleKey}`,
        email,
        roleId: roleIdByKey.get(roleKey)!,
        roleKey,
        roleName: roleKey,
        permissions: new Set(DEFAULT_ROLE_PERMISSIONS[roleKey]),
        isActive: true,
        onShift: false,
        lastSeenAt: null,
      };
    }

    const owner = await makeActor("owner");
    const kitchen = await makeActor("kitchen");

    // Seed rows across ALL 10 RLS-protected tables
    const custId = randomUUID();
    await db.insert(customers).values({
      id: custId,
      businessId: bizId,
      name: `Cust ${label}`,
      phoneE164:
        label === "A"
          ? `+9198000${tag.slice(0, 5).replace(/\D/g, "1")}`.slice(0, 13)
          : `+9199000${tag.slice(0, 5).replace(/\D/g, "2")}`.slice(0, 13),
      notes: "Regular",
      lastOrderAt: new Date(),
    });
    await db.insert(customerAddresses).values({
      customerId: custId,
      line1: `Addr ${label} Secret Street`,
      line2: "Apt 4",
      landmark: "Near Park",
      isDefault: true,
    });

    const ordId = randomUUID();
    await db.insert(orders).values({
      id: ordId,
      businessId: bizId,
      orderNumber: `WP19-${label}-${tag}`,
      channel: "WALK_IN",
      customerId: custId,
      customerNameSnapshot: `Cust ${label}`,
      customerPhoneSnapshot: "+919811111111",
      fulfilment: "PICKUP",
      status: "NEW",
      paymentState: "PAID",
      subtotalPaise: 20000n,
      discountPaise: 0n,
      deliveryFeePaise: 0n,
      taxPaise: 1000n,
      totalPaise: 21000n,
      amountPaidPaise: 21000n,
      createdBy: owner.id,
    });
    await db.insert(orderItems).values({
      orderId: ordId,
      productNameSnapshot: `Item ${label}`,
      quantity: 1,
      unitPriceSnapshotPaise: 20000n,
      lineDiscountPaise: 0n,
      taxCategorySnapshot: "GST_5",
      taxRateSnapshotBps: 500,
      lineSubtotalPaise: 20000n,
    });

    const payId = randomUUID();
    const sessId = randomUUID();
    await db.insert(cashSessions).values({
      id: sessId,
      businessId: bizId,
      tillName: `Till-${label}`,
      openedBy: owner.id,
      openingCashPaise: 50000n,
    });
    await db.insert(cashMovements).values({
      cashSessionId: sessId,
      kind: "OPENING",
      amountPaise: 50000n,
      recordedBy: owner.id,
    });
    await db.insert(payments).values({
      id: payId,
      businessId: bizId,
      orderId: ordId,
      method: "CASH",
      amountPaise: 21000n,
      cashSessionId: sessId,
      recordedBy: owner.id,
    });
    await db.insert(refunds).values({
      businessId: bizId,
      orderId: ordId,
      originalPaymentId: payId,
      amountPaise: 1000n,
      method: "CASH",
      reason: "Test",
      cashSessionId: sessId,
      issuedBy: owner.id,
    });
    await db.insert(auditLogs).values({
      businessId: bizId,
      actorUserId: owner.id,
      action: "wp19.seed",
      entityType: "business",
      entityId: bizId,
    });
    const ingId = randomUUID();
    await db.insert(ingredients).values({
      id: ingId,
      businessId: bizId,
      sku: `ING-${label}-${tag}`,
      name: `Ingredient ${label}`,
      baseUnit: "g",
    });
    await db.insert(stockMovements).values({
      businessId: bizId,
      ingredientId: ingId,
      movementType: "OPENING",
      quantityDeltaBase: "500.000",
      createdBy: owner.id,
    });

    return { owner, kitchen, activeCustId: custId };
  }

  beforeAll(async () => {
    const db = getDb();
    await seedIdentity(db);
    const a = await seedBiz(bizA, "A");
    const b = await seedBiz(bizB, "B");
    ownerA = a.owner;
    kitchenA = a.kitchen;
    ownerB = b.owner;
    activeCustomerId = a.activeCustId;

    // Seed an inactive customer (30 months ago) with address + order for D7 retention tests
    const oldDate = new Date();
    oldDate.setUTCMonth(oldDate.getUTCMonth() - 30);
    inactiveCustomerId = randomUUID();
    await db.insert(customers).values({
      id: inactiveCustomerId,
      businessId: bizA,
      name: "Old Inactive Person",
      phoneE164: "+919822233344",
      notes: "Should be scrubbed",
      lastOrderAt: oldDate,
      createdAt: oldDate,
      updatedAt: oldDate,
    });
    await db.insert(customerAddresses).values({
      customerId: inactiveCustomerId,
      line1: "99 Secret Old Lane",
      line2: "Floor 2",
      landmark: "Old Temple",
      isDefault: true,
    });
    inactiveOrderId = randomUUID();
    await db.insert(orders).values({
      id: inactiveOrderId,
      businessId: bizA,
      orderNumber: `WP19-OLD-${tag}`,
      channel: "PHONE",
      customerId: inactiveCustomerId,
      customerNameSnapshot: "Old Inactive Person",
      customerPhoneSnapshot: "+919822233344",
      fulfilment: "DELIVERY",
      deliveryAddressSnapshot: "99 Secret Old Lane",
      status: "COMPLETED",
      paymentState: "PAID",
      subtotalPaise: 40000n,
      discountPaise: 0n,
      deliveryFeePaise: 0n,
      taxPaise: 2000n,
      totalPaise: 42000n,
      amountPaidPaise: 42000n,
      receivedAt: oldDate,
      createdBy: ownerA.id,
    });
  });

  afterAll(async () => {
    await closeDatabase();
  });

  it("enforces RLS across all 10 tables: blocks cross-business reads and hides customer phone/address from Kitchen at DB level", async () => {
    const db = getDb();
    const tables = [
      "customers",
      "customer_addresses",
      "orders",
      "order_items",
      "payments",
      "refunds",
      "cash_sessions",
      "cash_movements",
      "audit_logs",
      "stock_movements",
    ] as const;

    // 1. As non-service role `authenticated` acting as Owner A: sees Biz A rows, ZERO Biz B rows
    await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL ROLE authenticated`);
      await tx.execute(sql`SELECT set_config('app.current_user_id', ${ownerA.id}, true)`);

      const directCount = async (tableName: string, extraWhere: string) => {
        const res = await tx.execute<{ cnt: number }>(
          sql.raw(`SELECT count(*)::int AS cnt FROM public.${tableName} WHERE ${extraWhere}`),
        );
        return Number(res[0]?.cnt ?? 0);
      };

      expect(await directCount("customers", `business_id = '${bizB}'`)).toBe(0);
      expect(
        await directCount(
          "customer_addresses",
          `customer_id IN (SELECT id FROM public.customers WHERE business_id = '${bizB}')`,
        ),
      ).toBe(0);
      expect(await directCount("orders", `business_id = '${bizB}'`)).toBe(0);
      expect(await directCount("order_items", `product_name_snapshot = 'Item B'`)).toBe(0);
      expect(await directCount("payments", `business_id = '${bizB}'`)).toBe(0);
      expect(await directCount("refunds", `business_id = '${bizB}'`)).toBe(0);
      expect(await directCount("cash_sessions", `business_id = '${bizB}'`)).toBe(0);
      expect(await directCount("cash_movements", `amount_paise = 50000`)).toBe(1); // Only Biz A
      expect(await directCount("audit_logs", `business_id = '${bizB}'`)).toBe(0);
      expect(await directCount("stock_movements", `business_id = '${bizB}'`)).toBe(0);

      // Ensure Owner A DOES see Biz A rows on all 10 tables
      for (const tbl of tables) {
        const res = await tx.execute<{ cnt: number }>(
          sql.raw(`SELECT count(*)::int AS cnt FROM public.${tbl}`),
        );
        expect(Number(res[0]?.cnt ?? 0), `Owner A should see own rows in ${tbl}`).toBeGreaterThan(
          0,
        );
      }

      // Cross-check Owner B cannot see Biz A rows either
      await tx.execute(sql`SELECT set_config('app.current_user_id', ${ownerB.id}, true)`);
      expect(await directCount("orders", `business_id = '${bizA}'`)).toBe(0);
      expect(await directCount("customers", `business_id = '${bizA}'`)).toBe(0);
    });

    // 2. As non-service role `authenticated` acting as Kitchen A (no customer.view_contact, no financial/audit/inventory):
    await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL ROLE authenticated`);
      await tx.execute(sql`SELECT set_config('app.current_user_id', ${kitchenA.id}, true)`);

      const custPhones = await tx.execute<{ phone_e164: string | null }>(
        sql`SELECT phone_e164 FROM public.customers`,
      );
      expect(custPhones.length).toBe(0);

      const addrs = await tx.execute<{ line1: string }>(
        sql`SELECT line1 FROM public.customer_addresses`,
      );
      expect(addrs.length).toBe(0);

      for (const restricted of [
        "payments",
        "refunds",
        "cash_sessions",
        "cash_movements",
        "audit_logs",
        "stock_movements",
      ]) {
        const res = await tx.execute<{ cnt: number }>(
          sql.raw(`SELECT count(*)::int AS cnt FROM public.${restricted}`),
        );
        expect(Number(res[0]?.cnt ?? 0), `Kitchen must see 0 rows in ${restricted}`).toBe(0);
      }
    });
  });

  it("matches WP-04 retention dry-run, anonymizes only inactive customers keeping order totals/tax, and writes one audit row", async () => {
    const db = getDb();
    const asOf = new Date();

    const wp04Dry = await findRetentionCandidates(db, bizA, asOf);
    const wp19Dry = await runCustomerRetentionJob(db, bizA, { asOf, dryRun: true });
    expect(wp19Dry.map((r) => r.customerId)).toEqual(wp04Dry.candidates.map((c) => c.customerId));
    expect(wp19Dry.map((r) => r.customerId)).toContain(inactiveCustomerId);
    expect(wp19Dry.map((r) => r.customerId)).not.toContain(activeCustomerId);
    expect(wp19Dry.every((r) => !r.anonymized)).toBe(true);

    // Live run anonymizes ONLY inactive customer
    const live = await runCustomerRetentionJob(db, bizA, { asOf, dryRun: false });
    expect(live.map((r) => r.customerId)).toEqual([inactiveCustomerId]);
    expect(live[0]?.anonymized).toBe(true);

    const [anonCust] = await db
      .select()
      .from(customers)
      .where(eq(customers.id, inactiveCustomerId));
    expect(anonCust?.isAnonymized).toBe(true);
    expect(anonCust?.phoneE164).toBeNull();
    expect(anonCust?.name).toBe("Anonymized Customer");

    const [anonAddr] = await db
      .select()
      .from(customerAddresses)
      .where(eq(customerAddresses.customerId, inactiveCustomerId));
    expect(anonAddr?.line1).toBe("[REMOVED]");
    expect(anonAddr?.line2).toBeNull();

    // Order totals, tax, and dates MUST remain intact while contact snapshots are scrubbed
    const [keptOrder] = await db.select().from(orders).where(eq(orders.id, inactiveOrderId));
    expect(keptOrder?.totalPaise).toBe(42000n);
    expect(keptOrder?.taxPaise).toBe(2000n);
    expect(keptOrder?.customerPhoneSnapshot).toBeNull();
    expect(keptOrder?.deliveryAddressSnapshot).toBe("[REMOVED]");
    expect(keptOrder?.deliveryAddressSnapshot).not.toContain("99 Secret Old Lane");

    // Active customer untouched
    const [stillActive] = await db
      .select()
      .from(customers)
      .where(eq(customers.id, activeCustomerId));
    expect(stillActive?.isAnonymized).toBe(false);
    expect(stillActive?.phoneE164).not.toBeNull();

    // Exactly one audit row written with zero raw PII
    const audits = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.businessId, bizA),
          eq(auditLogs.action, "customer.anonymized_retention"),
          eq(auditLogs.entityId, inactiveCustomerId),
        ),
      );
    expect(audits.length).toBe(1);
    const auditPayload = JSON.stringify({
      before: audits[0]?.beforeJson,
      after: audits[0]?.afterJson,
      reason: audits[0]?.reason,
    });
    expect(auditPayload).not.toContain("9822233344");
    expect(auditPayload).not.toContain("Old Inactive Person");
  });

  it("purges idempotency keys older than 24h while keeping newer keys", async () => {
    const db = getDb();
    const oldKey = `wp19-old-${tag}`;
    const newKey = `wp19-new-${tag}`;
    const now = new Date();
    const oldTime = new Date(now.getTime() - 25 * 60 * 60 * 1000);
    const newTime = new Date(now.getTime() - 2 * 60 * 60 * 1000);

    await db.insert(idempotencyKeys).values([
      {
        key: oldKey,
        userId: ownerA.id,
        route: "/api/orders",
        requestHash: "hash-old",
        responseStatus: 201,
        createdAt: oldTime,
      },
      {
        key: newKey,
        userId: ownerA.id,
        route: "/api/orders",
        requestHash: "hash-new",
        responseStatus: 201,
        createdAt: newTime,
      },
    ]);

    const deleted = await purgeExpiredIdempotencyKeys(db, now);
    expect(deleted).toBeGreaterThanOrEqual(1);

    const oldRows = await db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, oldKey));
    const newRows = await db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, newKey));
    expect(oldRows.length).toBe(0);
    expect(newRows.length).toBe(1);
  });

  it("enforces shared Postgres sign-in rate limit and rejects 31st write in a minute with 429", async () => {
    const db = getDb();
    const now = Date.now();
    const email = `ratelimit-${tag.toLowerCase()}@autumnroom.local`;
    const ip = `10.99.${Math.floor(Math.random() * 200) + 1}.1`;

    // Auth limiter: 1..5 allowed, 6th blocked
    for (let i = 1; i <= 5; i++) {
      const res = await consumeSharedAuthRateLimit(db, email, ip, now);
      expect(res.allowed, `attempt ${i} should be allowed`).toBe(true);
    }
    const sixth = await consumeSharedAuthRateLimit(db, email, ip, now);
    expect(sixth.allowed).toBe(false);
    expect(sixth.retryAfterSeconds).toBeGreaterThan(0);

    // Write limiter: 1..30 allowed, 31st throws 429
    const limitedUserId = `wp19-writer-${tag}`;
    for (let i = 1; i <= 30; i++) {
      const res = await consumeWriteRateLimit(db, limitedUserId, now);
      expect(res.allowed).toBe(true);
    }
    await expect(consumeWriteRateLimit(db, limitedUserId, now)).rejects.toMatchObject({
      status: 429,
      code: "RATE_LIMITED",
    });

    // Expiry purge clears old buckets when clock advances
    const purged = await purgeExpiredRateLimits(db, new Date(now + 20 * 60 * 1000));
    expect(purged).toBeGreaterThanOrEqual(1);
  });
});
