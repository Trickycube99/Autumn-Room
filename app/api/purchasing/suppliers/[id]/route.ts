import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { updateSupplier } from "@/server/services/purchasing";

const paramsSchema = z.object({ id: z.string().uuid("Invalid supplier ID.") });

const patchSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  contactName: z.string().trim().max(120).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  email: z.string().trim().max(120).nullable().optional(),
  gstin: z.string().trim().max(30).nullable().optional(),
  address: z.string().trim().max(400).nullable().optional(),
  isActive: z.boolean().optional(),
});

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const parsedParams = paramsSchema.safeParse(await context.params);
    if (!parsedParams.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: "Invalid supplier ID." },
        { status: 400 },
      );
    }
    const rawBody = await request.json().catch(() => null);
    const parsed = patchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid supplier update.",
        },
        { status: 400 },
      );
    }
    const supplier = await updateSupplier(getDb(), user, parsedParams.data.id, parsed.data);
    return NextResponse.json({ supplier });
  } catch (err) {
    return toErrorResponse(err);
  }
}
