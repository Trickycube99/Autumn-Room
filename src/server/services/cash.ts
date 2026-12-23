import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import {
  computeCashVariancePaise,
  computeExpectedClosingPaise,
  DEFAULT_PAID_OUT_LIMIT_PAISE,
} from "@/lib/cash";
import { toIstDateString } from "@/lib/ist";
import { AppError, AuthError } from "@/server/auth/errors";
import { requirePermission, type AuthenticatedUser } from "@/server/auth/session";
import type { Database, DbTransaction } from "@/server/db";
import {
  businessSettings,
  cashMovements,
  cashSessions,
  expenses,
} from "@/server/db/schema";
import { writeAudit } from "./audit";

type Executor = Database | DbTransaction;

function getPgErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const direct = (err as { code?: unknown }).code;
  if (typeof direct === "string") return direct;
  const cause = (err as { cause?: unknown }).cause;
  if (cause && typeof cause === "object") {
    const nested = (cause as { code?: unknown }).code;
    if (typeof nested === "string") return nested;
  }
  return undefined;
}

export interface SerializedCashSession {
  id: string;
  tillName: string;
  openedBy: string;
  openedAt: string;
  openingCashPaise: string;
  closedBy: string | null;
  closedAt: string | null;
  countedClosingPaise: string | null;
  expectedClosingPaise: string | null;
  variancePaise: string | null;
  varianceReason: string | null;
  cashSalesPaise?: string;
  cashRefundsPaise?: string;
  paidOutsPaise?: string;
  liveExpectedClosingPaise?: string;
}

export interface SerializedCashMovement {
  id: string;
  cashSessionId: string;
  kind: "SALE" | "REFUND" | "PAID_OUT" | "OPENING";
  amountPaise: string;
  referenceId: string | null;
  reason: string | null;
  recordedBy: string;
  createdAt: string;
}

/**
 * Finds and row-locks the active (open) cash session for a business and till.
 * Called inside `recordPayment` and `issueRefund` when `method === "CASH"`.
 */
export async function requireOpenCashSessionInTx(
  tx: DbTransaction,
  businessId: string,
  tillName = "Main",
): Promise<{ id: string; tillName: string }> {
  const [row] = await tx
    .select({ id: cashSessions.id, tillName: cashSessions.tillName })
    .from(cashSessions)
    .where(
      and(
        eq(cashSessions.businessId, businessId),
        eq(cashSessions.tillName, tillName),
        isNull(cashSessions.closedAt),
      ),
    )
    .for("update");

  if (!row) {
    throw new AppError(
      409,
      "CASH_SESSION_REQUIRED",
      "No open cash session found. Please open a cash session before recording a CASH payment or refund.",
    );
  }
  return row;
}

/**
 * Posts a signed cash movement in the caller's transaction.
 * Rejects closed sessions cleanly at the service layer (DB trigger also enforces this).
 */
export async function recordCashMovementInTx(
  tx: DbTransaction,
  params: {
    cashSessionId: string;
    kind: "SALE" | "REFUND" | "PAID_OUT" | "OPENING";
    amountPaise: bigint;
    referenceId?: string | null;
    reason?: string | null;
    recordedBy: string;
  },
): Promise<SerializedCashMovement> {
  const [session] = await tx
    .select({ id: cashSessions.id, closedAt: cashSessions.closedAt })
    .from(cashSessions)
    .where(eq(cashSessions.id, params.cashSessionId))
    .for("update");

  if (!session) {
    throw new AppError(404, "CASH_SESSION_NOT_FOUND", "Cash session not found.");
  }
  if (session.closedAt !== null) {
    throw new AppError(
      409,
      "CASH_SESSION_CLOSED",
      "Cannot post a cash movement to a closed cash session.",
    );
  }

  const [created] = await tx
    .insert(cashMovements)
    .values({
      cashSessionId: params.cashSessionId,
      kind: params.kind,
      amountPaise: params.amountPaise,
      referenceId: params.referenceId ?? null,
      reason: params.reason?.trim() || null,
      recordedBy: params.recordedBy,
    })
    .returning();

  if (!created) {
    throw new AppError(500, "CASH_MOVEMENT_FAILED", "Could not record cash movement.");
  }

  return {
    id: created.id,
    cashSessionId: created.cashSessionId,
    kind: created.kind as SerializedCashMovement["kind"],
    amountPaise: created.amountPaise.toString(),
    referenceId: created.referenceId,
    reason: created.reason,
    recordedBy: created.recordedBy,
    createdAt: created.createdAt.toISOString(),
  };
}

export async function openCashSession(
  db: Database,
  actor: AuthenticatedUser,
  input: { tillName?: string; openingCashPaise: bigint },
): Promise<SerializedCashSession> {
  requirePermission(actor, "cash.session");

  const tillName = input.tillName?.trim() || "Main";
  if (input.openingCashPaise < 0n) {
    throw new AppError(400, "INVALID_AMOUNT", "Opening cash cannot be negative.");
  }

  try {
    return await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(cashSessions)
        .values({
          businessId: actor.businessId,
          tillName,
          openedBy: actor.id,
          openingCashPaise: input.openingCashPaise,
        })
        .returning();

      if (!created) {
        throw new AppError(500, "CASH_SESSION_OPEN_FAILED", "Could not open cash session.");
      }

      // DEC-39: OPENING row ensures SUM(cash_movements.amount_paise) === expected_closing_paise.
      await recordCashMovementInTx(tx, {
        cashSessionId: created.id,
        kind: "OPENING",
        amountPaise: input.openingCashPaise,
        referenceId: created.id,
        reason: "Opening cash float",
        recordedBy: actor.id,
      });

      await writeAudit(tx, {
        businessId: actor.businessId,
        actorUserId: actor.id,
        action: "cash_session.opened",
        entityType: "cash_session",
        entityId: created.id,
        before: null,
        after: {
          tillName: created.tillName,
          openingCashPaise: created.openingCashPaise.toString(),
        },
      });

      return {
        id: created.id,
        tillName: created.tillName,
        openedBy: created.openedBy,
        openedAt: created.openedAt.toISOString(),
        openingCashPaise: created.openingCashPaise.toString(),
        closedBy: null,
        closedAt: null,
        countedClosingPaise: null,
        expectedClosingPaise: null,
        variancePaise: null,
        varianceReason: null,
        cashSalesPaise: "0",
        cashRefundsPaise: "0",
        paidOutsPaise: "0",
        liveExpectedClosingPaise: created.openingCashPaise.toString(),
      };
    });
  } catch (err) {
    if (getPgErrorCode(err) === "23505") {
      throw new AppError(
        409,
        "CASH_SESSION_ALREADY_OPEN",
        `A cash session is already open on till "${tillName}". Close it before opening a new one.`,
      );
    }
    throw err;
  }
}

export async function recordPaidOut(
  db: Database,
  actor: AuthenticatedUser,
  input: { sessionId: string; amountPaise: bigint; reason: string },
): Promise<SerializedCashMovement> {
  requirePermission(actor, "cash.paid_out");

  if (input.amountPaise <= 0n) {
    throw new AppError(400, "INVALID_AMOUNT", "Paid-out amount must be greater than zero.");
  }
  const trimmedReason = input.reason.trim();
  if (!trimmedReason) {
    throw new AppError(400, "REASON_REQUIRED", "A reason is required for every paid-out.");
  }

  return db.transaction(async (tx) => {
    const [session] = await tx
      .select()
      .from(cashSessions)
      .where(
        and(eq(cashSessions.id, input.sessionId), eq(cashSessions.businessId, actor.businessId)),
      )
      .for("update");

    if (!session) {
      throw new AppError(404, "CASH_SESSION_NOT_FOUND", "Cash session not found.");
    }
    if (session.closedAt !== null) {
      throw new AppError(
        409,
        "CASH_SESSION_CLOSED",
        "Cannot record a paid-out on a closed cash session.",
      );
    }

    const [settings] = await tx
      .select({ cashPaidOutLimitPaise: businessSettings.cashPaidOutLimitPaise })
      .from(businessSettings)
      .where(eq(businessSettings.businessId, actor.businessId))
      .limit(1);
    const limitPaise = settings?.cashPaidOutLimitPaise ?? DEFAULT_PAID_OUT_LIMIT_PAISE;

    // DEC-37: Paid-outs above limit require Manager/Owner (`order.cancel_post_prep`).
    if (input.amountPaise > limitPaise && !actor.permissions.has("order.cancel_post_prep")) {
      throw new AuthError(
        403,
        "PAID_OUT_LIMIT_EXCEEDED",
        `Paid-out exceeds the ₹${(limitPaise / 100n).toString()} limit. Manager or Owner must record it.`,
      );
    }

    const mv = await recordCashMovementInTx(tx, {
      cashSessionId: session.id,
      kind: "PAID_OUT",
      amountPaise: -input.amountPaise,
      reason: trimmedReason,
      recordedBy: actor.id,
    });

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "cash.paid_out_recorded",
      entityType: "cash_session",
      entityId: session.id,
      before: null,
      after: {
        movementId: mv.id,
        amountPaise: input.amountPaise.toString(),
        limitPaise: limitPaise.toString(),
      },
      reason: trimmedReason,
    });

    return mv;
  });
}

export async function closeCashSession(
  db: Database,
  actor: AuthenticatedUser,
  input: { sessionId: string; countedClosingPaise: bigint; varianceReason?: string | null },
): Promise<SerializedCashSession> {
  requirePermission(actor, "cash.session");

  if (input.countedClosingPaise < 0n) {
    throw new AppError(400, "INVALID_AMOUNT", "Counted closing cash cannot be negative.");
  }

  return db.transaction(async (tx) => {
    const [session] = await tx
      .select()
      .from(cashSessions)
      .where(
        and(eq(cashSessions.id, input.sessionId), eq(cashSessions.businessId, actor.businessId)),
      )
      .for("update");

    if (!session) {
      throw new AppError(404, "CASH_SESSION_NOT_FOUND", "Cash session not found.");
    }
    if (session.closedAt !== null) {
      throw new AppError(409, "CASH_SESSION_CLOSED", "Cash session is already closed.");
    }

    const movementRows = await tx
      .select({ amountPaise: cashMovements.amountPaise })
      .from(cashMovements)
      .where(eq(cashMovements.cashSessionId, session.id));

    const expectedClosingPaise = computeExpectedClosingPaise(
      movementRows.map((m) => m.amountPaise),
    );
    const variancePaise = computeCashVariancePaise({
      countedClosingPaise: input.countedClosingPaise,
      expectedClosingPaise,
    });
    const trimmedReason = input.varianceReason?.trim() || null;

    if (variancePaise !== 0n && !trimmedReason) {
      throw new AppError(
        400,
        "VARIANCE_REASON_REQUIRED",
        `A reason is required when closing cash variance is non-zero (${variancePaise.toString()} paise).`,
      );
    }

    const closedAt = new Date();
    const [updated] = await tx
      .update(cashSessions)
      .set({
        closedBy: actor.id,
        closedAt,
        countedClosingPaise: input.countedClosingPaise,
        expectedClosingPaise,
        variancePaise,
        varianceReason: trimmedReason,
      })
      .where(eq(cashSessions.id, session.id))
      .returning();

    if (!updated) {
      throw new AppError(500, "CASH_SESSION_CLOSE_FAILED", "Could not close cash session.");
    }

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "cash_session.closed",
      entityType: "cash_session",
      entityId: updated.id,
      before: { status: "OPEN", openingCashPaise: session.openingCashPaise.toString() },
      after: {
        status: "CLOSED",
        expectedClosingPaise: expectedClosingPaise.toString(),
        countedClosingPaise: input.countedClosingPaise.toString(),
        variancePaise: variancePaise.toString(),
      },
      reason: trimmedReason,
    });

    return {
      id: updated.id,
      tillName: updated.tillName,
      openedBy: updated.openedBy,
      openedAt: updated.openedAt.toISOString(),
      openingCashPaise: updated.openingCashPaise.toString(),
      closedBy: updated.closedBy,
      closedAt: updated.closedAt?.toISOString() ?? null,
      countedClosingPaise: updated.countedClosingPaise?.toString() ?? null,
      expectedClosingPaise: updated.expectedClosingPaise?.toString() ?? null,
      variancePaise: updated.variancePaise?.toString() ?? null,
      varianceReason: updated.varianceReason,
    };
  });
}

export async function listCashSessions(
  db: Executor,
  actor: AuthenticatedUser,
): Promise<{
  sessions: SerializedCashSession[];
  paidOutLimitPaise: string;
}> {
  if (
    !actor.permissions.has("cash.session") &&
    !actor.permissions.has("cash.paid_out") &&
    !actor.permissions.has("report.view_financial")
  ) {
    throw new AuthError(403, "FORBIDDEN", "Missing cash session permission.");
  }

  const [settings] = await db
    .select({ cashPaidOutLimitPaise: businessSettings.cashPaidOutLimitPaise })
    .from(businessSettings)
    .where(eq(businessSettings.businessId, actor.businessId))
    .limit(1);

  const rows = await db.execute<{
    session_id: string;
    till_name: string;
    opened_by: string;
    opened_at: Date;
    opening_cash_paise: string;
    closed_by: string | null;
    closed_at: Date | null;
    cash_sales_paise: string;
    cash_refunds_paise: string;
    paid_outs_paise: string;
    live_expected_closing_paise: string;
    stored_expected_closing_paise: string | null;
    counted_closing_paise: string | null;
    variance_paise: string | null;
    variance_reason: string | null;
  }>(sql`
    SELECT
      v.session_id,
      v.till_name,
      cs.opened_by,
      cs.opened_at,
      v.opening_cash_paise::text,
      cs.closed_by,
      cs.closed_at,
      v.cash_sales_paise::text,
      v.cash_refunds_paise::text,
      v.paid_outs_paise::text,
      v.expected_closing_paise::text AS live_expected_closing_paise,
      cs.expected_closing_paise::text AS stored_expected_closing_paise,
      v.counted_closing_paise::text,
      v.variance_paise::text,
      cs.variance_reason
    FROM public.v_cash_session_summary v
    JOIN public.cash_sessions cs ON cs.id = v.session_id
    WHERE v.business_id = ${actor.businessId}::uuid
    ORDER BY cs.opened_at DESC
    LIMIT 50
  `);

  return {
    paidOutLimitPaise: (settings?.cashPaidOutLimitPaise ?? DEFAULT_PAID_OUT_LIMIT_PAISE).toString(),
    sessions: rows.map((r) => ({
      id: r.session_id,
      tillName: r.till_name,
      openedBy: r.opened_by,
      openedAt: r.opened_at instanceof Date ? r.opened_at.toISOString() : String(r.opened_at),
      openingCashPaise: r.opening_cash_paise,
      closedBy: r.closed_by,
      closedAt:
        r.closed_at === null
          ? null
          : r.closed_at instanceof Date
            ? r.closed_at.toISOString()
            : String(r.closed_at),
      countedClosingPaise: r.counted_closing_paise,
      expectedClosingPaise: r.stored_expected_closing_paise,
      variancePaise: r.variance_paise,
      varianceReason: r.variance_reason,
      cashSalesPaise: r.cash_sales_paise,
      cashRefundsPaise: r.cash_refunds_paise,
      paidOutsPaise: r.paid_outs_paise,
      liveExpectedClosingPaise: r.live_expected_closing_paise,
    })),
  };
}

// ---------------------------------------------------------------------------
// Expenses (separate from cash_movements per DEC-38)
// ---------------------------------------------------------------------------

export interface CreateExpenseInput {
  category: string;
  amountPaise: bigint;
  paymentMethod: "CASH" | "UPI" | "CARD" | "ONLINE_AGGREGATOR" | "OTHER";
  vendor?: string | null;
  notes?: string | null;
  expenseDate?: string;
}

export async function createExpense(
  db: Database,
  actor: AuthenticatedUser,
  input: CreateExpenseInput,
) {
  requirePermission(actor, "expense.manage");

  const category = input.category.trim();
  if (!category) {
    throw new AppError(400, "VALIDATION_ERROR", "Expense category is required.");
  }
  if (input.amountPaise <= 0n) {
    throw new AppError(400, "INVALID_AMOUNT", "Expense amount must be greater than zero.");
  }

  const expenseDate = toIstDateString(input.expenseDate ?? new Date());

  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(expenses)
      .values({
        businessId: actor.businessId,
        category,
        amountPaise: input.amountPaise,
        paymentMethod: input.paymentMethod,
        vendor: input.vendor?.trim() || null,
        notes: input.notes?.trim() || null,
        expenseDate,
        createdBy: actor.id,
      })
      .returning();

    if (!created) {
      throw new AppError(500, "EXPENSE_CREATE_FAILED", "Could not record expense.");
    }

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "expense.created",
      entityType: "expense",
      entityId: created.id,
      before: null,
      after: {
        category: created.category,
        amountPaise: created.amountPaise.toString(),
        paymentMethod: created.paymentMethod,
        expenseDate: created.expenseDate,
      },
    });

    return {
      ...created,
      amountPaise: created.amountPaise.toString(),
      createdAt: created.createdAt.toISOString(),
    };
  });
}

export async function listExpenses(db: Executor, actor: AuthenticatedUser) {
  if (!actor.permissions.has("expense.manage") && !actor.permissions.has("report.view_financial")) {
    throw new AuthError(403, "FORBIDDEN", "Missing permission to view expenses.");
  }

  const rows = await db
    .select()
    .from(expenses)
    .where(eq(expenses.businessId, actor.businessId))
    .orderBy(desc(expenses.expenseDate), desc(expenses.createdAt))
    .limit(100);

  return rows.map((r) => ({
    ...r,
    amountPaise: r.amountPaise.toString(),
    createdAt: r.createdAt.toISOString(),
  }));
}

// ---------------------------------------------------------------------------
// Daily close / cash reconciliation report (RPT-04 — requires `report.view_financial`)
// ---------------------------------------------------------------------------

export async function getCashReconciliationReport(
  db: Executor,
  actor: AuthenticatedUser,
  sessionId?: string,
) {
  requirePermission(actor, "report.view_financial");

  const { sessions, paidOutLimitPaise } = await listCashSessions(db, actor);
  const selectedSession = sessionId
    ? sessions.find((s) => s.id === sessionId) ?? null
    : sessions[0] ?? null;

  const movements: SerializedCashMovement[] = selectedSession
    ? (
        await db
          .select()
          .from(cashMovements)
          .where(eq(cashMovements.cashSessionId, selectedSession.id))
          .orderBy(asc(cashMovements.createdAt), asc(cashMovements.id))
      ).map((m) => ({
        id: m.id,
        cashSessionId: m.cashSessionId,
        kind: m.kind as SerializedCashMovement["kind"],
        amountPaise: m.amountPaise.toString(),
        referenceId: m.referenceId,
        reason: m.reason,
        recordedBy: m.recordedBy,
        createdAt: m.createdAt.toISOString(),
      }))
    : [];

  return {
    paidOutLimitPaise,
    sessions,
    selectedSession,
    movements,
  };
}
