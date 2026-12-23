"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatInr } from "@/lib/money";
import { formatQtyDisplay } from "@/lib/quantity";
import type { DatePreset, ReportGranularity } from "@/lib/reporting";

interface OperationalPayload {
  fromIst: string;
  toIst: string;
  orderCountsByChannel: Array<{ channel: string; orderCount: number; cancelledCount: number }>;
  stockUsage: Array<{
    ingredientId: string;
    name: string;
    baseUnit: string;
    netConsumedBase: string;
  }>;
  wastage: Array<{
    ingredientId: string;
    name: string;
    baseUnit: string;
    movementType: string;
    reason: string;
    qtyBase: string;
  }>;
  lowStock: Array<{
    ingredientId: string;
    sku: string;
    name: string;
    baseUnit: string;
    onHandBase: string;
    reorderLevelBase: string;
    stockStatus: string;
  }>;
}

interface FinancialPayload {
  totals: {
    orderCount: number;
    cancelledCount: number;
    cancelledTotalPaise: string;
    grossSalesPaise: string;
    refundsPaise: string;
    netSalesPaise: string;
    aggregatorCommissionPaise: string;
  };
  salesByPeriod: Array<{
    period: string;
    orderCount: number;
    cancelledCount: number;
    grossSalesPaise: string;
    refundsPaise: string;
    netSalesPaise: string;
    aggregatorCommissionPaise: string;
  }>;
  channelMix: Array<{
    channel: string;
    group: "DIRECT" | "AGGREGATOR";
    orderCount: number;
    cancelledCount: number;
    grossSalesPaise: string;
    refundsPaise: string;
    netSalesPaise: string;
    commissionPaise?: string;
  }>;
  itemPerformance: Array<{
    productName: string;
    variantName: string | null;
    quantitySold: number;
    salesPaise: string;
  }>;
  cancellations: Array<{ reason: string; count: number; valuePaise: string }>;
  refundsByMethod: Array<{ method: string; count: number; valuePaise: string }>;
}

interface CostPayload {
  totalValuationPaise: string;
  items: Array<{
    ingredientId: string;
    sku: string;
    name: string;
    baseUnit: string;
    onHandBase: string;
    stockStatus: string;
    unitCostPaise: string;
    valuationPaise: string;
  }>;
}

export function ReportsClient({
  canViewFinancial,
  canViewCost,
  canExport,
}: {
  canViewFinancial: boolean;
  canViewCost: boolean;
  canExport: boolean;
}) {
  const [preset, setPreset] = useState<DatePreset>("today");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [granularity, setGranularity] = useState<ReportGranularity>("daily");
  const [ops, setOps] = useState<OperationalPayload | null>(null);
  const [fin, setFin] = useState<FinancialPayload | null>(null);
  const [costs, setCosts] = useState<CostPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const buildQuery = useCallback(() => {
    const p = new URLSearchParams({ preset, granularity });
    if (preset === "custom" && customFrom) p.set("from", customFrom);
    if (preset === "custom" && customTo) p.set("to", customTo);
    return p.toString();
  }, [customFrom, customTo, granularity, preset]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const q = buildQuery();
      const opsRes = await fetch(`/api/reports/overview?${q}`);
      const opsJson = (await opsRes.json()) as OperationalPayload & { message?: string };
      if (!opsRes.ok) {
        setError(opsJson.message ?? "Could not load reports.");
        return;
      }
      setOps(opsJson);

      if (canViewFinancial) {
        const finRes = await fetch(`/api/reports/financial?${q}`);
        if (finRes.ok) setFin((await finRes.json()) as FinancialPayload);
      }
      if (canViewCost) {
        const costRes = await fetch("/api/reports/costs");
        if (costRes.ok) setCosts((await costRes.json()) as CostPayload);
      }
    } catch {
      setError("Network error loading reports.");
    } finally {
      setLoading(false);
    }
  }, [buildQuery, canViewCost, canViewFinancial]);

  useEffect(() => {
    void load();
  }, [load]);

  const query = buildQuery();

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-7xl flex-col gap-6 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-primary">Reports</p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Operations, Sales &amp; Exports (IST)
          </h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="secondary">
            <Link href={`/print/report?${query}`}>Print / PDF</Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/dashboard">Dashboard</Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/">Home</Link>
          </Button>
        </div>
      </header>

      <section className="flex flex-wrap items-end gap-3 rounded-md border border-border bg-card p-3">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ["today", "Today"],
              ["yesterday", "Yesterday"],
              ["this_week", "This week"],
              ["this_month", "This month"],
              ["custom", "Custom"],
            ] as const
          ).map(([id, label]) => (
            <Button
              key={id}
              type="button"
              size="sm"
              variant={preset === id ? "default" : "outline"}
              onClick={() => setPreset(id)}
            >
              {label}
            </Button>
          ))}
        </div>
        {preset === "custom" ? (
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col text-xs">
              From (IST)
              <input
                type="date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="rounded border border-input bg-background px-2 py-1 text-sm"
              />
            </label>
            <label className="flex flex-col text-xs">
              To (IST)
              <input
                type="date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                className="rounded border border-input bg-background px-2 py-1 text-sm"
              />
            </label>
          </div>
        ) : null}
        <label className="flex flex-col text-xs">
          Granularity
          <select
            value={granularity}
            onChange={(e) => setGranularity(e.target.value as ReportGranularity)}
            className="rounded border border-input bg-background px-2 py-1 text-sm"
          >
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
          </select>
        </label>
      </section>

      {canExport ? (
        <section aria-label="CSV exports" className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Export CSV:
          </span>
          {canViewFinancial ? (
            <>
              <Button asChild size="sm" variant="outline">
                <a href={`/api/exports/csv?kind=orders&${query}`}>Orders CSV</a>
              </Button>
              <Button asChild size="sm" variant="outline">
                <a href={`/api/exports/csv?kind=sales&${query}`}>Sales CSV</a>
              </Button>
            </>
          ) : null}
          <Button asChild size="sm" variant="outline">
            <a href={`/api/exports/csv?kind=inventory&${query}`}>Inventory CSV</a>
          </Button>
          <Button asChild size="sm" variant="outline">
            <a href={`/api/exports/csv?kind=purchases&${query}`}>Purchases CSV</a>
          </Button>
        </section>
      ) : null}

      {error ? (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-900"
        >
          {error}
        </div>
      ) : null}

      {loading ? <p className="text-sm text-muted-foreground">Loading reports…</p> : null}

      {!loading && ops ? (
        <p className="text-xs text-muted-foreground">
          Range (IST): <strong>{ops.fromIst}</strong> to <strong>{ops.toIst}</strong>
        </p>
      ) : null}

      {!loading && fin ? (
        <>
          <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-md border border-border bg-card p-3">
              <p className="text-xs text-muted-foreground">Gross sales</p>
              <p className="text-xl font-semibold tabular-nums">
                {formatInr(BigInt(fin.totals.grossSalesPaise))}
              </p>
            </div>
            <div className="rounded-md border border-border bg-card p-3">
              <p className="text-xs text-muted-foreground">Refunds</p>
              <p className="text-xl font-semibold tabular-nums">
                {formatInr(BigInt(fin.totals.refundsPaise))}
              </p>
            </div>
            <div className="rounded-md border border-border bg-card p-3">
              <p className="text-xs text-muted-foreground">Net sales</p>
              <p className="text-xl font-semibold tabular-nums">
                {formatInr(BigInt(fin.totals.netSalesPaise))}
              </p>
            </div>
            <div className="rounded-md border border-border bg-card p-3">
              <p className="text-xs text-muted-foreground">
                Cancelled ({fin.totals.cancelledCount})
              </p>
              <p className="text-xl font-semibold tabular-nums">
                {formatInr(BigInt(fin.totals.cancelledTotalPaise))}
              </p>
            </div>
          </section>

          <section className="rounded-md border border-border bg-card p-4">
            <h2 className="mb-2 text-sm font-semibold">Channel mix (Direct vs Aggregator)</h2>
            <div className="space-y-1 text-xs">
              {fin.channelMix.map((c) => (
                <div
                  key={c.channel}
                  className="flex flex-wrap items-center justify-between gap-2 border-b border-border py-1.5"
                >
                  <span>
                    <strong>{c.channel}</strong>{" "}
                    <span className="text-muted-foreground">({c.group})</span> · {c.orderCount}{" "}
                    orders
                  </span>
                  <span className="font-mono">
                    Gross {formatInr(BigInt(c.grossSalesPaise))} · Net{" "}
                    {formatInr(BigInt(c.netSalesPaise))}
                    {c.group === "AGGREGATOR" && c.commissionPaise !== undefined
                      ? ` · Commission ${formatInr(BigInt(c.commissionPaise))}`
                      : ""}
                  </span>
                </div>
              ))}
            </div>
          </section>

          <div className="grid gap-4 lg:grid-cols-2">
            <section className="rounded-md border border-border bg-card p-4">
              <h2 className="mb-2 text-sm font-semibold">Cancellations by reason</h2>
              {fin.cancellations.length === 0 ? (
                <p className="text-xs text-muted-foreground">None</p>
              ) : (
                <ul className="space-y-1 text-xs">
                  {fin.cancellations.map((c) => (
                    <li key={c.reason} className="flex justify-between gap-2">
                      <span>
                        {c.reason} ({c.count})
                      </span>
                      <span className="font-mono">{formatInr(BigInt(c.valuePaise))}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section className="rounded-md border border-border bg-card p-4">
              <h2 className="mb-2 text-sm font-semibold">Refunds by method</h2>
              {fin.refundsByMethod.length === 0 ? (
                <p className="text-xs text-muted-foreground">None</p>
              ) : (
                <ul className="space-y-1 text-xs">
                  {fin.refundsByMethod.map((r) => (
                    <li key={r.method} className="flex justify-between gap-2">
                      <span>
                        {r.method} ({r.count})
                      </span>
                      <span className="font-mono">{formatInr(BigInt(r.valuePaise))}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <section className="rounded-md border border-border bg-card p-4">
            <h2 className="mb-2 text-sm font-semibold">Item performance</h2>
            {fin.itemPerformance.length === 0 ? (
              <p className="text-xs text-muted-foreground">No items sold in range.</p>
            ) : (
              <ul className="space-y-1 text-xs">
                {fin.itemPerformance.slice(0, 20).map((item, idx) => (
                  <li key={idx} className="flex justify-between gap-2">
                    <span>
                      {item.productName}
                      {item.variantName ? ` (${item.variantName})` : ""} · Qty {item.quantitySold}
                    </span>
                    <span className="font-mono">{formatInr(BigInt(item.salesPaise))}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      ) : null}

      {!loading && ops ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <section className="rounded-md border border-border bg-card p-4">
            <h2 className="mb-2 text-sm font-semibold">Stock usage (net of restores)</h2>
            {ops.stockUsage.length === 0 ? (
              <p className="text-xs text-muted-foreground">No consumption movements in range.</p>
            ) : (
              <ul className="space-y-1 text-xs">
                {ops.stockUsage.map((s) => (
                  <li key={s.ingredientId} className="flex justify-between gap-2">
                    <span>{s.name}</span>
                    <span className="font-mono">
                      {formatQtyDisplay(s.netConsumedBase)} {s.baseUnit}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-md border border-border bg-card p-4">
            <h2 className="mb-2 text-sm font-semibold">Wastage &amp; spoilage</h2>
            {ops.wastage.length === 0 ? (
              <p className="text-xs text-muted-foreground">No wastage movements in range.</p>
            ) : (
              <ul className="space-y-1 text-xs">
                {ops.wastage.map((w, idx) => (
                  <li key={idx} className="flex justify-between gap-2">
                    <span>
                      {w.name} ({w.movementType}: {w.reason})
                    </span>
                    <span className="font-mono">
                      {formatQtyDisplay(w.qtyBase)} {w.baseUnit}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      ) : null}

      {!loading && costs ? (
        <section className="rounded-md border border-border bg-card p-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Inventory valuation</h2>
            <span className="font-mono text-sm font-semibold">
              Total: {formatInr(BigInt(costs.totalValuationPaise))}
            </span>
          </div>
          <ul className="space-y-1 text-xs">
            {costs.items.map((c) => (
              <li key={c.ingredientId} className="flex justify-between gap-2">
                <span>
                  {c.name} ({formatQtyDisplay(c.onHandBase)} {c.baseUnit})
                </span>
                <span className="font-mono">{formatInr(BigInt(c.valuationPaise))}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </main>
  );
}
