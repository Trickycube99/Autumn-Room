import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { consumeWriteRateLimit } from "@/server/auth/rate-limit";
import { requireRecentReauth, requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { deleteCustomRole, updateRole } from "@/server/services/staff";

const paramsSchema = z.object({ id: z.string().uuid("Invalid role ID.") });

const patchSchema = z.object({
  key: z.string().trim().min(2).max(50).optional(),
  name: z.string().trim().min(1).max(80).optional(),
  permissionKeys: z.array(z.string()).optional(),
});

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const parsedParams = paramsSchema.safeParse(await context.params);
    if (!parsedParams.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: "Invalid role ID." },
        { status: 400 },
      );
    }
    const rawBody = await request.json().catch(() => null);
    const parsed = patchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid role update payload.",
        },
        { status: 400 },
      );
    }
    const db = getDb();
    await consumeWriteRateLimit(db, user.id);
    // PRD 9.5 / WP-19: Changing a role's permission set requires recent password re-auth.
    if (parsed.data.permissionKeys !== undefined) {
      await requireRecentReauth(user);
    }
    const role = await updateRole(db, user, parsedParams.data.id, parsed.data);
    return NextResponse.json({ role });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const parsedParams = paramsSchema.safeParse(await context.params);
    if (!parsedParams.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: "Invalid role ID." },
        { status: 400 },
      );
    }
    const result = await deleteCustomRole(getDb(), user, parsedParams.data.id);
    return NextResponse.json(result);
  } catch (err) {
    return toErrorResponse(err);
  }
}
