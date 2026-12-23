import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getIndianFinancialYear } from "@/lib/ist";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import type { AuthenticatedUser } from "@/server/auth/session";
import { closeDatabase, getDb } from "@/server/db";
import {
  auditLogs,
  businesses,
  businessSettings,
  invoices,
  payments,
  permissions,
  refunds,
  rolePermissions,
  roles,
  taxRates,
  users,
} from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";
import {
  applyOrderDiscount,
  issueInvoice,
  issueRefund,
  recordPayment,
  voidInvoice,
} from "@/server/services/billing";
import { createCategory, createProduct } from "@/server/services/menu";
import { createOrder } from "@/server/services/orders";
import { addTaxRate, createTaxCategory } from "@/server/services/settings";
import { openCashSession } from "@/server/services/cash";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

async function expectAppendOnlyBlocked(promise: Promise<unknown>) {
  await expect(promise).rejects.toSatisfy((err: unknown) => {
    const e = err as { message?: string; cause?: { message?: string } };
    const msg = `${e?.message ?? ""} ${e?.cause?.message ?? ""}`;
    return /append-only/i.test(msg);
  });
}

describe("WP-10 billing: payments, refunds, discounts, invoices, and triggers", () => {
  const tag = randomUUID().slice(0, 8).toUpperCase();
  const createdUserIds: string[] = [];
  let owner: AuthenticatedUser;
  let manager: AuthenticatedUser;
  let cashier: AuthenticatedUser;
  let kitchen: AuthenticatedUser;
  let dispatch: AuthenticatedUser;
  let productId = "";
  let taxCategoryId = "";
  let initialRateId = "";

  beforeAll(async () => {
    const db = getDb();
    const seeded = await seedIdentity(db);

    async function makeActor(
      label: string,
      roleKey: "owner" | "manager" | "cashier" | "kitchen" | "dispatch",
    ): Promise<AuthenticatedUser> {
      const id = randomUUID();
      createdUserIds.push(id);
      const email = `wp10-${label}-${tag.toLowerCase()}@autumnroom.local`;
      await db.insert(users).values({
        id,
        businessId: DEFAULT_BUSINESS_ID,
        fullName: `WP10 ${label} ${tag}`,
        email,
        roleId: seeded.roleIds[roleKey],
      });
      return {
        id,
        businessId: DEFAULT_BUSINESS_ID,
        fullName: `WP10 ${label} ${tag}`,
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
      code: `WP10_TAX_${tag}`,
      name: `WP10 Tax ${tag}`,
    });
    taxCategoryId = taxCat.id;
    const rate = await addTaxRate(db, owner, {
      taxCategoryId,
      component: "CGST",
      rateBps: 500,
      effectiveFrom: "2020-01-01",
      effectiveTo: null,
    });
    initialRateId = rate.id;

    const cat = await createCategory(db, owner, { name: `WP10 Cat ${tag}` });
    const prod = await createProduct(db, owner, {
      name: `WP10 Platter ${tag}`,
      sku: `WP10-PLT-${tag}`,
      categoryId: cat.id,
      basePricePaise: 100000n, // ₹1,000.00 (+5% CGST = ₹1,050.00 = 105000 paise)
      taxCategoryId,
      station: "HOT",
      isAvailable: true,
    });
    productId = prod.id;

    // WP-15: CASH payments require an open cash session on till "Main".
    try {
      await openCashSession(db, cashier, { tillName: "Main", openingCashPaise: 100000n });
    } catch (err) {
      if ((err as { code?: string })?.code !== "CASH_SESSION_ALREADY_OPEN") throw err;
    }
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

  it("handles split payment (CASH + UPI), rejects overpayment, enforces idempotency, auto-issues invoice, and guards append-only triggers", async () => {
    const db = getDb();
    const { body: order } = await createOrder(
      db,
      {
        channel: "WALK_IN",
        fulfilment: "PICKUP",
        customerName: `Split ${tag}`,
        items: [{ productId, quantity: 1 }],
      },
      cashier,
      `wp10-split-${tag}`,
    );
    expect(order.totalPaise).toBe("105000");

    // Kitchen and Dispatch get 403 on payment recording
    await expect(
      recordPayment(
        db,
        kitchen,
        { orderId: order.id, method: "CASH", amountPaise: 1000n },
        `wp10-k-deny-${tag}`,
      ),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      recordPayment(
        db,
        dispatch,
        { orderId: order.id, method: "CASH", amountPaise: 1000n },
        `wp10-d-deny-${tag}`,
      ),
    ).rejects.toMatchObject({ status: 403 });

    // First split: ₹500.00 CASH -> PARTIAL
    const payKey1 = `wp10-pay-1-${tag}`;
    const p1 = await recordPayment(
      db,
      cashier,
      { orderId: order.id, method: "CASH", amountPaise: 50000n },
      payKey1,
    );
    expect(p1.replayed).toBe(false);
    expect(p1.body.paymentState).toBe("PARTIAL");
    expect(p1.body.amountPaidPaise).toBe("50000");
    expect(p1.body.invoice).toBeNull();
    expect(p1.body.payment.cashSessionId).not.toBeNull(); // WP-15 resolved DEC-26

    // Replaying same Idempotency-Key returns original payment (one row only)
    const p1Replay = await recordPayment(
      db,
      cashier,
      { orderId: order.id, method: "CASH", amountPaise: 50000n },
      payKey1,
    );
    expect(p1Replay.replayed).toBe(true);
    expect(p1Replay.body.payment.id).toBe(p1.body.payment.id);

    // Overpayment rejected
    await expect(
      recordPayment(
        db,
        cashier,
        { orderId: order.id, method: "UPI", amountPaise: 60000n },
        `wp10-overpay-${tag}`,
      ),
    ).rejects.toMatchObject({ status: 409, code: "OVERPAYMENT_REJECTED" });

    // Second split: ₹550.00 UPI -> PAID + invoice auto-issued
    const p2 = await recordPayment(
      db,
      cashier,
      { orderId: order.id, method: "UPI", amountPaise: 55000n, reference: "UPI-123" },
      `wp10-pay-2-${tag}`,
    );
    expect(p2.body.paymentState).toBe("PAID");
    expect(p2.body.amountPaidPaise).toBe("105000");
    expect(p2.body.invoice).not.toBeNull();
    const firstInv = p2.body.invoice!;
    const fy = getIndianFinancialYear(new Date());
    expect(firstInv.invoiceNumber).toMatch(new RegExp(`^AR/${fy}/\\d{6}$`));

    // Paid order discount edit is rejected
    await expect(
      applyOrderDiscount(db, manager, order.id, {
        discountPercent: "5",
        expectedVersion: order.version,
      }),
    ).rejects.toMatchObject({ status: 409, code: "ORDER_ALREADY_PAID" });

    // Refund above manager limit (₹500) blocked without owner approval
    const refKey = `wp10-ref-big-${tag}`;
    await expect(
      issueRefund(
        db,
        manager,
        {
          orderId: order.id,
          originalPaymentId: p2.body.payment.id,
          amountPaise: 55000n, // ₹550 > ₹500 limit
          method: "UPI",
          reason: "Damaged dish",
        },
        refKey,
      ),
    ).rejects.toMatchObject({ status: 403, code: "REFUND_APPROVAL_REQUIRED" });

    // Succeeds WITH owner approval; idempotent replay returns same refund row
    const ref1 = await issueRefund(
      db,
      manager,
      {
        orderId: order.id,
        originalPaymentId: p2.body.payment.id,
        amountPaise: 55000n,
        method: "UPI",
        reason: "Damaged dish",
        approvedByUserId: owner.id,
      },
      refKey,
    );
    expect(ref1.replayed).toBe(false);
    expect(ref1.body.paymentState).toBe("PARTIAL");
    expect(ref1.body.amountPaidPaise).toBe("50000");
    expect(ref1.body.refund.approvedBy).toBe(owner.id);

    const refReplay = await issueRefund(
      db,
      manager,
      {
        orderId: order.id,
        originalPaymentId: p2.body.payment.id,
        amountPaise: 55000n,
        method: "UPI",
        reason: "Damaged dish",
        approvedByUserId: owner.id,
      },
      refKey,
    );
    expect(refReplay.replayed).toBe(true);
    expect(refReplay.body.refund.id).toBe(ref1.body.refund.id);

    // Refund exceeding refundable balance rejected
    await expect(
      issueRefund(
        db,
        owner,
        {
          orderId: order.id,
          originalPaymentId: p2.body.payment.id,
          amountPaise: 100n,
          method: "UPI",
          reason: "Extra refund",
        },
        `wp10-ref-excess-${tag}`,
      ),
    ).rejects.toMatchObject({ status: 409, code: "EXCEEDS_REFUNDABLE_BALANCE" });

    // Ledger contains separate payment and refund rows (never overwritten)
    const payCount = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(payments)
      .where(eq(payments.orderId, order.id));
    const refCount = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(refunds)
      .where(eq(refunds.orderId, order.id));
    expect(payCount[0]?.cnt).toBe(2);
    expect(refCount[0]?.cnt).toBe(1);

    // Append-only triggers block UPDATE & DELETE on both payments and refunds
    await expectAppendOnlyBlocked(
      db.update(payments).set({ amountPaise: 1n }).where(eq(payments.id, p1.body.payment.id)),
    );
    await expectAppendOnlyBlocked(db.delete(payments).where(eq(payments.id, p1.body.payment.id)));
    await expectAppendOnlyBlocked(
      db.update(refunds).set({ amountPaise: 1n }).where(eq(refunds.id, ref1.body.refund.id)),
    );
    await expectAppendOnlyBlocked(db.delete(refunds).where(eq(refunds.id, ref1.body.refund.id)));

    // Audit log records actor, timestamp, amount, and reason for the refund
    const [refAudit] = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.entityId, order.id), eq(auditLogs.action, "refund.issued")))
      .limit(1);
    expect(refAudit).toBeDefined();
    expect(refAudit?.actorUserId).toBe(manager.id);
    expect(refAudit?.reason).toBe("Damaged dish");
    expect((refAudit?.afterJson as Record<string, unknown>)?.amountPaise).toBe("55000");

    // Changing tax rate later does NOT change issued invoice snapshot_json
    const snapBefore = JSON.stringify(firstInv.snapshotJson);
    await db.update(taxRates).set({ rateBps: 1800 }).where(eq(taxRates.id, initialRateId));
    try {
      const [invReloaded] = await db.select().from(invoices).where(eq(invoices.id, firstInv.id));
      expect(JSON.stringify(invReloaded?.snapshotJson)).toBe(snapBefore);
    } finally {
      await db.update(taxRates).set({ rateBps: 500 }).where(eq(taxRates.id, initialRateId));
    }

    // Void keeps number; next issued invoice gets a new number (never reused)
    const voided = await voidInvoice(db, manager, firstInv.id, "Customer requested name update");
    expect(voided.status).toBe("VOID");
    expect(voided.invoiceNumber).toBe(firstInv.invoiceNumber);

    const reissued = await issueInvoice(db, manager, order.id);
    expect(reissued.alreadyIssued).toBe(false);
    expect(reissued.invoice.invoiceNumber).not.toBe(firstInv.invoiceNumber);
    expect(BigInt(reissued.invoice.sequenceNo)).toBeGreaterThan(BigInt(firstInv.sequenceNo));
  });

  it("applies percent discount via editOrder and converts to basis points", async () => {
    const db = getDb();
    const { body: order } = await createOrder(
      db,
      {
        channel: "WALK_IN",
        fulfilment: "PICKUP",
        items: [{ productId, quantity: 1 }],
      },
      cashier,
      `wp10-disc-${tag}`,
    );
    const res = await applyOrderDiscount(db, cashier, order.id, {
      discountPercent: "5",
      reason: "Loyalty 5%",
      expectedVersion: order.version,
    });
    expect(res.discountBps).toBe(500);
    expect(res.order.discountPaise).toBe("5000"); // 5% of 100000
    expect(res.order.totalPaise).toBe("100000"); // 100000 - 5000 + 5000 tax
  });

  it("produces 100 unique, gap-free invoice numbers under 100 concurrent issues", async () => {
    const db = getDb();
    // Isolated temporary business so sequence starts cleanly at 1 and ends at 100 with zero interference
    const isoBizId = randomUUID();
    await db.insert(businesses).values({
      id: isoBizId,
      name: `IsoBiz ${tag}`,
      invoicePrefix: `IS${tag.slice(0, 4)}`,
    });
    await db.insert(businessSettings).values({ businessId: isoBizId });
    const [isoRole] = await db
      .insert(roles)
      .values({ businessId: isoBizId, key: "owner", name: "Owner", isSystem: true })
      .returning();
    const allPerms = await db.select().from(permissions);
    for (const p of allPerms) {
      await db.insert(rolePermissions).values({ roleId: isoRole!.id, permissionId: p.id });
    }
    const isoUserId = randomUUID();
    await db.insert(users).values({
      id: isoUserId,
      businessId: isoBizId,
      fullName: `Iso Owner ${tag}`,
      email: `iso-${tag.toLowerCase()}@autumnroom.local`,
      roleId: isoRole!.id,
    });
    const isoOwner: AuthenticatedUser = {
      id: isoUserId,
      businessId: isoBizId,
      fullName: `Iso Owner ${tag}`,
      email: `iso-${tag.toLowerCase()}@autumnroom.local`,
      roleId: isoRole!.id,
      roleKey: "owner",
      roleName: "Owner",
      permissions: new Set(DEFAULT_ROLE_PERMISSIONS.owner),
      isActive: true,
      onShift: true,
      lastSeenAt: null,
    };
    const isoTax = await createTaxCategory(db, isoOwner, {
      code: `ISO_TAX_${tag}`,
      name: "Iso Tax",
    });
    const isoCat = await createCategory(db, isoOwner, { name: "Iso Cat" });
    const isoProd = await createProduct(db, isoOwner, {
      name: "Iso Item",
      sku: `ISO-${tag}`,
      categoryId: isoCat.id,
      basePricePaise: 10000n,
      taxCategoryId: isoTax.id,
      isAvailable: true,
    });

    const orderIds: string[] = [];
    for (let i = 0; i < 100; i += 1) {
      const { body: o } = await createOrder(
        db,
        {
          channel: "WALK_IN",
          fulfilment: "PICKUP",
          items: [{ productId: isoProd.id, quantity: 1 }],
        },
        isoOwner,
        `iso-ord-${tag}-${i}`,
      );
      orderIds.push(o.id);
    }

    const issued = await Promise.all(orderIds.map((id) => issueInvoice(db, isoOwner, id)));
    const numbers = issued.map((r) => r.invoice.invoiceNumber);
    const seqs = issued.map((r) => Number(r.invoice.sequenceNo)).sort((a, b) => a - b);

    expect(new Set(numbers).size).toBe(100);
    expect(seqs[0]).toBe(1);
    expect(seqs[99]).toBe(100);
    for (let i = 1; i < seqs.length; i += 1) {
      expect(seqs[i]).toBe(seqs[i - 1]! + 1);
    }
  });
});
