import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { extractIdempotencyKey } from "@/server/services/idempotency";
import { createOrder } from "@/server/services/orders";

const lineSchema = z.object({
  productId: z.string().uuid("Select a valid product."),
  variantId: z.string().uuid().nullable().optional(),
  modifierIds: z.array(z.string().uuid()).optional(),
  quantity: z.number().int().min(1).max(999),
  lineDiscountPaise: z
    .string()
    .trim()
    .regex(/^\d+$/)
    .optional(),
  notes: z.string().trim().max(300).nullable().optional(),
});

const createOrderSchema = z.object({
  channel: z.enum(["PHONE", "WHATSAPP", "WALK_IN", "OTHER"]),
  customerId: z.string().uuid().nullable().optional(),
  customerName: z.string().trim().max(120).nullable().optional(),
  customerPhone: z.string().trim().max(30).nullable().optional(),
  createCustomerIfMissing: z.boolean().optional(),
  fulfilment: z.enum(["PICKUP", "DELIVERY"]),
  deliveryAddress: z.string().trim().max(400).nullable().optional(),
  deliveryAreaId: z.string().uuid().nullable().optional(),
  deliveryFeePaise: z
    .string()
    .trim()
    .regex(/^\d+$/)
    .optional(),
  discountPaise: z
    .string()
    .trim()
    .regex(/^\d+$/)
    .optional(),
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

    const result = await createOrder(
      getDb(),
      {
        channel: parsed.data.channel,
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
