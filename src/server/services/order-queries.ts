import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import {
  getAllowedOrderActions,
  ORDER_STATUSES,
  type AllowedOrderAction,
  type FulfilmentType,
  type OrderChannel,
  type OrderStatus,
  type PaymentState,
} from "@/lib/order-state";
import { maskAddress, maskPhone, normalizePhoneToE164 } from "@/lib/phone";
import { AppError, AuthError } from "@/server/auth/errors";
import type { AuthenticatedUser } from "@/server/auth/session";
import type { Database } from "@/server/db";
import {
  auditLogs,
  businessSettings,
  invoices,
  orderItemModifiers,
  orderItems,
  orderStatusEvents,
  payments,
  refunds,
  users,
} from "@/server/db/schema";
import type { SerializedInvoice, SerializedPayment, SerializedRefund } from "./billing";
import { canSeeUnmaskedContact } from "./customers";

export interface OrderListFilters {
  status?: OrderStatus | "ALL";
  channel?: OrderChannel | "ALL";
  dateFrom?: string | null;
  dateTo?: string | null;
  q?: string | null;
  limit?: number;
}

export interface OrderListItemDTO {
  id: string;
  orderNumber: string;
  channel: OrderChannel;
  aggregatorRef: string | null;
  customerName: string | null;
  customerPhone?: string | null;
  phoneMasked?: boolean;
  fulfilment: FulfilmentType;
  deliveryAreaName: string | null;
  status: OrderStatus;
  itemCount: number;
  ageMinutes: number;
  targetMinutes: number;
  isOverdue: boolean;
  receivedAt: string;
  receivedDateIst: string;
  version: number;
  // Financial fields omitted entirely when actor lacks `order.view_financial`.
  paymentState?: PaymentState;
  totalPaise?: string;
}

export interface OrderListResponseDTO {
  orders: OrderListItemDTO[];
  statusCounts: Record<OrderStatus | "ALL", number>;
  totalCount: number;
  canViewFinancial: boolean;
  canViewContact: boolean;
  businessId: string;
  syncedAt: string;
}

export interface OrderDetailModifierDTO {
  id: string;
  name: string;
  kind: string;
  quantity: number;
  priceDeltaPaise?: string;
}

export interface OrderDetailItemDTO {
  id: string;
  productName: string;
  sku: string | null;
  variantName: string | null;
  quantity: number;
  station: string | null;
  itemStatus: string;
  notes: string | null;
  modifiers: OrderDetailModifierDTO[];
  // Financial fields omitted entirely when actor lacks `order.view_financial`.
  unitPricePaise?: string;
  lineDiscountPaise?: string;
  lineSubtotalPaise?: string;
  taxCategory?: string;
  taxRateBps?: number;
}

export interface OrderTimelineEventDTO {
  id: string;
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  changedByName: string;
  reason: string | null;
  createdAt: string;
}

export interface OrderAuditEntryDTO {
  id: string;
  action: string;
  actorName: string | null;
  beforeJson: unknown;
  afterJson: unknown;
  reason: string | null;
  createdAt: string;
}

export interface OrderDetailDTO {
  id: string;
  orderNumber: string;
  channel: OrderChannel;
  aggregatorRef: string | null;
  customerId: string | null;
  customerName: string | null;
  // Contact fields omitted entirely when actor lacks `customer.view_contact` (e.g. Kitchen).
  customerPhone?: string | null;
  phoneMasked?: boolean;
  deliveryAddress?: string | null;
  addressMasked?: boolean;
  deliveryAreaName: string | null;
  fulfilment: FulfilmentType;
  status: OrderStatus;
  itemCount: number;
  ageMinutes: number;
  targetMinutes: number;
  isOverdue: boolean;
  notes: string | null;
  promisedAt: string | null;
  receivedAt: string;
  acceptedAt: string | null;
  prepStartedAt: string | null;
  readyAt: string | null;
  dispatchedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  version: number;
  canViewFinancial: boolean;
  canViewContact: boolean;
  canViewAudit: boolean;
  canPrintKitchen: boolean;
  // Present ONLY when actor holds `order.view_financial`.
  paymentState?: PaymentState;
  subtotalPaise?: string;
  discountPaise?: string;
  deliveryFeePaise?: string;
  taxPaise?: string;
  totalPaise?: string;
  amountPaidPaise?: string;
  aggregatorReportedTotalPaise?: string | null;
  commissionPaise?: string | null;
  commissionBps?: number | null;
  settlementStatus?: string | null;
  payments?: SerializedPayment[];
  refunds?: SerializedRefund[];
  invoices?: SerializedInvoice[];
  managerRefundLimitPaise?: string;
  maxDiscountPercent?: string;
  canRecordPayment?: boolean;
  canIssueRefund?: boolean;
  canRefundUnlimited?: boolean;
  canApplyDiscount?: boolean;
  canVoidInvoice?: boolean;
  items: OrderDetailItemDTO[];
  timeline: OrderTimelineEventDTO[];
  auditHistory?: OrderAuditEntryDTO[];
  allowedActions: AllowedOrderAction[];
  syncedAt: string;
}

interface VOrderListRow {
  [key: string]: unknown;
  id: string;
  business_id: string;
  order_number: string;
  channel: OrderChannel;
  external_reference: string | null;
  aggregator_ref: string | null;
  customer_id: string | null;
  customer_name_snapshot: string | null;
  customer_phone_snapshot: string | null;
  fulfilment: FulfilmentType;
  delivery_address_snapshot: string | null;
  delivery_area_id: string | null;
  delivery_area_name: string | null;
  status: OrderStatus;
  payment_state: PaymentState;
  subtotal_paise: string | bigint;
  discount_paise: string | bigint;
  delivery_fee_paise: string | bigint;
  tax_paise: string | bigint;
  total_paise: string | bigint;
  amount_paid_paise: string | bigint;
  notes: string | null;
  promised_at: Date | string | null;
  received_at: Date | string;
  received_date_ist: Date | string;
  accepted_at: Date | string | null;
  prep_started_at: Date | string | null;
  ready_at: Date | string | null;
  dispatched_at: Date | string | null;
  completed_at: Date | string | null;
  cancelled_at: Date | string | null;
  created_by: string;
  updated_at: Date | string;
  version: number;
  item_count: number;
  age_minutes: number;
  target_minutes: number;
  is_overdue: boolean;
  aggregator_reported_total_paise: string | bigint | null;
  commission_paise: string | bigint | null;
  commission_bps: number | null;
  settlement_status: string | null;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}

function toDateStr(value: Date | string): string {
  if (typeof value === "string") return value.slice(0, 10);
  return value.toISOString().slice(0, 10);
}

function requireActiveActor(actor: AuthenticatedUser): void {
  if (!actor.isActive) {
    throw new AuthError(403, "ACCOUNT_DEACTIVATED", "Account is deactivated.");
  }
}

function tryNormalizePhoneForSearch(raw: string): string | null {
  try {
    return normalizePhoneToE164(raw);
  } catch {
    return null;
  }
}

function buildBaseWhereClause(actor: AuthenticatedUser, filters: OrderListFilters): SQL {
  const conditions: SQL[] = [sql`v.business_id = ${actor.businessId}`];

  if (filters.channel && filters.channel !== "ALL") {
    conditions.push(sql`v.channel = ${filters.channel}::order_channel`);
  }

  if (filters.dateFrom?.trim()) {
    const df = filters.dateFrom.trim();
    if (!ISO_DATE_RE.test(df)) {
      throw new AppError(400, "INVALID_DATE", "dateFrom must be in YYYY-MM-DD format.");
    }
    conditions.push(sql`v.received_date_ist >= ${df}::date`);
  }

  if (filters.dateTo?.trim()) {
    const dt = filters.dateTo.trim();
    if (!ISO_DATE_RE.test(dt)) {
      throw new AppError(400, "INVALID_DATE", "dateTo must be in YYYY-MM-DD format.");
    }
    conditions.push(sql`v.received_date_ist <= ${dt}::date`);
  }

  const rawQuery = filters.q?.trim();
  if (rawQuery) {
    const likePattern = `%${rawQuery}%`;
    const searchBranches: SQL[] = [
      sql`v.order_number ILIKE ${likePattern}`,
      sql`COALESCE(v.customer_name_snapshot, '') ILIKE ${likePattern}`,
      sql`COALESCE(v.aggregator_ref, '') ILIKE ${likePattern}`,
    ];

    // Only roles holding `customer.view_contact` may search by phone (prevents oracle leaks).
    if (actor.permissions.has("customer.view_contact")) {
      const normalizedPhone = tryNormalizePhoneForSearch(rawQuery);
      if (normalizedPhone) {
        if (actor.roleKey === "dispatch") {
          searchBranches.push(
            sql`(v.fulfilment = 'DELIVERY' AND v.customer_phone_snapshot = ${normalizedPhone})`,
          );
        } else {
          searchBranches.push(sql`v.customer_phone_snapshot = ${normalizedPhone}`);
        }
      } else if (/^\+?\d{4,}$/.test(rawQuery.replace(/[\s\-().]/g, ""))) {
        const digitsOnly = rawQuery.replace(/[\s\-().]/g, "");
        if (actor.roleKey === "dispatch") {
          searchBranches.push(
            sql`(v.fulfilment = 'DELIVERY' AND COALESCE(v.customer_phone_snapshot, '') ILIKE ${`%${digitsOnly}%`})`,
          );
        } else {
          searchBranches.push(
            sql`COALESCE(v.customer_phone_snapshot, '') ILIKE ${`%${digitsOnly}%`}`,
          );
        }
      }
    }

    conditions.push(sql`(${sql.join(searchBranches, sql` OR `)})`);
  }

  return sql.join(conditions, sql` AND `);
}

function emptyStatusCounts(): Record<OrderStatus | "ALL", number> {
  return {
    ALL: 0,
    NEW: 0,
    ACCEPTED: 0,
    PREPARING: 0,
    READY: 0,
    DISPATCHED: 0,
    COMPLETED: 0,
    CANCELLED: 0,
  };
}

/**
 * Lists orders from the `v_order_list` read model with exact tab counts (ORD-09),
 * IST date filters, WP-04 phone normalization & masking, and strict server-side
 * redaction of financial/contact fields.
 */
export async function listOrders(
  db: Database,
  actor: AuthenticatedUser,
  filters: OrderListFilters = {},
): Promise<OrderListResponseDTO> {
  requireActiveActor(actor);

  const canViewFinancial = actor.permissions.has("order.view_financial");
  const canViewContact = actor.permissions.has("customer.view_contact");
  const limit = Math.min(Math.max(filters.limit ?? 200, 1), 500);
  const baseWhere = buildBaseWhereClause(actor, filters);

  const statusFilterSql =
    filters.status && filters.status !== "ALL"
      ? sql`${baseWhere} AND v.status = ${filters.status}::order_status`
      : baseWhere;

  const [countRows, orderRows] = await Promise.all([
    db.execute<{ status: OrderStatus; cnt: number }>(sql`
      SELECT v.status, COUNT(*)::int AS cnt
      FROM public.v_order_list v
      WHERE ${baseWhere}
      GROUP BY v.status
    `),
    db.execute<VOrderListRow>(sql`
      SELECT v.*
      FROM public.v_order_list v
      WHERE ${statusFilterSql}
      ORDER BY v.received_at DESC, v.order_number DESC
      LIMIT ${limit}
    `),
  ]);

  const statusCounts = emptyStatusCounts();
  let totalCount = 0;
  for (const r of countRows) {
    if (ORDER_STATUSES.includes(r.status)) {
      const cnt = Number(r.cnt);
      statusCounts[r.status] = cnt;
      totalCount += cnt;
    }
  }
  statusCounts.ALL = totalCount;

  const serialized: OrderListItemDTO[] = orderRows.map((row) => {
    const item: OrderListItemDTO = {
      id: row.id,
      orderNumber: row.order_number,
      channel: row.channel,
      aggregatorRef: row.aggregator_ref,
      customerName: row.customer_name_snapshot,
      fulfilment: row.fulfilment,
      deliveryAreaName: row.delivery_area_name,
      status: row.status,
      itemCount: Number(row.item_count),
      ageMinutes: Number(row.age_minutes),
      targetMinutes: Number(row.target_minutes),
      isOverdue: Boolean(row.is_overdue),
      receivedAt: toIso(row.received_at) ?? new Date().toISOString(),
      receivedDateIst: toDateStr(row.received_date_ist),
      version: Number(row.version),
    };

    if (canViewContact) {
      const showUnmasked = canSeeUnmaskedContact(actor, { fulfilment: row.fulfilment });
      item.customerPhone = showUnmasked
        ? row.customer_phone_snapshot
        : maskPhone(row.customer_phone_snapshot);
      item.phoneMasked = !showUnmasked && row.customer_phone_snapshot !== null;
    }

    if (canViewFinancial) {
      item.paymentState = row.payment_state;
      item.totalPaise = row.total_paise.toString();
    }

    return item;
  });

  return {
    orders: serialized,
    statusCounts,
    totalCount,
    canViewFinancial,
    canViewContact,
    businessId: actor.businessId,
    syncedAt: new Date().toISOString(),
  };
}

/**
 * Loads full order detail from `v_order_list` + child tables (`order_items`,
 * `order_item_modifiers`, `order_status_events`, `audit_logs`) with strict
 * server-side role gating for financial, contact, and audit data.
 */
export async function getOrderDetail(
  db: Database,
  actor: AuthenticatedUser,
  orderId: string,
): Promise<OrderDetailDTO> {
  requireActiveActor(actor);

  const canViewFinancial = actor.permissions.has("order.view_financial");
  const canViewContact = actor.permissions.has("customer.view_contact");
  const canViewAudit = actor.permissions.has("audit.view");

  const rows = await db.execute<VOrderListRow>(sql`
    SELECT v.*
    FROM public.v_order_list v
    WHERE v.id = ${orderId}::uuid
      AND v.business_id = ${actor.businessId}::uuid
    LIMIT 1
  `);

  const row = rows[0];
  if (!row) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
  }

  const [itemRows, timelineRows, auditRows] = await Promise.all([
    db
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, row.id))
      .orderBy(asc(orderItems.productNameSnapshot), asc(orderItems.id)),
    db
      .select({
        id: orderStatusEvents.id,
        fromStatus: orderStatusEvents.fromStatus,
        toStatus: orderStatusEvents.toStatus,
        changedByName: users.fullName,
        reason: orderStatusEvents.reason,
        createdAt: orderStatusEvents.createdAt,
      })
      .from(orderStatusEvents)
      .innerJoin(users, eq(users.id, orderStatusEvents.changedBy))
      .where(eq(orderStatusEvents.orderId, row.id))
      .orderBy(asc(orderStatusEvents.createdAt), asc(orderStatusEvents.id)),
    canViewAudit
      ? db
          .select({
            id: auditLogs.id,
            action: auditLogs.action,
            actorName: users.fullName,
            beforeJson: auditLogs.beforeJson,
            afterJson: auditLogs.afterJson,
            reason: auditLogs.reason,
            createdAt: auditLogs.createdAt,
          })
          .from(auditLogs)
          .leftJoin(users, eq(users.id, auditLogs.actorUserId))
          .where(
            and(
              eq(auditLogs.businessId, actor.businessId),
              eq(auditLogs.entityType, "order"),
              eq(auditLogs.entityId, row.id),
            ),
          )
          .orderBy(asc(auditLogs.createdAt), asc(auditLogs.id))
      : Promise.resolve([]),
  ]);

  const itemIds = itemRows.map((i) => i.id);
  const modifierRows =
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
          .orderBy(asc(orderItemModifiers.nameSnapshot), asc(orderItemModifiers.id))
      : [];

  const modifiersByItem = new Map<string, OrderDetailModifierDTO[]>();
  for (const mod of modifierRows) {
    const list = modifiersByItem.get(mod.orderItemId) ?? [];
    const dto: OrderDetailModifierDTO = {
      id: mod.id,
      name: mod.nameSnapshot,
      kind: mod.kind,
      quantity: mod.quantity,
    };
    if (canViewFinancial) {
      dto.priceDeltaPaise = mod.priceDeltaSnapshotPaise.toString();
    }
    list.push(dto);
    modifiersByItem.set(mod.orderItemId, list);
  }

  const items: OrderDetailItemDTO[] = itemRows.map((i) => {
    const dto: OrderDetailItemDTO = {
      id: i.id,
      productName: i.productNameSnapshot,
      sku: i.skuSnapshot,
      variantName: i.variantNameSnapshot,
      quantity: i.quantity,
      station: i.stationSnapshot,
      itemStatus: i.itemStatus,
      notes: i.notes,
      modifiers: modifiersByItem.get(i.id) ?? [],
    };
    if (canViewFinancial) {
      dto.unitPricePaise = i.unitPriceSnapshotPaise.toString();
      dto.lineDiscountPaise = i.lineDiscountPaise.toString();
      dto.lineSubtotalPaise = i.lineSubtotalPaise.toString();
      dto.taxCategory = i.taxCategorySnapshot;
      dto.taxRateBps = i.taxRateSnapshotBps;
    }
    return dto;
  });

  const detail: OrderDetailDTO = {
    id: row.id,
    orderNumber: row.order_number,
    channel: row.channel,
    aggregatorRef: row.aggregator_ref,
    customerId: row.customer_id,
    customerName: row.customer_name_snapshot,
    deliveryAreaName: row.delivery_area_name,
    fulfilment: row.fulfilment,
    status: row.status,
    itemCount: Number(row.item_count),
    ageMinutes: Number(row.age_minutes),
    targetMinutes: Number(row.target_minutes),
    isOverdue: Boolean(row.is_overdue),
    notes: row.notes,
    promisedAt: toIso(row.promised_at),
    receivedAt: toIso(row.received_at) ?? new Date().toISOString(),
    acceptedAt: toIso(row.accepted_at),
    prepStartedAt: toIso(row.prep_started_at),
    readyAt: toIso(row.ready_at),
    dispatchedAt: toIso(row.dispatched_at),
    completedAt: toIso(row.completed_at),
    cancelledAt: toIso(row.cancelled_at),
    version: Number(row.version),
    canViewFinancial,
    canViewContact,
    canViewAudit,
    canPrintKitchen: actor.permissions.has("kds.operate"),
    items,
    timeline: timelineRows.map((ev) => ({
      id: ev.id.toString(),
      fromStatus: ev.fromStatus,
      toStatus: ev.toStatus,
      changedByName: ev.changedByName,
      reason: ev.reason,
      createdAt: ev.createdAt.toISOString(),
    })),
    allowedActions: getAllowedOrderActions(row.status, actor.permissions),
    syncedAt: new Date().toISOString(),
  };

  if (canViewContact) {
    const showUnmasked = canSeeUnmaskedContact(actor, { fulfilment: row.fulfilment });
    detail.customerPhone = showUnmasked
      ? row.customer_phone_snapshot
      : maskPhone(row.customer_phone_snapshot);
    detail.phoneMasked = !showUnmasked && row.customer_phone_snapshot !== null;

    if (row.delivery_address_snapshot) {
      if (showUnmasked) {
        detail.deliveryAddress = row.delivery_address_snapshot;
        detail.addressMasked = false;
      } else {
        const masked = maskAddress({
          line1: row.delivery_address_snapshot,
          deliveryAreaName: row.delivery_area_name,
        });
        detail.deliveryAddress = masked.line1;
        detail.addressMasked = true;
      }
    } else {
      detail.deliveryAddress = null;
      detail.addressMasked = false;
    }
  }

  if (canViewFinancial) {
    const [payRows, refRows, invRows, [settingsRow]] = await Promise.all([
      db
        .select()
        .from(payments)
        .where(eq(payments.orderId, row.id))
        .orderBy(asc(payments.createdAt)),
      db.select().from(refunds).where(eq(refunds.orderId, row.id)).orderBy(asc(refunds.createdAt)),
      db
        .select()
        .from(invoices)
        .where(eq(invoices.orderId, row.id))
        .orderBy(asc(invoices.issuedAt)),
      db
        .select({
          managerRefundLimitPaise: businessSettings.managerRefundLimitPaise,
          maxDiscountPercent: businessSettings.maxDiscountPercent,
        })
        .from(businessSettings)
        .where(eq(businessSettings.businessId, actor.businessId))
        .limit(1),
    ]);

    detail.paymentState = row.payment_state;
    detail.subtotalPaise = row.subtotal_paise.toString();
    detail.discountPaise = row.discount_paise.toString();
    detail.deliveryFeePaise = row.delivery_fee_paise.toString();
    detail.taxPaise = row.tax_paise.toString();
    detail.totalPaise = row.total_paise.toString();
    detail.amountPaidPaise = row.amount_paid_paise.toString();
    detail.payments = payRows.map((p) => ({
      id: p.id,
      orderId: p.orderId,
      method: p.method,
      amountPaise: p.amountPaise.toString(),
      reference: p.reference,
      cashSessionId: p.cashSessionId,
      recordedBy: p.recordedBy,
      createdAt: p.createdAt.toISOString(),
    }));
    detail.refunds = refRows.map((r) => ({
      id: r.id,
      orderId: r.orderId,
      originalPaymentId: r.originalPaymentId,
      amountPaise: r.amountPaise.toString(),
      method: r.method,
      reason: r.reason,
      approvedBy: r.approvedBy,
      cashSessionId: r.cashSessionId,
      issuedBy: r.issuedBy,
      createdAt: r.createdAt.toISOString(),
    }));
    detail.invoices = invRows.map((i) => ({
      id: i.id,
      orderId: i.orderId,
      invoiceNumber: i.invoiceNumber,
      financialYear: i.financialYear,
      sequenceNo: i.sequenceNo.toString(),
      status: i.status === "VOID" ? "VOID" : "ISSUED",
      issuedAt: i.issuedAt.toISOString(),
      voidedAt: i.voidedAt ? i.voidedAt.toISOString() : null,
      voidReason: i.voidReason,
      snapshotJson: i.snapshotJson as Record<string, unknown>,
    }));
    detail.managerRefundLimitPaise = (settingsRow?.managerRefundLimitPaise ?? 50000n).toString();
    detail.maxDiscountPercent = settingsRow?.maxDiscountPercent ?? "10.00";
    detail.canRecordPayment = actor.permissions.has("payment.record");
    detail.canIssueRefund =
      actor.permissions.has("refund.issue") || actor.permissions.has("refund.issue_unlimited");
    detail.canRefundUnlimited = actor.permissions.has("refund.issue_unlimited");
    detail.canApplyDiscount = actor.permissions.has("discount.apply");
    detail.canVoidInvoice = actor.permissions.has("order.cancel_post_prep");

    if (row.channel === "ZOMATO" || row.channel === "SWIGGY") {
      detail.aggregatorReportedTotalPaise =
        row.aggregator_reported_total_paise !== null &&
        row.aggregator_reported_total_paise !== undefined
          ? row.aggregator_reported_total_paise.toString()
          : null;
      detail.commissionPaise =
        row.commission_paise !== null && row.commission_paise !== undefined
          ? row.commission_paise.toString()
          : null;
      detail.commissionBps = row.commission_bps ?? null;
      detail.settlementStatus = row.settlement_status ?? null;
    }
  }

  if (canViewAudit) {
    detail.auditHistory = auditRows.map((a) => ({
      id: a.id.toString(),
      action: a.action,
      actorName: a.actorName,
      beforeJson: a.beforeJson,
      afterJson: a.afterJson,
      reason: a.reason,
      createdAt: a.createdAt.toISOString(),
    }));
  }

  return detail;
}
