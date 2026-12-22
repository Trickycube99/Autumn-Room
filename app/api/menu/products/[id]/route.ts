import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { updateProduct } from "@/server/services/menu";

const imageUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine(
    (v) => v === "" || v.startsWith("https://") || v.startsWith("http://") || v.startsWith("/"),
    "Image URL must start with http://, https://, or /.",
  )
  .nullable()
  .optional();

const schema = z.object({
  categoryId: z.string().uuid().optional(),
  taxCategoryId: z.string().uuid().optional(),
  sku: z.string().trim().min(1).max(40).optional(),
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(600).nullable().optional(),
  basePricePaise: z
    .string()
    .trim()
    .regex(/^\d+$/, "Price must be a non-negative integer in paise.")
    .optional(),
  hsnCode: z.string().trim().max(20).nullable().optional(),
  imageUrl: imageUrlSchema,
  station: z.string().trim().max(40).nullable().optional(),
  requiresItemCompletion: z.boolean().optional(),
  isAvailable: z.boolean().optional(),
  isActive: z.boolean().optional(),
  reason: z.string().trim().max(200).nullable().optional(),
});

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const { id } = await context.params;
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid product.",
        },
        { status: 400 },
      );
    }

    const updated = await updateProduct(getDb(), user, id, {
      ...parsed.data,
      basePricePaise:
        parsed.data.basePricePaise !== undefined ? BigInt(parsed.data.basePricePaise) : undefined,
    });

    return NextResponse.json(
      {
        product: updated
          ? {
              ...updated,
              basePricePaise: updated.basePricePaise.toString(),
            }
          : null,
      },
      { status: 200 },
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
