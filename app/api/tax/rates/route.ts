import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { addTaxRate } from "@/server/services/settings";

const dateRe = /^\d{4}-\d{2}-\d{2}$/;

const rateSchema = z.object({
  taxCategoryId: z.string().uuid("Select a valid tax category."),
  component: z.string().trim().min(1, "Component is required.").max(20),
  rateBps: z
    .number()
    .int()
    .min(0, "Rate cannot be negative.")
    .max(10000, "Rate cannot exceed 100%."),
  effectiveFrom: z.string().regex(dateRe, "Use YYYY-MM-DD format."),
  effectiveTo: z
    .string()
    .regex(dateRe, "Use YYYY-MM-DD format.")
    .or(z.literal(""))
    .nullable()
    .optional(),
});

export async function POST(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });

    const rawBody = await request.json().catch(() => null);
    const parsed = rateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid tax rate.",
        },
        { status: 400 },
      );
    }

    const created = await addTaxRate(getDb(), user, {
      taxCategoryId: parsed.data.taxCategoryId,
      component: parsed.data.component,
      rateBps: parsed.data.rateBps,
      effectiveFrom: parsed.data.effectiveFrom,
      effectiveTo: parsed.data.effectiveTo || null,
    });

    return NextResponse.json({ taxRate: created }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
