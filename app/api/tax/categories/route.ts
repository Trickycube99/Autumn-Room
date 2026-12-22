import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { createTaxCategory } from "@/server/services/settings";

const categorySchema = z.object({
  code: z
    .string()
    .trim()
    .min(2, "Code must be at least 2 characters.")
    .max(32)
    .regex(/^[A-Za-z0-9_]+$/, "Use letters, numbers, or underscores only."),
  name: z.string().trim().min(1, "Name is required.").max(100),
});

export async function POST(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });

    const rawBody = await request.json().catch(() => null);
    const parsed = categorySchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid tax category.",
        },
        { status: 400 },
      );
    }

    const created = await createTaxCategory(getDb(), user, parsed.data);
    return NextResponse.json({ taxCategory: created }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
