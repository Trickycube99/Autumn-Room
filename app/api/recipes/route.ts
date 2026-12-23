import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { listRecipes, saveRecipeVersion } from "@/server/services/inventory";

const saveSchema = z.object({
  productId: z.string().uuid("Invalid product ID."),
  yieldQuantity: z.string().trim().optional(),
  items: z
    .array(
      z.object({
        ingredientId: z.string().uuid("Invalid ingredient ID."),
        quantity: z.string().trim().min(1),
        unit: z.string().trim().min(1),
        wasteFactorPct: z.string().trim().optional(),
      }),
    )
    .min(1, "Add at least one ingredient line."),
});

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const recipes = await listRecipes(getDb(), user);
    return NextResponse.json({ recipes });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const rawBody = await request.json().catch(() => null);
    const parsed = saveSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid recipe payload.",
        },
        { status: 400 },
      );
    }

    const recipe = await saveRecipeVersion(getDb(), user, {
      productId: parsed.data.productId,
      yieldQuantity: parsed.data.yieldQuantity,
      items: parsed.data.items,
    });
    return NextResponse.json({ recipe }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
