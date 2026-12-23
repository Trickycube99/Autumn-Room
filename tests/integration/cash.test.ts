import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import type { AuthenticatedUser } from "@/server/auth/session";
import { closeDatabase, getDb } from "@/server/db";
import {
  auditLogs,
  businesses,
  businessSettings,
  cashMovements,
  cashSessions,
  orders,
  users,
} from "@/server/db/schema";
import { seedIdentity } from "@/server/db/seed-identity";
import { issueRefund, recordPayment } from "@/server/services/billing";
import {
  closeCashSession,
  createExpense,
  getCashReconciliationReport,
  openCashSession,
  recordCashMovementInTx,
  recordPaidOut,
} from "@/server/services/cash";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

describe("WP-15 cash drawer, daily close, triggers, expenses, and RBAC", () => {
  const tag = randomUUID().slice(0, 8).toUpperCase();
  const businessId = randomUUID();
  let owner: AuthenticatedUser;
  let manager: AuthenticatedUser;
  let cashier: AuthenticatedUser;
  let kitchen: AuthenticatedUser;
  let dispatch: AuthenticatedUser;

  beforeAll(async () => {
    const db = getDb();
    const seeded = await seedIdentity(db);

    await db.insert(businesses).values({
      id: businessId,
      name: `WP15 Cash Kitchen ${tag}`,
      invoicePrefix: `C${tag.slice(0, 3)}`,
    });
    await db.insert(businessSettings).values({
      businessId,
      managerRefundLimitPaise: 50000n,
      cashPaidOutLimitPaise: 50000n, // ₹500.00 default (DEC-37)
    });

    async function makeActor(
      label: string,
      roleKey: "owner" | "manager" | "cashier" | "kitchen" | "dispatch",
    ): Promise<AuthenticatedUser> {
      const id = randomUUID();
      const email = `wp15-${label}-${tag.toLowerCase()}@autumnroom.local`;
      await db.insert(users).values({
        id,
        businessId,
        fullName: `WP15 ${label} ${tag}`,
        email,
        roleId: seeded.roleIds[roleKey],
      });
      return {
        id,
        businessId,
        fullName: `WP15 ${label} ${tag}`,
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
  });

  afterAll(async () => {
    await closeDatabase();
  });

  it("rejects CASH payment/refund with no open session, enforces unique open session, reconciles 20+ movements, enforces paid-out limit & triggers, and checks RBAC", async () => {
    const db = getDb();

    // Create a sample order for cash payments & refunds
    const [order] = await db
      .insert(orders)
      .values({
        businessId,
        orderNumber: `AR-CSH-${tag}`,
        channel: "WALK_IN",
        fulfilment: "PICKUP",
        status: "COMPLETED",
        paymentState: "UNPAID",
        subtotalPaise: 500000n,
        discountPaise: 0n,
        deliveryFeePaise: 0n,
        taxPaise: 0n,
        totalPaise: 500000n,
        amountPaidPaise: 0n,
        createdBy: cashier.id,
      })
      .returning();

    // 1. CASH payment with NO open session is rejected with message telling staff to open a session
    await expect(
      recordPayment(
        db,
        cashier,
        { orderId: order!.id, method: "CASH", amountPaise: 10000n },
        `wp15-no-sess-pay-${tag}`,
      ),
    ).rejects.toMatchObject({
      status: 409,
      code: "CASH_SESSION_REQUIRED",
      message: expect.stringMatching(/open a cash session/i),
    });

    // 2. CASH refund with NO open session is rejected in the same way
    await expect(
      issueRefund(
        db,
        manager,
        {
          orderId: order!.id,
          method: "CASH",
          amountPaise: 5000n,
          reason: "No session test",
        },
        `wp15-no-sess-ref-${tag}`,
      ),
    ).rejects.toMatchObject({
      status: 409,
      code: "CASH_SESSION_REQUIRED",
      message: expect.stringMatching(/open a cash session/i),
    });

    // 3. Cashier opens session (₹1,000.00 = 100000 paise)
    const session = await openCashSession(db, cashier, {
      tillName: "Main",
      openingCashPaise: 100000n,
    });

    // 4. Opening a second session on same till rejected (both service AND direct DB unique index)
    await expect(
      openCashSession(db, cashier, { tillName: "Main", openingCashPaise: 50000n }),
    ).rejects.toMatchObject({ status: 409, code: "CASH_SESSION_ALREADY_OPEN" });

    let dbUniqueBlocked = false;
    try {
      await db.insert(cashSessions).values({
        businessId,
        tillName: "Main",
        openedBy: owner.id,
        openingCashPaise: 10000n,
      });
    } catch {
      dbUniqueBlocked = true;
    }
    expect(dbUniqueBlocked).toBe(true);

    // 5. Default Cashier lacks cash.paid_out (403 FORBIDDEN).
    //    Actor WITH cash.paid_out (no manager override) is blocked above ₹500 limit (403 PAID_OUT_LIMIT_EXCEEDED)
    //    and allowed within the ₹500 limit; Manager is allowed above ₹500.
    const cashierWithPaidOut: AuthenticatedUser = {
      ...cashier,
      permissions: new Set([...cashier.permissions, "cash.paid_out"]),
    };

    await expect(
      recordPaidOut(db, cashier, {
        sessionId: session.id,
        amountPaise: 10000n,
        reason: "No permission",
      }),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

    await expect(
      recordPaidOut(db, cashierWithPaidOut, {
        sessionId: session.id,
        amountPaise: 60000n,
        reason: "Gas cylinder",
      }),
    ).rejects.toMatchObject({ status: 403, code: "PAID_OUT_LIMIT_EXCEEDED" });

    await recordPaidOut(db, manager, {
      sessionId: session.id,
      amountPaise: 60000n,
      reason: "Gas cylinder",
    });

    // 6. Build >= 20 mixed movements (1 OPENING + 12 SALE + 5 REFUND + 4 PAID_OUT = 22 total!)
    let expectedSales = 0n;
    for (let i = 0; i < 12; i++) {
      const amt = BigInt(15000 + i * 1000); // 15000..26000 = sum 246000
      expectedSales += amt;
      const res = await recordPayment(
        db,
        cashier,
        { orderId: order!.id, method: "CASH", amountPaise: amt },
        `wp15-sale-${tag}-${i}`,
      );
      expect(res.body.payment.cashSessionId).toBe(session.id);
    }

    let expectedRefunds = 0n;
    for (let i = 0; i < 5; i++) {
      const amt = BigInt(5000 + i * 500); // 5000..7000 = sum 30000
      expectedRefunds += amt;
      const res = await issueRefund(
        db,
        manager,
        {
          orderId: order!.id,
          method: "CASH",
          amountPaise: amt,
          reason: `Cash refund ${i}`,
        },
        `wp15-ref-${tag}-${i}`,
      );
      expect(res.body.refund.cashSessionId).toBe(session.id);
    }

    let expectedPaidOuts = 60000n; // gas cylinder above
    for (let i = 0; i < 3; i++) {
      const amt = 10000n; // ₹100 each (within Cashier limit)
      expectedPaidOuts += amt;
      await recordPaidOut(db, cashierWithPaidOut, {
        sessionId: session.id,
        amountPaise: amt,
        reason: `Ice bag ${i}`,
      });
    }

    // 7. CASH expense does NOT create a cash_movements row (DEC-38)
    const exp = await createExpense(db, manager, {
      category: "Utilities",
      amountPaise: 25000n,
      paymentMethod: "CASH",
      vendor: "Local Vendor",
    });
    expect(exp.amountPaise).toBe("25000");

    const allMvs = await db
      .select()
      .from(cashMovements)
      .where(eq(cashMovements.cashSessionId, session.id));
    expect(allMvs.length).toBe(22); // 1 opening + 12 sales + 5 refunds + 4 paid-outs

    const expectedClosing = 100000n + expectedSales - expectedRefunds - expectedPaidOuts;
    const countedClosing = expectedClosing - 2000n; // ₹20.00 short

    // 8. Nonzero variance without reason rejected
    await expect(
      closeCashSession(db, cashier, {
        sessionId: session.id,
        countedClosingPaise: countedClosing,
        varianceReason: null,
      }),
    ).rejects.toMatchObject({ status: 400, code: "VARIANCE_REASON_REQUIRED" });

    // 9. Close with variance reason -> writes audit log
    const closed = await closeCashSession(db, cashier, {
      sessionId: session.id,
      countedClosingPaise: countedClosing,
      varianceReason: "Minor coin shortage",
    });
    expect(closed.expectedClosingPaise).toBe(expectedClosing.toString());
    expect(closed.countedClosingPaise).toBe(countedClosing.toString());
    expect(closed.variancePaise).toBe("-2000");

    console.log(
      `[WP-15 daily close fixture] opening=100000 sales=${expectedSales} refunds=${expectedRefunds} paidOuts=${expectedPaidOuts} expected=${expectedClosing} counted=${countedClosing} variance=-2000 movements=${allMvs.length}`,
    );

    const closeAudits = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.businessId, businessId),
          eq(auditLogs.action, "cash_session.closed"),
          eq(auditLogs.entityId, session.id),
        ),
      );
    expect(closeAudits.length).toBe(1);
    expect(closeAudits[0]?.afterJson).toMatchObject({
      expectedClosingPaise: expectedClosing.toString(),
      countedClosingPaise: countedClosing.toString(),
      variancePaise: "-2000",
    });

    // 10. Closed session rejects new movement (service AND DB trigger)
    await expect(
      db.transaction(async (tx) => {
        await recordCashMovementInTx(tx, {
          cashSessionId: session.id,
          kind: "PAID_OUT",
          amountPaise: -1000n,
          reason: "After close",
          recordedBy: manager.id,
        });
      }),
    ).rejects.toMatchObject({ status: 409, code: "CASH_SESSION_CLOSED" });

    let triggerInsertBlocked = false;
    try {
      await db.insert(cashMovements).values({
        cashSessionId: session.id,
        kind: "PAID_OUT",
        amountPaise: -1000n,
        reason: "Direct SQL after close",
        recordedBy: manager.id,
      });
    } catch {
      triggerInsertBlocked = true;
    }
    expect(triggerInsertBlocked).toBe(true);

    // Append-only trigger blocks UPDATE on cash_movements
    let triggerUpdateBlocked = false;
    try {
      await db
        .update(cashMovements)
        .set({ reason: "tampered" })
        .where(eq(cashMovements.cashSessionId, session.id));
    } catch {
      triggerUpdateBlocked = true;
    }
    expect(triggerUpdateBlocked).toBe(true);

    // 11. RBAC: daily close report requires report.view_financial; Kitchen & Dispatch blocked everywhere
    await expect(getCashReconciliationReport(db, cashier, session.id)).rejects.toMatchObject({
      status: 403,
    });
    const mgrReport = await getCashReconciliationReport(db, manager, session.id);
    expect(mgrReport.selectedSession?.variancePaise).toBe("-2000");
    expect(mgrReport.movements.length).toBe(22);

    for (const actor of [kitchen, dispatch]) {
      await expect(
        openCashSession(db, actor, { tillName: "Alt", openingCashPaise: 0n }),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        recordPaidOut(db, actor, { sessionId: session.id, amountPaise: 100n, reason: "nope" }),
      ).rejects.toMatchObject({ status: 403 });
      await expect(getCashReconciliationReport(db, actor, session.id)).rejects.toMatchObject({
        status: 403,
      });
    }
  });
});
