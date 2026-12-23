import { and, asc, eq, sql } from "drizzle-orm";
import { getIndianFinancialYear } from "@/lib/ist";
import { multiplyPaiseByBpsHalfUp } from "@/lib/money";
import { parsePercentStringToBps } from "@/lib/order-pricing";
import type { PaymentState } from "@/lib/order-state";
import { calculateTax } from "@/lib/tax";
import { AppError, AuthError } from "@/server/auth/errors";
import { requirePermission, type AuthenticatedUser } from "@/server/auth/session";
import type { Database, DbTransaction } from "@/server/db";
import {
  businesses,
  businessSettings,
  invoices,
  orderItemModifiers,
  orderItems,
  orders,
  payments,
  permissions,
  products,
  refunds,
  rolePermissions,
  taxCategories,
  taxRates,
  users,
} from "@/server/db/schema";
import { writeAudit } from "./audit";
import { recordCashMovementInTx, requireOpenCashSessionInTx } from "./cash";
import { runIdempotent } from "./idempotency";
import { editOrder, type SerializedOrderSummary } from "./orders";

export const PAYMENT_METHODS = ["CASH", "UPI", "CARD", "ONLINE_AGGREGATOR", "OTHER"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export interface SerializedPayment {
  id: string;
  orderId: string;
  method: PaymentMethod;
  amountPaise: string;
  reference: string | null;
  cashSessionId: string | null;
  recordedBy: string;
  createdAt: string;
}

export interface SerializedRefund {
  id: string;
  orderId: string;
  originalPaymentId: string | null;
  amountPaise: string;
  method: PaymentMethod;
  reason: string;
  approvedBy: string | null;
  cashSessionId: string | null;
  issuedBy: string;
  createdAt: string;
}

export interface SerializedInvoice {
  id: string;
  orderId: string;
  invoiceNumber: string;
  financialYear: string;
  sequenceNo: string;
  status: "ISSUED" | "VOID";
  issuedAt: string;
  voidedAt: string | null;
  voidReason: string | null;
  snapshotJson: Record<string, unknown>;
}

function serializePayment(row: typeof payments.$inferSelect): SerializedPayment {
  return {
    id: row.id,
    orderId: row.orderId,
    method: row.method,
    amountPaise: row.amountPaise.toString(),
    reference: row.reference,
    cashSessionId: row.cashSessionId,
    recordedBy: row.recordedBy,
    createdAt: row.createdAt.toISOString(),
  };
}

function serializeRefund(row: typeof refunds.$inferSelect): SerializedRefund {
  return {
    id: row.id,
    orderId: row.orderId,
    originalPaymentId: row.originalPaymentId,
    amountPaise: row.amountPaise.toString(),
    method: row.method,
    reason: row.reason,
    approvedBy: row.approvedBy,
    cashSessionId: row.cashSessionId,
    issuedBy: row.issuedBy,
    createdAt: row.createdAt.toISOString(),
  };
}

function serializeInvoice(row: typeof invoices.$inferSelect): SerializedInvoice {
  return {
    id: row.id,
    orderId: row.orderId,
    invoiceNumber: row.invoiceNumber,
    financialYear: row.financialYear,
    sequenceNo: row.sequenceNo.toString(),
    status: row.status === "VOID" ? "VOID" : "ISSUED",
    issuedAt: row.issuedAt.toISOString(),
    voidedAt: row.voidedAt ? row.voidedAt.toISOString() : null,
    voidReason: row.voidReason,
    snapshotJson: row.snapshotJson as Record<string, unknown>,
  };
}

async function computeNetPaidPaise(tx: DbTransaction, orderId: string): Promise<bigint> {
  const [payRow] = await tx
    .select({ total: sql<string>`COALESCE(SUM(${payments.amountPaise}), 0)::text` })
    .from(payments)
    .where(eq(payments.orderId, orderId));
  const [refRow] = await tx
    .select({ total: sql<string>`COALESCE(SUM(${refunds.amountPaise}), 0)::text` })
    .from(refunds)
    .where(eq(refunds.orderId, orderId));
  return BigInt(payRow?.total ?? "0") - BigInt(refRow?.total ?? "0");
}

/**
 * Recalculates `orders.amount_paid_paise` and `orders.payment_state` purely from
 * the append-only `payments` and `refunds` ledgers inside the caller's transaction.
 */
async function recalculateOrderPaymentState(
  tx: DbTransaction,
  orderId: string,
  orderTotalPaise: bigint,
): Promise<{ amountPaidPaise: bigint; paymentState: PaymentState }> {
  const netPaid = await computeNetPaidPaise(tx, orderId);
  const amountPaidPaise = netPaid < 0n ? 0n : netPaid;
  const paymentState: PaymentState =
    amountPaidPaise <= 0n ? "UNPAID" : amountPaidPaise < orderTotalPaise ? "PARTIAL" : "PAID";

  await tx
    .update(orders)
    .set({
      amountPaidPaise,
      paymentState,
      updatedAt: new Date(),
    })
    .where(eq(orders.id, orderId));

  return { amountPaidPaise, paymentState };
}

/**
 * Allocates a gap-free per-FY invoice sequence number with a row lock and saves
 * an immutable `snapshot_json` capturing business, order, items, tax breakdown
 * (via WP-02 `calculateTax`), and payments at issue time.
 */
export async function issueInvoiceInTx(
  tx: DbTransaction,
  params: { businessId: string; orderId: string; asOfDate?: Date },
): Promise<{ invoice: SerializedInvoice; alreadyIssued: boolean }> {
  const [existingIssued] = await tx
    .select()
    .from(invoices)
    .where(
      and(
        eq(invoices.orderId, params.orderId),
        eq(invoices.businessId, params.businessId),
        eq(invoices.status, "ISSUED"),
      ),
    )
    .limit(1);

  if (existingIssued) {
    return { invoice: serializeInvoice(existingIssued), alreadyIssued: true };
  }

  const [orderRow] = await tx
    .select()
    .from(orders)
    .where(and(eq(orders.id, params.orderId), eq(orders.businessId, params.businessId)))
    .limit(1);
  if (!orderRow) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
  }

  const [biz] = await tx
    .select()
    .from(businesses)
    .where(eq(businesses.id, params.businessId))
    .limit(1);
  const [settings] = await tx
    .select()
    .from(businessSettings)
    .where(eq(businessSettings.businessId, params.businessId))
    .limit(1);

  if (!biz) {
    throw new AppError(500, "BUSINESS_NOT_FOUND", "Business profile not found.");
  }

  const issuedAt = params.asOfDate ?? new Date();
  const financialYear = getIndianFinancialYear(issuedAt);

  // Atomic row-locked gap-free allocation per (business_id, financial_year).
  const seqRows = await tx.execute<{ last_number: string }>(sql`
    INSERT INTO public.invoice_sequences (business_id, financial_year, last_number)
    VALUES (${params.businessId}::uuid, ${financialYear}, 1)
    ON CONFLICT (business_id, financial_year)
    DO UPDATE SET last_number = public.invoice_sequences.last_number + 1
    RETURNING last_number::text AS last_number
  `);

  const seqStr = seqRows[0]?.last_number;
  if (!seqStr) {
    throw new AppError(500, "INVOICE_SEQUENCE_ERROR", "Could not allocate invoice number.");
  }
  const sequenceNo = BigInt(seqStr);
  const prefix = biz.invoicePrefix || "AR";
  const invoiceNumber = `${prefix}/${financialYear}/${seqStr.padStart(6, "0")}`;

  // Load items, modifiers, HSN codes, and payments for immutable snapshot
  const itemRows = await tx
    .select({
      id: orderItems.id,
      productId: orderItems.productId,
      productName: orderItems.productNameSnapshot,
      sku: orderItems.skuSnapshot,
      variantName: orderItems.variantNameSnapshot,
      quantity: orderItems.quantity,
      unitPricePaise: orderItems.unitPriceSnapshotPaise,
      lineDiscountPaise: orderItems.lineDiscountPaise,
      lineSubtotalPaise: orderItems.lineSubtotalPaise,
      taxCategoryCode: orderItems.taxCategorySnapshot,
      taxRateBps: orderItems.taxRateSnapshotBps,
      hsnCode: products.hsnCode,
    })
    .from(orderItems)
    .leftJoin(products, eq(products.id, orderItems.productId))
    .where(eq(orderItems.orderId, orderRow.id))
    .orderBy(asc(orderItems.productNameSnapshot), asc(orderItems.id));

  const itemIds = itemRows.map((i) => i.id);
  const modRows =
    itemIds.length > 0
      ? await tx
          .select()
          .from(orderItemModifiers)
          .where(
            sql`${orderItemModifiers.orderItemId} IN (${sql.join(
              itemIds.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})`,
          )
      : [];

  const taxCatRows = await tx
    .select()
    .from(taxCategories)
    .where(eq(taxCategories.businessId, params.businessId));
  const taxCatByCode = new Map(taxCatRows.map((c) => [c.code, c]));
  const taxRateRows = await tx
    .select()
    .from(taxRates)
    .where(
      sql`${taxRates.taxCategoryId} IN (${
        taxCatRows.length > 0
          ? sql.join(
              taxCatRows.map((c) => sql`${c.id}::uuid`),
              sql`, `,
            )
          : sql`'00000000-0000-0000-0000-000000000000'::uuid`
      })`,
    );

  const ratesByCatId = new Map<
    string,
    Array<{ component: string; rateBps: number; effectiveFrom: string; effectiveTo: string | null }>
  >();
  for (const r of taxRateRows) {
    const list = ratesByCatId.get(r.taxCategoryId) ?? [];
    list.push({
      component: r.component,
      rateBps: r.rateBps,
      effectiveFrom: r.effectiveFrom,
      effectiveTo: r.effectiveTo,
    });
    ratesByCatId.set(r.taxCategoryId, list);
  }

  const taxBreakdownMap = new Map<
    string,
    { component: string; rateBps: number; taxPaise: bigint }
  >();
  for (const item of itemRows) {
    const cat = taxCatByCode.get(item.taxCategoryCode);
    if (cat) {
      const taxRes = calculateTax(
        item.lineSubtotalPaise,
        { code: cat.code, rates: ratesByCatId.get(cat.id) ?? [] },
        issuedAt,
      );
      for (const comp of taxRes.components) {
        const key = `${comp.component}:${comp.rateBps}`;
        const prev = taxBreakdownMap.get(key);
        if (prev) {
          prev.taxPaise += comp.taxPaise;
        } else {
          taxBreakdownMap.set(key, {
            component: comp.component,
            rateBps: comp.rateBps,
            taxPaise: comp.taxPaise,
          });
        }
      }
    }
  }

  const payRows = await tx
    .select()
    .from(payments)
    .where(eq(payments.orderId, orderRow.id))
    .orderBy(asc(payments.createdAt));

  const snapshotJson: Record<string, unknown> = {
    invoiceNumber,
    financialYear,
    issuedAt: issuedAt.toISOString(),
    business: {
      name: biz.name,
      legalName: biz.legalName,
      gstin: biz.gstin,
      address: biz.address,
      phone: biz.phone,
      email: biz.email,
      customerNoticeText: settings?.customerNoticeText ?? null,
    },
    order: {
      id: orderRow.id,
      orderNumber: orderRow.orderNumber,
      channel: orderRow.channel,
      externalReference: orderRow.externalReference,
      fulfilment: orderRow.fulfilment,
      receivedAt: orderRow.receivedAt.toISOString(),
      customerName: orderRow.customerNameSnapshot,
      paymentState: orderRow.paymentState,
      subtotalPaise: orderRow.subtotalPaise.toString(),
      discountPaise: orderRow.discountPaise.toString(),
      deliveryFeePaise: orderRow.deliveryFeePaise.toString(),
      taxPaise: orderRow.taxPaise.toString(),
      totalPaise: orderRow.totalPaise.toString(),
      amountPaidPaise: orderRow.amountPaidPaise.toString(),
    },
    items: itemRows.map((i) => ({
      productName: i.productName,
      sku: i.sku,
      hsnCode: i.hsnCode,
      variantName: i.variantName,
      quantity: i.quantity,
      unitPricePaise: i.unitPricePaise.toString(),
      lineDiscountPaise: i.lineDiscountPaise.toString(),
      lineSubtotalPaise: i.lineSubtotalPaise.toString(),
      taxCategoryCode: i.taxCategoryCode,
      taxRateBps: i.taxRateBps,
      modifiers: modRows
        .filter((m) => m.orderItemId === i.id)
        .map((m) => ({
          name: m.nameSnapshot,
          kind: m.kind,
          quantity: m.quantity,
          priceDeltaPaise: m.priceDeltaSnapshotPaise.toString(),
        })),
    })),
    taxBreakdown: Array.from(taxBreakdownMap.values()).map((t) => ({
      component: t.component,
      rateBps: t.rateBps,
      taxPaise: t.taxPaise.toString(),
    })),
    payments: payRows.map((p) => ({
      method: p.method,
      amountPaise: p.amountPaise.toString(),
      reference: p.reference,
      createdAt: p.createdAt.toISOString(),
    })),
  };

  const [inserted] = await tx
    .insert(invoices)
    .values({
      businessId: params.businessId,
      orderId: orderRow.id,
      invoiceNumber,
      financialYear,
      sequenceNo,
      status: "ISSUED",
      issuedAt,
      snapshotJson,
    })
    .returning();

  if (!inserted) {
    throw new AppError(500, "INVOICE_CREATE_FAILED", "Could not create invoice.");
  }

  return { invoice: serializeInvoice(inserted), alreadyIssued: false };
}

export async function issueInvoice(
  db: Database,
  actor: AuthenticatedUser,
  orderId: string,
): Promise<{ invoice: SerializedInvoice; alreadyIssued: boolean }> {
  if (!actor.permissions.has("payment.record") && !actor.permissions.has("order.view_financial")) {
    throw new AuthError(403, "FORBIDDEN", "Missing permission to issue invoice.");
  }
  return db.transaction((tx) => issueInvoiceInTx(tx, { businessId: actor.businessId, orderId }));
}

export async function voidInvoice(
  db: Database,
  actor: AuthenticatedUser,
  invoiceId: string,
  reason: string,
): Promise<SerializedInvoice> {
  requirePermission(actor, "order.cancel_post_prep");
  const trimmedReason = reason.trim();
  if (!trimmedReason) {
    throw new AppError(400, "REASON_REQUIRED", "A reason is required to void an invoice.");
  }

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.id, invoiceId), eq(invoices.businessId, actor.businessId)))
      .limit(1);

    if (!existing) {
      throw new AppError(404, "INVOICE_NOT_FOUND", "Invoice not found.");
    }
    if (existing.status === "VOID") {
      throw new AppError(409, "INVOICE_ALREADY_VOID", "Invoice is already voided.");
    }

    const [updated] = await tx
      .update(invoices)
      .set({
        status: "VOID",
        voidedAt: new Date(),
        voidReason: trimmedReason,
      })
      .where(eq(invoices.id, existing.id))
      .returning();

    if (!updated) {
      throw new AppError(500, "INVOICE_VOID_FAILED", "Could not void invoice.");
    }

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "invoice.voided",
      entityType: "order",
      entityId: existing.orderId,
      before: { invoiceId: existing.id, invoiceNumber: existing.invoiceNumber, status: "ISSUED" },
      after: { invoiceId: updated.id, invoiceNumber: updated.invoiceNumber, status: "VOID" },
      reason: trimmedReason,
    });

    return serializeInvoice(updated);
  });
}

export interface RecordPaymentInput {
  orderId: string;
  method: PaymentMethod;
  amountPaise: bigint;
  reference?: string | null;
}

export interface RecordPaymentResult {
  payment: SerializedPayment;
  amountPaidPaise: string;
  paymentState: PaymentState;
  invoice: SerializedInvoice | null;
}

/**
 * Records a payment row in the append-only `payments` ledger, recalculates
 * `orders.amount_paid_paise` and `payment_state`, and auto-issues an invoice
 * when the order reaches `PAID` (D12).
 */
export async function recordPayment(
  db: Database,
  actor: AuthenticatedUser,
  input: RecordPaymentInput,
  idempotencyKey: string,
): Promise<{ replayed: boolean; status: number; body: RecordPaymentResult }> {
  requirePermission(actor, "payment.record");

  return runIdempotent<RecordPaymentResult>({
    db,
    key: idempotencyKey,
    userId: actor.id,
    route: "payment.record",
    requestBody: input,
    execute: async (tx) => {
      if (input.amountPaise <= 0n) {
        throw new AppError(400, "INVALID_AMOUNT", "Payment amount must be greater than zero.");
      }

      const [orderRow] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, input.orderId), eq(orders.businessId, actor.businessId)))
        .limit(1);

      if (!orderRow) {
        throw new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
      }
      if (orderRow.status === "CANCELLED") {
        throw new AppError(409, "ORDER_CANCELLED", "Cannot record payment on a cancelled order.");
      }

      const currentPaid = await computeNetPaidPaise(tx, orderRow.id);
      if (currentPaid + input.amountPaise > orderRow.totalPaise) {
        throw new AppError(
          409,
          "OVERPAYMENT_REJECTED",
          `Payment exceeds remaining balance (${(orderRow.totalPaise - currentPaid).toString()} paise).`,
        );
      }

      let cashSessionId: string | null = null;
      if (input.method === "CASH") {
        const openSession = await requireOpenCashSessionInTx(tx, actor.businessId);
        cashSessionId = openSession.id;
      }

      const [created] = await tx
        .insert(payments)
        .values({
          businessId: actor.businessId,
          orderId: orderRow.id,
          method: input.method,
          amountPaise: input.amountPaise,
          reference: input.reference?.trim() || null,
          idempotencyKey,
          cashSessionId,
          recordedBy: actor.id,
        })
        .returning();

      if (!created) {
        throw new AppError(500, "PAYMENT_CREATE_FAILED", "Could not record payment.");
      }

      if (cashSessionId) {
        await recordCashMovementInTx(tx, {
          cashSessionId,
          kind: "SALE",
          amountPaise: input.amountPaise,
          referenceId: created.id,
          reason: `Cash sale (${orderRow.orderNumber})`,
          recordedBy: actor.id,
        });
      }

      const { amountPaidPaise, paymentState } = await recalculateOrderPaymentState(
        tx,
        orderRow.id,
        orderRow.totalPaise,
      );

      let issuedInvoice: SerializedInvoice | null = null;
      if (paymentState === "PAID") {
        const res = await issueInvoiceInTx(tx, {
          businessId: actor.businessId,
          orderId: orderRow.id,
        });
        issuedInvoice = res.invoice;
      }

      return {
        status: 201,
        body: {
          payment: serializePayment(created),
          amountPaidPaise: amountPaidPaise.toString(),
          paymentState,
          invoice: issuedInvoice,
        },
      };
    },
  });
}

export interface IssueRefundInput {
  orderId: string;
  originalPaymentId?: string | null;
  amountPaise: bigint;
  method: PaymentMethod;
  reason: string;
  approvedByUserId?: string | null;
}

export interface IssueRefundResult {
  refund: SerializedRefund;
  amountPaidPaise: string;
  paymentState: PaymentState;
}

async function userHasPermission(
  tx: DbTransaction,
  businessId: string,
  userId: string,
  permKey: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: users.id })
    .from(users)
    .innerJoin(rolePermissions, eq(rolePermissions.roleId, users.roleId))
    .innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId))
    .where(
      and(
        eq(users.id, userId),
        eq(users.businessId, businessId),
        eq(users.isActive, true),
        eq(permissions.key, permKey),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * Issues a refund row in the append-only `refunds` ledger (never overwrites a payment),
 * enforces refundable balance & `business_settings.manager_refund_limit_paise` (D4),
 * writes `audit_logs`, and recalculates `orders.amount_paid_paise` & `payment_state`.
 */
export async function issueRefund(
  db: Database,
  actor: AuthenticatedUser,
  input: IssueRefundInput,
  idempotencyKey: string,
): Promise<{ replayed: boolean; status: number; body: IssueRefundResult }> {
  if (!actor.permissions.has("refund.issue") && !actor.permissions.has("refund.issue_unlimited")) {
    throw new AuthError(403, "FORBIDDEN", "Missing permission to issue refunds.");
  }

  return runIdempotent<IssueRefundResult>({
    db,
    key: idempotencyKey,
    userId: actor.id,
    route: "refund.issue",
    requestBody: input,
    execute: async (tx) => {
      if (input.amountPaise <= 0n) {
        throw new AppError(400, "INVALID_AMOUNT", "Refund amount must be greater than zero.");
      }
      const trimmedReason = input.reason.trim();
      if (!trimmedReason) {
        throw new AppError(400, "REASON_REQUIRED", "A reason is required to issue a refund.");
      }

      const [orderRow] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, input.orderId), eq(orders.businessId, actor.businessId)))
        .limit(1);
      if (!orderRow) {
        throw new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
      }

      const originalPaymentId = input.originalPaymentId ?? null;
      if (originalPaymentId) {
        const [origPay] = await tx
          .select()
          .from(payments)
          .where(
            and(
              eq(payments.id, originalPaymentId),
              eq(payments.orderId, orderRow.id),
              eq(payments.businessId, actor.businessId),
            ),
          )
          .limit(1);
        if (!origPay) {
          throw new AppError(404, "PAYMENT_NOT_FOUND", "Original payment not found on this order.");
        }

        const [alreadyRefRow] = await tx
          .select({ total: sql<string>`COALESCE(SUM(${refunds.amountPaise}), 0)::text` })
          .from(refunds)
          .where(eq(refunds.originalPaymentId, originalPaymentId));
        const refundable = origPay.amountPaise - BigInt(alreadyRefRow?.total ?? "0");
        if (input.amountPaise > refundable) {
          throw new AppError(
            409,
            "EXCEEDS_REFUNDABLE_BALANCE",
            `Refund exceeds refundable balance (${refundable.toString()} paise).`,
          );
        }
      } else if (input.method !== "CASH") {
        throw new AppError(
          400,
          "ORIGINAL_PAYMENT_REQUIRED",
          "Non-cash refunds must reference an original payment.",
        );
      }

      const [settingsRow] = await tx
        .select({ managerRefundLimitPaise: businessSettings.managerRefundLimitPaise })
        .from(businessSettings)
        .where(eq(businessSettings.businessId, actor.businessId))
        .limit(1);
      const refundLimitPaise = settingsRow?.managerRefundLimitPaise ?? 50000n;

      let approvedBy: string | null = null;
      if (input.amountPaise > refundLimitPaise) {
        if (actor.permissions.has("refund.issue_unlimited")) {
          approvedBy = actor.id;
        } else if (input.approvedByUserId) {
          const validApprover = await userHasPermission(
            tx,
            actor.businessId,
            input.approvedByUserId,
            "refund.issue_unlimited",
          );
          if (!validApprover) {
            throw new AuthError(
              403,
              "FORBIDDEN",
              "Approver does not have permission for refunds above the limit.",
            );
          }
          approvedBy = input.approvedByUserId;
        } else {
          throw new AuthError(
            403,
            "REFUND_APPROVAL_REQUIRED",
            `Refund exceeds the ₹${(refundLimitPaise / 100n).toString()} limit. Owner approval is required.`,
          );
        }
      }

      let cashSessionId: string | null = null;
      if (input.method === "CASH") {
        const openSession = await requireOpenCashSessionInTx(tx, actor.businessId);
        cashSessionId = openSession.id;
      }

      const [created] = await tx
        .insert(refunds)
        .values({
          businessId: actor.businessId,
          orderId: orderRow.id,
          originalPaymentId,
          amountPaise: input.amountPaise,
          method: input.method,
          reason: trimmedReason,
          approvedBy,
          cashSessionId,
          issuedBy: actor.id,
          idempotencyKey,
        })
        .returning();

      if (!created) {
        throw new AppError(500, "REFUND_CREATE_FAILED", "Could not issue refund.");
      }

      if (cashSessionId) {
        await recordCashMovementInTx(tx, {
          cashSessionId,
          kind: "REFUND",
          amountPaise: -input.amountPaise,
          referenceId: created.id,
          reason: trimmedReason,
          recordedBy: actor.id,
        });
      }

      const { amountPaidPaise, paymentState } = await recalculateOrderPaymentState(
        tx,
        orderRow.id,
        orderRow.totalPaise,
      );

      await writeAudit(tx, {
        businessId: actor.businessId,
        actorUserId: actor.id,
        action: "refund.issued",
        entityType: "order",
        entityId: orderRow.id,
        before: {
          amountPaidPaise: orderRow.amountPaidPaise.toString(),
          paymentState: orderRow.paymentState,
        },
        after: {
          refundId: created.id,
          originalPaymentId,
          amountPaise: created.amountPaise.toString(),
          method: created.method,
          approvedBy,
          amountPaidPaise: amountPaidPaise.toString(),
          paymentState,
        },
        reason: trimmedReason,
      });

      return {
        status: 201,
        body: {
          refund: serializeRefund(created),
          amountPaidPaise: amountPaidPaise.toString(),
          paymentState,
        },
      };
    },
  });
}

const PERCENT_RE = /^\d+(?:\.\d{1,2})?$/;

/**
 * Applies an amount or percent discount through the WP-05 `editOrder` path.
 * Rejects edits to PAID orders. Percent is converted to basis points via WP-02 helpers.
 */
export async function applyOrderDiscount(
  db: Database,
  actor: AuthenticatedUser,
  orderId: string,
  input: {
    discountPaise?: bigint | null;
    discountPercent?: string | null;
    reason?: string | null;
    expectedVersion: number;
  },
): Promise<{ order: SerializedOrderSummary; discountBps: number | null }> {
  requirePermission(actor, "discount.apply");

  const [orderRow] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.businessId, actor.businessId)))
    .limit(1);

  if (!orderRow) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
  }
  if (orderRow.paymentState === "PAID") {
    throw new AppError(409, "ORDER_ALREADY_PAID", "Cannot edit discount on a paid order.");
  }

  let discountPaise = 0n;
  let discountBps: number | null = null;

  if (
    input.discountPercent !== undefined &&
    input.discountPercent !== null &&
    input.discountPercent.trim() !== ""
  ) {
    const cleaned = input.discountPercent.trim();
    if (!PERCENT_RE.test(cleaned)) {
      throw new AppError(400, "INVALID_DISCOUNT", "Enter a valid discount percentage.");
    }
    discountBps = parsePercentStringToBps(cleaned);
    if (discountBps < 0 || discountBps > 10000) {
      throw new AppError(400, "INVALID_DISCOUNT", "Discount percent must be 0 to 100.");
    }
    discountPaise = multiplyPaiseByBpsHalfUp(orderRow.subtotalPaise, discountBps);
  } else if (input.discountPaise !== undefined && input.discountPaise !== null) {
    if (input.discountPaise < 0n) {
      throw new AppError(400, "INVALID_DISCOUNT", "Discount cannot be negative.");
    }
    discountPaise = input.discountPaise;
  }

  const updated = await editOrder(
    db,
    orderId,
    {
      discountPaise,
      reason: input.reason ?? "Discount applied",
      expectedVersion: input.expectedVersion,
    },
    actor,
  );

  await db.transaction((tx) =>
    writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "order.discount_applied",
      entityType: "order",
      entityId: orderId,
      before: { discountPaise: orderRow.discountPaise.toString() },
      after: {
        discountPaise: discountPaise.toString(),
        discountBps,
        totalPaise: updated.totalPaise,
      },
      reason: input.reason?.trim() || "Discount applied",
    }),
  );

  return { order: updated, discountBps };
}
