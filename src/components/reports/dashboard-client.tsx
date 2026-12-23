"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatIstDateTime } from "@/lib/ist";
import { formatInr } from "@/lib/money";
import { formatQtyDisplay } from "@/lib/quantity";

interface DashboardPayload {
  todayIst: string;
  kpis: {
    ordersToday: number;
    cancelledToday: number;
    ordersInKitchen: number;
    lowStockCount: number;
    grossSalesTodayPaise?: string;
  };
  hourlyVolume: Array<{ hour: number; label: string; count: number }>;
  needsAttention: {
    lowStock: Array<{
      ingredientId: string;
      sku: string;
      name: string;
      onHandBase: string;
      baseUnit: string;
      stockStatus: string;
    }>;
    overdueOrders: Array<{
      orderId: string;
      orderNumber: string;
      status: string;
      ageMinutes: number;
      targetMinutes: number;
    }>;
    pendingPurchaseOrders: Array<{
      poId: string;
      poNumber: string;
      status: string;
      supplierName: string;
    }>;
    refundsAwaitingApproval: number;
  };
  recentOrders: Array<{
    id: string;
    orderNumber: string;
    channel: string;
    status: string;
    receivedAt: string;
    totalPaise?: string;
  }>;
}

export function DashboardClient({ canViewFinancial }: { canViewFinancial: boolean }) {
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/dashboard")
      .then(async (res) => {
        const json = (await res.json()) as DashboardPayload & { message?: string };
        if (!res.ok) throw new Error(json.message ?? "Could not load dashboard.");
        if (active) setData(json);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "Network error.");
      });
    return () => {
      active = false;
    };
  }, []);

  if (error) {
    return (
      <main className="mx-auto max-w-6xl px-4 py-8">
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 p-4 text-sm text-red-900"
        >
          {error}
        </div>
      </main>
    );
  }

  if (!data) {
    return (
      <main className="mx-auto max-w-6xl px-4 py-8 text-sm text-muted-foreground">
        Loading dashboard…
      </main>
    );
  }

  const maxHourCount = Math.max(1, ...data.hourlyVolume.map((h) => h.count));

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-7xl flex-col gap-6 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-primary">Overview</p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Kitchen Dashboard ({data.todayIst} IST)
          </h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="secondary">
            <Link href="/reports">Reports &amp; Exports</Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/">Home</Link>
          </Button>
        </div>
      </header>

      <section
        aria-label="Key performance indicators"
        className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
      >
        <Link
          href={`/orders?date=${data.todayIst}`}
          data-testid="kpi-orders-today"
          className="rounded-md border border-border bg-card p-4 transition-colors hover:border-primary"
        >
          <p className="text-xs font-medium text-muted-foreground">Orders today</p>
          <p className="mt-1 text-3xl font-semibold tabular-nums">{data.kpis.ordersToday}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {data.kpis.cancelledToday} cancelled · View orders →
          </p>
        </Link>

        {canViewFinancial && data.kpis.grossSalesTodayPaise !== undefined ? (
          <Link
            href="/reports?preset=today"
            data-testid="kpi-gross-sales"
            className="rounded-md border border-border bg-card p-4 transition-colors hover:border-primary"
          >
            <p className="text-xs font-medium text-muted-foreground">Gross sales today</p>
            <p className="mt-1 text-3xl font-semibold tabular-nums">
              {formatInr(BigInt(data.kpis.grossSalesTodayPaise))}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">Excl. cancelled · View sales →</p>
          </Link>
        ) : (
          <div className="rounded-md border border-border bg-card p-4">
            <p className="text-xs font-medium text-muted-foreground">Gross sales today</p>
            <p className="mt-1 text-sm text-muted-foreground">Restricted (financial permission)</p>
          </div>
        )}

        <Link
          href="/orders?status=PREPARING"
          data-testid="kpi-in-kitchen"
          className="rounded-md border border-border bg-card p-4 transition-colors hover:border-primary"
        >
          <p className="text-xs font-medium text-muted-foreground">Orders in kitchen</p>
          <p className="mt-1 text-3xl font-semibold tabular-nums">{data.kpis.ordersInKitchen}</p>
          <p className="mt-1 text-xs text-muted-foreground">NEW / ACCEPTED / PREPARING →</p>
        </Link>

        <Link
          href="/purchasing"
          data-testid="kpi-low-stock"
          className="rounded-md border border-border bg-card p-4 transition-colors hover:border-primary"
        >
          <p className="text-xs font-medium text-muted-foreground">Low stock alerts</p>
          <p className="mt-1 text-3xl font-semibold tabular-nums">{data.kpis.lowStockCount}</p>
          <p className="mt-1 text-xs text-muted-foreground">OUT / LOW items · Purchasing →</p>
        </Link>
      </section>

      <section
        aria-label="Order volume by hour IST"
        className="rounded-md border border-border bg-card p-4"
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Order volume by hour (IST)</h2>
          <span className="text-xs text-muted-foreground">Peak: {maxHourCount} orders/hr</span>
        </div>
        <div className="w-full overflow-x-auto">
          <svg
            viewBox="0 0 720 160"
            role="img"
            aria-label="Bar chart of order counts by IST hour"
            className="h-40 w-full min-w-[300px]"
          >
            {data.hourlyVolume.map((h, idx) => {
              const barWidth = 22;
              const gap = 8;
              const x = idx * (barWidth + gap) + 4;
              const maxBarHeight = 115;
              const height =
                h.count === 0
                  ? 2
                  : Math.max(6, Math.round((h.count / maxHourCount) * maxBarHeight));
              const y = 128 - height;
              return (
                <g key={h.hour}>
                  <rect
                    x={x}
                    y={y}
                    width={barWidth}
                    height={height}
                    rx={3}
                    fill={h.count > 0 ? "#9a3412" : "#e5e7eb"}
                  >
                    <title>
                      {h.label} IST: {h.count} order{h.count === 1 ? "" : "s"}
                    </title>
                  </rect>
                  {idx % 3 === 0 ? (
                    <text
                      x={x + barWidth / 2}
                      y={148}
                      textAnchor="middle"
                      fontSize="10"
                      fill="#52525b"
                    >
                      {String(h.hour).padStart(2, "0")}
                    </text>
                  ) : null}
                </g>
              );
            })}
          </svg>
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <section
          aria-label="Needs attention"
          className="space-y-3 rounded-md border border-border bg-card p-4"
        >
          <h2 className="text-sm font-semibold">Needs attention</h2>
          <div className="space-y-3 text-xs">
            <div>
              <p className="font-semibold text-muted-foreground">
                Low stock ({data.needsAttention.lowStock.length})
              </p>
              {data.needsAttention.lowStock.length === 0 ? (
                <p className="text-muted-foreground">None</p>
              ) : (
                <ul className="mt-1 space-y-1">
                  {data.needsAttention.lowStock.map((i) => (
                    <li key={i.ingredientId} className="flex justify-between gap-2">
                      <span>{i.name}</span>
                      <span className="font-medium">
                        {i.stockStatus} ({formatQtyDisplay(i.onHandBase)} {i.baseUnit})
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <p className="font-semibold text-muted-foreground">
                Orders past target ({data.needsAttention.overdueOrders.length})
              </p>
              {data.needsAttention.overdueOrders.length === 0 ? (
                <p className="text-muted-foreground">None</p>
              ) : (
                <ul className="mt-1 space-y-1">
                  {data.needsAttention.overdueOrders.map((o) => (
                    <li key={o.orderId} className="flex justify-between gap-2">
                      <Link href={`/orders/${o.orderId}`} className="font-mono underline">
                        {o.orderNumber}
                      </Link>
                      <span className="font-semibold text-red-700">
                        Overdue ({o.ageMinutes}m / {o.targetMinutes}m)
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <p className="font-semibold text-muted-foreground">
                Pending purchase orders ({data.needsAttention.pendingPurchaseOrders.length})
              </p>
              {data.needsAttention.pendingPurchaseOrders.length === 0 ? (
                <p className="text-muted-foreground">None</p>
              ) : (
                <ul className="mt-1 space-y-1">
                  {data.needsAttention.pendingPurchaseOrders.map((po) => (
                    <li key={po.poId} className="flex justify-between gap-2">
                      <span className="font-mono">{po.poNumber}</span>
                      <span>
                        {po.supplierName} · {po.status}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <p className="font-semibold text-muted-foreground">
                Refunds awaiting approval: {data.needsAttention.refundsAwaitingApproval}
              </p>
            </div>
          </div>
        </section>

        <section
          aria-label="Recent orders"
          className="space-y-3 rounded-md border border-border bg-card p-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">Recent orders</h2>
            <Link href="/orders" className="text-xs underline">
              View all
            </Link>
          </div>
          {data.recentOrders.length === 0 ? (
            <p className="text-xs text-muted-foreground">No orders yet.</p>
          ) : (
            <ul className="divide-y divide-border text-xs">
              {data.recentOrders.map((o) => (
                <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div>
                    <Link href={`/orders/${o.id}`} className="font-mono font-semibold underline">
                      {o.orderNumber}
                    </Link>{" "}
                    <span className="text-muted-foreground">
                      · {o.channel} · {o.status}
                    </span>
                    <p className="text-[11px] text-muted-foreground">
                      {formatIstDateTime(o.receivedAt)}
                    </p>
                  </div>
                  {canViewFinancial && o.totalPaise !== undefined ? (
                    <span className="font-mono font-semibold">
                      {formatInr(BigInt(o.totalPaise))}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
}
