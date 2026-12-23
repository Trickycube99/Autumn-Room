import { and, asc, eq, sql } from "drizzle-orm";
import { multiplyPaiseByBpsHalfUp } from "@/lib/money";
import { calculateOrderSummary, parsePercentStringToBps } from "@/lib/order-pricing";
import {
  isOrderTransitionAllowed,
  isPostPrepEditableStatus,
  isPrePrepStatus,
  isTerminalStatus,
  type FulfilmentType,
  type OrderChannel,
  type OrderStatus,
  type PaymentState,
} from "@/lib/order-state";
import { normalizePhoneToE164 } from "@/lib/phone";
import { AppError } from "@/server/auth/errors";
import { requirePermission, type AuthenticatedUser } from "@/server/auth/session";
import type { Database, DbTransaction } from "@/server/db";
import {
  aggregatorOrders,
  businessSettings,
  customers,
  deliveryAreas,
  orderItemModifiers,
  orderItems,
  orders,
  orderStatusEvents,
  taxCategories,
  taxRates,
} from "@/server/db/schema";
import { writeAudit } from "./audit";
import { runIdempotent } from "./idempotency";
import { assertProductAvailableForOrder, type OrderableProductSnapshot } from "./menu";
import { restoreStockForCancelledOrder } from "./inventory";
import { orderHooks } from "./order-hooks";

export interface OrderLineInput {
  productId: string;
  variantId?: string | null;
  modifierIds?: string[];
  quantity: number;
  lineDiscountPaise?: bigint;
  notes?: string | null;
}

export type IntendedPaymentMethod = "CASH" | "UPI" | "CARD" | "ONLINE_AGGREGATOR" | "OTHER";

export type AggregatorSettlementStatus = "PENDING" | "SETTLED" | "DISPUTED";

export interface AggregatorOrderInput {
  aggregatorOrderRef: string;
  aggregatorReportedTotalPaise?: bigint | null;
  commissionPaise?: bigint | null;
  commissionPercent?: string | null;
  commissionBps?: number | null;
  settlementStatus?: AggregatorSettlementStatus;
}

export interface CreateOrderInput {
  channel: OrderChannel;
  externalReference?: string | null;
  aggregator?: AggregatorOrderInput | null;
  customerId?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  createCustomerIfMissing?: boolean;
  fulfilment: FulfilmentType;
  deliveryAddress?: string | null;
  deliveryAreaId?: string | null;
  deliveryFeePaise?: bigint;
  discountPaise?: bigint;
  paymentState?: PaymentState;
  paymentMethod?: IntendedPaymentMethod | null;
  notes?: string | null;
  promisedAt?: string | null;
  items: OrderLineInput[];
}

export interface SerializedOrderSummary {
  id: string;
  orderNumber: string;
  channel: OrderChannel;
  externalReference: string | null;
  customerId: string | null;
  fulfilment: FulfilmentType;
  status: OrderStatus;
  paymentState: "UNPAID" | "PARTIAL" | "PAID";
  subtotalPaise: string;
  discountPaise: string;
  deliveryFeePaise: string;
  taxPaise: string;
  totalPaise: string;
  amountPaidPaise: string;
  version: number;
  receivedAt: string;
}

export { parsePercentStringToBps };

const PERCENT_INPUT_RE = /^\d+(?:\.\d{1,2})?$/;

/**
 * Computes aggregator commission in basis points and integer paise reusing the
 * WP-02 `multiplyPaiseByBpsHalfUp` helper and `parsePercentStringToBps`.
 */
export function resolveAggregatorCommission(params: {
  baseTotalPaise: bigint;
  commissionPaise?: bigint | null;
  commissionPercent?: string | null;
  commissionBps?: number | null;
}): { commissionPaise: bigint | null; commissionBps: number | null } {
  if (params.commissionBps !== undefined && params.commissionBps !== null) {
    if (
      !Number.isInteger(params.commissionBps) ||
      params.commissionBps < 0 ||
      params.commissionBps > 10000
    ) {
      throw new AppError(400, "INVALID_COMMISSION", "Commission basis points must be 0 to 10000.");
    }
    return {
      commissionBps: params.commissionBps,
      commissionPaise:
        params.commissionPaise ??
        multiplyPaiseByBpsHalfUp(params.baseTotalPaise, params.commissionBps),
    };
  }

  if (
    params.commissionPercent !== undefined &&
    params.commissionPercent !== null &&
    params.commissionPercent.trim() !== ""
  ) {
    const cleaned = params.commissionPercent.trim();
    if (!PERCENT_INPUT_RE.test(cleaned)) {
      throw new AppError(
        400,
        "INVALID_COMMISSION",
        "Enter a valid commission percentage with up to 2 decimal places.",
      );
    }
    const bps = parsePercentStringToBps(cleaned);
    if (bps < 0 || bps > 10000) {
      throw new AppError(
        400,
        "INVALID_COMMISSION",
        "Commission percent must be between 0 and 100.",
      );
    }
    return {
      commissionBps: bps,
      commissionPaise: multiplyPaiseByBpsHalfUp(params.baseTotalPaise, bps),
    };
  }

  if (params.commissionPaise !== undefined && params.commissionPaise !== null) {
    if (params.commissionPaise < 0n) {
      throw new AppError(400, "INVALID_COMMISSION", "Commission amount cannot be negative.");
    }
    return { commissionPaise: params.commissionPaise, commissionBps: null };
  }

  return { commissionPaise: null, commissionBps: null };
}

function getPgErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const direct = (err as { code?: unknown }).code;
  if (typeof direct === "string") return direct;
  const cause = (err as { cause?: unknown }).cause;
  if (cause && typeof cause === "object") {
    const nested = (cause as { code?: unknown }).code;
    if (typeof nested === "string") return nested;
  }
  return undefined;
}

function serializeOrder(row: typeof orders.$inferSelect): SerializedOrderSummary {
  return {
    id: row.id,
    orderNumber: row.orderNumber,
    channel: row.channel,
    externalReference: row.externalReference,
    customerId: row.customerId,
    fulfilment: row.fulfilment,
    status: row.status,
    paymentState: row.paymentState,
    subtotalPaise: row.subtotalPaise.toString(),
    discountPaise: row.discountPaise.toString(),
    deliveryFeePaise: row.deliveryFeePaise.toString(),
    taxPaise: row.taxPaise.toString(),
    totalPaise: row.totalPaise.toString(),
    amountPaidPaise: row.amountPaidPaise.toString(),
    version: row.version,
    receivedAt: row.receivedAt.toISOString(),
  };
}

interface ComputedLine {
  snapshot: OrderableProductSnapshot;
  quantity: number;
  lineDiscountPaise: bigint;
  lineSubtotalPaise: bigint;
  taxCategoryCode: string;
  taxRateSnapshotBps: number;
  lineTaxPaise: bigint;
  notes: string | null;
}

async function computeOrderLinesAndTotals(
  tx: DbTransaction,
  params: {
    businessId: string;
    items: OrderLineInput[];
    discountPaise: bigint;
    deliveryFeePaise: bigint;
    orderDate: Date;
    actor: AuthenticatedUser;
  },
) {
  if (params.items.length === 0) {
    throw new AppError(400, "ORDER_EMPTY", "An order must have at least one item.");
  }

  const taxCache = new Map<
    string,
    {
      code: string;
      rates: Array<{
        component: string;
        rateBps: number;
        effectiveFrom: string;
        effectiveTo: string | null;
      }>;
    }
  >();

  const computedLines: ComputedLine[] = [];
  let subtotalPaise = 0n;
  let taxPaise = 0n;

  for (const item of params.items) {
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
      throw new AppError(400, "INVALID_QUANTITY", "Item quantity must be a positive integer.");
    }
    const lineDiscountPaise = item.lineDiscountPaise ?? 0n;
    if (lineDiscountPaise < 0n) {
      throw new AppError(400, "INVALID_DISCOUNT", "Line discount cannot be negative.");
    }

    // Reuse WP-03 availability & pricing snapshot guard (never re-implemented here).
    const snapshot = await assertProductAvailableForOrder(tx, {
      businessId: params.businessId,
      productId: item.productId,
      variantId: item.variantId ?? null,
      modifierIds: item.modifierIds ?? [],
      asOfDate: params.orderDate,
    });

    const grossLine = snapshot.unitTotalPaise * BigInt(item.quantity);
    if (lineDiscountPaise > grossLine) {
      throw new AppError(400, "INVALID_DISCOUNT", "Line discount cannot exceed line gross total.");
    }
    const lineSubtotalPaise = grossLine - lineDiscountPaise;

    // Load tax category & rates once per category and reuse WP-02 calculateTax.
    let taxCat = taxCache.get(snapshot.taxCategoryId);
    if (!taxCat) {
      const [catRow] = await tx
        .select()
        .from(taxCategories)
        .where(eq(taxCategories.id, snapshot.taxCategoryId))
        .limit(1);
      if (!catRow) {
        throw new AppError(404, "TAX_CATEGORY_NOT_FOUND", "Product tax category not found.");
      }
      const rateRows = await tx
        .select({
          component: taxRates.component,
          rateBps: taxRates.rateBps,
          effectiveFrom: taxRates.effectiveFrom,
          effectiveTo: taxRates.effectiveTo,
        })
        .from(taxRates)
        .where(eq(taxRates.taxCategoryId, catRow.id))
        .orderBy(asc(taxRates.component), asc(taxRates.effectiveFrom));

      taxCat = { code: catRow.code, rates: rateRows };
      taxCache.set(snapshot.taxCategoryId, taxCat);
    }

    const taxRateSnapshotBps = 0;

    computedLines.push({
      snapshot,
      quantity: item.quantity,
      lineDiscountPaise,
      lineSubtotalPaise,
      taxCategoryCode: taxCat.code,
      taxRateSnapshotBps,
      lineTaxPaise: 0n,
      notes: item.notes?.trim() || null,
    });
  }

  const lineSummaryPreview = calculateOrderSummary({
    lines: computedLines.map((line) => ({
      unitTotalPaise: line.snapshot.unitTotalPaise,
      quantity: line.quantity,
      lineDiscountPaise: line.lineDiscountPaise,
      taxCategory: taxCache.get(line.snapshot.taxCategoryId)!,
    })),
    discountPaise: params.discountPaise,
    deliveryFeePaise: params.deliveryFeePaise,
    orderDate: params.orderDate,
  });

  for (let i = 0; i < computedLines.length; i += 1) {
    const priced = lineSummaryPreview.lines[i];
    if (priced && computedLines[i]) {
      computedLines[i]!.taxRateSnapshotBps = priced.taxRateSnapshotBps;
      computedLines[i]!.lineTaxPaise = priced.lineTaxPaise;
    }
  }
  subtotalPaise = lineSummaryPreview.subtotalPaise;
  taxPaise = lineSummaryPreview.taxPaise;

  if (params.discountPaise < 0n) {
    throw new AppError(400, "INVALID_DISCOUNT", "Order discount cannot be negative.");
  }
  if (params.discountPaise > subtotalPaise) {
    throw new AppError(400, "INVALID_DISCOUNT", "Order discount cannot exceed subtotal.");
  }

  let discountOverrideUsed = false;
  let maxDiscountPercentStr = "0.00";
  if (params.discountPaise > 0n) {
    requirePermission(params.actor, "discount.apply");

    const [settingsRow] = await tx
      .select({ maxDiscountPercent: businessSettings.maxDiscountPercent })
      .from(businessSettings)
      .where(eq(businessSettings.businessId, params.businessId))
      .limit(1);

    maxDiscountPercentStr = settingsRow?.maxDiscountPercent ?? "0.00";
    const maxDiscountBps = parsePercentStringToBps(maxDiscountPercentStr);
    const maxAllowedPaise = multiplyPaiseByBpsHalfUp(subtotalPaise, maxDiscountBps);

    if (params.discountPaise > maxAllowedPaise) {
      requirePermission(params.actor, "discount.override_max");
      discountOverrideUsed = true;
    }
  }

  const totalPaise = lineSummaryPreview.totalPaise;

  return {
    computedLines,
    subtotalPaise,
    taxPaise,
    totalPaise,
    discountOverrideUsed,
    maxDiscountPercentStr,
  };
}

/**
 * Transactional, idempotent order creation (04-data-model.md §13 #6).
 * Allocates `AR-{seq}` from `order_number_seq` starting at AR-1001.
 */
export async function createOrder(
  db: Database,
  input: CreateOrderInput,
  actor: AuthenticatedUser,
  idempotencyKey: string,
): Promise<{ replayed: boolean; status: number; body: SerializedOrderSummary }> {
  requirePermission(actor, "order.create");

  const isAggregatorChannel = input.channel === "ZOMATO" || input.channel === "SWIGGY";
  const aggregatorRef = isAggregatorChannel
    ? (input.aggregator?.aggregatorOrderRef ?? input.externalReference ?? "").trim() || null
    : input.externalReference?.trim() || null;

  try {
    return await runIdempotent<SerializedOrderSummary>({
      db,
      key: idempotencyKey,
      userId: actor.id,
      route: "order.create",
      requestBody: input,
      execute: async (tx) => {
        if (isAggregatorChannel && !aggregatorRef) {
          throw new AppError(
            400,
            "AGGREGATOR_REF_REQUIRED",
            `Aggregator order reference is required for ${input.channel} orders.`,
          );
        }

        if (input.fulfilment === "DELIVERY") {
          const hasAddress = Boolean(input.deliveryAddress?.trim());
          const hasArea = Boolean(input.deliveryAreaId);
          if (!hasAddress && !hasArea) {
            throw new AppError(
              400,
              "DELIVERY_LOCATION_REQUIRED",
              "Delivery orders require a delivery address or delivery area.",
            );
          }
        }

        let customerId: string | null = input.customerId ?? null;
        let customerNameSnapshot = input.customerName?.trim() || null;
        let customerPhoneSnapshot: string | null = null;

        if (input.customerPhone?.trim()) {
          try {
            customerPhoneSnapshot = normalizePhoneToE164(input.customerPhone);
          } catch (err) {
            throw new AppError(
              400,
              "INVALID_PHONE",
              err instanceof Error ? err.message : "Invalid phone number.",
            );
          }
        }

        if (customerId) {
          const [cust] = await tx
            .select()
            .from(customers)
            .where(and(eq(customers.id, customerId), eq(customers.businessId, actor.businessId)))
            .limit(1);
          if (!cust) {
            throw new AppError(404, "CUSTOMER_NOT_FOUND", "Customer not found.");
          }
          customerNameSnapshot = customerNameSnapshot ?? cust.name;
          customerPhoneSnapshot = customerPhoneSnapshot ?? cust.phoneE164;
        } else if (
          input.createCustomerIfMissing &&
          (customerPhoneSnapshot || customerNameSnapshot)
        ) {
          if (customerPhoneSnapshot) {
            const [existingCust] = await tx
              .select()
              .from(customers)
              .where(
                and(
                  eq(customers.businessId, actor.businessId),
                  eq(customers.phoneE164, customerPhoneSnapshot),
                ),
              )
              .limit(1);
            if (existingCust) {
              customerId = existingCust.id;
              customerNameSnapshot = customerNameSnapshot ?? existingCust.name;
            }
          }
          if (!customerId) {
            requirePermission(actor, "customer.edit");
            const [createdCust] = await tx
              .insert(customers)
              .values({
                businessId: actor.businessId,
                name: customerNameSnapshot,
                phoneE164: customerPhoneSnapshot,
              })
              .returning();
            if (createdCust) {
              customerId = createdCust.id;
              await writeAudit(tx, {
                businessId: actor.businessId,
                actorUserId: actor.id,
                action: "customer.created",
                entityType: "customer",
                entityId: createdCust.id,
                before: null,
                after: {
                  name: createdCust.name,
                  phoneE164: createdCust.phoneE164,
                },
                reason: "Created during manual order entry",
              });
            }
          }
        }

        let deliveryFeePaise = 0n;
        let deliveryAreaId: string | null = null;

        if (input.fulfilment === "DELIVERY") {
          if (input.deliveryAreaId) {
            const [area] = await tx
              .select()
              .from(deliveryAreas)
              .where(
                and(
                  eq(deliveryAreas.id, input.deliveryAreaId),
                  eq(deliveryAreas.businessId, actor.businessId),
                ),
              )
              .limit(1);
            if (!area) {
              throw new AppError(404, "DELIVERY_AREA_NOT_FOUND", "Delivery area not found.");
            }
            deliveryAreaId = area.id;
            deliveryFeePaise = input.deliveryFeePaise ?? area.deliveryFeePaise;
          } else {
            deliveryFeePaise = input.deliveryFeePaise ?? 0n;
          }
        }

        if (deliveryFeePaise < 0n) {
          throw new AppError(400, "INVALID_DELIVERY_FEE", "Delivery fee cannot be negative.");
        }

        const now = new Date();
        const discountPaise = input.discountPaise ?? 0n;

        const totals = await computeOrderLinesAndTotals(tx, {
          businessId: actor.businessId,
          items: input.items,
          discountPaise,
          deliveryFeePaise,
          orderDate: now,
          actor,
        });

        const seqRows = await tx.execute<{ seq: string }>(
          sql`SELECT nextval('order_number_seq')::text AS seq`,
        );
        const seq = seqRows[0]?.seq;
        if (!seq) {
          throw new AppError(500, "ORDER_SEQUENCE_ERROR", "Could not allocate order number.");
        }
        const orderNumber = `AR-${seq}`;

        const paymentState: PaymentState = input.paymentState ?? "UNPAID";
        const baseNotes = input.notes?.trim() || "";
        const methodTag =
          input.paymentMethod && paymentState !== "UNPAID"
            ? `[Payment method: ${input.paymentMethod}]`
            : "";
        const combinedNotes = [baseNotes, methodTag].filter(Boolean).join("\n") || null;

        const [createdOrder] = await tx
          .insert(orders)
          .values({
            businessId: actor.businessId,
            orderNumber,
            channel: input.channel,
            externalReference: aggregatorRef,
            customerId,
            customerNameSnapshot,
            customerPhoneSnapshot,
            fulfilment: input.fulfilment,
            deliveryAddressSnapshot:
              input.fulfilment === "DELIVERY" ? input.deliveryAddress?.trim() || null : null,
            deliveryAreaId,
            status: "NEW",
            // DEC-18: payments ledger arrives in WP-10; store selected state only for WP-06.
            paymentState,
            subtotalPaise: totals.subtotalPaise,
            discountPaise,
            deliveryFeePaise,
            taxPaise: totals.taxPaise,
            totalPaise: totals.totalPaise,
            amountPaidPaise: 0n,
            notes: combinedNotes,
            promisedAt: input.promisedAt ? new Date(input.promisedAt) : null,
            receivedAt: now,
            createdBy: actor.id,
            version: 1,
          })
          .returning();

        if (!createdOrder) {
          throw new AppError(500, "ORDER_CREATE_FAILED", "Could not create order.");
        }

        for (const line of totals.computedLines) {
          const [itemRow] = await tx
            .insert(orderItems)
            .values({
              orderId: createdOrder.id,
              productId: line.snapshot.productId,
              productNameSnapshot: line.snapshot.productName,
              skuSnapshot: line.snapshot.sku,
              variantId: line.snapshot.variantId,
              variantNameSnapshot: line.snapshot.variantName,
              quantity: line.quantity,
              unitPriceSnapshotPaise: line.snapshot.unitTotalPaise,
              lineDiscountPaise: line.lineDiscountPaise,
              taxCategorySnapshot: line.taxCategoryCode,
              taxRateSnapshotBps: line.taxRateSnapshotBps,
              lineSubtotalPaise: line.lineSubtotalPaise,
              stationSnapshot: line.snapshot.station,
              requiresItemCompletion: line.snapshot.requiresItemCompletion,
              itemStatus: "PENDING",
              notes: line.notes,
            })
            .returning({ id: orderItems.id });

          if (!itemRow) {
            throw new AppError(500, "ORDER_ITEM_CREATE_FAILED", "Could not create order item.");
          }

          if (line.snapshot.modifiers.length > 0) {
            await tx.insert(orderItemModifiers).values(
              line.snapshot.modifiers.map((m) => ({
                orderItemId: itemRow.id,
                modifierId: m.modifierId,
                nameSnapshot: m.name,
                kind: m.kind,
                quantity: 1,
                priceDeltaSnapshotPaise: m.priceDeltaPaise,
              })),
            );
          }
        }

        await tx.insert(orderStatusEvents).values({
          orderId: createdOrder.id,
          fromStatus: null,
          toStatus: "NEW",
          changedBy: actor.id,
          reason: null,
        });

        if (totals.discountOverrideUsed) {
          await writeAudit(tx, {
            businessId: actor.businessId,
            actorUserId: actor.id,
            action: "order.discount_override",
            entityType: "order",
            entityId: createdOrder.id,
            before: { maxDiscountPercent: totals.maxDiscountPercentStr },
            after: {
              discountPaise: discountPaise.toString(),
              subtotalPaise: totals.subtotalPaise.toString(),
            },
            reason: input.notes?.trim() || "Discount above configured maximum",
          });
        }

        if (isAggregatorChannel && aggregatorRef) {
          const reportedTotal =
            input.aggregator?.aggregatorReportedTotalPaise !== undefined &&
            input.aggregator?.aggregatorReportedTotalPaise !== null
              ? input.aggregator.aggregatorReportedTotalPaise
              : null;
          if (reportedTotal !== null && reportedTotal < 0n) {
            throw new AppError(
              400,
              "INVALID_REPORTED_TOTAL",
              "Aggregator-reported total cannot be negative.",
            );
          }
          const commission = resolveAggregatorCommission({
            baseTotalPaise: reportedTotal ?? totals.totalPaise,
            commissionPaise: input.aggregator?.commissionPaise,
            commissionPercent: input.aggregator?.commissionPercent,
            commissionBps: input.aggregator?.commissionBps,
          });
          const settlementStatus = input.aggregator?.settlementStatus ?? "PENDING";

          await tx.insert(aggregatorOrders).values({
            orderId: createdOrder.id,
            channel: input.channel,
            aggregatorOrderRef: aggregatorRef,
            aggregatorReportedTotalPaise: reportedTotal,
            commissionPaise: commission.commissionPaise,
            commissionBps: commission.commissionBps,
            settlementStatus,
            createdByManual: true,
          });
        }

        if (customerId) {
          await tx
            .update(customers)
            .set({ lastOrderAt: now, updatedAt: now })
            .where(eq(customers.id, customerId));
        }

        return { status: 201, body: serializeOrder(createdOrder) };
      },
    });
  } catch (err) {
    if (isAggregatorChannel && aggregatorRef && getPgErrorCode(err) === "23505") {
      const [existing] = await db
        .select({ id: orders.id, orderNumber: orders.orderNumber })
        .from(orders)
        .where(and(eq(orders.channel, input.channel), eq(orders.externalReference, aggregatorRef)))
        .limit(1);
      throw new AppError(
        409,
        "DUPLICATE_EXTERNAL_REFERENCE",
        existing
          ? `Duplicate ${input.channel} reference "${aggregatorRef}". Already recorded as ${existing.orderNumber}.`
          : `An order with this ${input.channel} reference already exists.`,
        existing ? { existingOrder: existing } : undefined,
      );
    }
    throw err;
  }
}

/**
 * Transitions an order along the canonical PRD 5.1 state machine with
 * role-permission checks, required reasons, optimistic locking on `version`,
 * `order_status_events` logging, and the `onOrderAccepted` no-op hook (WP-12).
 */
export async function transitionOrder(
  db: Database,
  orderId: string,
  to: OrderStatus,
  actor: AuthenticatedUser,
  reason?: string | null,
  options?: {
    expectedVersion?: number;
    managerConfirmed?: boolean;
    allowNegativeOverride?: boolean;
  },
): Promise<SerializedOrderSummary> {
  const trimmedReason = reason?.trim() || null;

  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.businessId, actor.businessId)))
      .limit(1);

    if (!current) {
      throw new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
    }

    if (options?.expectedVersion !== undefined && current.version !== options.expectedVersion) {
      throw new AppError(
        409,
        "ORDER_VERSION_CONFLICT",
        "Order was updated by another user. Reload and try again.",
      );
    }

    const from = current.status;
    if (!isOrderTransitionAllowed(from, to)) {
      throw new AppError(
        409,
        "INVALID_STATUS_TRANSITION",
        `Cannot transition order from ${from} to ${to}.`,
      );
    }

    const isReopen = from === "READY" && to === "PREPARING";
    const isCancel = to === "CANCELLED";
    const isPostPrepCancel = isCancel && from === "PREPARING";
    const isPrePrepCancel = isCancel && (from === "NEW" || from === "ACCEPTED");

    if (isReopen) {
      requirePermission(actor, "order.reopen");
      if (!trimmedReason) {
        throw new AppError(400, "REASON_REQUIRED", "A reason is required to reopen an order.");
      }
    } else if (isPostPrepCancel) {
      requirePermission(actor, "order.cancel_post_prep");
      if (!trimmedReason) {
        throw new AppError(
          400,
          "REASON_REQUIRED",
          "A reason is required to cancel an order after preparation has started.",
        );
      }
    } else if (isPrePrepCancel) {
      requirePermission(actor, "order.cancel_pre_prep");
      if (!trimmedReason) {
        throw new AppError(400, "REASON_REQUIRED", "A reason is required to cancel an order.");
      }
    } else if (to === "ACCEPTED" || to === "PREPARING" || to === "READY") {
      requirePermission(actor, "kds.operate");
    } else if (to === "DISPATCHED" || to === "COMPLETED") {
      requirePermission(actor, "dispatch.operate");
    }

    // KDS-04: Order cannot become READY until all `requires_item_completion` items are PREPARED.
    if (to === "READY") {
      const pendingItems = await tx
        .select({ id: orderItems.id, productName: orderItems.productNameSnapshot })
        .from(orderItems)
        .where(
          and(
            eq(orderItems.orderId, orderId),
            eq(orderItems.requiresItemCompletion, true),
            sql`${orderItems.itemStatus} <> 'PREPARED'`,
          ),
        );
      if (pendingItems.length > 0) {
        throw new AppError(
          409,
          "ITEMS_NOT_PREPARED",
          `Mark all required items prepared first (${pendingItems.length} remaining).`,
          { pendingItemIds: pendingItems.map((p) => p.id) },
        );
      }
    }

    // PRD 5.1 / DEC-25: Non-PAID completion requires Manager/Owner confirmation + reason + audit.
    let unpaidCompletionOverride = false;
    if (to === "COMPLETED" && current.paymentState !== "PAID") {
      const hasOverridePerm = actor.permissions.has("order.cancel_post_prep");
      if (!hasOverridePerm) {
        throw new AppError(
          403,
          "FORBIDDEN",
          "Manager confirmation is required to complete an unpaid order.",
        );
      }
      if (!options?.managerConfirmed || !trimmedReason) {
        throw new AppError(
          400,
          "UNPAID_CONFIRMATION_REQUIRED",
          "Order is not PAID. Manager confirmation and a reason are required to complete it.",
        );
      }
      unpaidCompletionOverride = true;
    }

    const now = new Date();
    const timestampPatch: Partial<typeof orders.$inferInsert> = {};
    if (to === "ACCEPTED") timestampPatch.acceptedAt = now;
    if (to === "PREPARING" && !current.prepStartedAt) timestampPatch.prepStartedAt = now;
    if (to === "READY") timestampPatch.readyAt = now;
    if (to === "DISPATCHED") timestampPatch.dispatchedAt = now;
    if (to === "COMPLETED") timestampPatch.completedAt = now;
    if (to === "CANCELLED") timestampPatch.cancelledAt = now;

    // Atomic optimistic lock on `version` ensures at most one concurrent transition succeeds.
    const [updated] = await tx
      .update(orders)
      .set({
        status: to,
        version: current.version + 1,
        updatedAt: now,
        ...timestampPatch,
      })
      .where(and(eq(orders.id, orderId), eq(orders.version, current.version)))
      .returning();

    if (!updated) {
      throw new AppError(
        409,
        "ORDER_VERSION_CONFLICT",
        "Order was updated concurrently by another user.",
      );
    }

    await tx.insert(orderStatusEvents).values({
      orderId: updated.id,
      fromStatus: from,
      toStatus: to,
      changedBy: actor.id,
      reason: trimmedReason,
    });

    if (isCancel || isReopen) {
      await writeAudit(tx, {
        businessId: actor.businessId,
        actorUserId: actor.id,
        action: isReopen ? "order.reopened" : "order.cancelled",
        entityType: "order",
        entityId: updated.id,
        before: { status: from, version: current.version },
        after: { status: to, version: updated.version },
        reason: trimmedReason,
      });
    } else if (unpaidCompletionOverride) {
      await writeAudit(tx, {
        businessId: actor.businessId,
        actorUserId: actor.id,
        action: "order.completed_unpaid_override",
        entityType: "order",
        entityId: updated.id,
        before: { status: from, paymentState: current.paymentState, version: current.version },
        after: { status: to, paymentState: current.paymentState, version: updated.version },
        reason: trimmedReason,
      });
    }

    if (to === "ACCEPTED") {
      await orderHooks.onOrderAccepted(tx, {
        orderId: updated.id,
        businessId: updated.businessId,
        actorUserId: actor.id,
        actorCanNegativeOverride: actor.permissions.has("inventory.negative_override"),
        allowNegativeOverride: Boolean(options?.allowNegativeOverride),
      });
    } else if (to === "CANCELLED" && from === "ACCEPTED") {
      // D2: full automatic stock restore only when cancelled before PREPARING.
      await restoreStockForCancelledOrder(tx, {
        orderId: updated.id,
        businessId: updated.businessId,
        actorUserId: actor.id,
        reason: trimmedReason,
      });
    }

    return serializeOrder(updated);
  });
}

export interface EditOrderInput {
  items?: OrderLineInput[];
  discountPaise?: bigint;
  notes?: string | null;
  reason?: string | null;
  expectedVersion: number;
}

/**
 * Edits an open order respecting PRD 9.1 / business rule 6:
 * - NEW / ACCEPTED: requires `order.edit_pre_prep`
 * - PREPARING / READY / DISPATCHED: requires `order.edit_post_prep` + reason + audit
 * - COMPLETED / CANCELLED: rejected (correction workflow stubbed in DEC-17)
 */
export async function editOrder(
  db: Database,
  orderId: string,
  input: EditOrderInput,
  actor: AuthenticatedUser,
): Promise<SerializedOrderSummary> {
  const trimmedReason = input.reason?.trim() || null;

  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.businessId, actor.businessId)))
      .limit(1);

    if (!current) {
      throw new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
    }

    if (isTerminalStatus(current.status)) {
      throw new AppError(
        409,
        "CORRECTION_WORKFLOW_REQUIRED",
        "Completed and cancelled orders cannot be edited directly. Use the correction workflow.",
      );
    }

    if (isPrePrepStatus(current.status)) {
      requirePermission(actor, "order.edit_pre_prep");
    } else if (isPostPrepEditableStatus(current.status)) {
      requirePermission(actor, "order.edit_post_prep");
      if (!trimmedReason) {
        throw new AppError(
          400,
          "REASON_REQUIRED",
          "A reason is required to edit an order after preparation has started.",
        );
      }
    }

    if (current.version !== input.expectedVersion) {
      throw new AppError(
        409,
        "ORDER_VERSION_CONFLICT",
        "Order was updated by another user. Reload and try again.",
      );
    }

    const now = new Date();
    let subtotalPaise = current.subtotalPaise;
    let taxPaise = current.taxPaise;
    const discountPaise = input.discountPaise ?? current.discountPaise;
    let totalPaise = subtotalPaise - discountPaise + current.deliveryFeePaise + taxPaise;

    if (input.items) {
      const totals = await computeOrderLinesAndTotals(tx, {
        businessId: actor.businessId,
        items: input.items,
        discountPaise,
        deliveryFeePaise: current.deliveryFeePaise,
        orderDate: now,
        actor,
      });
      subtotalPaise = totals.subtotalPaise;
      taxPaise = totals.taxPaise;
      totalPaise = totals.totalPaise;

      const existingItems = await tx
        .select({ id: orderItems.id })
        .from(orderItems)
        .where(eq(orderItems.orderId, orderId));
      for (const existing of existingItems) {
        await tx.delete(orderItemModifiers).where(eq(orderItemModifiers.orderItemId, existing.id));
      }
      await tx.delete(orderItems).where(eq(orderItems.orderId, orderId));

      for (const line of totals.computedLines) {
        const [itemRow] = await tx
          .insert(orderItems)
          .values({
            orderId,
            productId: line.snapshot.productId,
            productNameSnapshot: line.snapshot.productName,
            skuSnapshot: line.snapshot.sku,
            variantId: line.snapshot.variantId,
            variantNameSnapshot: line.snapshot.variantName,
            quantity: line.quantity,
            unitPriceSnapshotPaise: line.snapshot.unitTotalPaise,
            lineDiscountPaise: line.lineDiscountPaise,
            taxCategorySnapshot: line.taxCategoryCode,
            taxRateSnapshotBps: line.taxRateSnapshotBps,
            lineSubtotalPaise: line.lineSubtotalPaise,
            stationSnapshot: line.snapshot.station,
            requiresItemCompletion: line.snapshot.requiresItemCompletion,
            itemStatus: "PENDING",
            notes: line.notes,
          })
          .returning({ id: orderItems.id });

        if (itemRow && line.snapshot.modifiers.length > 0) {
          await tx.insert(orderItemModifiers).values(
            line.snapshot.modifiers.map((m) => ({
              orderItemId: itemRow.id,
              modifierId: m.modifierId,
              nameSnapshot: m.name,
              kind: m.kind,
              quantity: 1,
              priceDeltaSnapshotPaise: m.priceDeltaPaise,
            })),
          );
        }
      }
    } else if (input.discountPaise !== undefined) {
      if (discountPaise < 0n || discountPaise > subtotalPaise) {
        throw new AppError(
          400,
          "INVALID_DISCOUNT",
          "Order discount must be between 0 and subtotal.",
        );
      }
      if (discountPaise > 0n) {
        requirePermission(actor, "discount.apply");
        const [settingsRow] = await tx
          .select({ maxDiscountPercent: businessSettings.maxDiscountPercent })
          .from(businessSettings)
          .where(eq(businessSettings.businessId, actor.businessId))
          .limit(1);
        const maxDiscountBps = parsePercentStringToBps(settingsRow?.maxDiscountPercent ?? "0.00");
        const maxAllowedPaise = multiplyPaiseByBpsHalfUp(subtotalPaise, maxDiscountBps);
        if (discountPaise > maxAllowedPaise) {
          requirePermission(actor, "discount.override_max");
        }
      }
    }

    const [updated] = await tx
      .update(orders)
      .set({
        subtotalPaise,
        discountPaise,
        taxPaise,
        totalPaise,
        notes: input.notes !== undefined ? input.notes?.trim() || null : current.notes,
        version: current.version + 1,
        updatedAt: now,
      })
      .where(and(eq(orders.id, orderId), eq(orders.version, current.version)))
      .returning();

    if (!updated) {
      throw new AppError(409, "ORDER_VERSION_CONFLICT", "Order was updated concurrently.");
    }

    if (isPostPrepEditableStatus(current.status)) {
      await writeAudit(tx, {
        businessId: actor.businessId,
        actorUserId: actor.id,
        action: "order.edited_post_prep",
        entityType: "order",
        entityId: orderId,
        before: {
          subtotalPaise: current.subtotalPaise.toString(),
          discountPaise: current.discountPaise.toString(),
          taxPaise: current.taxPaise.toString(),
          totalPaise: current.totalPaise.toString(),
          notes: current.notes,
        },
        after: {
          subtotalPaise: updated.subtotalPaise.toString(),
          discountPaise: updated.discountPaise.toString(),
          taxPaise: updated.taxPaise.toString(),
          totalPaise: updated.totalPaise.toString(),
          notes: updated.notes,
        },
        reason: trimmedReason,
      });
    }

    return serializeOrder(updated);
  });
}

/**
 * Stub for post-completion / post-cancellation correction workflow (DEC-17).
 * Scheduled for a later package; currently rejects with HTTP 501.
 */
export async function requestOrderCorrection(
  _db: Database,
  _orderId: string,
  _actor: AuthenticatedUser,
  _reason: string,
): Promise<never> {
  throw new AppError(
    501,
    "CORRECTION_WORKFLOW_NOT_AVAILABLE",
    "Order correction workflow is not yet available.",
  );
}
