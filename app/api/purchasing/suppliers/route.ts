import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { createSupplier, listSuppliers } from "@/server/services/purchasing";

const createSchema = z.object({
  name: z.string().trim().min(1).max(160),
  contactName: z.string().trim().max(120).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  email: z.string().trim().max(120).nullable().optional(),
  gstin: z.string().trim().max(30).nullable().optional(),
  address: z.string().trim().max(400).nullable().optional(),
});

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const includeInactive = new URL(request.url).searchParams.get("includeInactive") === "true";
    const suppliers = await listSuppliers(getDb(), user, { includeInactive });
    return NextResponse.json({ suppliers });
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
          message: parsed.error.issues[0]?.message ?? "Invalid supplier payload.",
        },
        { status: 400 },
      );
    }
    const supplier = await createSupplier(getDb(), user, parsed.data);
    return NextResponse.json({ supplier }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
