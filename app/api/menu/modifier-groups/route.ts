import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { createModifierGroup } from "@/server/services/menu";

const schema = z
  .object({
    name: z.string().trim().min(1, "Group name is required.").max(80),
    minSelect: z.number().int().min(0).max(50),
    maxSelect: z.number().int().min(0).max(50),
  })
  .refine((v) => v.maxSelect >= v.minSelect, {
    message: "Max select must be greater than or equal to min select.",
  });

export async function POST(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid group." },
        { status: 400 },
      );
    }
    const modifierGroup = await createModifierGroup(getDb(), user, parsed.data);
    return NextResponse.json({ modifierGroup }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
