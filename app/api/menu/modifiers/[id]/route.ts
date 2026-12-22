import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { setModifierActive } from "@/server/services/menu";

const schema = z.object({
  isActive: z.boolean(),
});

export async function PATCH(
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
    const updated = await setModifierActive(getDb(), user, id, parsed.data.isActive);
    return NextResponse.json(
      {
        modifier: updated
          ? { ...updated, priceDeltaPaise: updated.priceDeltaPaise.toString() }
          : null,
      },
      { status: 200 },
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
