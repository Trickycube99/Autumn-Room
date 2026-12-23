import { sql } from "drizzle-orm";
import { toIstDateString } from "@/lib/ist";
import { parseQtyMillis, formatQtyMillis, computeCostPaise } from "@/lib/quantity";
import {
  AGGREGATOR_CHANNELS,
  buildCsv,
  DIRECT_CHANNELS,
  istDateRangeToUtcBounds,
  paiseToCsvRupees,
  type ReportGranularity,
} from "@/lib/reporting";
import { AppError } from "@/server/auth/errors";
import { requirePermission, type AuthenticatedUser } from "@/server/auth/session";
import type { Database } from "@/server/db";
import { writeAudit } from "./audit";

export const EXPORT_KINDS = ["orders", "sales", "inventory", "purchases"] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

// ---------------------------------------------------------------------------
// Overview dashboard (PRD 7.1, RPT-06)
// ---------------------------------------------------------------------------

export async function getDashboardOverview(
  db: Database,
  actor: AuthenticatedUser,
  now: Date = new Date(),
) {
  requirePermission(actor, "report.view");
  const canViewFinancial = actor.permissions.has("report.view_financial");
  const todayIst = toIstDateString(now);
  const { startUtc, endExclusiveUtc } = istDateRangeToUtcBounds(todayIst, todayIst);
  const startIso = startUtc.toISOString();
  const endIso = endExclusiveUtc.toISOString();

  const [
    todayKpiRows,
    inKitchenRows,
    lowStockCountRows,
    lowStockListRows,
    hourlyRows,
    overdueRows,
    pendingPoRows,
    recentOrdersRows,
  ] = await Promise.all([
    db.execute<{
      orders_today: number;
      gross_sales_today_paise: string;
      cancelled_today: number;
    }>(sql`
      SELECT
        COUNT(*) FILTER (WHERE status <> 'CANCELLED')::int AS orders_today,
        COALESCE(SUM(total_paise) FILTER (WHERE status <> 'CANCELLED'), 0)::text AS gross_sales_today_paise,
        COUNT(*) FILTER (WHERE status = 'CANCELLED')::int AS cancelled_today
      FROM public.orders
      WHERE business_id = ${actor.businessId}::uuid
        AND received_at >= ${startIso}::timestamptz
        AND received_at < ${endIso}::timestamptz
    `),
    db.execute<{ cnt: number }>(sql`
      SELECT COUNT(*)::int AS cnt
      FROM public.orders
      WHERE business_id = ${actor.businessId}::uuid
        AND status IN ('NEW', 'ACCEPTED', 'PREPARING')
    `),
    db.execute<{ cnt: number }>(sql`
      SELECT COUNT(*)::int AS cnt
      FROM public.v_stock_status
      WHERE business_id = ${actor.businessId}::uuid
        AND is_active = true
        AND stock_status IN ('OUT', 'LOW')
    `),
    db.execute<{
      ingredient_id: string;
      sku: string;
      name: string;
      on_hand_base: string;
      base_unit: string;
      stock_status: string;
    }>(sql`
      SELECT ingredient_id, sku, name, on_hand_base::text, base_unit, stock_status
      FROM public.v_stock_status
      WHERE business_id = ${actor.businessId}::uuid
        AND is_active = true
        AND stock_status IN ('OUT', 'LOW')
      ORDER BY CASE stock_status WHEN 'OUT' THEN 0 ELSE 1 END, name ASC
      LIMIT 8
    `),
    db.execute<{ hour_ist: number; order_count: number }>(sql`
      SELECT
        EXTRACT(HOUR FROM (received_at AT TIME ZONE 'Asia/Kolkata'))::int AS hour_ist,
        COUNT(*)::int AS order_count
      FROM public.orders
      WHERE business_id = ${actor.businessId}::uuid
        AND received_at >= ${startIso}::timestamptz
        AND received_at < ${endIso}::timestamptz
        AND status <> 'CANCELLED'
      GROUP BY 1
      ORDER BY 1
    `),
    db.execute<{
      id: string;
      order_number: string;
      status: string;
      age_minutes: number;
      target_minutes: number;
    }>(sql`
      SELECT
        o.id,
        o.order_number,
        o.status::text,
        FLOOR(EXTRACT(EPOCH FROM (now() - COALESCE(o.prep_started_at, o.received_at))) / 60)::int AS age_minutes,
        COALESCE(
          (SELECT ot.target_minutes FROM public.order_targets ot
           WHERE ot.business_id = o.business_id AND ot.category_id IS NULL LIMIT 1),
          15
        )::int AS target_minutes
      FROM public.orders o
      WHERE o.business_id = ${actor.businessId}::uuid
        AND o.status IN ('NEW', 'ACCEPTED', 'PREPARING')
        AND FLOOR(EXTRACT(EPOCH FROM (now() - COALESCE(o.prep_started_at, o.received_at))) / 60) >
            COALESCE(
              (SELECT ot.target_minutes FROM public.order_targets ot
               WHERE ot.business_id = o.business_id AND ot.category_id IS NULL LIMIT 1),
              15
            )
      ORDER BY age_minutes DESC
      LIMIT 8
    `),
    db.execute<{
      id: string;
      po_number: string;
      status: string;
      supplier_name: string;
    }>(sql`
      SELECT po.id, po.po_number, po.status, s.name AS supplier_name
      FROM public.purchase_orders po
      JOIN public.suppliers s ON s.id = po.supplier_id
      WHERE po.business_id = ${actor.businessId}::uuid
        AND po.status IN ('DRAFT', 'SENT', 'PARTIALLY_RECEIVED')
      ORDER BY po.created_at DESC
      LIMIT 8
    `),
    db.execute<{
      id: string;
      order_number: string;
      channel: string;
      status: string;
      received_at: Date;
      total_paise: string;
    }>(sql`
      SELECT id, order_number, channel::text, status::text, received_at, total_paise::text
      FROM public.orders
      WHERE business_id = ${actor.businessId}::uuid
      ORDER BY received_at DESC
      LIMIT 10
    `),
  ]);

  const hourlyMap = new Map(hourlyRows.map((r) => [r.hour_ist, r.order_count]));
  const hourlyVolume = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    label: `${String(hour).padStart(2, "0")}:00`,
    count: hourlyMap.get(hour) ?? 0,
  }));

  const kpi = todayKpiRows[0] ?? {
    orders_today: 0,
    gross_sales_today_paise: "0",
    cancelled_today: 0,
  };

  return {
    todayIst,
    kpis: {
      ordersToday: kpi.orders_today,
      cancelledToday: kpi.cancelled_today,
      ordersInKitchen: inKitchenRows[0]?.cnt ?? 0,
      lowStockCount: lowStockCountRows[0]?.cnt ?? 0,
      ...(canViewFinancial ? { grossSalesTodayPaise: kpi.gross_sales_today_paise } : {}),
    },
    hourlyVolume,
    needsAttention: {
      lowStock: lowStockListRows.map((r) => ({
        ingredientId: r.ingredient_id,
        sku: r.sku,
        name: r.name,
        onHandBase: r.on_hand_base,
        baseUnit: r.base_unit,
        stockStatus: r.stock_status,
      })),
      overdueOrders: overdueRows.map((r) => ({
        orderId: r.id,
        orderNumber: r.order_number,
        status: r.status,
        ageMinutes: r.age_minutes,
        targetMinutes: r.target_minutes,
      })),
      pendingPurchaseOrders: pendingPoRows.map((r) => ({
        poId: r.id,
        poNumber: r.po_number,
        status: r.status,
        supplierName: r.supplier_name,
      })),
      // WP-10 enforces inline owner approval at refund time, so unapproved high-value refunds cannot persist.
      refundsAwaitingApproval: 0,
    },
    recentOrders: recentOrdersRows.map((o) => ({
      id: o.id,
      orderNumber: o.order_number,
      channel: o.channel,
      status: o.status,
      receivedAt:
        o.received_at instanceof Date ? o.received_at.toISOString() : String(o.received_at),
      ...(canViewFinancial ? { totalPaise: o.total_paise } : {}),
    })),
  };
}

// ---------------------------------------------------------------------------
// Financial reports (strictly requires `report.view_financial`)
// ---------------------------------------------------------------------------

export async function getFinancialReports(
  db: Database,
  actor: AuthenticatedUser,
  params: { fromIst: string; toIst: string; granularity: ReportGranularity },
) {
  requirePermission(actor, "report.view_financial");
  const { startUtc, endExclusiveUtc } = istDateRangeToUtcBounds(params.fromIst, params.toIst);
  const startIso = startUtc.toISOString();
  const endIso = endExclusiveUtc.toISOString();

  const periodExpr =
    params.granularity === "monthly"
      ? sql`to_char(ist_date, 'YYYY-MM')`
      : params.granularity === "weekly"
        ? sql`to_char(date_trunc('week', ist_date::timestamp)::date, 'YYYY-MM-DD')`
        : sql`ist_date::text`;

  const [periodRows, channelRows, itemRows, cancelRows, refundRows] = await Promise.all([
    db.execute<{
      period: string;
      order_count: number;
      cancelled_count: number;
      cancelled_total_paise: string;
      gross_sales_paise: string;
      refunds_paise: string;
      net_sales_paise: string;
      subtotal_paise: string;
      discount_paise: string;
      delivery_fee_paise: string;
      tax_paise: string;
      aggregator_commission_paise: string;
    }>(sql`
      SELECT
        ${periodExpr} AS period,
        SUM(order_count)::int AS order_count,
        SUM(cancelled_count)::int AS cancelled_count,
        SUM(cancelled_total_paise)::text AS cancelled_total_paise,
        SUM(gross_sales_paise)::text AS gross_sales_paise,
        SUM(refunds_paise)::text AS refunds_paise,
        SUM(net_sales_paise)::text AS net_sales_paise,
        SUM(subtotal_paise)::text AS subtotal_paise,
        SUM(discount_paise)::text AS discount_paise,
        SUM(delivery_fee_paise)::text AS delivery_fee_paise,
        SUM(tax_paise)::text AS tax_paise,
        SUM(aggregator_commission_paise)::text AS aggregator_commission_paise
      FROM public.v_daily_sales_ist
      WHERE business_id = ${actor.businessId}::uuid
        AND ist_date >= ${params.fromIst}::date
        AND ist_date <= ${params.toIst}::date
      GROUP BY 1
      ORDER BY 1 ASC
    `),
    db.execute<{
      channel: string;
      order_count: number;
      cancelled_count: number;
      gross_sales_paise: string;
      refunds_paise: string;
      net_sales_paise: string;
      aggregator_commission_paise: string;
    }>(sql`
      SELECT
        channel::text AS channel,
        SUM(order_count)::int AS order_count,
        SUM(cancelled_count)::int AS cancelled_count,
        SUM(gross_sales_paise)::text AS gross_sales_paise,
        SUM(refunds_paise)::text AS refunds_paise,
        SUM(net_sales_paise)::text AS net_sales_paise,
        SUM(aggregator_commission_paise)::text AS aggregator_commission_paise
      FROM public.v_daily_sales_ist
      WHERE business_id = ${actor.businessId}::uuid
        AND ist_date >= ${params.fromIst}::date
        AND ist_date <= ${params.toIst}::date
      GROUP BY channel
      ORDER BY channel ASC
    `),
    db.execute<{
      product_name: string;
      variant_name: string | null;
      quantity_sold: number;
      sales_paise: string;
    }>(sql`
      SELECT
        oi.product_name_snapshot AS product_name,
        oi.variant_name_snapshot AS variant_name,
        SUM(oi.quantity)::int AS quantity_sold,
        SUM(oi.line_subtotal_paise)::text AS sales_paise
      FROM public.order_items oi
      JOIN public.orders o ON o.id = oi.order_id
      WHERE o.business_id = ${actor.businessId}::uuid
        AND o.status <> 'CANCELLED'
        AND o.received_at >= ${startIso}::timestamptz
        AND o.received_at < ${endIso}::timestamptz
      GROUP BY oi.product_name_snapshot, oi.variant_name_snapshot
      ORDER BY SUM(oi.line_subtotal_paise) DESC, oi.product_name_snapshot ASC
      LIMIT 100
    `),
    db.execute<{
      reason: string;
      cancel_count: number;
      cancel_value_paise: string;
    }>(sql`
      SELECT
        COALESCE(
          (SELECT e.reason FROM public.order_status_events e
           WHERE e.order_id = o.id AND e.to_status = 'CANCELLED'
           ORDER BY e.created_at DESC LIMIT 1),
          'No reason recorded'
        ) AS reason,
        COUNT(*)::int AS cancel_count,
        COALESCE(SUM(o.total_paise), 0)::text AS cancel_value_paise
      FROM public.orders o
      WHERE o.business_id = ${actor.businessId}::uuid
        AND o.status = 'CANCELLED'
        AND o.received_at >= ${startIso}::timestamptz
        AND o.received_at < ${endIso}::timestamptz
      GROUP BY 1
      ORDER BY cancel_count DESC
    `),
    db.execute<{
      method: string;
      refund_count: number;
      refund_value_paise: string;
    }>(sql`
      SELECT
        method::text AS method,
        COUNT(*)::int AS refund_count,
        COALESCE(SUM(amount_paise), 0)::text AS refund_value_paise
      FROM public.refunds
      WHERE business_id = ${actor.businessId}::uuid
        AND created_at >= ${startIso}::timestamptz
        AND created_at < ${endIso}::timestamptz
      GROUP BY method
      ORDER BY method ASC
    `),
  ]);

  let totalOrders = 0;
  let totalCancelled = 0;
  let totalCancelledPaise = 0n;
  let totalGrossPaise = 0n;
  let totalRefundsPaise = 0n;
  let totalCommissionPaise = 0n;
  for (const r of periodRows) {
    totalOrders += r.order_count;
    totalCancelled += r.cancelled_count;
    totalCancelledPaise += BigInt(r.cancelled_total_paise);
    totalGrossPaise += BigInt(r.gross_sales_paise);
    totalRefundsPaise += BigInt(r.refunds_paise);
    totalCommissionPaise += BigInt(r.aggregator_commission_paise);
  }

  const channelMap = new Map(channelRows.map((c) => [c.channel, c]));
  const allChannels = [...DIRECT_CHANNELS, ...AGGREGATOR_CHANNELS];
  const channelMix = allChannels.map((channel) => {
    const isAggregator = (AGGREGATOR_CHANNELS as readonly string[]).includes(channel);
    const row = channelMap.get(channel);
    return {
      channel,
      group: isAggregator ? ("AGGREGATOR" as const) : ("DIRECT" as const),
      orderCount: row?.order_count ?? 0,
      cancelledCount: row?.cancelled_count ?? 0,
      grossSalesPaise: row?.gross_sales_paise ?? "0",
      refundsPaise: row?.refunds_paise ?? "0",
      netSalesPaise: row?.net_sales_paise ?? "0",
      ...(isAggregator ? { commissionPaise: row?.aggregator_commission_paise ?? "0" } : {}),
    };
  });

  return {
    fromIst: params.fromIst,
    toIst: params.toIst,
    granularity: params.granularity,
    totals: {
      orderCount: totalOrders,
      cancelledCount: totalCancelled,
      cancelledTotalPaise: totalCancelledPaise.toString(),
      grossSalesPaise: totalGrossPaise.toString(),
      refundsPaise: totalRefundsPaise.toString(),
      netSalesPaise: (totalGrossPaise - totalRefundsPaise).toString(),
      aggregatorCommissionPaise: totalCommissionPaise.toString(),
    },
    salesByPeriod: periodRows.map((r) => ({
      period: r.period,
      orderCount: r.order_count,
      cancelledCount: r.cancelled_count,
      cancelledTotalPaise: r.cancelled_total_paise,
      grossSalesPaise: r.gross_sales_paise,
      refundsPaise: r.refunds_paise,
      netSalesPaise: r.net_sales_paise,
      subtotalPaise: r.subtotal_paise,
      discountPaise: r.discount_paise,
      deliveryFeePaise: r.delivery_fee_paise,
      taxPaise: r.tax_paise,
      aggregatorCommissionPaise: r.aggregator_commission_paise,
    })),
    channelMix,
    itemPerformance: itemRows.map((r) => ({
      productName: r.product_name,
      variantName: r.variant_name,
      quantitySold: r.quantity_sold,
      salesPaise: r.sales_paise,
    })),
    cancellations: cancelRows.map((r) => ({
      reason: r.reason,
      count: r.cancel_count,
      valuePaise: r.cancel_value_paise,
    })),
    refundsByMethod: refundRows.map((r) => ({
      method: r.method,
      count: r.refund_count,
      valuePaise: r.refund_value_paise,
    })),
  };
}

// ---------------------------------------------------------------------------
// Cost & valuation report (strictly requires `inventory.view_cost`)
// ---------------------------------------------------------------------------

export async function getCostValuationReport(db: Database, actor: AuthenticatedUser) {
  requirePermission(actor, "inventory.view_cost");

  const rows = await db.execute<{
    ingredient_id: string;
    sku: string;
    name: string;
    base_unit: string;
    on_hand_base: string;
    stock_status: string;
    unit_cost_paise: string;
  }>(sql`
    SELECT
      v.ingredient_id,
      v.sku,
      v.name,
      v.base_unit,
      v.on_hand_base::text,
      v.stock_status,
      COALESCE(
        (SELECT b.unit_cost_paise FROM public.ingredient_batches b
         WHERE b.ingredient_id = v.ingredient_id AND b.unit_cost_paise IS NOT NULL
         ORDER BY b.created_at DESC LIMIT 1),
        i.default_unit_cost_paise,
        0
      )::text AS unit_cost_paise
    FROM public.v_stock_status v
    JOIN public.ingredients i ON i.id = v.ingredient_id
    WHERE v.business_id = ${actor.businessId}::uuid
      AND v.is_active = true
    ORDER BY v.name ASC
  `);

  let totalValuationPaise = 0n;
  const items = rows.map((r) => {
    const onHandMillis = parseQtyMillis(r.on_hand_base);
    const unitCost = BigInt(r.unit_cost_paise);
    const valuation = onHandMillis > 0n ? computeCostPaise(onHandMillis, unitCost) : 0n;
    totalValuationPaise += valuation;
    return {
      ingredientId: r.ingredient_id,
      sku: r.sku,
      name: r.name,
      baseUnit: r.base_unit,
      onHandBase: r.on_hand_base,
      stockStatus: r.stock_status,
      unitCostPaise: unitCost.toString(),
      valuationPaise: valuation.toString(),
    };
  });

  return {
    totalValuationPaise: totalValuationPaise.toString(),
    items,
  };
}

// ---------------------------------------------------------------------------
// Operational reports (requires `report.view` — no sales amounts or costs)
// ---------------------------------------------------------------------------

export async function getOperationalReports(
  db: Database,
  actor: AuthenticatedUser,
  params: { fromIst: string; toIst: string },
) {
  requirePermission(actor, "report.view");
  const { startUtc, endExclusiveUtc } = istDateRangeToUtcBounds(params.fromIst, params.toIst);
  const startIso = startUtc.toISOString();
  const endIso = endExclusiveUtc.toISOString();

  const [countByChannelRows, stockUsageRows, wastageRows, lowStockRows] = await Promise.all([
    db.execute<{
      channel: string;
      order_count: number;
      cancelled_count: number;
    }>(sql`
      SELECT
        channel::text AS channel,
        SUM(order_count)::int AS order_count,
        SUM(cancelled_count)::int AS cancelled_count
      FROM public.v_daily_sales_ist
      WHERE business_id = ${actor.businessId}::uuid
        AND ist_date >= ${params.fromIst}::date
        AND ist_date <= ${params.toIst}::date
      GROUP BY channel
      ORDER BY channel ASC
    `),
    db.execute<{
      ingredient_id: string;
      name: string;
      base_unit: string;
      net_consumed_base: string;
    }>(sql`
      SELECT
        i.id AS ingredient_id,
        i.name,
        i.base_unit,
        (-SUM(m.quantity_delta_base))::text AS net_consumed_base
      FROM public.stock_movements m
      JOIN public.ingredients i ON i.id = m.ingredient_id
      WHERE m.business_id = ${actor.businessId}::uuid
        AND m.movement_type IN ('RECIPE_CONSUMPTION', 'MODIFIER_CONSUMPTION', 'RECIPE_RESTORE', 'MODIFIER_RESTORE')
        AND m.created_at >= ${startIso}::timestamptz
        AND m.created_at < ${endIso}::timestamptz
      GROUP BY i.id, i.name, i.base_unit
      ORDER BY i.name ASC
    `),
    db.execute<{
      ingredient_id: string;
      name: string;
      base_unit: string;
      movement_type: string;
      reason: string;
      qty_base: string;
    }>(sql`
      SELECT
        i.id AS ingredient_id,
        i.name,
        i.base_unit,
        m.movement_type::text,
        COALESCE(m.reason, 'No reason recorded') AS reason,
        (-SUM(m.quantity_delta_base))::text AS qty_base
      FROM public.stock_movements m
      JOIN public.ingredients i ON i.id = m.ingredient_id
      WHERE m.business_id = ${actor.businessId}::uuid
        AND m.movement_type IN ('WASTAGE', 'SPOILAGE', 'EXPIRY_WRITE_OFF')
        AND m.created_at >= ${startIso}::timestamptz
        AND m.created_at < ${endIso}::timestamptz
      GROUP BY i.id, i.name, i.base_unit, m.movement_type, COALESCE(m.reason, 'No reason recorded')
      ORDER BY i.name ASC
    `),
    db.execute<{
      ingredient_id: string;
      sku: string;
      name: string;
      base_unit: string;
      on_hand_base: string;
      reorder_level_base: string;
      stock_status: string;
    }>(sql`
      SELECT
        ingredient_id,
        sku,
        name,
        base_unit,
        on_hand_base::text,
        reorder_level_base::text,
        stock_status
      FROM public.v_stock_status
      WHERE business_id = ${actor.businessId}::uuid
        AND is_active = true
        AND stock_status IN ('OUT', 'LOW')
      ORDER BY CASE stock_status WHEN 'OUT' THEN 0 ELSE 1 END, name ASC
    `),
  ]);

  return {
    fromIst: params.fromIst,
    toIst: params.toIst,
    orderCountsByChannel: countByChannelRows.map((r) => ({
      channel: r.channel,
      orderCount: r.order_count,
      cancelledCount: r.cancelled_count,
    })),
    stockUsage: stockUsageRows.map((r) => ({
      ingredientId: r.ingredient_id,
      name: r.name,
      baseUnit: r.base_unit,
      netConsumedBase: formatQtyMillis(parseQtyMillis(r.net_consumed_base)),
    })),
    wastage: wastageRows.map((r) => ({
      ingredientId: r.ingredient_id,
      name: r.name,
      baseUnit: r.base_unit,
      movementType: r.movement_type,
      reason: r.reason,
      qtyBase: formatQtyMillis(parseQtyMillis(r.qty_base)),
    })),
    lowStock: lowStockRows.map((r) => ({
      ingredientId: r.ingredient_id,
      sku: r.sku,
      name: r.name,
      baseUnit: r.base_unit,
      onHandBase: r.on_hand_base,
      reorderLevelBase: r.reorder_level_base,
      stockStatus: r.stock_status,
    })),
  };
}

// ---------------------------------------------------------------------------
// CSV exports (RPT-05 — exact BigInt paise->rupees, always audited)
// ---------------------------------------------------------------------------

export async function generateCsvExport(
  db: Database,
  actor: AuthenticatedUser,
  params: { kind: ExportKind; fromIst: string; toIst: string },
): Promise<{ filename: string; csv: string; rowCount: number }> {
  requirePermission(actor, "export.run");
  const { startUtc, endExclusiveUtc } = istDateRangeToUtcBounds(params.fromIst, params.toIst);
  const startIso = startUtc.toISOString();
  const endIso = endExclusiveUtc.toISOString();
  const canViewCost = actor.permissions.has("inventory.view_cost");

  if (params.kind === "orders" || params.kind === "sales") {
    requirePermission(actor, "report.view_financial");
  }

  let headers: string[] = [];
  let rows: Array<Array<string | number | null>> = [];

  if (params.kind === "orders") {
    const data = await db.execute<{
      order_number: string;
      received_ist: string;
      channel: string;
      status: string;
      payment_state: string;
      subtotal_paise: string;
      discount_paise: string;
      delivery_fee_paise: string;
      tax_paise: string;
      total_paise: string;
      amount_paid_paise: string;
    }>(sql`
      SELECT
        order_number,
        to_char(received_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS') AS received_ist,
        channel::text,
        status::text,
        payment_state::text,
        subtotal_paise::text,
        discount_paise::text,
        delivery_fee_paise::text,
        tax_paise::text,
        total_paise::text,
        amount_paid_paise::text
      FROM public.orders
      WHERE business_id = ${actor.businessId}::uuid
        AND received_at >= ${startIso}::timestamptz
        AND received_at < ${endIso}::timestamptz
      ORDER BY received_at ASC
    `);
    headers = [
      "Order Number",
      "Received (IST)",
      "Channel",
      "Status",
      "Payment State",
      "Subtotal (INR)",
      "Discount (INR)",
      "Delivery Fee (INR)",
      "Tax (INR)",
      "Total (INR)",
      "Paid (INR)",
    ];
    rows = data.map((r) => [
      r.order_number,
      r.received_ist,
      r.channel,
      r.status,
      r.payment_state,
      paiseToCsvRupees(BigInt(r.subtotal_paise)),
      paiseToCsvRupees(BigInt(r.discount_paise)),
      paiseToCsvRupees(BigInt(r.delivery_fee_paise)),
      paiseToCsvRupees(BigInt(r.tax_paise)),
      paiseToCsvRupees(BigInt(r.total_paise)),
      paiseToCsvRupees(BigInt(r.amount_paid_paise)),
    ]);
  } else if (params.kind === "sales") {
    const data = await db.execute<{
      ist_date: string;
      channel: string;
      order_count: number;
      cancelled_count: number;
      cancelled_total_paise: string;
      gross_sales_paise: string;
      refunds_paise: string;
      net_sales_paise: string;
      aggregator_commission_paise: string;
    }>(sql`
      SELECT
        ist_date::text,
        channel::text,
        order_count,
        cancelled_count,
        cancelled_total_paise::text,
        gross_sales_paise::text,
        refunds_paise::text,
        net_sales_paise::text,
        aggregator_commission_paise::text
      FROM public.v_daily_sales_ist
      WHERE business_id = ${actor.businessId}::uuid
        AND ist_date >= ${params.fromIst}::date
        AND ist_date <= ${params.toIst}::date
      ORDER BY ist_date ASC, channel ASC
    `);
    headers = [
      "Date (IST)",
      "Channel",
      "Orders",
      "Cancelled Orders",
      "Cancelled Value (INR)",
      "Gross Sales (INR)",
      "Refunds (INR)",
      "Net Sales (INR)",
      "Aggregator Commission (INR)",
    ];
    rows = data.map((r) => [
      r.ist_date,
      r.channel,
      r.order_count,
      r.cancelled_count,
      paiseToCsvRupees(BigInt(r.cancelled_total_paise)),
      paiseToCsvRupees(BigInt(r.gross_sales_paise)),
      paiseToCsvRupees(BigInt(r.refunds_paise)),
      paiseToCsvRupees(BigInt(r.net_sales_paise)),
      paiseToCsvRupees(BigInt(r.aggregator_commission_paise)),
    ]);
  } else if (params.kind === "inventory") {
    const data = await db.execute<{
      sku: string;
      name: string;
      base_unit: string;
      on_hand_base: string;
      reorder_level_base: string;
      stock_status: string;
      unit_cost_paise: string;
    }>(sql`
      SELECT
        v.sku,
        v.name,
        v.base_unit,
        v.on_hand_base::text,
        v.reorder_level_base::text,
        v.stock_status,
        COALESCE(i.default_unit_cost_paise, 0)::text AS unit_cost_paise
      FROM public.v_stock_status v
      JOIN public.ingredients i ON i.id = v.ingredient_id
      WHERE v.business_id = ${actor.businessId}::uuid
      ORDER BY v.name ASC
    `);
    headers = [
      "SKU",
      "Ingredient",
      "Base Unit",
      "On Hand",
      "Reorder Level",
      "Status",
      ...(canViewCost ? ["Unit Cost (INR)", "Valuation (INR)"] : []),
    ];
    rows = data.map((r) => {
      const base = [
        r.sku,
        r.name,
        r.base_unit,
        r.on_hand_base,
        r.reorder_level_base,
        r.stock_status,
      ];
      if (!canViewCost) return base;
      const unitCost = BigInt(r.unit_cost_paise);
      const onHandMillis = parseQtyMillis(r.on_hand_base);
      const valPaise = onHandMillis > 0n ? computeCostPaise(onHandMillis, unitCost) : 0n;
      return [...base, paiseToCsvRupees(unitCost), paiseToCsvRupees(valPaise)];
    });
  } else {
    // purchases
    const data = await db.execute<{
      received_ist: string;
      supplier_name: string;
      po_number: string | null;
      supplier_invoice_ref: string | null;
      ingredient_name: string;
      quantity: string;
      unit: string;
      quantity_base: string;
      unit_cost_base_paise: string;
      line_total_paise: string;
    }>(sql`
      SELECT
        to_char(gr.received_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS') AS received_ist,
        s.name AS supplier_name,
        po.po_number,
        gr.supplier_invoice_ref,
        i.name AS ingredient_name,
        gri.quantity::text,
        gri.unit,
        gri.quantity_base::text,
        gri.unit_cost_base_paise::text,
        gri.line_total_paise::text
      FROM public.goods_receipts gr
      JOIN public.goods_receipt_items gri ON gri.goods_receipt_id = gr.id
      JOIN public.suppliers s ON s.id = gr.supplier_id
      JOIN public.ingredients i ON i.id = gri.ingredient_id
      LEFT JOIN public.purchase_orders po ON po.id = gr.purchase_order_id
      WHERE gr.business_id = ${actor.businessId}::uuid
        AND gr.received_at >= ${startIso}::timestamptz
        AND gr.received_at < ${endIso}::timestamptz
      ORDER BY gr.received_at ASC
    `);
    headers = [
      "Received (IST)",
      "Supplier",
      "PO Number",
      "Invoice Ref",
      "Ingredient",
      "Quantity",
      "Unit",
      "Quantity (Base)",
      ...(canViewCost ? ["Base Unit Cost (INR)", "Line Total (INR)"] : []),
    ];
    rows = data.map((r) => {
      const base = [
        r.received_ist,
        r.supplier_name,
        r.po_number ?? "",
        r.supplier_invoice_ref ?? "",
        r.ingredient_name,
        r.quantity,
        r.unit,
        r.quantity_base,
      ];
      if (!canViewCost) return base;
      return [
        ...base,
        paiseToCsvRupees(BigInt(r.unit_cost_base_paise)),
        paiseToCsvRupees(BigInt(r.line_total_paise)),
      ];
    });
  }

  const csv = buildCsv(headers, rows);
  const filename = `autumn-room-${params.kind}-${params.fromIst}-to-${params.toIst}.csv`;

  await db.transaction(async (tx) => {
    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "data.exported",
      entityType: "export",
      entityId: params.kind,
      before: null,
      after: {
        kind: params.kind,
        fromIst: params.fromIst,
        toIst: params.toIst,
        rowCount: rows.length,
      },
      reason: `CSV export (${params.kind})`,
    });
  });

  if (rows.length < 0) {
    throw new AppError(500, "EXPORT_FAILED", "Unexpected export error.");
  }

  return { filename, csv, rowCount: rows.length };
}
