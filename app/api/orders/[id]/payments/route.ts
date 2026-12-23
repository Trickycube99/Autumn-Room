import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { consumeWriteRateLimit } from "@/server/auth/rate-limit";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { PAYMENT_METHODS, recordPayment } from "@/server/services/billing";
import { extractIdempotencyKey } from "@/server/services/idempotency";
import { getOrderDetail } from "@/server/services/order-queries";

const paramsSchema = z.object({ id: z.string().uuid("Invalid order ID.") });
const bodySchema = z.object({
  method: z.enum(PAYMENT_METHODS),
  amountPaise: z.string().trim().regex(/^\d+$/, "Amount must be integer paise."),
  reference: z.string().trim().max(120).nullable().optional(),
});

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const idempotencyKey = extractIdempotencyKey(request);
    if (!idempotencyKey) {
      return NextResponse.json(
        { code: "IDEMPOTENCY_KEY_REQUIRED", message: "Idempotency-Key header is required." },
        { status: 400 },
      );
    }

    const parsedParams = paramsSchema.safeParse(await context.params);
    if (!parsedParams.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: "Invalid order ID." },
        { status: 400 },
      );
    }

    const parsedBody = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsedBody.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsedBody.error.issues[0]?.message ?? "Invalid payment payload.",
        },
        { status: 400 },
      );
    }

    const db = getDb();
    await consumeWriteRateLimit(db, user.id);
    const res = await recordPayment(
      db,
      user,
      {
        orderId: parsedParams.data.id,
        method: parsedBody.data.method,
        amountPaise: BigInt(parsedBody.data.amountPaise),
        reference: parsedBody.data.reference ?? null,
      },
      idempotencyKey,
    );

    const order = await getOrderDetail(db, user, parsedParams.data.id);
    return NextResponse.json(
      { ...res.body, order, replayed: res.replayed },
      { status: res.status, headers: { "X-Idempotent-Replay": String(res.replayed) } },
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
