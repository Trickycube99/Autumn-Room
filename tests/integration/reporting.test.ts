import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import { computePercentiles } from "@/lib/reporting";
import type { AuthenticatedUser } from "@/server/auth/session";
import { closeDatabase, getDb } from "@/server/db";
import {
  aggregatorOrders,
  auditLogs,
  businesses,
  businessSettings,
  orders,
  orderStatusEvents,
  payments,
  refunds,
  users,
} from "@/server/db/schema";
import { seedIdentity } from "@/server/db/seed-identity";
import {
  generateCsvExport,
  getCostValuationReport,
  getDashboardOverview,
  getFinancialReports,
  getOperationalReports,
} from "@/server/services/reporting";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

describe("WP-14 dashboard, golden sales, IST boundaries, CSV audit, RBAC, and 1000-order perf", () => {
  const tag = randomUUID().slice(0, 8).toUpperCase();
  const businessId = randomUUID();
  const perfBusinessId = randomUUID();
  let owner: AuthenticatedUser;
  let manager: AuthenticatedUser;
  let cashier: AuthenticatedUser;
  let kitchen: AuthenticatedUser;
  let dispatch: AuthenticatedUser;
  let perfOwner: AuthenticatedUser;

  beforeAll(async () => {
    const db = getDb();
    const seeded = await seedIdentity(db);

    await db.insert(businesses).values([
      { id: businessId, name: `WP14 Reports ${tag}`, invoicePrefix: `R${tag.slice(0, 3)}` },
      { id: perfBusinessId, name: `WP14 Perf ${tag}`, invoicePrefix: `Q${tag.slice(0, 3)}` },
    ]);
    await db.insert(businessSettings).values([
      { businessId, negativeStockPolicy: "WARN_OVERRIDE", managerRefundLimitPaise: 50000n },
      {
        businessId: perfBusinessId,
        negativeStockPolicy: "WARN_OVERRIDE",
        managerRefundLimitPaise: 50000n,
      },
    ]);

    async function makeActor(
      bizId: string,
      label: string,
      roleKey: "owner" | "manager" | "cashier" | "kitchen" | "dispatch",
    ): Promise<AuthenticatedUser> {
      const id = randomUUID();
      const email = `wp14-${label}-${tag.toLowerCase()}@autumnroom.local`;
      await db.insert(users).values({
        id,
        businessId: bizId,
        fullName: `WP14 ${label} ${tag}`,
        email,
        roleId: seeded.roleIds[roleKey],
      });
      return {
        id,
        businessId: bizId,
        fullName: `WP14 ${label} ${tag}`,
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

    owner = await makeActor(businessId, "owner", "owner");
    manager = await makeActor(businessId, "manager", "manager");
    cashier = await makeActor(businessId, "cashier", "cashier");
    kitchen = await makeActor(businessId, "kitchen", "kitchen");
    dispatch = await makeActor(businessId, "dispatch", "dispatch");
    perfOwner = await makeActor(perfBusinessId, "perf", "owner");
  });

  afterAll(async () => {
    await closeDatabase();
  });

  it("matches hand-calculated golden daily gross/net sales, channel mix, cancellations, refunds, and IST boundaries", async () => {
    const db = getDb();

    /**
     * Hand calculation for IST date 2026-12-20 (UTC: [2026-12-19T18:30:00Z, 2026-12-20T18:30:00Z)):
     *  1) PHONE    2026-12-19T23:59:00Z (= 2026-12-20 05:29 IST)  total = ₹300.00 (30000)
     *  2) WHATSAPP 2026-12-20T06:00:00Z (= 2026-12-20 11:30 IST)  total = ₹250.50 (25050)
     *  3) WALK_IN  2026-12-20T10:00:00Z (= 2026-12-20 15:30 IST)  total = ₹199.50 (19950)
     *  4) OTHER    2026-12-20T12:00:00Z (= 2026-12-20 17:30 IST)  total = ₹100.00 (10000)
     *  5) ZOMATO   2026-12-20T14:00:00Z (= 2026-12-20 19:30 IST)  total = ₹420.00 (42000), comm = ₹75.60 (7560)
     *  6) SWIGGY   2026-12-20T18:29:00Z (= 2026-12-20 23:59 IST)  total = ₹500.00 (50000), comm = ₹90.00 (9000)
     *  7) PHONE    2026-12-20T08:00:00Z (= 2026-12-20 13:30 IST)  CANCELLED total = ₹999.00 (99900) -> EXCLUDED from gross!
     *  8) WALK_IN  2026-12-20T18:31:00Z (= 2026-12-21 00:01 IST)  total = ₹888.00 (88800) -> NEXT IST DAY (excluded from 2026-12-20)!
     *
     *  Refund on 2026-12-20 against order 1 (UPI): ₹50.00 (5000)
     *
     *  Expected for 2026-12-20 IST:
     *    orderCount                = 6
     *    cancelledCount            = 1
     *    cancelledTotalPaise       = 99900
     *    grossSalesPaise           = 30000 + 25050 + 19950 + 10000 + 42000 + 50000 = 177000 (₹1,770.00)
     *    refundsPaise              = 5000  (₹50.00)
     *    netSalesPaise             = 177000 - 5000 = 172000 (₹1,720.00)
     *    aggregatorCommissionPaise = 7560 + 9000 = 16560 (₹165.60)
     */
    const insertOrd = async (params: {
      num: string;
      channel: "PHONE" | "WHATSAPP" | "WALK_IN" | "OTHER" | "ZOMATO" | "SWIGGY";
      status: "COMPLETED" | "CANCELLED";
      total: bigint;
      receivedAt: string;
      extRef?: string;
      comm?: bigint;
      cancelReason?: string;
    }) => {
      const [row] = await db
        .insert(orders)
        .values({
          businessId,
          orderNumber: params.num,
          channel: params.channel,
          externalReference: params.extRef ?? null,
          fulfilment: "PICKUP",
          status: params.status,
          paymentState: params.status === "COMPLETED" ? "PAID" : "UNPAID",
          subtotalPaise: params.total,
          discountPaise: 0n,
          deliveryFeePaise: 0n,
          taxPaise: 0n,
          totalPaise: params.total,
          amountPaidPaise: params.status === "COMPLETED" ? params.total : 0n,
          receivedAt: new Date(params.receivedAt),
          createdBy: owner.id,
        })
        .returning();
      if (
        params.comm !== undefined &&
        (params.channel === "ZOMATO" || params.channel === "SWIGGY")
      ) {
        await db.insert(aggregatorOrders).values({
          orderId: row!.id,
          channel: params.channel,
          aggregatorOrderRef: params.extRef!,
          commissionPaise: params.comm,
          settlementStatus: "PENDING",
          createdByManual: true,
        });
      }
      if (params.status === "CANCELLED" && params.cancelReason) {
        await db.insert(orderStatusEvents).values({
          orderId: row!.id,
          fromStatus: "NEW",
          toStatus: "CANCELLED",
          changedBy: owner.id,
          reason: params.cancelReason,
          createdAt: new Date(params.receivedAt),
        });
      }
      return row!;
    };

    const o1 = await insertOrd({
      num: `AR-G1-${tag}`,
      channel: "PHONE",
      status: "COMPLETED",
      total: 30000n,
      receivedAt: "2026-12-19T23:59:00Z", // 2026-12-20 05:29 IST!
    });
    await insertOrd({
      num: `AR-G2-${tag}`,
      channel: "WHATSAPP",
      status: "COMPLETED",
      total: 25050n,
      receivedAt: "2026-12-20T06:00:00Z",
    });
    await insertOrd({
      num: `AR-G3-${tag}`,
      channel: "WALK_IN",
      status: "COMPLETED",
      total: 19950n,
      receivedAt: "2026-12-20T10:00:00Z",
    });
    await insertOrd({
      num: `AR-G4-${tag}`,
      channel: "OTHER",
      status: "COMPLETED",
      total: 10000n,
      receivedAt: "2026-12-20T12:00:00Z",
    });
    await insertOrd({
      num: `AR-G5-${tag}`,
      channel: "ZOMATO",
      status: "COMPLETED",
      total: 42000n,
      receivedAt: "2026-12-20T14:00:00Z",
      extRef: `ZOM-${tag}`,
      comm: 7560n,
    });
    await insertOrd({
      num: `AR-G6-${tag}`,
      channel: "SWIGGY",
      status: "COMPLETED",
      total: 50000n,
      receivedAt: "2026-12-20T18:29:00Z", // 2026-12-20 23:59 IST
      extRef: `SWG-${tag}`,
      comm: 9000n,
    });
    await insertOrd({
      num: `AR-G7-${tag}`,
      channel: "PHONE",
      status: "CANCELLED",
      total: 99900n,
      receivedAt: "2026-12-20T08:00:00Z",
      cancelReason: "Duplicate order",
    });
    await insertOrd({
      num: `AR-G8-${tag}`,
      channel: "WALK_IN",
      status: "COMPLETED",
      total: 88800n,
      receivedAt: "2026-12-20T18:31:00Z", // 2026-12-21 00:01 IST (next day!)
    });

    const [pay1] = await db
      .insert(payments)
      .values({
        businessId,
        orderId: o1.id,
        method: "UPI",
        amountPaise: 30000n,
        recordedBy: owner.id,
        createdAt: new Date("2026-12-20T00:00:00Z"),
      })
      .returning();
    await db.insert(refunds).values({
      businessId,
      orderId: o1.id,
      originalPaymentId: pay1!.id,
      method: "UPI",
      amountPaise: 5000n,
      reason: "Partial refund",
      issuedBy: owner.id,
      createdAt: new Date("2026-12-20T05:00:00Z"),
    });

    const report = await getFinancialReports(db, manager, {
      fromIst: "2026-12-20",
      toIst: "2026-12-20",
      granularity: "daily",
    });

    console.log(
      `[WP-14 golden test] expectedGross=177000 actualGross=${report.totals.grossSalesPaise} expectedNet=172000 actualNet=${report.totals.netSalesPaise}`,
    );
    expect(report.totals.orderCount).toBe(6);
    expect(report.totals.cancelledCount).toBe(1);
    expect(report.totals.cancelledTotalPaise).toBe("99900");
    expect(report.totals.grossSalesPaise).toBe("177000");
    expect(report.totals.refundsPaise).toBe("5000");
    expect(report.totals.netSalesPaise).toBe("172000");
    expect(report.totals.aggregatorCommissionPaise).toBe("16560");

    // Verify all 6 channels separated; commission ONLY on aggregator lines
    const byCh = new Map(report.channelMix.map((c) => [c.channel, c]));
    expect(byCh.get("PHONE")?.grossSalesPaise).toBe("30000");
    expect(byCh.get("PHONE")?.commissionPaise).toBeUndefined();
    expect(byCh.get("WHATSAPP")?.grossSalesPaise).toBe("25050");
    expect(byCh.get("WALK_IN")?.grossSalesPaise).toBe("19950");
    expect(byCh.get("OTHER")?.grossSalesPaise).toBe("10000");
    expect(byCh.get("ZOMATO")?.commissionPaise).toBe("7560");
    expect(byCh.get("SWIGGY")?.commissionPaise).toBe("9000");

    // Next IST day (2026-12-21) has the 00:01 IST order only
    const nextDay = await getFinancialReports(db, manager, {
      fromIst: "2026-12-21",
      toIst: "2026-12-21",
      granularity: "daily",
    });
    expect(nextDay.totals.orderCount).toBe(1);
    expect(nextDay.totals.grossSalesPaise).toBe("88800");

    // CSV export writes exact rupee amounts and creates audit_logs entry
    const exported = await generateCsvExport(db, manager, {
      kind: "sales",
      fromIst: "2026-12-20",
      toIst: "2026-12-20",
    });
    expect(exported.csv).toContain("420.00");
    expect(exported.csv).toContain("75.60");
    expect(exported.csv).toContain("250.50");

    const audits = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.businessId, businessId),
          eq(auditLogs.action, "data.exported"),
          eq(auditLogs.actorUserId, manager.id),
        ),
      );
    expect(audits.length).toBeGreaterThanOrEqual(1);
    expect(audits[0]?.afterJson).toMatchObject({
      kind: "sales",
      fromIst: "2026-12-20",
      toIst: "2026-12-20",
    });

    // RBAC checks
    await expect(
      getFinancialReports(db, kitchen, {
        fromIst: "2026-12-20",
        toIst: "2026-12-20",
        granularity: "daily",
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(getCostValuationReport(db, kitchen)).rejects.toMatchObject({ status: 403 });
    await expect(
      getFinancialReports(db, dispatch, {
        fromIst: "2026-12-20",
        toIst: "2026-12-20",
        granularity: "daily",
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(getCostValuationReport(db, dispatch)).rejects.toMatchObject({ status: 403 });
    await expect(
      getFinancialReports(db, cashier, {
        fromIst: "2026-12-20",
        toIst: "2026-12-20",
        granularity: "daily",
      }),
    ).rejects.toMatchObject({ status: 403 });
    const cashierOps = await getOperationalReports(db, cashier, {
      fromIst: "2026-12-20",
      toIst: "2026-12-20",
    });
    expect(cashierOps.orderCountsByChannel.length).toBeGreaterThanOrEqual(1);
  });

  it("loads dashboard within 2s p75 on a 1000-order fixture (performance benchmark)", async () => {
    const db = getDb();
    const now = new Date();
    const batchRows = Array.from({ length: 1000 }, (_, i) => ({
      businessId: perfBusinessId,
      orderNumber: `AR-P${String(i + 1).padStart(4, "0")}-${tag}`,
      channel: (["PHONE", "WHATSAPP", "WALK_IN", "OTHER"] as const)[i % 4]!,
      fulfilment: "PICKUP" as const,
      status: (i % 15 === 0 ? "CANCELLED" : i % 5 === 0 ? "PREPARING" : "COMPLETED") as
        "CANCELLED" | "PREPARING" | "COMPLETED",
      paymentState: "PAID" as const,
      subtotalPaise: BigInt(15000 + (i % 10) * 1000),
      discountPaise: 0n,
      deliveryFeePaise: 0n,
      taxPaise: 0n,
      totalPaise: BigInt(15000 + (i % 10) * 1000),
      amountPaidPaise: BigInt(15000 + (i % 10) * 1000),
      receivedAt: new Date(now.getTime() - (i % 18) * 30 * 60 * 1000),
      createdBy: perfOwner.id,
    }));

    // Insert in chunks of 250
    for (let i = 0; i < batchRows.length; i += 250) {
      await db.insert(orders).values(batchRows.slice(i, i + 250));
    }

    // 2 warm-up runs + 10 measured runs
    await getDashboardOverview(db, perfOwner, now);
    await getDashboardOverview(db, perfOwner, now);

    const samples: number[] = [];
    for (let i = 0; i < 10; i++) {
      const start = performance.now();
      const dash = await getDashboardOverview(db, perfOwner, now);
      samples.push(Math.round((performance.now() - start) * 100) / 100);
      expect(dash.recentOrders.length).toBe(10);
    }

    const { p50, p75 } = computePercentiles(samples);
    console.log(
      `[WP-14 perf 1000 orders] p50=${p50}ms p75=${p75}ms samples=${JSON.stringify(samples)}`,
    );
    expect(p75).toBeLessThan(2000);
  }, 30_000);
});
