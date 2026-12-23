import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { createStaffUser, listStaff } from "@/server/services/staff";

const createSchema = z.object({
  email: z.string().trim().email("Valid email address is required."),
  fullName: z.string().trim().min(1, "Display name is required.").max(120),
  phone: z.string().trim().max(40).nullable().optional(),
  roleId: z.string().uuid("Invalid role ID."),
});

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const search = new URL(request.url).searchParams.get("search") ?? undefined;
    const staff = await listStaff(getDb(), user, { search });
    return NextResponse.json({ staff });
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
          message: parsed.error.issues[0]?.message ?? "Invalid staff create payload.",
        },
        { status: 400 },
      );
    }

    const staff = await createStaffUser(getDb(), user, parsed.data);
    return NextResponse.json({ user: staff }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
