import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { createModifier } from "@/server/services/menu";

const schema = z.object({
  modifierGroupId: z.string().uuid("Select a valid modifier group."),
  name: z.string().trim().min(1, "Modifier name is required.").max(80),
  kind: z.enum(["ADD_ON", "REMOVE", "PREP_NOTE"]),
  priceDeltaPaise: z
    .string()
    .trim()
    .regex(/^-?\d+$/, "Price delta must be an integer in paise."),
  effectiveFrom: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format.")
    .optional(),
});

export async function POST(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid modifier.",
        },
        { status: 400 },
      );
    }
    const created = await createModifier(getDb(), user, {
      ...parsed.data,
      priceDeltaPaise: BigInt(parsed.data.priceDeltaPaise),
    });
    return NextResponse.json(
      { modifier: { ...created, priceDeltaPaise: created.priceDeltaPaise.toString() } },
      { status: 201 },
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
