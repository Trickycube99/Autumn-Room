import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { listOnShiftStaff, setOwnShiftStatus } from "@/server/services/staff";

const bodySchema = z.object({
  onShift: z.boolean(),
});

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const staff = await listOnShiftStaff(getDb(), user);
    return NextResponse.json({ staff });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const rawBody = await request.json().catch(() => null);
    const parsed = bodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: "onShift boolean is required." },
        { status: 400 },
      );
    }
    const shift = await setOwnShiftStatus(getDb(), user, parsed.data.onShift);
    return NextResponse.json({ shift });
  } catch (err) {
    return toErrorResponse(err);
  }
}
