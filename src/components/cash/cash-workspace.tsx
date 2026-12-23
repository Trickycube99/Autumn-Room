"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatIstDateTime } from "@/lib/ist";
import { formatInr, parseRupeesToPaise } from "@/lib/money";

interface CashSessionRow {
  id: string;
  tillName: string;
  openedAt: string;
  openingCashPaise: string;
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

interface ExpenseRow {
  id: string;
  category: string;
  amountPaise: string;
  paymentMethod: string;
  vendor: string | null;
  notes: string | null;
  expenseDate: string;
}

export function CashWorkspace({
  canSession,
  canPaidOut,
  canManageExpenses,
  canViewReport,
}: {
  canSession: boolean;
  canPaidOut: boolean;
  canManageExpenses: boolean;
  canViewReport: boolean;
}) {
  const [sessions, setSessions] = useState<CashSessionRow[]>([]);
  const [paidOutLimitPaise, setPaidOutLimitPaise] = useState("50000");
  const [expenses, setExpenses] = useState<ExpenseRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Open session
  const [tillName, setTillName] = useState("Main");
  const [openingRupees, setOpeningRupees] = useState("0");

  // Paid-out
  const [paidOutRupees, setPaidOutRupees] = useState("");
  const [paidOutReason, setPaidOutReason] = useState("");

  // Close session
  const [countedRupees, setCountedRupees] = useState("");
  const [varianceReason, setVarianceReason] = useState("");

  // Expense
  const [expCategory, setExpCategory] = useState("");
  const [expRupees, setExpRupees] = useState("");
  const [expMethod, setExpMethod] = useState<"CASH" | "UPI" | "CARD" | "OTHER">("UPI");
  const [expVendor, setExpVendor] = useState("");
  const [expNotes, setExpNotes] = useState("");

  const load = useCallback(async () => {
    setError(null);
    const res = await fetch("/api/cash/sessions");
    const json = (await res.json()) as {
      sessions?: CashSessionRow[];
      paidOutLimitPaise?: string;
      message?: string;
    };
    if (!res.ok) {
      setError(json.message ?? "Could not load cash sessions.");
      return;
    }
    setSessions(json.sessions ?? []);
    if (json.paidOutLimitPaise) setPaidOutLimitPaise(json.paidOutLimitPaise);

    if (canManageExpenses || canViewReport) {
      const expRes = await fetch("/api/cash/expenses");
      if (expRes.ok) {
        const expJson = (await expRes.json()) as { expenses?: ExpenseRow[] };
        setExpenses(expJson.expenses ?? []);
      }
    }
  }, [canManageExpenses, canViewReport]);

  useEffect(() => {
    void load();
  }, [load]);

  const activeSession = sessions.find((s) => s.closedAt === null) ?? null;

  async function handleOpen(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    let paise: bigint;
    try {
      paise = parseRupeesToPaise(openingRupees || "0");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid opening amount.");
      return;
    }
    const res = await fetch("/api/cash/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tillName, openingCashPaise: paise.toString() }),
    });
    const json = (await res.json()) as { message?: string };
    if (!res.ok) {
      setError(json.message ?? "Could not open session.");
      return;
    }
    setNotice("Cash session opened.");
    await load();
  }

  async function handlePaidOut(e: React.FormEvent) {
    e.preventDefault();
    if (!activeSession) return;
    setError(null);
    setNotice(null);
    let paise: bigint;
    try {
      paise = parseRupeesToPaise(paidOutRupees);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid paid-out amount.");
      return;
    }
    const res = await fetch(`/api/cash/sessions/${activeSession.id}/paid-out`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amountPaise: paise.toString(), reason: paidOutReason }),
    });
    const json = (await res.json()) as { message?: string };
    if (!res.ok) {
      setError(json.message ?? "Could not record paid-out.");
      return;
    }
    setPaidOutRupees("");
    setPaidOutReason("");
    setNotice("Paid-out recorded.");
    await load();
  }

  async function handleClose(e: React.FormEvent) {
    e.preventDefault();
    if (!activeSession) return;
    setError(null);
    setNotice(null);
    let paise: bigint;
    try {
      paise = parseRupeesToPaise(countedRupees);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid closing amount.");
      return;
    }
    const res = await fetch(`/api/cash/sessions/${activeSession.id}/close`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        countedClosingPaise: paise.toString(),
        varianceReason: varianceReason.trim() || null,
      }),
    });
    const json = (await res.json()) as { message?: string };
    if (!res.ok) {
      setError(json.message ?? "Could not close session.");
      return;
    }
    setCountedRupees("");
    setVarianceReason("");
    setNotice("Cash session closed and reconciled.");
    await load();
  }

  async function handleExpense(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    let paise: bigint;
    try {
      paise = parseRupeesToPaise(expRupees);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid expense amount.");
      return;
    }
    const res = await fetch("/api/cash/expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        category: expCategory,
        amountPaise: paise.toString(),
        paymentMethod: expMethod,
        vendor: expVendor || null,
        notes: expNotes || null,
      }),
    });
    const json = (await res.json()) as { message?: string };
    if (!res.ok) {
      setError(json.message ?? "Could not record expense.");
      return;
    }
    setExpCategory("");
    setExpRupees("");
    setExpVendor("");
    setExpNotes("");
    setNotice("Expense recorded (separate from cash drawer movements).");
    await load();
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-primary">Cash Drawer</p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Cash Sessions, Paid-Outs &amp; Expenses
          </h1>
        </div>
        <div className="flex flex-wrap gap-2">
          {canViewReport ? (
            <Button asChild variant="secondary">
              <Link href="/reports/cash">Daily Close Report</Link>
            </Button>
          ) : null}
          <Button asChild variant="outline">
            <Link href="/">Home</Link>
          </Button>
        </div>
      </header>

      {error ? (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-900"
        >
          {error}
        </div>
      ) : null}
      {notice ? (
        <div
          role="status"
          className="rounded border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900"
        >
          {notice}
        </div>
      ) : null}

      {!activeSession ? (
        canSession ? (
          <form
            onSubmit={handleOpen}
            className="space-y-3 rounded-md border border-border bg-card p-4"
          >
            <h2 className="text-sm font-semibold">Open cash session</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-xs font-medium">
                Till name
                <input
                  required
                  value={tillName}
                  onChange={(e) => setTillName(e.target.value)}
                  className="rounded border border-input bg-background px-2 py-1.5 text-sm"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium">
                Opening cash (₹)
                <input
                  required
                  type="number"
                  min="0"
                  step="0.01"
                  value={openingRupees}
                  onChange={(e) => setOpeningRupees(e.target.value)}
                  className="rounded border border-input bg-background px-2 py-1.5 text-sm"
                />
              </label>
            </div>
            <Button type="submit" size="sm">
              Open session
            </Button>
          </form>
        ) : (
          <p className="text-sm text-muted-foreground">No cash session is currently open.</p>
        )
      ) : (
        <section className="space-y-4 rounded-md border border-border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold">Open session — {activeSession.tillName}</h2>
              <p className="text-xs text-muted-foreground">
                Opened {formatIstDateTime(activeSession.openedAt)}
              </p>
            </div>
            <span className="rounded border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-900">
              OPEN
            </span>
          </div>

          <div className="grid gap-2 text-xs sm:grid-cols-5">
            <div className="rounded bg-secondary/50 p-2">
              Opening: <strong>{formatInr(BigInt(activeSession.openingCashPaise))}</strong>
            </div>
            <div className="rounded bg-secondary/50 p-2">
              Cash sales: <strong>{formatInr(BigInt(activeSession.cashSalesPaise ?? "0"))}</strong>
            </div>
            <div className="rounded bg-secondary/50 p-2">
              Refunds: <strong>{formatInr(BigInt(activeSession.cashRefundsPaise ?? "0"))}</strong>
            </div>
            <div className="rounded bg-secondary/50 p-2">
              Paid-outs: <strong>{formatInr(BigInt(activeSession.paidOutsPaise ?? "0"))}</strong>
            </div>
            <div className="rounded bg-primary/10 p-2">
              Expected:{" "}
              <strong>
                {formatInr(
                  BigInt(activeSession.liveExpectedClosingPaise ?? activeSession.openingCashPaise),
                )}
              </strong>
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            {canPaidOut ? (
              <form onSubmit={handlePaidOut} className="space-y-2 rounded border border-border p-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Record paid-out (limit {formatInr(BigInt(paidOutLimitPaise))} for Cashier)
                </h3>
                <input
                  required
                  type="number"
                  min="0.01"
                  step="0.01"
                  placeholder="Amount (₹)"
                  aria-label="Paid-out amount rupees"
                  value={paidOutRupees}
                  onChange={(e) => setPaidOutRupees(e.target.value)}
                  className="w-full rounded border border-input bg-background px-2 py-1.5 text-sm"
                />
                <input
                  required
                  placeholder="Reason (required)"
                  aria-label="Paid-out reason"
                  value={paidOutReason}
                  onChange={(e) => setPaidOutReason(e.target.value)}
                  className="w-full rounded border border-input bg-background px-2 py-1.5 text-sm"
                />
                <Button type="submit" size="sm" variant="secondary">
                  Post paid-out
                </Button>
              </form>
            ) : null}

            {canSession ? (
              <form onSubmit={handleClose} className="space-y-2 rounded border border-border p-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Close cash session
                </h3>
                <input
                  required
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="Counted closing cash (₹)"
                  aria-label="Counted closing cash rupees"
                  value={countedRupees}
                  onChange={(e) => setCountedRupees(e.target.value)}
                  className="w-full rounded border border-input bg-background px-2 py-1.5 text-sm"
                />
                <input
                  placeholder="Variance reason (required if non-zero)"
                  aria-label="Variance reason"
                  value={varianceReason}
                  onChange={(e) => setVarianceReason(e.target.value)}
                  className="w-full rounded border border-input bg-background px-2 py-1.5 text-sm"
                />
                <Button type="submit" size="sm">
                  Close session
                </Button>
              </form>
            ) : null}
          </div>
        </section>
      )}

      {canManageExpenses ? (
        <section className="space-y-3 rounded-md border border-border bg-card p-4">
          <h2 className="text-sm font-semibold">Expenses (separate from cash drawer movements)</h2>
          <form onSubmit={handleExpense} className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
            <input
              required
              placeholder="Category"
              aria-label="Expense category"
              value={expCategory}
              onChange={(e) => setExpCategory(e.target.value)}
              className="rounded border border-input bg-background px-2 py-1.5 text-sm"
            />
            <input
              required
              type="number"
              min="0.01"
              step="0.01"
              placeholder="Amount (₹)"
              aria-label="Expense amount rupees"
              value={expRupees}
              onChange={(e) => setExpRupees(e.target.value)}
              className="rounded border border-input bg-background px-2 py-1.5 text-sm"
            />
            <select
              aria-label="Expense payment method"
              value={expMethod}
              onChange={(e) => setExpMethod(e.target.value as "CASH" | "UPI" | "CARD" | "OTHER")}
              className="rounded border border-input bg-background px-2 py-1.5 text-sm"
            >
              <option value="UPI">UPI</option>
              <option value="CASH">CASH</option>
              <option value="CARD">CARD</option>
              <option value="OTHER">OTHER</option>
            </select>
            <input
              placeholder="Vendor"
              aria-label="Expense vendor"
              value={expVendor}
              onChange={(e) => setExpVendor(e.target.value)}
              className="rounded border border-input bg-background px-2 py-1.5 text-sm"
            />
            <Button type="submit" size="sm">
              Record expense
            </Button>
          </form>
          {expenses.length > 0 ? (
            <ul className="divide-y divide-border text-xs">
              {expenses.slice(0, 10).map((ex) => (
                <li key={ex.id} className="flex flex-wrap justify-between gap-2 py-1.5">
                  <span>
                    <strong>{ex.category}</strong> · {ex.paymentMethod}
                    {ex.vendor ? ` · ${ex.vendor}` : ""} ({ex.expenseDate})
                  </span>
                  <span className="font-mono font-semibold">
                    {formatInr(BigInt(ex.amountPaise))}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      <section className="space-y-2 rounded-md border border-border bg-card p-4">
        <h2 className="text-sm font-semibold">Recent sessions</h2>
        {sessions.length === 0 ? (
          <p className="text-xs text-muted-foreground">No sessions recorded yet.</p>
        ) : (
          <ul className="divide-y divide-border text-xs">
            {sessions.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>
                  <strong>{s.tillName}</strong> · {formatIstDateTime(s.openedAt)} ·{" "}
                  {s.closedAt ? "CLOSED" : "OPEN"}
                </span>
                <span className="font-mono">
                  Opening {formatInr(BigInt(s.openingCashPaise))}
                  {s.variancePaise !== null
                    ? ` · Variance ${formatInr(BigInt(s.variancePaise))}`
                    : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
