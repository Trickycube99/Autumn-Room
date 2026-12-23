"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { RefreshCw, Search, Wifi, WifiOff } from "lucide-react";
import { useConnection } from "@/components/pwa/connection-provider";
import { Button } from "@/components/ui/button";
import { formatIstTime } from "@/lib/ist";
import { formatInr } from "@/lib/money";
import {
  ORDER_CHANNEL_LABELS,
  ORDER_CHANNELS,
  ORDER_STATUSES,
  type OrderChannel,
  type OrderStatus,
} from "@/lib/order-state";
import { getSupabaseBrowserClient } from "@/lib/supabase-browser";
import type {
  OrderDetailDTO,
  OrderListItemDTO,
  OrderListResponseDTO,
} from "@/server/services/order-queries";
import { ChannelBadge, OrderAgeBadge, OrderStatusBadge, PaymentStateBadge } from "./order-badges";
import { OrderDetailPanel } from "./order-detail-panel";

type ConnectionMode = "CONNECTING" | "LIVE" | "POLLING";

const STATUS_TABS: readonly (OrderStatus | "ALL")[] = ["ALL", ...ORDER_STATUSES];
const POLL_INTERVAL_MS = 10_000;

interface OrdersQueueClientProps {
  initialData: OrderListResponseDTO;
  initialDateIst: string;
  canCreateOrder: boolean;
  initialSelectedOrderId?: string | null;
}

export function OrdersQueueClient({
  initialData,
  initialDateIst,
  canCreateOrder,
  initialSelectedOrderId = null,
}: OrdersQueueClientProps) {
  const router = useRouter();
  const { markSynced, reportOffline, registerReconnectListener } = useConnection();
  const [data, setData] = useState<OrderListResponseDTO>(initialData);
  const [statusFilter, setStatusFilter] = useState<OrderStatus | "ALL">("ALL");
  const [channelFilter, setChannelFilter] = useState<OrderChannel | "ALL">("ALL");
  const [dateFrom, setDateFrom] = useState(initialDateIst);
  const [dateTo, setDateTo] = useState(initialDateIst);
  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [connectionMode, setConnectionMode] = useState<ConnectionMode>("CONNECTING");
  const [selectedOrder, setSelectedOrder] = useState<OrderDetailDTO | null>(null);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [drawerError, setDrawerError] = useState<string | null>(null);

  const filtersRef = useRef({
    status: statusFilter,
    channel: channelFilter,
    dateFrom,
    dateTo,
    q: appliedSearch,
  });
  filtersRef.current = {
    status: statusFilter,
    channel: channelFilter,
    dateFrom,
    dateTo,
    q: appliedSearch,
  };

  const selectedOrderIdRef = useRef<string | null>(null);
  selectedOrderIdRef.current = selectedOrder?.id ?? null;

  const isFirstRenderRef = useRef(true);
  const fetchAbortRef = useRef<AbortController | null>(null);
  const refetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchOrders = useCallback(
    async (overrides?: Partial<typeof filtersRef.current>, silent = false) => {
      const f = { ...filtersRef.current, ...overrides };
      fetchAbortRef.current?.abort();
      const controller = new AbortController();
      fetchAbortRef.current = controller;

      if (typeof navigator !== "undefined" && !navigator.onLine) {
        reportOffline();
        return;
      }
      if (!silent) {
        setLoading(true);
      }
      setErrorMsg(null);

      try {
        const params = new URLSearchParams();
        if (f.status && f.status !== "ALL") params.set("status", f.status);
        if (f.channel && f.channel !== "ALL") params.set("channel", f.channel);
        if (f.dateFrom) params.set("dateFrom", f.dateFrom);
        if (f.dateTo) params.set("dateTo", f.dateTo);
        if (f.q.trim()) params.set("q", f.q.trim());

        const response = await fetch(`/api/orders?${params.toString()}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const payload = (await response.json().catch(() => null)) as
          (OrderListResponseDTO & { message?: string }) | null;

        if (!response.ok || !payload || !Array.isArray(payload.orders)) {
          setErrorMsg(payload?.message ?? "Failed to load orders.");
          return;
        }
        setData(payload);
        markSynced();
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        reportOffline();
        setErrorMsg("Unable to refresh orders. Retrying shortly.");
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [markSynced, reportOffline],
  );

  // Register immediate refresh with global ConnectionProvider on reconnect (WP-18)
  useEffect(() => {
    markSynced();
    return registerReconnectListener(() => fetchOrders(undefined, true));
  }, [markSynced, registerReconnectListener, fetchOrders]);

  const fetchOrderDetail = useCallback(async (orderId: string, silent = false) => {
    if (!silent) {
      setDrawerLoading(true);
    }
    setDrawerError(null);
    try {
      const response = await fetch(`/api/orders/${orderId}`, { cache: "no-store" });
      const payload = (await response.json().catch(() => null)) as {
        order?: OrderDetailDTO;
        message?: string;
      } | null;
      if (!response.ok || !payload?.order) {
        setDrawerError(payload?.message ?? "Could not load order details.");
        return;
      }
      setSelectedOrder(payload.order);
    } catch {
      setDrawerError("Network error while loading order details.");
    } finally {
      if (!silent) {
        setDrawerLoading(false);
      }
    }
  }, []);

  // Debounce search input (250ms)
  useEffect(() => {
    const timer = setTimeout(() => {
      setAppliedSearch(searchInput.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Refetch whenever filters change (skip initial SSR hydration)
  useEffect(() => {
    if (isFirstRenderRef.current) {
      isFirstRenderRef.current = false;
      return;
    }
    void fetchOrders();
  }, [statusFilter, channelFilter, dateFrom, dateTo, appliedSearch, fetchOrders]);

  // Open initial drawer if desktop URL included ?orderId=...
  useEffect(() => {
    if (!initialSelectedOrderId) return;
    if (typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches) {
      void fetchOrderDetail(initialSelectedOrderId);
    }
  }, [initialSelectedOrderId, fetchOrderDetail]);

  // Supabase Realtime subscription on `orders` (refetch trigger only — never uses raw WS payload)
  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase || !data.businessId) {
      setConnectionMode("POLLING");
      return;
    }

    let disposed = false;
    setConnectionMode("CONNECTING");

    const fallbackTimer = setTimeout(() => {
      if (!disposed) {
        setConnectionMode((prev) => (prev === "LIVE" ? "LIVE" : "POLLING"));
      }
    }, 4000);

    const scheduleRefetch = (changedOrderId?: string) => {
      if (refetchTimerRef.current) clearTimeout(refetchTimerRef.current);
      refetchTimerRef.current = setTimeout(() => {
        if (disposed) return;
        void fetchOrders(undefined, true);
        if (changedOrderId && selectedOrderIdRef.current === changedOrderId) {
          void fetchOrderDetail(changedOrderId, true);
        }
      }, 150);
    };

    let channel: ReturnType<typeof supabase.channel> | null = null;

    void (async () => {
      try {
        // Authenticate Realtime socket with the user's Supabase JWT so RLS
        // `orders_select_own_business` permits events for this business only (WP-19).
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (disposed) return;
        if (session?.access_token) {
          await supabase.realtime.setAuth(session.access_token);
        }
      } catch {
        // Continue; polling fallback remains active if Realtime cannot authenticate
      }
      if (disposed) return;

      channel = supabase
        .channel(`orders-queue-${data.businessId}`)
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "orders",
            filter: `business_id=eq.${data.businessId}`,
          },
          (payload) => {
            const newId =
              payload.new && typeof payload.new === "object" && "id" in payload.new
                ? String((payload.new as { id?: unknown }).id ?? "")
                : undefined;
            scheduleRefetch(newId || undefined);
          },
        )
        .subscribe((status) => {
          if (disposed) return;
          if (status === "SUBSCRIBED") {
            clearTimeout(fallbackTimer);
            setConnectionMode("LIVE");
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
            clearTimeout(fallbackTimer);
            setConnectionMode("POLLING");
          }
        });
    })();

    return () => {
      disposed = true;
      clearTimeout(fallbackTimer);
      if (refetchTimerRef.current) clearTimeout(refetchTimerRef.current);
      if (channel) {
        void supabase.removeChannel(channel);
      }
    };
  }, [data.businessId, fetchOrders, fetchOrderDetail]);

  // 10-second polling fallback whenever Realtime is not LIVE
  useEffect(() => {
    if (connectionMode === "LIVE") return;
    const interval = setInterval(() => {
      void fetchOrders(undefined, true);
      if (selectedOrderIdRef.current) {
        void fetchOrderDetail(selectedOrderIdRef.current, true);
      }
    }, POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [connectionMode, fetchOrders, fetchOrderDetail]);

  function handleSelectOrder(order: OrderListItemDTO) {
    if (typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches) {
      void fetchOrderDetail(order.id);
      const url = new URL(window.location.href);
      url.searchParams.set("orderId", order.id);
      window.history.replaceState({}, "", url.toString());
    } else {
      router.push(`/orders/${order.id}`);
    }
  }

  function handleCloseDrawer() {
    setSelectedOrder(null);
    setDrawerError(null);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.delete("orderId");
      window.history.replaceState({}, "", url.toString());
    }
  }

  function handleOrderUpdated(updated: OrderDetailDTO) {
    setSelectedOrder(updated);
    void fetchOrders(undefined, true);
  }

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-7xl flex-col gap-5 px-4 py-6 sm:px-6">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Link href="/" className="hover:underline">
              Home
            </Link>
            <span>/</span>
            <span className="font-medium text-foreground">Orders</span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Unified Order Queue</h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            data-testid="connection-status"
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${
              connectionMode === "LIVE"
                ? "border-emerald-600/40 bg-emerald-600/10 text-emerald-800 dark:text-emerald-300"
                : connectionMode === "POLLING"
                  ? "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300"
                  : "border-border bg-secondary text-secondary-foreground"
            }`}
          >
            {connectionMode === "LIVE" ? (
              <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>
              {connectionMode === "LIVE"
                ? "Live"
                : connectionMode === "POLLING"
                  ? "Polling (10s)"
                  : "Connecting..."}
            </span>
          </span>

          <span className="text-xs text-muted-foreground" data-testid="last-synced">
            Synced {formatIstTime(data.syncedAt)}
          </span>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void fetchOrders()}
            disabled={loading}
          >
            <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>

          {canCreateOrder ? (
            <Button asChild size="sm">
              <Link href="/orders/new">New order</Link>
            </Button>
          ) : null}
        </div>
      </header>

      {/* Filters */}
      <section
        aria-label="Order filters"
        className="grid grid-cols-1 gap-3 rounded-md border border-border bg-card p-3 sm:grid-cols-2 lg:grid-cols-5"
      >
        <div className="sm:col-span-2 lg:col-span-2">
          <label htmlFor="order-search" className="mb-1 block text-xs font-medium">
            Search
          </label>
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground"
              aria-hidden="true"
            />
            <input
              id="order-search"
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={
                data.canViewContact
                  ? "Order #, name, phone, or aggregator ref"
                  : "Order #, name, or aggregator ref"
              }
              className="w-full rounded-md border border-input bg-background py-1.5 pl-8 pr-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>
        </div>

        <div>
          <label htmlFor="channel-filter" className="mb-1 block text-xs font-medium">
            Channel
          </label>
          <select
            id="channel-filter"
            value={channelFilter}
            onChange={(e) => setChannelFilter(e.target.value as OrderChannel | "ALL")}
            className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
          >
            <option value="ALL">All channels</option>
            {ORDER_CHANNELS.map((ch) => (
              <option key={ch} value={ch}>
                {ORDER_CHANNEL_LABELS[ch]}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="date-from" className="mb-1 block text-xs font-medium">
            From (IST)
          </label>
          <input
            id="date-from"
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </div>

        <div>
          <label htmlFor="date-to" className="mb-1 block text-xs font-medium">
            To (IST)
          </label>
          <div className="flex gap-1.5">
            <input
              id="date-to"
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="min-w-0 flex-1 rounded-md border border-input bg-background px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            />
            {dateFrom || dateTo ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setDateFrom("");
                  setDateTo("");
                }}
              >
                All
              </Button>
            ) : null}
          </div>
        </div>
      </section>

      {/* Status Tabs (ORD-09 exact counts) */}
      <nav aria-label="Order status tabs" className="overflow-x-auto pb-1">
        <div className="flex min-w-max gap-1.5" role="tablist">
          {STATUS_TABS.map((tab) => {
            const active = statusFilter === tab;
            const count = data.statusCounts[tab] ?? 0;
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`status-tab-${tab}`}
                onClick={() => setStatusFilter(tab)}
                className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring ${
                  active
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-card text-foreground hover:bg-secondary"
                }`}
              >
                <span>{tab}</span>
                <span
                  data-testid={`status-tab-count-${tab}`}
                  className={`rounded-full px-1.5 py-0.5 font-mono text-[11px] ${
                    active
                      ? "bg-primary-foreground/20 text-primary-foreground"
                      : "bg-secondary text-secondary-foreground"
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {errorMsg ? (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {errorMsg}
        </p>
      ) : null}

      {/* Main Content: List + optional Desktop Drawer */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <section
          aria-label="Orders list"
          className={`min-w-0 space-y-2.5 ${selectedOrder || drawerLoading ? "lg:col-span-7" : "lg:col-span-12"}`}
        >
          {data.orders.length === 0 ? (
            <div className="rounded-md border border-dashed border-border bg-card p-8 text-center text-sm text-muted-foreground">
              No orders match the current filters.
            </div>
          ) : (
            <ul className="space-y-2.5" data-testid="orders-list">
              {data.orders.map((order) => {
                const isCancelled = order.status === "CANCELLED";
                const isSelected = selectedOrder?.id === order.id;
                return (
                  <li key={order.id}>
                    <button
                      type="button"
                      data-testid={`order-card-${order.orderNumber}`}
                      onClick={() => handleSelectOrder(order)}
                      className={`w-full rounded-md border p-3.5 text-left transition-colors focus:outline-none focus:ring-2 focus:ring-ring ${
                        isSelected
                          ? "border-primary bg-primary/5"
                          : order.isOverdue
                            ? "border-destructive/50 bg-destructive/5 hover:bg-destructive/10"
                            : "border-border bg-card hover:bg-secondary/40"
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`font-mono text-base font-bold ${
                              isCancelled ? "line-through text-muted-foreground" : "text-foreground"
                            }`}
                          >
                            {order.orderNumber}
                          </span>
                          {order.aggregatorRef ? (
                            <span
                              data-testid={`order-agg-ref-${order.orderNumber}`}
                              className="inline-flex items-center rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11px] font-medium text-secondary-foreground"
                            >
                              {order.aggregatorRef}
                            </span>
                          ) : null}
                          <ChannelBadge channel={order.channel} />
                          <OrderStatusBadge status={order.status} />
                          {order.paymentState ? (
                            <PaymentStateBadge state={order.paymentState} />
                          ) : null}
                        </div>
                        <OrderAgeBadge
                          ageMinutes={order.ageMinutes}
                          targetMinutes={order.targetMinutes}
                          isOverdue={order.isOverdue}
                        />
                      </div>

                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <span className="font-medium text-foreground">
                            {order.customerName ?? "Guest"}
                          </span>
                          {order.customerPhone ? (
                            <span className="font-mono">{order.customerPhone}</span>
                          ) : null}
                          <span>
                            {order.itemCount} {order.itemCount === 1 ? "item" : "items"}
                          </span>
                          <span>{order.fulfilment}</span>
                        </div>
                        {order.totalPaise !== undefined ? (
                          <span
                            className="font-mono text-sm font-semibold text-foreground"
                            data-testid={`order-total-${order.orderNumber}`}
                          >
                            {formatInr(BigInt(order.totalPaise))}
                          </span>
                        ) : null}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Desktop Order Detail Drawer */}
        {selectedOrder || drawerLoading || drawerError ? (
          <aside
            aria-label="Order detail drawer"
            data-testid="order-detail-drawer"
            className="hidden min-w-0 rounded-md border border-border bg-card p-5 lg:sticky lg:top-4 lg:col-span-5 lg:block lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto"
          >
            {drawerLoading && !selectedOrder ? (
              <p className="text-sm text-muted-foreground">Loading order details...</p>
            ) : drawerError ? (
              <p role="alert" className="text-sm text-destructive">
                {drawerError}
              </p>
            ) : selectedOrder ? (
              <OrderDetailPanel
                order={selectedOrder}
                onOrderUpdated={handleOrderUpdated}
                onClose={handleCloseDrawer}
                showCloseButton
              />
            ) : null}
          </aside>
        ) : null}
      </div>
    </div>
  );
}
