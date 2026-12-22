import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { updateVariant } from "@/server/services/menu";

const schema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  priceDeltaPaise: z
    .string()
    .trim()
    .regex(/^-?\d+$/, "Price delta must be an integer in paise.")
    .optional(),
  sortOrder: z.number().int().min(0).max(9999).optional(),
  isActive: z.boolean().optional(),
});

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const { id } = await context.params;
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid variant.",
        },
        { status: 400 },
      );
    }
    const updated = await updateVariant(getDb(), user, id, {
      ...parsed.data,
      priceDeltaPaise:
        parsed.data.priceDeltaPaise !== undefined ? BigInt(parsed.data.priceDeltaPaise) : undefined,
    });
    return NextResponse.json(
      {
        variant: updated
          ? { ...updated, priceDeltaPaise: updated.priceDeltaPaise.toString() }
          : null,
      },
      { status: 200 },
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
