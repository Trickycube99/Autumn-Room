"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { MapPin, Phone, RefreshCw } from "lucide-react";
import {
  ChannelBadge,
  OrderStatusBadge,
  PaymentStateBadge,
} from "@/components/orders/order-badges";
import { Button } from "@/components/ui/button";
import { formatIstTime } from "@/lib/ist";
import { getSupabaseBrowserClient } from "@/lib/supabase-browser";
import type { DispatchOrderDTO, DispatchOrdersResponseDTO } from "@/server/services/dispatch";

const POLL_INTERVAL_MS = 5_000;

export function DispatchClient({ initialData }: { initialData: DispatchOrdersResponseDTO }) {
  const [data, setData] = useState<DispatchOrdersResponseDTO>(initialData);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmingOrderId, setConfirmingOrderId] = useState<string | null>(null);
  const [overrideReason, setOverrideReason] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fetchOrders = useCallback(async () => {
    try {
      const response = await fetch("/api/dispatch/orders", { cache: "no-store" });
      if (!response.ok) return;
      const payload = (await response.json()) as DispatchOrdersResponseDTO;
      setData(payload);
    } catch {
      // Ignore transient network error; next poll retries
    }
  }, []);

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    const poll = window.setInterval(() => void fetchOrders(), POLL_INTERVAL_MS);
    if (!supabase || !data.businessId) {
      return () => window.clearInterval(poll);
    }
    const channel = supabase
      .channel(`dispatch-${data.businessId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "orders",
          filter: `business_id=eq.${data.businessId}`,
        },
        () => void fetchOrders(),
      )
      .subscribe();

    return () => {
      window.clearInterval(poll);
      void supabase.removeChannel(channel);
    };
  }, [data.businessId, fetchOrders]);

  async function transition(
    order: DispatchOrderDTO,
    to: "DISPATCHED" | "COMPLETED",
    extra?: { managerConfirmed?: boolean; reason?: string },
  ) {
    setBusyId(order.id);
    setErrorMsg(null);
    try {
      const response = await fetch(`/api/orders/${order.id}/transition`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to,
          expectedVersion: order.version,
          reason: extra?.reason ?? null,
          managerConfirmed: extra?.managerConfirmed ?? false,
        }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { message?: string } | null;
        setErrorMsg(body?.message ?? "Could not update order.");
        return;
      }
      setConfirmingOrderId(null);
      setOverrideReason("");
      await fetchOrders();
    } catch {
      setErrorMsg("Network error while updating order.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-2xl flex-col gap-4 px-4 py-5">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
        <div className="space-y-0.5">
          <Link href="/" className="text-xs text-muted-foreground hover:underline">
            &larr; Home
          </Link>
          <h1 className="text-xl font-bold tracking-tight sm:text-2xl">Dispatch Queue</h1>
          <p className="text-xs text-muted-foreground">Synced {formatIstTime(data.syncedAt)}</p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => void fetchOrders()}>
          <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
          Refresh
        </Button>
      </header>

      {errorMsg ? (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {errorMsg}
        </p>
      ) : null}

      {data.orders.length === 0 ? (
        <div className="rounded-md border border-dashed border-border bg-card p-8 text-center text-sm text-muted-foreground">
          No orders ready for dispatch right now.
        </div>
      ) : (
        <ul className="space-y-3" data-testid="dispatch-list">
          {data.orders.map((order) => {
            const isDelivery = order.fulfilment === "DELIVERY";
            const isPaid = order.paymentState === "PAID";
            const isConfirming = confirmingOrderId === order.id;

            return (
              <li
                key={order.id}
                data-testid={`dispatch-card-${order.orderNumber}`}
                className="space-y-3 rounded-lg border border-border bg-card p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-lg font-bold">{order.orderNumber}</span>
                    <ChannelBadge channel={order.channel} />
                    <OrderStatusBadge status={order.status} />
                  </div>
                  <PaymentStateBadge state={order.paymentState} />
                </div>

                <div className="space-y-1 text-sm">
                  <p className="font-medium">
                    {order.customerName ?? "Guest"} &middot;{" "}
                    <span className="text-muted-foreground">
                      {order.fulfilment} &middot; {order.itemCount}{" "}
                      {order.itemCount === 1 ? "item" : "items"}
                    </span>
                  </p>
                  {order.aggregatorRef ? (
                    <p className="font-mono text-xs text-muted-foreground">
                      Ref: {order.aggregatorRef}
                    </p>
                  ) : null}

                  {isDelivery ? (
                    <div className="space-y-1 rounded bg-secondary/50 p-2.5 text-xs">
                      {order.customerPhone ? (
                        <p className="flex items-center gap-1.5 font-mono">
                          <Phone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <a href={`tel:${order.customerPhone}`} className="underline">
                            {order.customerPhone}
                          </a>
                        </p>
                      ) : null}
                      {order.deliveryAddress || order.deliveryAreaName ? (
                        <p className="flex items-start gap-1.5">
                          <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>
                            {order.deliveryAddress ?? order.deliveryAreaName}
                            {order.deliveryAddress && order.deliveryAreaName
                              ? ` (${order.deliveryAreaName})`
                              : ""}
                          </span>
                        </p>
                      ) : null}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      Pickup order — customer contact hidden.
                    </p>
                  )}
                </div>

                <div className="space-y-2">
                  {order.status === "READY" ? (
                    <Button
                      type="button"
                      className="min-h-12 w-full text-base font-semibold"
                      disabled={busyId === order.id}
                      onClick={() => void transition(order, "DISPATCHED")}
                    >
                      Dispatched / Picked up
                    </Button>
                  ) : isPaid ? (
                    <Button
                      type="button"
                      className="min-h-12 w-full text-base font-semibold"
                      disabled={busyId === order.id}
                      onClick={() => void transition(order, "COMPLETED")}
                    >
                      Complete order
                    </Button>
                  ) : data.canOverrideUnpaidCompletion ? (
                    isConfirming ? (
                      <div className="space-y-2 rounded-md border border-amber-500/50 bg-amber-500/10 p-3">
                        <label
                          htmlFor={`override-${order.id}`}
                          className="block text-xs font-semibold"
                        >
                          Manager override reason (payment state: {order.paymentState})
                        </label>
                        <textarea
                          id={`override-${order.id}`}
                          rows={2}
                          value={overrideReason}
                          onChange={(e) => setOverrideReason(e.target.value)}
                          placeholder="Reason for completing unpaid order..."
                          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                        />
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            className="min-h-12 flex-1"
                            disabled={busyId === order.id}
                            onClick={() => {
                              if (!overrideReason.trim()) {
                                setErrorMsg("Enter a reason to override unpaid completion.");
                                return;
                              }
                              void transition(order, "COMPLETED", {
                                managerConfirmed: true,
                                reason: overrideReason.trim(),
                              });
                            }}
                          >
                            Confirm completion
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            className="min-h-12"
                            onClick={() => {
                              setConfirmingOrderId(null);
                              setOverrideReason("");
                            }}
                          >
                            Cancel
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-12 w-full border-amber-600/50 text-base font-semibold"
                        onClick={() => {
                          setConfirmingOrderId(order.id);
                          setOverrideReason("");
                          setErrorMsg(null);
                        }}
                      >
                        Complete (manager confirmation required)
                      </Button>
                    )
                  ) : (
                    <p className="rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-center text-xs font-medium text-amber-900 dark:text-amber-200">
                      Order is {order.paymentState}. Manager confirmation required to complete.
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
