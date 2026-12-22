import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { changeModifierPrice } from "@/server/services/menu";

const schema = z.object({
  priceDeltaPaise: z
    .string()
    .trim()
    .regex(/^-?\d+$/, "Price delta must be an integer in paise."),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format."),
  reason: z.string().trim().max(200).nullable().optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const { id } = await context.params;
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid price change.",
        },
        { status: 400 },
      );
    }
    const created = await changeModifierPrice(getDb(), user, id, {
      priceDeltaPaise: BigInt(parsed.data.priceDeltaPaise),
      effectiveFrom: parsed.data.effectiveFrom,
      reason: parsed.data.reason ?? null,
    });
    return NextResponse.json(
      { modifier: { ...created, priceDeltaPaise: created.priceDeltaPaise.toString() } },
      { status: 201 },
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
