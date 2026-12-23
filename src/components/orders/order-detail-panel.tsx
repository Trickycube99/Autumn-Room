"use client";

import Link from "next/link";
import { useState } from "react";
import { Printer, X } from "lucide-react";
import { ReauthDialog } from "@/components/auth/reauth-dialog";
import { Button } from "@/components/ui/button";
import { formatIstDateTime } from "@/lib/ist";
import { formatBpsPercent, formatInr } from "@/lib/money";
import type { AllowedOrderAction } from "@/lib/order-state";
import type { OrderDetailDTO } from "@/server/services/order-queries";
import { ChannelBadge, OrderAgeBadge, OrderStatusBadge, PaymentStateBadge } from "./order-badges";
import { OrderBillingPanel } from "./order-billing-panel";

interface OrderDetailPanelProps {
  order: OrderDetailDTO;
  onOrderUpdated?: (updated: OrderDetailDTO) => void;
  onClose?: () => void;
  showCloseButton?: boolean;
}

export function OrderDetailPanel({
  order,
  onOrderUpdated,
  onClose,
  showCloseButton = false,
}: OrderDetailPanelProps) {
  const [pendingAction, setPendingAction] = useState<AllowedOrderAction | null>(null);
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [reauthPending, setReauthPending] = useState<{
    action: AllowedOrderAction;
    reasonText: string | null;
  } | null>(null);

  async function executeTransition(action: AllowedOrderAction, reasonText: string | null) {
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const response = await fetch(`/api/orders/${order.id}/transition`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to: action.to,
          reason: reasonText,
          expectedVersion: order.version,
        }),
      });
      const payload = (await response.json().catch(() => null)) as {
        order?: OrderDetailDTO;
        code?: string;
        message?: string;
      } | null;

      if (response.status === 403 && payload?.code === "REAUTH_REQUIRED") {
        setReauthPending({ action, reasonText });
        setErrorMsg("Please re-enter your password to cancel an order after preparation.");
        return;
      }

      if (!response.ok || !payload?.order) {
        setErrorMsg(payload?.message ?? "Could not update order status.");
        return;
      }

      setPendingAction(null);
      setReason("");
      onOrderUpdated?.(payload.order);
    } catch {
      setErrorMsg("Network error while updating order status.");
    } finally {
      setSubmitting(false);
    }
  }

  function handleActionClick(action: AllowedOrderAction) {
    setErrorMsg(null);
    if (action.requiresReason) {
      setPendingAction(action);
      setReason("");
      return;
    }
    void executeTransition(action, null);
  }

  function handleConfirmReason() {
    if (!pendingAction) return;
    const trimmed = reason.trim();
    if (!trimmed) {
      setErrorMsg("Enter a reason before confirming this action.");
      return;
    }
    void executeTransition(pendingAction, trimmed);
  }

  const isCancelled = order.status === "CANCELLED";

  return (
    <div className="flex flex-col gap-5" data-testid="order-detail-panel">
      {/* Header */}
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2
              className={`text-2xl font-bold tracking-tight ${isCancelled ? "line-through text-muted-foreground" : ""}`}
            >
              {order.orderNumber}
            </h2>
            <ChannelBadge channel={order.channel} />
            <OrderStatusBadge status={order.status} />
            {order.paymentState ? <PaymentStateBadge state={order.paymentState} /> : null}
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
            <span>{order.fulfilment}</span>
            <span>&middot;</span>
            <span>{formatIstDateTime(order.receivedAt)}</span>
            <OrderAgeBadge
              ageMinutes={order.ageMinutes}
              targetMinutes={order.targetMinutes}
              isOverdue={order.isOverdue}
            />
          </div>
          {order.aggregatorRef ? (
            <p className="text-xs text-muted-foreground">
              Aggregator ref:{" "}
              <span className="font-mono font-medium text-foreground">{order.aggregatorRef}</span>
            </p>
          ) : null}
        </div>
        {showCloseButton && onClose ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onClose}
            aria-label="Close order details"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        ) : null}
      </header>

      {/* Print actions (WP-11) */}
      <div className="flex flex-wrap gap-2">
        {order.canViewFinancial ? (
          <Button asChild size="sm" variant="outline">
            <Link href={`/print/receipt/${order.id}`} data-testid="detail-print-receipt">
              <Printer className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              Print receipt
            </Link>
          </Button>
        ) : null}
        {order.canPrintKitchen ? (
          <Button asChild size="sm" variant="outline">
            <Link href={`/print/kitchen/${order.id}`} data-testid="detail-print-kitchen">
              <Printer className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              Print kitchen ticket
            </Link>
          </Button>
        ) : null}
      </div>

      {/* Actions */}
      {order.allowedActions.length > 0 ? (
        <section aria-label="Order status actions" className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {order.allowedActions.map((action) => (
              <Button
                key={action.to}
                type="button"
                variant={action.isDestructive ? "outline" : "default"}
                className={
                  action.isDestructive
                    ? "border-destructive/50 text-destructive hover:bg-destructive/10"
                    : undefined
                }
                size="sm"
                disabled={submitting}
                onClick={() => handleActionClick(action)}
              >
                {action.label}
              </Button>
            ))}
          </div>

          {pendingAction ? (
            <div className="space-y-2 rounded-md border border-border bg-secondary/40 p-3">
              <label
                htmlFor={`reason-${order.id}`}
                className="block text-xs font-semibold text-foreground"
              >
                Reason required for: {pendingAction.label}
              </label>
              <textarea
                id={`reason-${order.id}`}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                rows={2}
                placeholder="Enter reason..."
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              />
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={pendingAction.isDestructive ? "outline" : "default"}
                  className={
                    pendingAction.isDestructive
                      ? "border-destructive/50 text-destructive hover:bg-destructive/10"
                      : undefined
                  }
                  disabled={submitting}
                  onClick={handleConfirmReason}
                >
                  Confirm {pendingAction.label}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={submitting}
                  onClick={() => {
                    setPendingAction(null);
                    setReason("");
                    setErrorMsg(null);
                  }}
                >
                  Back
                </Button>
              </div>
            </div>
          ) : null}

          {errorMsg ? (
            <p role="alert" className="text-xs font-medium text-destructive">
              {errorMsg}
            </p>
          ) : null}
        </section>
      ) : null}

      {/* Customer contact (role-gated server-side) */}
      <section className="space-y-1.5 rounded-md border border-border bg-card p-3">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Customer & Fulfilment
        </h3>
        <p className="text-sm font-medium">{order.customerName ?? "Guest"}</p>
        {order.canViewContact ? (
          <div className="space-y-1 text-xs text-muted-foreground">
            {order.customerPhone ? (
              <p>
                Phone:{" "}
                <span className="font-mono text-foreground" data-testid="detail-customer-phone">
                  {order.customerPhone}
                </span>
                {order.phoneMasked ? <span className="ml-1">(masked)</span> : null}
              </p>
            ) : null}
            {order.fulfilment === "DELIVERY" ? (
              <p>
                Address:{" "}
                <span className="text-foreground">
                  {order.deliveryAddress ?? order.deliveryAreaName ?? "—"}
                </span>
                {order.deliveryAddress && order.deliveryAreaName
                  ? ` (${order.deliveryAreaName})`
                  : ""}
                {order.addressMasked ? <span className="ml-1">(masked)</span> : null}
              </p>
            ) : null}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Contact details restricted for your role.</p>
        )}
        {order.notes ? (
          <p className="mt-2 rounded bg-secondary/50 px-2.5 py-1.5 text-xs text-foreground">
            <span className="font-semibold">Notes:</span> {order.notes}
          </p>
        ) : null}
      </section>

      {/* Items */}
      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Items ({order.itemCount})
        </h3>
        <ul className="divide-y divide-border rounded-md border border-border bg-card">
          {order.items.map((item) => (
            <li key={item.id} className="space-y-1 p-3 text-sm">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium">
                    <span className="mr-1.5 font-mono font-bold">{item.quantity}×</span>
                    {item.productName}
                    {item.variantName ? (
                      <span className="ml-1 text-xs font-normal text-muted-foreground">
                        ({item.variantName})
                      </span>
                    ) : null}
                  </p>
                  {item.station ? (
                    <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
                      Station: {item.station} &middot; {item.itemStatus}
                    </p>
                  ) : null}
                </div>
                {order.canViewFinancial && item.lineSubtotalPaise !== undefined ? (
                  <span className="shrink-0 font-mono text-sm font-medium">
                    {formatInr(BigInt(item.lineSubtotalPaise))}
                  </span>
                ) : null}
              </div>

              {item.modifiers.length > 0 ? (
                <ul className="ml-5 space-y-0.5 text-xs text-muted-foreground">
                  {item.modifiers.map((mod) => (
                    <li key={mod.id} className="flex items-center justify-between gap-2">
                      <span>
                        <span className="font-semibold text-foreground">{mod.kind}:</span>{" "}
                        {mod.name}
                        {mod.quantity > 1 ? ` ×${mod.quantity}` : ""}
                      </span>
                      {order.canViewFinancial &&
                      mod.priceDeltaPaise !== undefined &&
                      BigInt(mod.priceDeltaPaise) !== 0n ? (
                        <span className="font-mono">+{formatInr(BigInt(mod.priceDeltaPaise))}</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}

              {item.notes ? (
                <p className="ml-5 text-xs italic text-muted-foreground">Note: {item.notes}</p>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      {/* Financials — rendered ONLY when server returns `order.view_financial` fields */}
      {order.canViewFinancial && order.totalPaise !== undefined ? (
        <section
          className="space-y-2 rounded-md border border-border bg-card p-3 text-sm"
          data-testid="detail-financials"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Totals & Payment
            </h3>
            {order.paymentState ? <PaymentStateBadge state={order.paymentState} /> : null}
          </div>
          <dl className="space-y-1 text-xs">
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Subtotal</dt>
              <dd className="font-mono">{formatInr(BigInt(order.subtotalPaise ?? "0"))}</dd>
            </div>
            {BigInt(order.discountPaise ?? "0") > 0n ? (
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Discount</dt>
                <dd className="font-mono">-{formatInr(BigInt(order.discountPaise ?? "0"))}</dd>
              </div>
            ) : null}
            {BigInt(order.deliveryFeePaise ?? "0") > 0n ? (
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Delivery fee</dt>
                <dd className="font-mono">{formatInr(BigInt(order.deliveryFeePaise ?? "0"))}</dd>
              </div>
            ) : null}
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Tax</dt>
              <dd className="font-mono">{formatInr(BigInt(order.taxPaise ?? "0"))}</dd>
            </div>
            <div className="flex justify-between border-t border-border pt-1.5 text-sm font-semibold">
              <dt>Total</dt>
              <dd className="font-mono">{formatInr(BigInt(order.totalPaise))}</dd>
            </div>
            {(order.channel === "ZOMATO" || order.channel === "SWIGGY") && (
              <>
                {order.aggregatorReportedTotalPaise ? (
                  <div className="flex justify-between pt-1">
                    <dt className="text-muted-foreground">Aggregator reported total</dt>
                    <dd className="font-mono">
                      {formatInr(BigInt(order.aggregatorReportedTotalPaise))}
                    </dd>
                  </div>
                ) : null}
                {order.commissionPaise ? (
                  <div className="flex justify-between">
                    <dt className="text-muted-foreground">
                      Commission
                      {order.commissionBps !== null && order.commissionBps !== undefined
                        ? ` (${formatBpsPercent(order.commissionBps)})`
                        : ""}
                    </dt>
                    <dd className="font-mono" data-testid="detail-aggregator-commission">
                      {formatInr(BigInt(order.commissionPaise))}
                    </dd>
                  </div>
                ) : null}
                {order.settlementStatus ? (
                  <div className="flex justify-between">
                    <dt className="text-muted-foreground">Settlement status</dt>
                    <dd className="font-semibold">{order.settlementStatus}</dd>
                  </div>
                ) : null}
              </>
            )}
          </dl>
          <OrderBillingPanel order={order} onOrderUpdated={onOrderUpdated} />
        </section>
      ) : null}

      {/* Status Timeline */}
      <section className="space-y-2" data-testid="detail-timeline">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Status Timeline
        </h3>
        <ol className="space-y-2 border-l-2 border-border pl-4">
          {order.timeline.map((event) => (
            <li key={event.id} className="space-y-0.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <OrderStatusBadge status={event.toStatus} />
                <span className="font-medium text-foreground">{event.changedByName}</span>
                <span className="text-muted-foreground">{formatIstDateTime(event.createdAt)}</span>
              </div>
              {event.fromStatus ? (
                <p className="text-muted-foreground">From {event.fromStatus}</p>
              ) : (
                <p className="text-muted-foreground">Order received</p>
              )}
              {event.reason ? (
                <p className="text-foreground">
                  <span className="font-semibold">Reason:</span> {event.reason}
                </p>
              ) : null}
            </li>
          ))}
        </ol>
      </section>

      {/* Audit History (only for roles with `audit.view`) */}
      {order.canViewAudit && order.auditHistory ? (
        <section className="space-y-2" data-testid="detail-audit">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Audit History
          </h3>
          {order.auditHistory.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No audit events recorded for this order.
            </p>
          ) : (
            <ul className="space-y-2 rounded-md border border-border bg-card p-3 text-xs">
              {order.auditHistory.map((entry) => (
                <li
                  key={entry.id}
                  className="space-y-0.5 border-b border-border pb-2 last:border-b-0 last:pb-0"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-foreground">{entry.action}</span>
                    <span className="text-muted-foreground">
                      {formatIstDateTime(entry.createdAt)}
                    </span>
                  </div>
                  <p className="text-muted-foreground">
                    Actor: {entry.actorName ?? "System"}
                    {entry.reason ? ` · Reason: ${entry.reason}` : ""}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
      <ReauthDialog
        open={reauthPending !== null}
        title="Confirm identity for post-prep cancellation"
        onClose={() => setReauthPending(null)}
        onConfirmed={() => {
          const retry = reauthPending;
          setReauthPending(null);
          if (retry) {
            void executeTransition(retry.action, retry.reasonText);
          }
        }}
      />
    </div>
  );
}
