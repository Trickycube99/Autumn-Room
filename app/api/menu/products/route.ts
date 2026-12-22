import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { createProduct } from "@/server/services/menu";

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
  categoryId: z.string().uuid("Select a category."),
  taxCategoryId: z.string().uuid("Select a tax category."),
  sku: z.string().trim().min(1, "SKU is required.").max(40),
  name: z.string().trim().min(1, "Product name is required.").max(120),
  description: z.string().trim().max(600).nullable().optional(),
  basePricePaise: z
    .string()
    .trim()
    .regex(/^\d+$/, "Price must be a non-negative integer in paise."),
  hsnCode: z.string().trim().max(20).nullable().optional(),
  imageUrl: imageUrlSchema,
  station: z.string().trim().max(40).nullable().optional(),
  requiresItemCompletion: z.boolean().optional(),
  isAvailable: z.boolean().optional(),
});

export async function POST(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });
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

    const created = await createProduct(getDb(), user, {
      ...parsed.data,
      basePricePaise: BigInt(parsed.data.basePricePaise),
    });

    return NextResponse.json(
      {
        product: {
          ...created,
          basePricePaise: created.basePricePaise.toString(),
        },
      },
      { status: 201 },
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
