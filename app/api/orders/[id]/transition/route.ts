import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { ORDER_STATUSES } from "@/lib/order-state";
import { toErrorResponse } from "@/server/auth/errors";
import { consumeWriteRateLimit } from "@/server/auth/rate-limit";
import { requireRecentReauth, requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { orders } from "@/server/db/schema";
import { getOrderDetail } from "@/server/services/order-queries";
import { transitionOrder } from "@/server/services/orders";

const paramsSchema = z.object({
  id: z.string().uuid("Invalid order ID."),
});

const bodySchema = z.object({
  to: z.enum(ORDER_STATUSES),
  reason: z.string().trim().max(500).nullable().optional(),
  expectedVersion: z.number().int().positive().optional(),
  managerConfirmed: z.boolean().optional(),
  allowNegativeOverride: z.boolean().optional(),
});

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const rawParams = await context.params;
    const parsedParams = paramsSchema.safeParse(rawParams);
    if (!parsedParams.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: "Invalid order ID." },
        { status: 400 },
      );
    }

    const rawBody = await request.json().catch(() => null);
    const parsedBody = bodySchema.safeParse(rawBody);
    if (!parsedBody.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsedBody.error.issues[0]?.message ?? "Invalid transition request.",
        },
        { status: 400 },
      );
    }

    const db = getDb();
    await consumeWriteRateLimit(db, user.id);

    // PRD 9.5 / WP-19: Cancellation after preparation requires recent password re-auth.
    if (parsedBody.data.to === "CANCELLED") {
      const [current] = await db
        .select({ status: orders.status })
        .from(orders)
        .where(eq(orders.id, parsedParams.data.id))
        .limit(1);
      if (current?.status === "PREPARING") {
        await requireRecentReauth(user);
      }
    }

    await transitionOrder(
      db,
      parsedParams.data.id,
      parsedBody.data.to,
      user,
      parsedBody.data.reason ?? null,
      {
        ...(parsedBody.data.expectedVersion !== undefined
          ? { expectedVersion: parsedBody.data.expectedVersion }
          : {}),
        ...(parsedBody.data.managerConfirmed !== undefined
          ? { managerConfirmed: parsedBody.data.managerConfirmed }
          : {}),
        ...(parsedBody.data.allowNegativeOverride !== undefined
          ? { allowNegativeOverride: parsedBody.data.allowNegativeOverride }
          : {}),
      },
    );

    const detail = await getOrderDetail(db, user, parsedParams.data.id);
    return NextResponse.json({ order: detail });
  } catch (err) {
    return toErrorResponse(err);
  }
}
