import { and, asc, eq, sql } from "drizzle-orm";
import type { FulfilmentType, OrderChannel, PaymentState } from "@/lib/order-state";
import { AppError, AuthError } from "@/server/auth/errors";
import { requirePermission, type AuthenticatedUser } from "@/server/auth/session";
import type { Database } from "@/server/db";
import {
  businesses,
  businessSettings,
  invoices,
  orderItemModifiers,
  orderItems,
  orders,
  payments,
} from "@/server/db/schema";

export interface ReceiptTaxComponent {
  component: string;
  rateBps: number;
  taxPaise: string;
}

export interface ReceiptLineModifier {
  name: string;
  kind: string;
  quantity: number;
  priceDeltaPaise: string;
}

export interface ReceiptLineItem {
  productName: string;
  sku: string | null;
  variantName: string | null;
  quantity: number;
  unitPricePaise: string;
  lineDiscountPaise: string;
  lineSubtotalPaise: string;
  taxCategory: string;
  taxRateBps: number;
  modifiers: ReceiptLineModifier[];
}

export interface ReceiptPaymentLine {
  method: string;
  amountPaise: string;
  reference: string | null;
  createdAt: string;
}

export interface ReceiptPrintData {
  orderId: string;
  orderNumber: string;
  channel: OrderChannel;
  aggregatorRef: string | null;
  fulfilment: FulfilmentType;
  receivedAt: string;
  paymentState: PaymentState;
  invoiceNumber: string | null;
  invoiceIssuedAt: string | null;
  business: {
    name: string;
    legalName: string | null;
    address: string | null;
    gstin: string | null;
    phone: string | null;
    email: string | null;
    customerNoticeText: string | null;
  };
  customerName: string | null;
  /** Strictly null when actor lacks `customer.view_contact`. */
  customerPhone: string | null;
  subtotalPaise: string;
  discountPaise: string;
  deliveryFeePaise: string;
  taxPaise: string;
  totalPaise: string;
  amountPaidPaise: string;
  taxSource: "INVOICE_SNAPSHOT" | "STORED_ORDER";
  taxBreakdown: ReceiptTaxComponent[];
  items: ReceiptLineItem[];
  payments: ReceiptPaymentLine[];
}

export interface KitchenTicketPrintData {
  orderId: string;
  orderNumber: string;
  channel: OrderChannel;
  aggregatorRef: string | null;
  fulfilment: FulfilmentType;
  receivedAt: string;
  promisedAt: string | null;
  notes: string | null;
  items: Array<{
    productName: string;
    variantName: string | null;
    quantity: number;
    station: string | null;
    notes: string | null;
    modifiers: Array<{ name: string; kind: string; quantity: number }>;
  }>;
}

/**
 * Loads receipt print data WITHOUT recalculating live tax rates (WP-11).
 * - Uses `invoices.snapshot_json` when an ISSUED invoice exists (WP-10).
 * - Otherwise derives display breakdown solely from stored `order_items` snapshots
 *   and `orders.tax_paise` (never queries `tax_rates`).
 * - Shows customer phone ONLY when actor holds `customer.view_contact`.
 */
export async function getReceiptPrintData(
  db: Database,
  actor: AuthenticatedUser,
  orderId: string,
): Promise<ReceiptPrintData> {
  requirePermission(actor, "order.view_financial");

  const [orderRow] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.businessId, actor.businessId)))
    .limit(1);

  if (!orderRow) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
  }

  const [[biz], [settings], [issuedInvoice], itemRows, payRows] = await Promise.all([
    db.select().from(businesses).where(eq(businesses.id, actor.businessId)).limit(1),
    db
      .select({ customerNoticeText: businessSettings.customerNoticeText })
      .from(businessSettings)
      .where(eq(businessSettings.businessId, actor.businessId))
      .limit(1),
    db
      .select()
      .from(invoices)
      .where(
        and(
          eq(invoices.orderId, orderRow.id),
          eq(invoices.businessId, actor.businessId),
          eq(invoices.status, "ISSUED"),
        ),
      )
      .limit(1),
    db
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, orderRow.id))
      .orderBy(asc(orderItems.productNameSnapshot), asc(orderItems.id)),
    db
      .select()
      .from(payments)
      .where(eq(payments.orderId, orderRow.id))
      .orderBy(asc(payments.createdAt)),
  ]);

  if (!biz) {
    throw new AppError(500, "BUSINESS_NOT_FOUND", "Business profile not found.");
  }

  const itemIds = itemRows.map((i) => i.id);
  const modRows =
    itemIds.length > 0
      ? await db
          .select()
          .from(orderItemModifiers)
          .where(
            sql`${orderItemModifiers.orderItemId} IN (${sql.join(
              itemIds.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})`,
          )
          .orderBy(asc(orderItemModifiers.nameSnapshot))
      : [];

  const modsByItem = new Map<string, ReceiptLineModifier[]>();
  for (const m of modRows) {
    const list = modsByItem.get(m.orderItemId) ?? [];
    list.push({
      name: m.nameSnapshot,
      kind: m.kind,
      quantity: m.quantity,
      priceDeltaPaise: m.priceDeltaSnapshotPaise.toString(),
    });
    modsByItem.set(m.orderItemId, list);
  }

  // Prefer immutable invoice snapshot tax breakdown when an ISSUED invoice exists.
  let taxSource: "INVOICE_SNAPSHOT" | "STORED_ORDER" = "STORED_ORDER";
  let taxBreakdown: ReceiptTaxComponent[] = [];
  const snap = issuedInvoice?.snapshotJson as
    | {
        business?: {
          name?: string;
          legalName?: string | null;
          address?: string | null;
          gstin?: string | null;
          phone?: string | null;
          email?: string | null;
          customerNoticeText?: string | null;
        };
        taxBreakdown?: ReceiptTaxComponent[];
      }
    | undefined;

  if (issuedInvoice && Array.isArray(snap?.taxBreakdown) && snap.taxBreakdown.length > 0) {
    taxSource = "INVOICE_SNAPSHOT";
    taxBreakdown = snap.taxBreakdown.map((t) => ({
      component: String(t.component),
      rateBps: Number(t.rateBps),
      taxPaise: String(t.taxPaise),
    }));
  } else if (orderRow.taxPaise > 0n) {
    // Derive from stored line snapshot rate & stored orders.tax_paise (never calls calculateTax).
    const grouped = new Map<string, { component: string; rateBps: number; weight: bigint }>();
    let totalWeight = 0n;
    for (const item of itemRows) {
      if (item.taxRateSnapshotBps > 0) {
        const key = `${item.taxCategorySnapshot}:${item.taxRateSnapshotBps}`;
        const w = item.lineSubtotalPaise * BigInt(item.taxRateSnapshotBps);
        const prev = grouped.get(key);
        if (prev) {
          prev.weight += w;
        } else {
          grouped.set(key, {
            component: item.taxCategorySnapshot,
            rateBps: item.taxRateSnapshotBps,
            weight: w,
          });
        }
        totalWeight += w;
      }
    }
    const entries = Array.from(grouped.values());
    if (entries.length === 0 || totalWeight === 0n) {
      taxBreakdown = [{ component: "TAX", rateBps: 0, taxPaise: orderRow.taxPaise.toString() }];
    } else {
      let allocated = 0n;
      taxBreakdown = entries.map((e, idx) => {
        const share =
          idx === entries.length - 1
            ? orderRow.taxPaise - allocated
            : (orderRow.taxPaise * e.weight) / totalWeight;
        allocated += share;
        return { component: e.component, rateBps: e.rateBps, taxPaise: share.toString() };
      });
    }
  }

  // Unpaid orders MUST NEVER display an invoice number (WP-11 acceptance).
  const showInvoice = orderRow.paymentState !== "UNPAID" && issuedInvoice;
  const canViewContact = actor.permissions.has("customer.view_contact");

  return {
    orderId: orderRow.id,
    orderNumber: orderRow.orderNumber,
    channel: orderRow.channel,
    aggregatorRef: orderRow.externalReference,
    fulfilment: orderRow.fulfilment,
    receivedAt: orderRow.receivedAt.toISOString(),
    paymentState: orderRow.paymentState,
    invoiceNumber: showInvoice ? issuedInvoice.invoiceNumber : null,
    invoiceIssuedAt: showInvoice ? issuedInvoice.issuedAt.toISOString() : null,
    business: {
      name: snap?.business?.name ?? biz.name,
      legalName: snap?.business?.legalName ?? biz.legalName,
      address: snap?.business?.address ?? biz.address,
      gstin: snap?.business?.gstin ?? biz.gstin,
      phone: snap?.business?.phone ?? biz.phone,
      email: snap?.business?.email ?? biz.email,
      customerNoticeText:
        snap?.business?.customerNoticeText ?? settings?.customerNoticeText ?? null,
    },
    customerName: orderRow.customerNameSnapshot,
    customerPhone: canViewContact ? orderRow.customerPhoneSnapshot : null,
    subtotalPaise: orderRow.subtotalPaise.toString(),
    discountPaise: orderRow.discountPaise.toString(),
    deliveryFeePaise: orderRow.deliveryFeePaise.toString(),
    taxPaise: orderRow.taxPaise.toString(),
    totalPaise: orderRow.totalPaise.toString(),
    amountPaidPaise: orderRow.amountPaidPaise.toString(),
    taxSource,
    taxBreakdown,
    items: itemRows.map((i) => ({
      productName: i.productNameSnapshot,
      sku: i.skuSnapshot,
      variantName: i.variantNameSnapshot,
      quantity: i.quantity,
      unitPricePaise: i.unitPriceSnapshotPaise.toString(),
      lineDiscountPaise: i.lineDiscountPaise.toString(),
      lineSubtotalPaise: i.lineSubtotalPaise.toString(),
      taxCategory: i.taxCategorySnapshot,
      taxRateBps: i.taxRateSnapshotBps,
      modifiers: modsByItem.get(i.id) ?? [],
    })),
    payments: payRows.map((p) => ({
      method: p.method,
      amountPaise: p.amountPaise.toString(),
      reference: p.reference,
      createdAt: p.createdAt.toISOString(),
    })),
  };
}

/**
 * Loads kitchen ticket print data (WP-11).
 * Intentionally selects NO prices, NO totals, NO payment state, NO phone, and NO address.
 */
export async function getKitchenTicketPrintData(
  db: Database,
  actor: AuthenticatedUser,
  orderId: string,
): Promise<KitchenTicketPrintData> {
  if (!actor.isActive || !actor.permissions.has("kds.operate")) {
    throw new AuthError(403, "FORBIDDEN", "Missing permission to print kitchen ticket.");
  }

  const [orderRow] = await db
    .select({
      id: orders.id,
      orderNumber: orders.orderNumber,
      channel: orders.channel,
      externalReference: orders.externalReference,
      fulfilment: orders.fulfilment,
      receivedAt: orders.receivedAt,
      promisedAt: orders.promisedAt,
      notes: orders.notes,
    })
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.businessId, actor.businessId)))
    .limit(1);

  if (!orderRow) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
  }

  const itemRows = await db
    .select({
      id: orderItems.id,
      productName: orderItems.productNameSnapshot,
      variantName: orderItems.variantNameSnapshot,
      quantity: orderItems.quantity,
      station: orderItems.stationSnapshot,
      notes: orderItems.notes,
    })
    .from(orderItems)
    .where(eq(orderItems.orderId, orderRow.id))
    .orderBy(asc(orderItems.productNameSnapshot), asc(orderItems.id));

  const itemIds = itemRows.map((i) => i.id);
  const modRows =
    itemIds.length > 0
      ? await db
          .select({
            orderItemId: orderItemModifiers.orderItemId,
            name: orderItemModifiers.nameSnapshot,
            kind: orderItemModifiers.kind,
            quantity: orderItemModifiers.quantity,
          })
          .from(orderItemModifiers)
          .where(
            sql`${orderItemModifiers.orderItemId} IN (${sql.join(
              itemIds.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})`,
          )
          .orderBy(asc(orderItemModifiers.nameSnapshot))
      : [];

  const modsByItem = new Map<string, Array<{ name: string; kind: string; quantity: number }>>();
  for (const m of modRows) {
    const list = modsByItem.get(m.orderItemId) ?? [];
    list.push({ name: m.name, kind: m.kind, quantity: m.quantity });
    modsByItem.set(m.orderItemId, list);
  }

  return {
    orderId: orderRow.id,
    orderNumber: orderRow.orderNumber,
    channel: orderRow.channel,
    aggregatorRef: orderRow.externalReference,
    fulfilment: orderRow.fulfilment,
    receivedAt: orderRow.receivedAt.toISOString(),
    promisedAt: orderRow.promisedAt ? orderRow.promisedAt.toISOString() : null,
    notes: orderRow.notes,
    items: itemRows.map((i) => ({
      productName: i.productName,
      variantName: i.variantName,
      quantity: i.quantity,
      station: i.station,
      notes: i.notes,
      modifiers: modsByItem.get(i.id) ?? [],
    })),
  };
}
