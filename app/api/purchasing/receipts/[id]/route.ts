import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getGoodsReceiptDetail } from "@/server/services/purchasing";

const paramsSchema = z.object({ id: z.string().uuid("Invalid receipt ID.") });

function immutableResponse() {
  return NextResponse.json(
    {
      code: "RECEIPT_IMMUTABLE",
      message:
        "Posted goods receipts cannot be edited or deleted. Record an ADJUSTMENT movement instead.",
    },
    { status: 409 },
  );
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const parsedParams = paramsSchema.safeParse(await context.params);
    if (!parsedParams.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: "Invalid receipt ID." },
        { status: 400 },
      );
    }
    const receipt = await getGoodsReceiptDetail(getDb(), user, parsedParams.data.id);
    return NextResponse.json({ receipt });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH() {
  return immutableResponse();
}

export async function PUT() {
  return immutableResponse();
}

export async function DELETE() {
  return immutableResponse();
}
