import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { applyOrderDiscount } from "@/server/services/billing";
import { getOrderDetail } from "@/server/services/order-queries";

const paramsSchema = z.object({ id: z.string().uuid("Invalid order ID.") });
const bodySchema = z.object({
  discountPaise: z.string().trim().regex(/^\d+$/).nullable().optional(),
  discountPercent: z
    .string()
    .trim()
    .regex(/^\d+(?:\.\d{1,2})?$/)
    .nullable()
    .optional(),
  reason: z.string().trim().max(500).nullable().optional(),
  expectedVersion: z.number().int().positive(),
});

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser({ touchActivity: true, request });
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
          message: parsedBody.error.issues[0]?.message ?? "Invalid discount payload.",
        },
        { status: 400 },
      );
    }

    const db = getDb();
    const res = await applyOrderDiscount(db, user, parsedParams.data.id, {
      discountPaise:
        parsedBody.data.discountPaise !== undefined && parsedBody.data.discountPaise !== null
          ? BigInt(parsedBody.data.discountPaise)
          : null,
      discountPercent: parsedBody.data.discountPercent ?? null,
      reason: parsedBody.data.reason ?? null,
      expectedVersion: parsedBody.data.expectedVersion,
    });

    const order = await getOrderDetail(db, user, parsedParams.data.id);
    return NextResponse.json({ discountBps: res.discountBps, order });
  } catch (err) {
    return toErrorResponse(err);
  }
}
