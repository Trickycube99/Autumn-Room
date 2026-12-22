import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { createVariant } from "@/server/services/menu";

const schema = z.object({
  productId: z.string().uuid("Select a valid product."),
  name: z.string().trim().min(1, "Variant name is required.").max(80),
  priceDeltaPaise: z
    .string()
    .trim()
    .regex(/^-?\d+$/, "Price delta must be an integer in paise."),
  sortOrder: z.number().int().min(0).max(9999).optional(),
});

export async function POST(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });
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
    const created = await createVariant(getDb(), user, {
      ...parsed.data,
      priceDeltaPaise: BigInt(parsed.data.priceDeltaPaise),
    });
    return NextResponse.json(
      { variant: { ...created, priceDeltaPaise: created.priceDeltaPaise.toString() } },
      { status: 201 },
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
