import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { createCategory } from "@/server/services/menu";

const schema = z.object({
  name: z.string().trim().min(1, "Category name is required.").max(80),
  sortOrder: z.number().int().min(0).max(9999).optional(),
});

export async function POST(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid data." },
        { status: 400 },
      );
    }
    const category = await createCategory(getDb(), user, parsed.data);
    return NextResponse.json({ category }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
