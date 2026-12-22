import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { updateBusinessSettings } from "@/server/services/settings";

const settingsSchema = z.object({
  defaultSource: z
    .enum(["PHONE", "WHATSAPP", "WALK_IN", "ZOMATO", "SWIGGY", "OTHER"])
    .optional(),
  kdsSoundEnabled: z.boolean().optional(),
  maxDiscountPercent: z
    .string()
    .trim()
    .regex(/^\d{1,3}(?:\.\d{1,2})?$/, "Enter a valid percent (0 to 100).")
    .refine((v) => Number(v) >= 0 && Number(v) <= 100, "Discount percent must be 0 to 100.")
    .optional(),
  customerNoticeText: z.string().trim().max(1000).nullable().optional(),
  managerRefundLimitPaise: z
    .string()
    .trim()
    .regex(/^\d+$/, "Refund limit must be a non-negative integer in paise.")
    .optional(),
  customerRetentionMonths: z.number().int().min(1).max(120).optional(),
});

export async function PATCH(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });

    const rawBody = await request.json().catch(() => null);
    const parsed = settingsSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid settings values.",
        },
        { status: 400 },
      );
    }

    const updated = await updateBusinessSettings(getDb(), user, {
      defaultSource: parsed.data.defaultSource,
      kdsSoundEnabled: parsed.data.kdsSoundEnabled,
      maxDiscountPercent: parsed.data.maxDiscountPercent,
      customerNoticeText:
        parsed.data.customerNoticeText === undefined
          ? undefined
          : parsed.data.customerNoticeText || null,
      managerRefundLimitPaise:
        parsed.data.managerRefundLimitPaise !== undefined
          ? BigInt(parsed.data.managerRefundLimitPaise)
          : undefined,
      customerRetentionMonths: parsed.data.customerRetentionMonths,
    });

    return NextResponse.json(
      {
        settings: updated
          ? {
              ...updated,
              managerRefundLimitPaise: updated.managerRefundLimitPaise.toString(),
            }
          : null,
      },
      { status: 200 },
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
