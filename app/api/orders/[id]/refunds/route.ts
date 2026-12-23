import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { AuthError, toErrorResponse } from "@/server/auth/errors";
import { consumeWriteRateLimit } from "@/server/auth/rate-limit";
import { requireRecentReauth, requireUser } from "@/server/auth/session";
import { createSupabaseEphemeralClient } from "@/server/auth/supabase";
import { getDb } from "@/server/db";
import { users } from "@/server/db/schema";
import { issueRefund, PAYMENT_METHODS } from "@/server/services/billing";
import { extractIdempotencyKey } from "@/server/services/idempotency";
import { getOrderDetail } from "@/server/services/order-queries";

const paramsSchema = z.object({ id: z.string().uuid("Invalid order ID.") });
const bodySchema = z.object({
  originalPaymentId: z.string().uuid().nullable().optional(),
  amountPaise: z.string().trim().regex(/^\d+$/, "Amount must be integer paise."),
  method: z.enum(PAYMENT_METHODS),
  reason: z.string().trim().min(1, "Refund reason is required.").max(500),
  approverEmail: z.string().email().optional(),
  approverPassword: z.string().min(1).optional(),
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
          message: parsedBody.error.issues[0]?.message ?? "Invalid refund payload.",
        },
        { status: 400 },
      );
    }

    const db = getDb();
    await consumeWriteRateLimit(db, user.id);
    await requireRecentReauth(user);
    let approvedByUserId: string | null = null;

    // Verify approver credentials server-side when owner approval is supplied
    if (parsedBody.data.approverEmail && parsedBody.data.approverPassword) {
      const eph = createSupabaseEphemeralClient();
      const { data, error } = await eph.auth.signInWithPassword({
        email: parsedBody.data.approverEmail,
        password: parsedBody.data.approverPassword,
      });
      if (error || !data.user) {
        throw new AuthError(
          403,
          "APPROVER_INVALID_CREDENTIALS",
          "Invalid owner approval credentials.",
        );
      }
      const [approverRow] = await db
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            eq(users.id, data.user.id),
            eq(users.businessId, user.businessId),
            eq(users.isActive, true),
          ),
        )
        .limit(1);
      if (!approverRow) {
        throw new AuthError(403, "APPROVER_NOT_FOUND", "Approver account is inactive or invalid.");
      }
      approvedByUserId = approverRow.id;
    }

    const res = await issueRefund(
      db,
      user,
      {
        orderId: parsedParams.data.id,
        originalPaymentId: parsedBody.data.originalPaymentId ?? null,
        amountPaise: BigInt(parsedBody.data.amountPaise),
        method: parsedBody.data.method,
        reason: parsedBody.data.reason,
        approvedByUserId,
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
