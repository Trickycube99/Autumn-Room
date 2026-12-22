import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { setProductModifierGroups } from "@/server/services/menu";

const schema = z.object({
  modifierGroupIds: z.array(z.string().uuid()),
});

export async function PUT(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const { id } = await context.params;
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid data." },
        { status: 400 },
      );
    }
    const modifierGroupIds = await setProductModifierGroups(
      getDb(),
      user,
      id,
      parsed.data.modifierGroupIds,
    );
    return NextResponse.json({ modifierGroupIds }, { status: 200 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
