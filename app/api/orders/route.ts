import { NextResponse } from "next/server";
import { z } from "zod";
import { ORDER_CHANNELS, ORDER_STATUSES } from "@/lib/order-state";
import { toErrorResponse } from "@/server/auth/errors";
import { consumeWriteRateLimit } from "@/server/auth/rate-limit";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { extractIdempotencyKey } from "@/server/services/idempotency";
import { listOrders } from "@/server/services/order-queries";
import { createOrder } from "@/server/services/orders";

const listOrdersQuerySchema = z.object({
  status: z.enum(["ALL", ...ORDER_STATUSES]).optional(),
  channel: z.enum(["ALL", ...ORDER_CHANNELS]).optional(),
  dateFrom: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "dateFrom must be YYYY-MM-DD.")
    .optional(),
  dateTo: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "dateTo must be YYYY-MM-DD.")
    .optional(),
  q: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const url = new URL(request.url);
    const rawParams = {
      status: url.searchParams.get("status")?.trim() || undefined,
      channel: url.searchParams.get("channel")?.trim() || undefined,
      dateFrom: url.searchParams.get("dateFrom")?.trim() || undefined,
      dateTo: url.searchParams.get("dateTo")?.trim() || undefined,
      q: url.searchParams.get("q")?.trim() || undefined,
      limit: url.searchParams.get("limit")?.trim() || undefined,
    };

    const parsed = listOrdersQuerySchema.safeParse(rawParams);
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid order filter parameters.",
        },
        { status: 400 },
      );
    }

    const result = await listOrders(getDb(), user, {
      status: parsed.data.status ?? "ALL",
      channel: parsed.data.channel ?? "ALL",
      dateFrom: parsed.data.dateFrom ?? null,
      dateTo: parsed.data.dateTo ?? null,
      q: parsed.data.q ?? null,
      limit: parsed.data.limit,
    });

    return NextResponse.json(result);
  } catch (err) {
    return toErrorResponse(err);
  }
}

const lineSchema = z.object({
  productId: z.string().uuid("Select a valid product."),
  variantId: z.string().uuid().nullable().optional(),
  modifierIds: z.array(z.string().uuid()).optional(),
  quantity: z.number().int().min(1).max(999),
  lineDiscountPaise: z.string().trim().regex(/^\d+$/).optional(),
  notes: z.string().trim().max(300).nullable().optional(),
});

const aggregatorSchema = z.object({
  aggregatorOrderRef: z.string().trim().min(1, "Aggregator order reference is required.").max(80),
  aggregatorReportedTotalPaise: z.string().trim().regex(/^\d+$/).nullable().optional(),
  commissionPaise: z.string().trim().regex(/^\d+$/).nullable().optional(),
  commissionPercent: z
    .string()
    .trim()
    .regex(/^\d+(?:\.\d{1,2})?$/, "Commission percent must have up to 2 decimal places.")
    .nullable()
    .optional(),
  commissionBps: z.number().int().min(0).max(10000).nullable().optional(),
  settlementStatus: z.enum(["PENDING", "SETTLED", "DISPUTED"]).optional(),
});

const createOrderSchema = z.object({
  channel: z.enum(["PHONE", "WHATSAPP", "WALK_IN", "ZOMATO", "SWIGGY", "OTHER"]),
  externalReference: z.string().trim().max(80).nullable().optional(),
  aggregator: aggregatorSchema.nullable().optional(),
  customerId: z.string().uuid().nullable().optional(),
  customerName: z.string().trim().max(120).nullable().optional(),
  customerPhone: z.string().trim().max(30).nullable().optional(),
  createCustomerIfMissing: z.boolean().optional(),
  fulfilment: z.enum(["PICKUP", "DELIVERY"]),
  deliveryAddress: z.string().trim().max(400).nullable().optional(),
  deliveryAreaId: z.string().uuid().nullable().optional(),
  deliveryFeePaise: z.string().trim().regex(/^\d+$/).optional(),
  discountPaise: z.string().trim().regex(/^\d+$/).optional(),
  paymentState: z.enum(["UNPAID", "PARTIAL", "PAID"]).optional(),
  paymentMethod: z
    .enum(["CASH", "UPI", "CARD", "ONLINE_AGGREGATOR", "OTHER"])
    .nullable()
    .optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  items: z.array(lineSchema).min(1, "Add at least one item to the order."),
});

export async function POST(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const idempotencyKey = extractIdempotencyKey(request);
    if (!idempotencyKey) {
      return NextResponse.json(
        { code: "IDEMPOTENCY_KEY_REQUIRED", message: "Idempotency-Key header is required." },
        { status: 400 },
      );
    }

    const rawBody = await request.json().catch(() => null);
    const parsed = createOrderSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid order payload.",
        },
        { status: 400 },
      );
    }

    const db = getDb();
    await consumeWriteRateLimit(db, user.id);
    const result = await createOrder(
      db,
      {
        channel: parsed.data.channel,
        externalReference: parsed.data.externalReference ?? null,
        aggregator: parsed.data.aggregator
          ? {
              aggregatorOrderRef: parsed.data.aggregator.aggregatorOrderRef,
              aggregatorReportedTotalPaise:
                parsed.data.aggregator.aggregatorReportedTotalPaise !== undefined &&
                parsed.data.aggregator.aggregatorReportedTotalPaise !== null
                  ? BigInt(parsed.data.aggregator.aggregatorReportedTotalPaise)
                  : null,
              commissionPaise:
                parsed.data.aggregator.commissionPaise !== undefined &&
                parsed.data.aggregator.commissionPaise !== null
                  ? BigInt(parsed.data.aggregator.commissionPaise)
                  : null,
              commissionPercent: parsed.data.aggregator.commissionPercent ?? null,
              commissionBps: parsed.data.aggregator.commissionBps ?? null,
              settlementStatus: parsed.data.aggregator.settlementStatus ?? "PENDING",
            }
          : null,
        customerId: parsed.data.customerId ?? null,
        customerName: parsed.data.customerName ?? null,
        customerPhone: parsed.data.customerPhone ?? null,
        createCustomerIfMissing: parsed.data.createCustomerIfMissing ?? false,
        fulfilment: parsed.data.fulfilment,
        deliveryAddress: parsed.data.deliveryAddress ?? null,
        deliveryAreaId: parsed.data.deliveryAreaId ?? null,
        deliveryFeePaise:
          parsed.data.deliveryFeePaise !== undefined
            ? BigInt(parsed.data.deliveryFeePaise)
            : undefined,
        discountPaise:
          parsed.data.discountPaise !== undefined ? BigInt(parsed.data.discountPaise) : 0n,
        paymentState: parsed.data.paymentState ?? "UNPAID",
        paymentMethod: parsed.data.paymentMethod ?? null,
        notes: parsed.data.notes ?? null,
        items: parsed.data.items.map((item) => ({
          productId: item.productId,
          variantId: item.variantId ?? null,
          modifierIds: item.modifierIds ?? [],
          quantity: item.quantity,
          lineDiscountPaise: item.lineDiscountPaise ? BigInt(item.lineDiscountPaise) : 0n,
          notes: item.notes ?? null,
        })),
      },
      user,
      idempotencyKey,
    );

    return NextResponse.json(
      { order: result.body, replayed: result.replayed },
      {
        status: result.status,
        headers: { "X-Idempotent-Replay": String(result.replayed) },
      },
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
