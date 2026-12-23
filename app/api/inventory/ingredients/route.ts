import { NextResponse } from "next/server";
import { z } from "zod";
import { BASE_UNITS, STOCK_STATUSES } from "@/lib/quantity";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { createIngredient, listIngredients } from "@/server/services/inventory";

const createSchema = z.object({
  sku: z.string().trim().min(1).max(60),
  name: z.string().trim().min(1).max(120),
  baseUnit: z.enum(BASE_UNITS),
  reorderLevelBase: z.string().trim().optional(),
  isPerishable: z.boolean().optional(),
  defaultUnitCostPaise: z.union([z.string(), z.number().int().nonnegative()]).nullable().optional(),
});

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const url = new URL(request.url);
    const includeInactive = url.searchParams.get("includeInactive") === "true";
    const statusParam = url.searchParams.get("status");
    const status =
      statusParam && (STOCK_STATUSES as readonly string[]).includes(statusParam)
        ? (statusParam as (typeof STOCK_STATUSES)[number])
        : undefined;

    const ingredients = await listIngredients(getDb(), user, { includeInactive, status });
    return NextResponse.json({ ingredients });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const rawBody = await request.json().catch(() => null);
    const parsed = createSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid ingredient payload.",
        },
        { status: 400 },
      );
    }

    const defaultUnitCostPaise =
      parsed.data.defaultUnitCostPaise === undefined || parsed.data.defaultUnitCostPaise === null
        ? null
        : BigInt(parsed.data.defaultUnitCostPaise);

    const ingredient = await createIngredient(getDb(), user, {
      sku: parsed.data.sku,
      name: parsed.data.name,
      baseUnit: parsed.data.baseUnit,
      reorderLevelBase: parsed.data.reorderLevelBase,
      isPerishable: parsed.data.isPerishable,
      defaultUnitCostPaise,
    });
    return NextResponse.json({ ingredient }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
