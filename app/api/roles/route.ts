import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { createCustomRole, listRolesAndPermissions } from "@/server/services/staff";

const createSchema = z.object({
  key: z.string().trim().min(2).max(50),
  name: z.string().trim().min(1).max(80),
  permissionKeys: z.array(z.string()).default([]),
});

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const data = await listRolesAndPermissions(getDb(), user);
    return NextResponse.json(data);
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
          message: parsed.error.issues[0]?.message ?? "Invalid role payload.",
        },
        { status: 400 },
      );
    }
    const role = await createCustomRole(getDb(), user, parsed.data);
    return NextResponse.json({ role }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
