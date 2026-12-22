import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getOrderDetail } from "@/server/services/order-queries";

const paramsSchema = z.object({
  id: z.string().uuid("Invalid order ID."),
});

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const rawParams = await context.params;
    const parsed = paramsSchema.safeParse(rawParams);
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid order ID.",
        },
        { status: 400 },
      );
    }

    const detail = await getOrderDetail(getDb(), user, parsed.data.id);
    return NextResponse.json({ order: detail });
  } catch (err) {
    return toErrorResponse(err);
  }
}
