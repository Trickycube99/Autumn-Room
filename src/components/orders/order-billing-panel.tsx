"use client";

import { useState } from "react";
import { ReauthDialog } from "@/components/auth/reauth-dialog";
import { Button } from "@/components/ui/button";
import { formatIstDateTime } from "@/lib/ist";
import { formatInr, parseRupeesToPaise } from "@/lib/money";
import type { OrderDetailDTO } from "@/server/services/order-queries";

const METHODS = ["CASH", "UPI", "CARD", "ONLINE_AGGREGATOR", "OTHER"] as const;
type Method = (typeof METHODS)[number];

const inputCls =
  "block h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-ring";

function newIdemKey(): string {
  return typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `bill-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function OrderBillingPanel({
  order,
  onOrderUpdated,
}: {
  order: OrderDetailDTO;
  onOrderUpdated?: (updated: OrderDetailDTO) => void;
}) {
  const totalPaise = BigInt(order.totalPaise ?? "0");
  const paidPaise = BigInt(order.amountPaidPaise ?? "0");
  const remainingPaise = totalPaise > paidPaise ? totalPaise - paidPaise : 0n;
  const refundLimitPaise = BigInt(order.managerRefundLimitPaise ?? "50000");

  // Payment form state
  const [payMethod, setPayMethod] = useState<Method>("CASH");
  const [payAmountRupees, setPayAmountRupees] = useState(
    remainingPaise > 0n ? (Number(remainingPaise) / 100).toFixed(2) : "",
  );
  const [payRef, setPayRef] = useState("");
  const [payBusy, setPayBusy] = useState(false);

  // Refund form state (shown ONLY when order.canIssueRefund)
  const [showRefund, setShowRefund] = useState(false);
  const [refPaymentId, setRefPaymentId] = useState<string>("");
  const [refMethod, setRefMethod] = useState<Method>("CASH");
  const [refAmountRupees, setRefAmountRupees] = useState("");
  const [refReason, setRefReason] = useState("");
  const [approverEmail, setApproverEmail] = useState("");
  const [approverPassword, setApproverPassword] = useState("");
  const [refBusy, setRefBusy] = useState(false);

  // Discount form state (shown ONLY when order.canApplyDiscount && not PAID/terminal)
  const [discMode, setDiscMode] = useState<"PERCENT" | "AMOUNT">("PERCENT");
  const [discInput, setDiscInput] = useState("");
  const [discReason, setDiscReason] = useState("");
  const [discBusy, setDiscBusy] = useState(false);

  // Invoice void state
  const [voidingInvoiceId, setVoidingInvoiceId] = useState<string | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [invBusy, setInvBusy] = useState(false);

  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [reauthOpen, setReauthOpen] = useState(false);

  const paymentsList = order.payments ?? [];
  const refundsList = order.refunds ?? [];
  const invoicesList = order.invoices ?? [];
  const activeInvoice = invoicesList.find((inv) => inv.status === "ISSUED") ?? null;

  let refAmountPaisePreview = 0n;
  try {
    if (refAmountRupees.trim()) refAmountPaisePreview = parseRupeesToPaise(refAmountRupees);
  } catch {
    refAmountPaisePreview = 0n;
  }
  const needsOwnerApproval = !order.canRefundUnlimited && refAmountPaisePreview > refundLimitPaise;

  async function handleRecordPayment() {
    setMsg(null);
    let amountPaise: bigint;
    try {
      amountPaise = parseRupeesToPaise(payAmountRupees);
    } catch (err) {
      setMsg({ kind: "err", text: err instanceof Error ? err.message : "Invalid amount." });
      return;
    }
    setPayBusy(true);
    try {
      const res = await fetch(`/api/orders/${order.id}/payments`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": newIdemKey(),
        },
        body: JSON.stringify({
          method: payMethod,
          amountPaise: amountPaise.toString(),
          reference: payRef.trim() || null,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        order?: OrderDetailDTO;
        message?: string;
        amountPaidPaise?: string;
      };
      if (!res.ok || !body.order) {
        setMsg({ kind: "err", text: body.message ?? "Could not record payment." });
        return;
      }
      setPayRef("");
      const nextRemaining =
        BigInt(body.order.totalPaise ?? "0") - BigInt(body.order.amountPaidPaise ?? "0");
      setPayAmountRupees(nextRemaining > 0n ? (Number(nextRemaining) / 100).toFixed(2) : "");
      onOrderUpdated?.(body.order);
      setMsg({ kind: "ok", text: "Payment recorded." });
    } catch {
      setMsg({ kind: "err", text: "Network error recording payment." });
    } finally {
      setPayBusy(false);
    }
  }

  async function handleIssueRefund() {
    setMsg(null);
    let amountPaise: bigint;
    try {
      amountPaise = parseRupeesToPaise(refAmountRupees);
    } catch (err) {
      setMsg({ kind: "err", text: err instanceof Error ? err.message : "Invalid refund amount." });
      return;
    }
    if (!refReason.trim()) {
      setMsg({ kind: "err", text: "Refund reason is required." });
      return;
    }
    if (needsOwnerApproval && (!approverEmail.trim() || !approverPassword)) {
      setMsg({
        kind: "err",
        text: "Owner approval email and password are required for refunds above the limit.",
      });
      return;
    }
    setRefBusy(true);
    try {
      const res = await fetch(`/api/orders/${order.id}/refunds`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": newIdemKey(),
        },
        body: JSON.stringify({
          originalPaymentId: refPaymentId || null,
          method: refMethod,
          amountPaise: amountPaise.toString(),
          reason: refReason.trim(),
          ...(needsOwnerApproval ? { approverEmail, approverPassword } : {}),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        order?: OrderDetailDTO;
        code?: string;
        message?: string;
      };
      if (res.status === 403 && body.code === "REAUTH_REQUIRED") {
        setReauthOpen(true);
        setMsg({ kind: "err", text: "Please re-enter your password to issue a refund." });
        return;
      }
      if (!res.ok || !body.order) {
        setMsg({ kind: "err", text: body.message ?? "Could not issue refund." });
        return;
      }
      setShowRefund(false);
      setRefAmountRupees("");
      setRefReason("");
      setApproverEmail("");
      setApproverPassword("");
      onOrderUpdated?.(body.order);
      setMsg({ kind: "ok", text: "Refund issued." });
    } catch {
      setMsg({ kind: "err", text: "Network error issuing refund." });
    } finally {
      setRefBusy(false);
    }
  }

  async function handleApplyDiscount() {
    setMsg(null);
    if (!discInput.trim()) {
      setMsg({ kind: "err", text: "Enter a discount value." });
      return;
    }
    setDiscBusy(true);
    try {
      const payload: Record<string, unknown> = {
        expectedVersion: order.version,
        reason: discReason.trim() || "Discount applied",
      };
      if (discMode === "PERCENT") {
        payload.discountPercent = discInput.trim();
      } else {
        payload.discountPaise = parseRupeesToPaise(discInput).toString();
      }
      const res = await fetch(`/api/orders/${order.id}/discount`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => ({}))) as {
        order?: OrderDetailDTO;
        message?: string;
      };
      if (!res.ok || !body.order) {
        setMsg({ kind: "err", text: body.message ?? "Could not apply discount." });
        return;
      }
      setDiscInput("");
      setDiscReason("");
      onOrderUpdated?.(body.order);
      setMsg({ kind: "ok", text: "Discount updated." });
    } catch (err) {
      setMsg({
        kind: "err",
        text: err instanceof Error ? err.message : "Could not apply discount.",
      });
    } finally {
      setDiscBusy(false);
    }
  }

  async function handleIssueInvoice() {
    setMsg(null);
    setInvBusy(true);
    try {
      const res = await fetch(`/api/orders/${order.id}/invoice`, { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as {
        order?: OrderDetailDTO;
        message?: string;
      };
      if (!res.ok || !body.order) {
        setMsg({ kind: "err", text: body.message ?? "Could not issue invoice." });
        return;
      }
      onOrderUpdated?.(body.order);
      setMsg({ kind: "ok", text: "Invoice issued." });
    } catch {
      setMsg({ kind: "err", text: "Network error issuing invoice." });
    } finally {
      setInvBusy(false);
    }
  }

  async function handleVoidInvoice(invoiceId: string) {
    setMsg(null);
    if (!voidReason.trim()) {
      setMsg({ kind: "err", text: "Enter a reason to void the invoice." });
      return;
    }
    setInvBusy(true);
    try {
      const res = await fetch(`/api/invoices/${invoiceId}/void`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: voidReason.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) {
        setMsg({ kind: "err", text: body.message ?? "Could not void invoice." });
        return;
      }
      const refresh = await fetch(`/api/orders/${order.id}`, { cache: "no-store" });
      const refreshed = (await refresh.json().catch(() => null)) as {
        order?: OrderDetailDTO;
      } | null;
      if (refreshed?.order) onOrderUpdated?.(refreshed.order);
      setVoidingInvoiceId(null);
      setVoidReason("");
      setMsg({ kind: "ok", text: "Invoice voided." });
    } catch {
      setMsg({ kind: "err", text: "Network error voiding invoice." });
    } finally {
      setInvBusy(false);
    }
  }

  return (
    <div className="space-y-4 border-t border-border pt-3 text-xs" data-testid="billing-panel">
      {msg ? (
        <p
          role={msg.kind === "err" ? "alert" : "status"}
          className={`rounded border px-2.5 py-1.5 font-medium ${
            msg.kind === "err"
              ? "border-destructive/40 bg-destructive/10 text-destructive"
              : "border-emerald-600/40 bg-emerald-600/10 text-emerald-800 dark:text-emerald-300"
          }`}
        >
          {msg.text}
        </p>
      ) : null}

      {/* Ledger summary */}
      <div className="flex flex-wrap justify-between gap-2 rounded bg-secondary/40 px-2.5 py-2">
        <span>
          Paid (ledger):{" "}
          <span className="font-mono font-semibold" data-testid="ledger-paid-amount">
            {formatInr(paidPaise)}
          </span>
        </span>
        <span>
          Remaining:{" "}
          <span className="font-mono font-semibold" data-testid="ledger-remaining-amount">
            {formatInr(remainingPaise)}
          </span>
        </span>
      </div>

      {/* Record payment */}
      {order.canRecordPayment && order.status !== "CANCELLED" && remainingPaise > 0n ? (
        <div className="space-y-2 rounded border border-border p-2.5">
          <h4 className="font-semibold uppercase tracking-wide text-muted-foreground">
            Record Payment
          </h4>
          <div className="grid grid-cols-2 gap-2">
            <select
              aria-label="Payment method"
              className={inputCls}
              value={payMethod}
              onChange={(e) => setPayMethod(e.target.value as Method)}
            >
              {METHODS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            <input
              aria-label="Payment amount (₹)"
              className={inputCls}
              inputMode="decimal"
              placeholder="Amount (₹)"
              value={payAmountRupees}
              onChange={(e) => setPayAmountRupees(e.target.value)}
            />
          </div>
          <div className="flex gap-2">
            <input
              aria-label="Payment reference"
              className={inputCls}
              placeholder="Reference (optional)"
              value={payRef}
              onChange={(e) => setPayRef(e.target.value)}
            />
            <Button
              type="button"
              size="sm"
              disabled={payBusy}
              onClick={() => void handleRecordPayment()}
            >
              Record
            </Button>
          </div>
        </div>
      ) : null}

      {/* Discount panel (shown ONLY to roles with discount.apply) */}
      {order.canApplyDiscount &&
      order.paymentState !== "PAID" &&
      order.status !== "COMPLETED" &&
      order.status !== "CANCELLED" ? (
        <div className="space-y-2 rounded border border-border p-2.5" data-testid="discount-panel">
          <div className="flex items-center justify-between gap-2">
            <h4 className="font-semibold uppercase tracking-wide text-muted-foreground">
              Apply Discount (max {order.maxDiscountPercent ?? "10.00"}%)
            </h4>
            <div className="flex gap-1">
              <Button
                type="button"
                size="sm"
                variant={discMode === "PERCENT" ? "default" : "outline"}
                onClick={() => setDiscMode("PERCENT")}
              >
                %
              </Button>
              <Button
                type="button"
                size="sm"
                variant={discMode === "AMOUNT" ? "default" : "outline"}
                onClick={() => setDiscMode("AMOUNT")}
              >
                ₹
              </Button>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <input
              aria-label={`Discount (${discMode === "PERCENT" ? "%" : "₹"})`}
              className={inputCls}
              inputMode="decimal"
              placeholder={discMode === "PERCENT" ? "e.g. 5" : "e.g. 20.00"}
              value={discInput}
              onChange={(e) => setDiscInput(e.target.value)}
            />
            <input
              aria-label="Discount reason"
              className={inputCls}
              placeholder="Reason"
              value={discReason}
              onChange={(e) => setDiscReason(e.target.value)}
            />
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={discBusy}
            onClick={() => void handleApplyDiscount()}
          >
            Apply discount
          </Button>
        </div>
      ) : null}

      {/* Ledger entries */}
      {paymentsList.length > 0 || refundsList.length > 0 ? (
        <div className="space-y-1.5">
          <h4 className="font-semibold uppercase tracking-wide text-muted-foreground">
            Payment & Refund Ledger
          </h4>
          <ul className="space-y-1">
            {paymentsList.map((p) => (
              <li
                key={p.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded bg-emerald-600/10 px-2 py-1"
              >
                <span>
                  <strong className="text-emerald-800 dark:text-emerald-300">PAYMENT</strong> ·{" "}
                  {p.method}
                  {p.reference ? ` (${p.reference})` : ""} · {formatIstDateTime(p.createdAt)}
                </span>
                <span className="font-mono font-semibold">+{formatInr(BigInt(p.amountPaise))}</span>
              </li>
            ))}
            {refundsList.map((r) => (
              <li
                key={r.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded bg-destructive/10 px-2 py-1"
              >
                <span>
                  <strong className="text-destructive">REFUND</strong> · {r.method} · {r.reason} ·{" "}
                  {formatIstDateTime(r.createdAt)}
                </span>
                <span className="font-mono font-semibold text-destructive">
                  -{formatInr(BigInt(r.amountPaise))}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Refund button & panel (shown ONLY to roles with refund.issue) */}
      {order.canIssueRefund ? (
        <div className="space-y-2">
          {!showRefund ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="border-destructive/50 text-destructive"
              onClick={() => {
                setShowRefund(true);
                if (paymentsList[0]) {
                  setRefPaymentId(paymentsList[0].id);
                  setRefMethod(paymentsList[0].method);
                }
              }}
            >
              Issue refund
            </Button>
          ) : (
            <div
              className="space-y-2 rounded border border-destructive/40 bg-destructive/5 p-2.5"
              data-testid="refund-panel"
            >
              <h4 className="font-semibold text-destructive">
                Issue Refund (limit {formatInr(refundLimitPaise)})
              </h4>
              <div className="grid grid-cols-2 gap-2">
                <select
                  aria-label="Original payment"
                  className={inputCls}
                  value={refPaymentId}
                  onChange={(e) => {
                    setRefPaymentId(e.target.value);
                    const match = paymentsList.find((p) => p.id === e.target.value);
                    if (match) setRefMethod(match.method);
                    else setRefMethod("CASH");
                  }}
                >
                  <option value="">Cash refund (no original)</option>
                  {paymentsList.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.method} {formatInr(BigInt(p.amountPaise))}
                    </option>
                  ))}
                </select>
                <input
                  aria-label="Refund amount (₹)"
                  className={inputCls}
                  inputMode="decimal"
                  placeholder="Refund (₹)"
                  value={refAmountRupees}
                  onChange={(e) => setRefAmountRupees(e.target.value)}
                />
              </div>
              <input
                aria-label="Refund reason"
                className={inputCls}
                placeholder="Reason (required)"
                value={refReason}
                onChange={(e) => setRefReason(e.target.value)}
              />
              {needsOwnerApproval ? (
                <div className="grid grid-cols-2 gap-2 rounded border border-amber-500/40 bg-amber-500/10 p-2">
                  <input
                    aria-label="Owner approval email"
                    className={inputCls}
                    placeholder="Owner email"
                    value={approverEmail}
                    onChange={(e) => setApproverEmail(e.target.value)}
                  />
                  <input
                    aria-label="Owner approval password"
                    type="password"
                    className={inputCls}
                    placeholder="Owner password"
                    value={approverPassword}
                    onChange={(e) => setApproverPassword(e.target.value)}
                  />
                </div>
              ) : null}
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={refBusy}
                  onClick={() => void handleIssueRefund()}
                >
                  Confirm refund
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setShowRefund(false)}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </div>
      ) : null}

      {/* Invoices */}
      <div className="space-y-2 border-t border-border pt-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="font-semibold uppercase tracking-wide text-muted-foreground">Invoices</h4>
          {!activeInvoice ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={invBusy}
              onClick={() => void handleIssueInvoice()}
            >
              Issue invoice
            </Button>
          ) : null}
        </div>
        {invoicesList.length === 0 ? (
          <p className="text-muted-foreground">No invoice issued yet.</p>
        ) : (
          <ul className="space-y-1.5">
            {invoicesList.map((inv) => (
              <li key={inv.id} className="space-y-1.5 rounded border border-border p-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className={`font-mono font-semibold ${inv.status === "VOID" ? "line-through text-muted-foreground" : ""}`}
                  >
                    {inv.invoiceNumber}
                  </span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${inv.status === "VOID" ? "bg-destructive/15 text-destructive" : "bg-emerald-600/15 text-emerald-800 dark:text-emerald-300"}`}
                  >
                    {inv.status}
                  </span>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Issued {formatIstDateTime(inv.issuedAt)}
                  {inv.voidReason ? ` · Void reason: ${inv.voidReason}` : ""}
                </p>
                {inv.status === "ISSUED" && order.canVoidInvoice ? (
                  voidingInvoiceId === inv.id ? (
                    <div className="flex gap-1.5">
                      <input
                        aria-label="Void reason"
                        className={inputCls}
                        placeholder="Void reason"
                        value={voidReason}
                        onChange={(e) => setVoidReason(e.target.value)}
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={invBusy}
                        onClick={() => void handleVoidInvoice(inv.id)}
                      >
                        Confirm
                      </Button>
                    </div>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setVoidingInvoiceId(inv.id)}
                    >
                      Void invoice
                    </Button>
                  )
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
      <ReauthDialog
        open={reauthOpen}
        title="Confirm identity to issue refund"
        onClose={() => setReauthOpen(false)}
        onConfirmed={() => {
          setReauthOpen(false);
          void handleIssueRefund();
        }}
      />
    </div>
  );
}
