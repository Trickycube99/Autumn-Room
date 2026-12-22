import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { markOrderItemPrepared } from "@/server/services/kds";

const paramsSchema = z.object({
  id: z.string().uuid("Invalid order ID."),
  itemId: z.string().uuid("Invalid order item ID."),
});

const bodySchema = z.object({
  prepared: z.boolean().optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string; itemId: string }> },
) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const rawParams = await context.params;
    const parsedParams = paramsSchema.safeParse(rawParams);
    if (!parsedParams.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsedParams.error.issues[0]?.message ?? "Invalid IDs.",
        },
        { status: 400 },
      );
    }

    const rawBody = await request.json().catch(() => ({}));
    const parsedBody = bodySchema.safeParse(rawBody ?? {});
    if (!parsedBody.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: "Invalid item prepare payload." },
        { status: 400 },
      );
    }

    const result = await markOrderItemPrepared(
      getDb(),
      user,
      parsedParams.data.id,
      parsedParams.data.itemId,
      parsedBody.data.prepared ?? true,
    );
    return NextResponse.json(result);
  } catch (err) {
    return toErrorResponse(err);
  }
}
