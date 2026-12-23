import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { consumeWriteRateLimit } from "@/server/auth/rate-limit";
import { requireRecentReauth, requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { updateStaffUser } from "@/server/services/staff";

const paramsSchema = z.object({ id: z.string().uuid("Invalid user ID.") });

const patchSchema = z.object({
  fullName: z.string().trim().min(1).max(120).optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  roleId: z.string().uuid("Invalid role ID.").optional(),
  isActive: z.boolean().optional(),
  reason: z.string().trim().max(300).nullable().optional(),
});

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const parsedParams = paramsSchema.safeParse(await context.params);
    if (!parsedParams.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: "Invalid user ID." },
        { status: 400 },
      );
    }
    const rawBody = await request.json().catch(() => null);
    const parsed = patchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid user update payload.",
        },
        { status: 400 },
      );
    }
    const db = getDb();
    await consumeWriteRateLimit(db, user.id);
    // PRD 9.5 / WP-19: Changing a staff member's role requires recent password re-auth.
    if (parsed.data.roleId !== undefined) {
      await requireRecentReauth(user);
    }
    const updated = await updateStaffUser(db, user, parsedParams.data.id, parsed.data);
    return NextResponse.json({ user: updated });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE() {
  return NextResponse.json(
    {
      code: "METHOD_NOT_ALLOWED",
      message: "Users cannot be deleted. Deactivate the user instead.",
    },
    { status: 405 },
  );
}
