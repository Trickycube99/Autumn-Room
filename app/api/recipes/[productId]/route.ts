import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getProductRecipe } from "@/server/services/inventory";

const paramsSchema = z.object({ productId: z.string().uuid("Invalid product ID.") });

export async function GET(request: Request, context: { params: Promise<{ productId: string }> }) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const parsedParams = paramsSchema.safeParse(await context.params);
    if (!parsedParams.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: "Invalid product ID." },
        { status: 400 },
      );
    }
    const data = await getProductRecipe(getDb(), user, parsedParams.data.productId);
    return NextResponse.json(data);
  } catch (err) {
    return toErrorResponse(err);
  }
}
