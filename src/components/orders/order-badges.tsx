"use client";

import { AlertTriangle, Clock } from "lucide-react";
import {
  ORDER_CHANNEL_LABELS,
  type OrderChannel,
  type OrderStatus,
  type PaymentState,
} from "@/lib/order-state";

const STATUS_STYLES: Record<OrderStatus, string> = {
  NEW: "border-primary/40 bg-primary/10 text-primary",
  ACCEPTED: "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300",
  PREPARING: "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300",
  READY: "border-emerald-600/40 bg-emerald-600/10 text-emerald-800 dark:text-emerald-300",
  DISPATCHED: "border-border bg-secondary text-secondary-foreground",
  COMPLETED: "border-border bg-secondary text-secondary-foreground",
  CANCELLED: "border-destructive/40 bg-destructive/10 text-destructive",
};

const PAYMENT_STYLES: Record<PaymentState, string> = {
  PAID: "border-emerald-600/40 bg-emerald-600/10 text-emerald-800 dark:text-emerald-300",
  PARTIAL: "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300",
  UNPAID: "border-destructive/40 bg-destructive/10 text-destructive",
};

export function ChannelBadge({ channel }: { channel: OrderChannel }) {
  return (
    <span className="inline-flex items-center rounded border border-border bg-card px-2 py-0.5 text-[11px] font-semibold tracking-wide text-foreground">
      {ORDER_CHANNEL_LABELS[channel]}
    </span>
  );
}

export function OrderStatusBadge({ status }: { status: OrderStatus }) {
  return (
    <span
      className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-semibold tracking-wide ${STATUS_STYLES[status]}`}
    >
      {status}
    </span>
  );
}

export function PaymentStateBadge({ state }: { state: PaymentState }) {
  return (
    <span
      className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-semibold tracking-wide ${PAYMENT_STYLES[state]}`}
    >
      {state}
    </span>
  );
}

export function OrderAgeBadge({
  ageMinutes,
  targetMinutes,
  isOverdue,
}: {
  ageMinutes: number;
  targetMinutes: number;
  isOverdue: boolean;
}) {
  if (isOverdue) {
    return (
      <span
        className="inline-flex items-center gap-1 rounded border border-destructive/40 bg-destructive/10 px-2 py-0.5 text-[11px] font-semibold text-destructive"
        data-testid="order-overdue-badge"
      >
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>
          {ageMinutes}m &middot; OVERDUE (target {targetMinutes}m)
        </span>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{ageMinutes}m</span>
    </span>
  );
}
