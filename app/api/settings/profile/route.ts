import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { updateBusinessProfile } from "@/server/services/settings";

const profileSchema = z.object({
  name: z.string().trim().min(1, "Business name is required.").max(120),
  legalName: z.string().trim().max(160).nullable().optional(),
  gstin: z.string().trim().max(20).nullable().optional(),
  address: z.string().trim().max(400).nullable().optional(),
  phone: z.string().trim().max(30).nullable().optional(),
  email: z.string().trim().email("Enter a valid email.").or(z.literal("")).nullable().optional(),
  invoicePrefix: z
    .string()
    .trim()
    .min(1, "Invoice prefix is required.")
    .max(12, "Invoice prefix must be at most 12 characters.")
    .regex(/^[A-Za-z0-9-]+$/, "Use letters, numbers, or hyphens only."),
});

export async function PATCH(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });

    const rawBody = await request.json().catch(() => null);
    const parsed = profileSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid business profile data.",
        },
        { status: 400 },
      );
    }

    const updated = await updateBusinessProfile(getDb(), user, {
      name: parsed.data.name,
      legalName: parsed.data.legalName || null,
      gstin: parsed.data.gstin || null,
      address: parsed.data.address || null,
      phone: parsed.data.phone || null,
      email: parsed.data.email || null,
      invoicePrefix: parsed.data.invoicePrefix.toUpperCase(),
    });

    return NextResponse.json({ business: updated }, { status: 200 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
