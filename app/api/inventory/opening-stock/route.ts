import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { recordOpeningStock } from "@/server/services/inventory";

const bodySchema = z.object({
  ingredientId: z.string().uuid("Invalid ingredient ID."),
  quantity: z.string().trim().min(1),
  unit: z.string().trim().min(1),
  unitCostPaise: z.union([z.string(), z.number().int().nonnegative()]).nullable().optional(),
  batchCode: z.string().trim().max(80).nullable().optional(),
  expiryDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Expiry date must be YYYY-MM-DD.")
    .nullable()
    .optional(),
  reason: z.string().trim().max(300).nullable().optional(),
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
          message: parsed.error.issues[0]?.message ?? "Invalid opening stock payload.",
        },
        { status: 400 },
      );
    }

    const unitCostPaise =
      parsed.data.unitCostPaise === undefined || parsed.data.unitCostPaise === null
        ? null
        : BigInt(parsed.data.unitCostPaise);

    const result = await recordOpeningStock(getDb(), user, {
      ingredientId: parsed.data.ingredientId,
      quantity: parsed.data.quantity,
      unit: parsed.data.unit,
      unitCostPaise,
      batchCode: parsed.data.batchCode ?? null,
      expiryDate: parsed.data.expiryDate ?? null,
      reason: parsed.data.reason ?? null,
    });
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
