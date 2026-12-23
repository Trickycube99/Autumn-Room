import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { PAYMENT_METHODS } from "@/server/services/billing";
import { createExpense, listExpenses } from "@/server/services/cash";

const createSchema = z.object({
  category: z.string().trim().min(1).max(80),
  amountPaise: z.union([z.string(), z.number().int().positive()]),
  paymentMethod: z.enum(PAYMENT_METHODS),
  vendor: z.string().trim().max(120).nullable().optional(),
  notes: z.string().trim().max(400).nullable().optional(),
  expenseDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Expense date must be YYYY-MM-DD.")
    .optional(),
});

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const expenses = await listExpenses(getDb(), user);
    return NextResponse.json({ expenses });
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
          message: parsed.error.issues[0]?.message ?? "Invalid expense payload.",
        },
        { status: 400 },
      );
    }

    const expense = await createExpense(getDb(), user, {
      category: parsed.data.category,
      amountPaise: BigInt(parsed.data.amountPaise),
      paymentMethod: parsed.data.paymentMethod,
      vendor: parsed.data.vendor ?? null,
      notes: parsed.data.notes ?? null,
      expenseDate: parsed.data.expenseDate,
    });
    return NextResponse.json({ expense }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
