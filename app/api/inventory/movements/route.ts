import { NextResponse } from "next/server";
import { z } from "zod";
import { MANUAL_MOVEMENT_TYPES } from "@/lib/quantity";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { recordManualMovement } from "@/server/services/inventory";

const bodySchema = z.object({
  ingredientId: z.string().uuid("Invalid ingredient ID."),
  movementType: z.enum(MANUAL_MOVEMENT_TYPES),
  quantity: z.string().trim().min(1),
  unit: z.string().trim().min(1),
  direction: z.enum(["IN", "OUT"]).optional(),
  batchId: z.string().uuid().nullable().optional(),
  reason: z.string().trim().min(1, "Reason is required.").max(400),
  allowNegativeOverride: z.boolean().optional(),
});

export async function POST(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const rawBody = await request.json().catch(() => null);
    const parsed = bodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid stock movement payload.",
        },
        { status: 400 },
      );
    }

    const result = await recordManualMovement(getDb(), user, {
      ingredientId: parsed.data.ingredientId,
      movementType: parsed.data.movementType,
      quantity: parsed.data.quantity,
      unit: parsed.data.unit,
      direction: parsed.data.direction,
      batchId: parsed.data.batchId ?? null,
      reason: parsed.data.reason,
      allowNegativeOverride: parsed.data.allowNegativeOverride,
    });
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
