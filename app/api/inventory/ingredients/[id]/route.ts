import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getIngredientDetail, updateIngredient } from "@/server/services/inventory";

const paramsSchema = z.object({ id: z.string().uuid("Invalid ingredient ID.") });

const patchSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  baseUnit: z.string().trim().optional(),
  reorderLevelBase: z.string().trim().optional(),
  isPerishable: z.boolean().optional(),
  isActive: z.boolean().optional(),
  defaultUnitCostPaise: z.union([z.string(), z.number().int().nonnegative()]).nullable().optional(),
});

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const parsedParams = paramsSchema.safeParse(await context.params);
    if (!parsedParams.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: "Invalid ingredient ID." },
        { status: 400 },
      );
    }
    const detail = await getIngredientDetail(getDb(), user, parsedParams.data.id);
    return NextResponse.json(detail);
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const parsedParams = paramsSchema.safeParse(await context.params);
    if (!parsedParams.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: "Invalid ingredient ID." },
        { status: 400 },
      );
    }
    const rawBody = await request.json().catch(() => null);
    const parsed = patchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid ingredient update.",
        },
        { status: 400 },
      );
    }

    const defaultUnitCostPaise =
      parsed.data.defaultUnitCostPaise === undefined
        ? undefined
        : parsed.data.defaultUnitCostPaise === null
          ? null
          : BigInt(parsed.data.defaultUnitCostPaise);

    const ingredient = await updateIngredient(getDb(), user, parsedParams.data.id, {
      name: parsed.data.name,
      baseUnit: parsed.data.baseUnit,
      reorderLevelBase: parsed.data.reorderLevelBase,
      isPerishable: parsed.data.isPerishable,
      isActive: parsed.data.isActive,
      defaultUnitCostPaise,
    });
    return NextResponse.json({ ingredient });
  } catch (err) {
    return toErrorResponse(err);
  }
}
