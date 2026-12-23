"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatInr } from "@/lib/money";
import { ENTRY_UNITS, formatQtyDisplay, type BaseUnit } from "@/lib/quantity";
import type { PurchaseOrderStatus } from "@/lib/purchasing";

type Tab = "low-stock" | "suppliers" | "pos" | "receive" | "history";

interface SupplierRow {
  id: string;
  name: string;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  gstin: string | null;
  isActive: boolean;
}

interface LowStockRow {
  ingredientId: string;
  sku: string;
  name: string;
  baseUnit: BaseUnit;
  onHandBase: string;
  reorderLevelBase: string;
  stockStatus: "OUT" | "LOW";
  suggestedOrderQtyBase: string;
  isPerishable: boolean;
  preferredSupplierId: string | null;
  defaultUnitCostPaise?: string | null;
}

interface IngredientOption {
  id: string;
  sku: string;
  name: string;
  baseUnit: BaseUnit;
  isPerishable: boolean;
  defaultUnitCostPaise?: string | null;
}

interface PurchaseOrderRow {
  id: string;
  poNumber: string;
  supplierId: string;
  supplierName: string;
  status: PurchaseOrderStatus;
  expectedAt: string | null;
  createdAt: string;
  items: Array<{
    id: string;
    ingredientId: string;
    ingredientName: string;
    baseUnit: BaseUnit;
    isPerishable: boolean;
    quantity: string;
    unit: string;
    receivedQtyBase: string;
    unitCostPaise?: string;
  }>;
}

interface HistoryRow {
  receiptId: string;
  receiptItemId: string;
  receivedAt: string;
  supplierName: string;
  poNumber: string | null;
  supplierInvoiceRef: string | null;
  ingredientName: string;
  baseUnit: string;
  quantity: string;
  unit: string;
  quantityBase: string;
  batchCode: string | null;
  expiryDate: string | null;
  unitCostPaise?: string;
  unitCostBasePaise?: string;
  lineTotalPaise?: string;
}

interface PoDraftLine {
  ingredientId: string;
  quantity: string;
  unit: string;
  unitCostPaise: string;
}

interface ReceiptDraftLine {
  ingredientId: string;
  quantity: string;
  unit: string;
  unitCostPaise: string;
  batchCode: string;
  expiryDate: string;
}

const PO_BADGE_CLASS: Record<PurchaseOrderStatus, string> = {
  DRAFT: "border-slate-300 bg-slate-100 text-slate-800",
  SENT: "border-blue-300 bg-blue-50 text-blue-900",
  PARTIALLY_RECEIVED: "border-amber-300 bg-amber-50 text-amber-900",
  RECEIVED: "border-emerald-300 bg-emerald-50 text-emerald-900",
  CANCELLED: "border-red-300 bg-red-50 text-red-900",
};

export function PurchasingWorkspace({
  canManage,
  canReceive,
  canViewCost,
}: {
  canManage: boolean;
  canReceive: boolean;
  canViewCost: boolean;
}) {
  const [tab, setTab] = useState<Tab>("low-stock");
  const [suppliers, setSuppliers] = useState<SupplierRow[]>([]);
  const [lowStock, setLowStock] = useState<LowStockRow[]>([]);
  const [ingredients, setIngredients] = useState<IngredientOption[]>([]);
  const [pos, setPos] = useState<PurchaseOrderRow[]>([]);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Supplier form
  const [supName, setSupName] = useState("");
  const [supContact, setSupContact] = useState("");
  const [supPhone, setSupPhone] = useState("");
  const [supGstin, setSupGstin] = useState("");

  // PO draft
  const [poSupplierId, setPoSupplierId] = useState("");
  const [poExpectedAt, setPoExpectedAt] = useState("");
  const [poLines, setPoLines] = useState<PoDraftLine[]>([]);

  // Receipt draft
  const [recPoId, setRecPoId] = useState("");
  const [recSupplierId, setRecSupplierId] = useState("");
  const [recInvoiceRef, setRecInvoiceRef] = useState("");
  const [recIdempotencyKey, setRecIdempotencyKey] = useState(() => crypto.randomUUID());
  const [recLines, setRecLines] = useState<ReceiptDraftLine[]>([]);

  // History filters
  const [histSupplierFilter, setHistSupplierFilter] = useState("");
  const [histIngredientFilter, setHistIngredientFilter] = useState("");

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [supRes, lowRes, ingRes, poRes, histRes] = await Promise.all([
        fetch("/api/purchasing/suppliers?includeInactive=true"),
        fetch("/api/purchasing/low-stock"),
        fetch("/api/inventory/ingredients"),
        fetch("/api/purchasing/purchase-orders"),
        fetch(
          `/api/purchasing/history?${new URLSearchParams({
            ...(histSupplierFilter ? { supplierId: histSupplierFilter } : {}),
            ...(histIngredientFilter ? { ingredientId: histIngredientFilter } : {}),
          }).toString()}`,
        ),
      ]);

      const supJson = (await supRes.json()) as { suppliers?: SupplierRow[]; message?: string };
      const lowJson = (await lowRes.json()) as { items?: LowStockRow[]; message?: string };
      const ingJson = (await ingRes.json()) as {
        ingredients?: IngredientOption[];
        message?: string;
      };
      const poJson = (await poRes.json()) as {
        purchaseOrders?: PurchaseOrderRow[];
        message?: string;
      };
      const histJson = (await histRes.json()) as { history?: HistoryRow[]; message?: string };

      if (!supRes.ok || !poRes.ok || !lowRes.ok || !histRes.ok) {
        setError(
          supJson.message ??
            poJson.message ??
            lowJson.message ??
            histJson.message ??
            "Could not load purchasing data.",
        );
        return;
      }

      const activeSuppliers = (supJson.suppliers ?? []).filter((s) => s.isActive);
      setSuppliers(supJson.suppliers ?? []);
      setLowStock(lowJson.items ?? []);
      setIngredients(ingJson.ingredients ?? []);
      setPos(poJson.purchaseOrders ?? []);
      setHistory(histJson.history ?? []);

      if (!poSupplierId && activeSuppliers[0]) setPoSupplierId(activeSuppliers[0].id);
      if (!recSupplierId && activeSuppliers[0]) setRecSupplierId(activeSuppliers[0].id);
    } catch {
      setError("Network error while loading purchasing data.");
    } finally {
      setLoading(false);
    }
  }, [histIngredientFilter, histSupplierFilter, poSupplierId, recSupplierId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  function startPoFromLowStock() {
    const activeSuppliers = suppliers.filter((s) => s.isActive);
    const defaultSup = lowStock[0]?.preferredSupplierId ?? activeSuppliers[0]?.id ?? "";
    setPoSupplierId(defaultSup);
    setPoLines(
      lowStock
        .filter((i) => Number(i.suggestedOrderQtyBase) > 0)
        .map((i) => ({
          ingredientId: i.ingredientId,
          quantity: formatQtyDisplay(i.suggestedOrderQtyBase),
          unit: i.baseUnit,
          unitCostPaise: i.defaultUnitCostPaise ?? "0",
        })),
    );
    setTab("pos");
    setNotice("Pre-filled PO lines from low-stock list (target: 2× reorder level).");
  }

  function startReceiveForPo(po: PurchaseOrderRow) {
    setRecPoId(po.id);
    setRecSupplierId(po.supplierId);
    setRecIdempotencyKey(crypto.randomUUID());
    setRecLines(
      po.items.map((i) => ({
        ingredientId: i.ingredientId,
        quantity: formatQtyDisplay(i.quantity),
        unit: i.unit,
        unitCostPaise: i.unitCostPaise ?? "0",
        batchCode: "",
        expiryDate: "",
      })),
    );
    setTab("receive");
    setError(null);
    setNotice(`Receiving goods against ${po.poNumber}.`);
  }

  async function handleCreateSupplier(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const res = await fetch("/api/purchasing/suppliers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: supName,
        contactName: supContact || null,
        phone: supPhone || null,
        gstin: supGstin || null,
      }),
    });
    const json = (await res.json()) as { supplier?: SupplierRow; message?: string };
    if (!res.ok) {
      setError(json.message ?? "Could not create supplier.");
      return;
    }
    setSupName("");
    setSupContact("");
    setSupPhone("");
    setSupGstin("");
    setNotice(`Created supplier ${json.supplier?.name ?? ""}.`);
    await loadAll();
  }

  async function handleToggleSupplier(row: SupplierRow) {
    setError(null);
    setNotice(null);
    const res = await fetch(`/api/purchasing/suppliers/${row.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isActive: !row.isActive }),
    });
    const json = (await res.json()) as { message?: string };
    if (!res.ok) {
      setError(json.message ?? "Failed to update supplier.");
      return;
    }
    setNotice(row.isActive ? `Deactivated ${row.name}.` : `Reactivated ${row.name}.`);
    await loadAll();
  }

  async function handleCreatePo(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const res = await fetch("/api/purchasing/purchase-orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        supplierId: poSupplierId,
        expectedAt: poExpectedAt || null,
        status: "DRAFT",
        items: poLines.map((l) => ({
          ingredientId: l.ingredientId,
          quantity: l.quantity,
          unit: l.unit,
          unitCostPaise: l.unitCostPaise || "0",
        })),
      }),
    });
    const json = (await res.json()) as { purchaseOrder?: PurchaseOrderRow; message?: string };
    if (!res.ok) {
      setError(json.message ?? "Failed to create purchase order.");
      return;
    }
    setPoLines([]);
    setPoExpectedAt("");
    setNotice(`Created purchase order ${json.purchaseOrder?.poNumber ?? ""}.`);
    await loadAll();
  }

  async function handlePoStatus(poId: string, status: PurchaseOrderStatus) {
    setError(null);
    setNotice(null);
    const res = await fetch(`/api/purchasing/purchase-orders/${poId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    const json = (await res.json()) as { message?: string };
    if (!res.ok) {
      setError(json.message ?? "Failed to update PO status.");
      return;
    }
    setNotice(`Updated PO status to ${status}.`);
    await loadAll();
  }

  async function handlePostReceipt(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const res = await fetch("/api/purchasing/receipts", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": recIdempotencyKey,
      },
      body: JSON.stringify({
        purchaseOrderId: recPoId || null,
        supplierId: recSupplierId,
        supplierInvoiceRef: recInvoiceRef || null,
        items: recLines.map((l) => ({
          ingredientId: l.ingredientId,
          quantity: l.quantity,
          unit: l.unit,
          unitCostPaise: l.unitCostPaise || "0",
          batchCode: l.batchCode || null,
          expiryDate: l.expiryDate || null,
        })),
      }),
    });
    const json = (await res.json()) as {
      receipt?: { id: string; poStatus: string | null };
      message?: string;
    };
    if (!res.ok) {
      setError(json.message ?? "Failed to post goods receipt.");
      return;
    }
    setRecPoId("");
    setRecInvoiceRef("");
    setRecLines([]);
    setRecIdempotencyKey(crypto.randomUUID());
    setNotice(
      json.receipt?.poStatus
        ? `Goods receipt posted. PO status: ${json.receipt.poStatus}.`
        : "Goods receipt posted to stock ledger.",
    );
    await loadAll();
  }

  const activeSuppliers = suppliers.filter((s) => s.isActive);

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-7xl flex-col gap-6 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-primary">Purchasing</p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Suppliers, Purchase Orders &amp; Goods Receipt
          </h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="secondary">
            <Link href="/inventory">Inventory</Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/">Home</Link>
          </Button>
        </div>
      </header>

      {error ? (
        <div
          role="alert"
          className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900"
        >
          {error}
        </div>
      ) : null}
      {notice ? (
        <div
          role="status"
          className="rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-900"
        >
          {notice}
        </div>
      ) : null}

      <nav aria-label="Purchasing sections" className="flex flex-wrap gap-2">
        {(
          [
            ["low-stock", `Low stock (${lowStock.length})`],
            ["suppliers", `Suppliers (${activeSuppliers.length})`],
            ["pos", `Purchase orders (${pos.length})`],
            ["receive", "Goods receipt"],
            ["history", "History"],
          ] as const
        ).map(([id, label]) => (
          <Button
            key={id}
            type="button"
            size="sm"
            variant={tab === id ? "default" : "outline"}
            onClick={() => setTab(id)}
          >
            {label}
          </Button>
        ))}
      </nav>

      {loading ? <p className="text-sm text-muted-foreground">Loading purchasing data…</p> : null}

      {!loading && tab === "low-stock" ? (
        <section aria-label="Low stock list" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">
              Driven directly by <code>v_stock_status</code> (OUT and LOW items).
            </p>
            {canManage && lowStock.length > 0 ? (
              <Button type="button" size="sm" onClick={startPoFromLowStock}>
                Create PO from low stock
              </Button>
            ) : null}
          </div>
          {lowStock.length === 0 ? (
            <p className="rounded-md border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
              All active ingredients are above reorder level.
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              {lowStock.map((item) => (
                <div
                  key={item.ingredientId}
                  data-testid={`low-stock-row-${item.sku}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-card p-3"
                >
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{item.name}</span>
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold ${
                          item.stockStatus === "OUT"
                            ? "border-red-300 bg-red-50 text-red-900"
                            : "border-amber-300 bg-amber-50 text-amber-900"
                        }`}
                      >
                        {item.stockStatus}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      On hand: {formatQtyDisplay(item.onHandBase)} {item.baseUnit} · Reorder:{" "}
                      {formatQtyDisplay(item.reorderLevelBase)} {item.baseUnit} · Suggested order:{" "}
                      <strong>
                        {formatQtyDisplay(item.suggestedOrderQtyBase)} {item.baseUnit}
                      </strong>
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      ) : null}

      {!loading && tab === "suppliers" ? (
        <section aria-label="Suppliers" className="space-y-4">
          {canManage ? (
            <form
              onSubmit={handleCreateSupplier}
              className="grid gap-3 rounded-md border border-border bg-card p-4 sm:grid-cols-2 lg:grid-cols-5"
            >
              <label className="flex flex-col gap-1 text-xs font-medium lg:col-span-2">
                Supplier name
                <input
                  required
                  value={supName}
                  onChange={(e) => setSupName(e.target.value)}
                  className="rounded border border-input bg-background px-2 py-1.5 text-sm"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium">
                Contact name
                <input
                  value={supContact}
                  onChange={(e) => setSupContact(e.target.value)}
                  className="rounded border border-input bg-background px-2 py-1.5 text-sm"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium">
                Phone
                <input
                  value={supPhone}
                  onChange={(e) => setSupPhone(e.target.value)}
                  className="rounded border border-input bg-background px-2 py-1.5 text-sm"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium">
                GSTIN
                <input
                  value={supGstin}
                  onChange={(e) => setSupGstin(e.target.value)}
                  className="rounded border border-input bg-background px-2 py-1.5 text-sm"
                />
              </label>
              <div className="sm:col-span-2 lg:col-span-5">
                <Button type="submit" size="sm">
                  Add supplier
                </Button>
              </div>
            </form>
          ) : null}
          <div className="flex flex-col gap-2">
            {suppliers.map((s) => (
              <div
                key={s.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-card p-3"
              >
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{s.name}</span>
                    {!s.isActive ? (
                      <span className="rounded border border-slate-300 bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold">
                        Inactive
                      </span>
                    ) : null}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {[s.contactName, s.phone, s.gstin].filter(Boolean).join(" · ") ||
                      "No contact info"}
                  </p>
                </div>
                {canManage ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => void handleToggleSupplier(s)}
                  >
                    {s.isActive ? "Deactivate" : "Reactivate"}
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {!loading && tab === "pos" ? (
        <section aria-label="Purchase orders" className="space-y-4">
          {canManage ? (
            <form
              onSubmit={handleCreatePo}
              className="space-y-3 rounded-md border border-border bg-card p-4"
            >
              <h2 className="text-sm font-semibold">New purchase order</h2>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1 text-xs font-medium">
                  Supplier
                  <select
                    required
                    value={poSupplierId}
                    onChange={(e) => setPoSupplierId(e.target.value)}
                    className="rounded border border-input bg-background px-2 py-1.5 text-sm"
                  >
                    <option value="">Select supplier</option>
                    {activeSuppliers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-xs font-medium">
                  Expected date
                  <input
                    type="date"
                    value={poExpectedAt}
                    onChange={(e) => setPoExpectedAt(e.target.value)}
                    className="rounded border border-input bg-background px-2 py-1.5 text-sm"
                  />
                </label>
              </div>
              <div className="space-y-2">
                {poLines.map((line, idx) => (
                  <div
                    key={idx}
                    className="grid grid-cols-1 gap-2 rounded border border-border p-2 sm:grid-cols-12"
                  >
                    <select
                      aria-label={`PO line ${idx + 1} ingredient`}
                      value={line.ingredientId}
                      onChange={(e) =>
                        setPoLines((prev) =>
                          prev.map((l, i) =>
                            i === idx ? { ...l, ingredientId: e.target.value } : l,
                          ),
                        )
                      }
                      className="rounded border border-input bg-background px-2 py-1 text-sm sm:col-span-4"
                    >
                      {ingredients.map((ing) => (
                        <option key={ing.id} value={ing.id}>
                          {ing.name} ({ing.baseUnit})
                        </option>
                      ))}
                    </select>
                    <input
                      aria-label={`PO line ${idx + 1} quantity`}
                      required
                      type="number"
                      min="0.001"
                      step="0.001"
                      value={line.quantity}
                      onChange={(e) =>
                        setPoLines((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, quantity: e.target.value } : l)),
                        )
                      }
                      className="rounded border border-input bg-background px-2 py-1 text-sm sm:col-span-2"
                    />
                    <select
                      aria-label={`PO line ${idx + 1} unit`}
                      value={line.unit}
                      onChange={(e) =>
                        setPoLines((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, unit: e.target.value } : l)),
                        )
                      }
                      className="rounded border border-input bg-background px-2 py-1 text-sm sm:col-span-2"
                    >
                      {ENTRY_UNITS.map((u) => (
                        <option key={u} value={u}>
                          {u}
                        </option>
                      ))}
                    </select>
                    <input
                      aria-label={`PO line ${idx + 1} unit cost paise`}
                      type="number"
                      min="0"
                      step="1"
                      placeholder="Paise/unit"
                      value={line.unitCostPaise}
                      onChange={(e) =>
                        setPoLines((prev) =>
                          prev.map((l, i) =>
                            i === idx ? { ...l, unitCostPaise: e.target.value } : l,
                          ),
                        )
                      }
                      className="rounded border border-input bg-background px-2 py-1 text-sm sm:col-span-3"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="sm:col-span-1"
                      onClick={() => setPoLines((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      ×
                    </Button>
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    ingredients[0] &&
                    setPoLines((prev) => [
                      ...prev,
                      {
                        ingredientId: ingredients[0]!.id,
                        quantity: "1",
                        unit: ingredients[0]!.baseUnit,
                        unitCostPaise: "0",
                      },
                    ])
                  }
                >
                  Add line
                </Button>
                <Button type="submit" size="sm" disabled={!poSupplierId || poLines.length === 0}>
                  Create PO
                </Button>
              </div>
            </form>
          ) : null}

          <div className="flex flex-col gap-2">
            {pos.map((po) => (
              <div
                key={po.id}
                data-testid={`po-row-${po.poNumber}`}
                className="flex flex-col gap-2 rounded-md border border-border bg-card p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-semibold">{po.poNumber}</span>
                    <span className="text-sm">{po.supplierName}</span>
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold ${PO_BADGE_CLASS[po.status]}`}
                    >
                      {po.status}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {po.items
                      .map(
                        (i) =>
                          `${i.ingredientName}: ${formatQtyDisplay(i.quantity)} ${i.unit} (rec ${formatQtyDisplay(i.receivedQtyBase)} ${i.baseUnit})`,
                      )
                      .join(" · ")}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {canManage && po.status === "DRAFT" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void handlePoStatus(po.id, "SENT")}
                    >
                      Mark sent
                    </Button>
                  ) : null}
                  {canReceive &&
                  (po.status === "DRAFT" ||
                    po.status === "SENT" ||
                    po.status === "PARTIALLY_RECEIVED") ? (
                    <Button type="button" size="sm" onClick={() => startReceiveForPo(po)}>
                      Receive goods
                    </Button>
                  ) : null}
                  {canManage && (po.status === "DRAFT" || po.status === "SENT") ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => void handlePoStatus(po.id, "CANCELLED")}
                    >
                      Cancel
                    </Button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {!loading && tab === "receive" ? (
        <section aria-label="Post goods receipt" className="space-y-4">
          {!canReceive ? (
            <p className="text-sm text-muted-foreground">
              You do not have permission to post goods receipts.
            </p>
          ) : (
            <form
              onSubmit={handlePostReceipt}
              className="space-y-3 rounded-md border border-border bg-card p-4"
            >
              <div className="grid gap-3 sm:grid-cols-3">
                <label className="flex flex-col gap-1 text-xs font-medium">
                  Supplier
                  <select
                    required
                    value={recSupplierId}
                    onChange={(e) => setRecSupplierId(e.target.value)}
                    className="rounded border border-input bg-background px-2 py-1.5 text-sm"
                  >
                    <option value="">Select supplier</option>
                    {activeSuppliers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-xs font-medium">
                  Linked PO (optional)
                  <select
                    value={recPoId}
                    onChange={(e) => setRecPoId(e.target.value)}
                    className="rounded border border-input bg-background px-2 py-1.5 text-sm"
                  >
                    <option value="">Standalone receipt</option>
                    {pos
                      .filter((p) => p.status !== "CANCELLED" && p.status !== "RECEIVED")
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.poNumber} ({p.supplierName})
                        </option>
                      ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-xs font-medium">
                  Supplier invoice ref
                  <input
                    value={recInvoiceRef}
                    onChange={(e) => setRecInvoiceRef(e.target.value)}
                    placeholder="INV-2026-01"
                    className="rounded border border-input bg-background px-2 py-1.5 text-sm"
                  />
                </label>
              </div>
              <div className="space-y-2">
                {recLines.map((line, idx) => (
                  <div
                    key={idx}
                    className="grid grid-cols-1 gap-2 rounded border border-border p-2 sm:grid-cols-12"
                  >
                    <select
                      aria-label={`Receipt line ${idx + 1} ingredient`}
                      value={line.ingredientId}
                      onChange={(e) =>
                        setRecLines((prev) =>
                          prev.map((l, i) =>
                            i === idx ? { ...l, ingredientId: e.target.value } : l,
                          ),
                        )
                      }
                      className="rounded border border-input bg-background px-2 py-1 text-sm sm:col-span-3"
                    >
                      {ingredients.map((ing) => (
                        <option key={ing.id} value={ing.id}>
                          {ing.name} ({ing.baseUnit}
                          {ing.isPerishable ? ", perishable" : ""})
                        </option>
                      ))}
                    </select>
                    <input
                      aria-label={`Receipt line ${idx + 1} quantity`}
                      required
                      type="number"
                      min="0.001"
                      step="0.001"
                      placeholder="Qty"
                      value={line.quantity}
                      onChange={(e) =>
                        setRecLines((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, quantity: e.target.value } : l)),
                        )
                      }
                      className="rounded border border-input bg-background px-2 py-1 text-sm sm:col-span-2"
                    />
                    <select
                      aria-label={`Receipt line ${idx + 1} unit`}
                      value={line.unit}
                      onChange={(e) =>
                        setRecLines((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, unit: e.target.value } : l)),
                        )
                      }
                      className="rounded border border-input bg-background px-2 py-1 text-sm sm:col-span-1"
                    >
                      {ENTRY_UNITS.map((u) => (
                        <option key={u} value={u}>
                          {u}
                        </option>
                      ))}
                    </select>
                    <input
                      aria-label={`Receipt line ${idx + 1} unit cost paise`}
                      required
                      type="number"
                      min="0"
                      step="1"
                      placeholder="Paise/unit"
                      value={line.unitCostPaise}
                      onChange={(e) =>
                        setRecLines((prev) =>
                          prev.map((l, i) =>
                            i === idx ? { ...l, unitCostPaise: e.target.value } : l,
                          ),
                        )
                      }
                      className="rounded border border-input bg-background px-2 py-1 text-sm sm:col-span-2"
                    />
                    <input
                      aria-label={`Receipt line ${idx + 1} batch code`}
                      placeholder="Batch"
                      value={line.batchCode}
                      onChange={(e) =>
                        setRecLines((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, batchCode: e.target.value } : l)),
                        )
                      }
                      className="rounded border border-input bg-background px-2 py-1 text-sm sm:col-span-1"
                    />
                    <input
                      aria-label={`Receipt line ${idx + 1} expiry date`}
                      type="date"
                      value={line.expiryDate}
                      onChange={(e) =>
                        setRecLines((prev) =>
                          prev.map((l, i) =>
                            i === idx ? { ...l, expiryDate: e.target.value } : l,
                          ),
                        )
                      }
                      className="rounded border border-input bg-background px-2 py-1 text-sm sm:col-span-2"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="sm:col-span-1"
                      onClick={() => setRecLines((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      ×
                    </Button>
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    ingredients[0] &&
                    setRecLines((prev) => [
                      ...prev,
                      {
                        ingredientId: ingredients[0]!.id,
                        quantity: "1",
                        unit: ingredients[0]!.baseUnit,
                        unitCostPaise: "0",
                        batchCode: "",
                        expiryDate: "",
                      },
                    ])
                  }
                >
                  Add line
                </Button>
                <Button type="submit" size="sm" disabled={!recSupplierId || recLines.length === 0}>
                  Post goods receipt
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Posted receipts are append-only. Use Inventory adjustments for any later correction.
              </p>
            </form>
          )}
        </section>
      ) : null}

      {!loading && tab === "history" ? (
        <section aria-label="Purchase history" className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <select
              aria-label="Filter history by supplier"
              value={histSupplierFilter}
              onChange={(e) => setHistSupplierFilter(e.target.value)}
              className="rounded border border-input bg-background px-2 py-1 text-sm"
            >
              <option value="">All suppliers</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter history by ingredient"
              value={histIngredientFilter}
              onChange={(e) => setHistIngredientFilter(e.target.value)}
              className="rounded border border-input bg-background px-2 py-1 text-sm"
            >
              <option value="">All ingredients</option>
              {ingredients.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </select>
          </div>
          {history.length === 0 ? (
            <p className="rounded-md border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
              No receipts posted yet.
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              {history.map((h) => (
                <div
                  key={h.receiptItemId}
                  className="rounded-md border border-border bg-card p-3 text-sm"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">
                      {h.ingredientName} · {formatQtyDisplay(h.quantity)} {h.unit} (
                      {formatQtyDisplay(h.quantityBase)} {h.baseUnit})
                    </span>
                    {canViewCost && h.lineTotalPaise !== undefined ? (
                      <span className="font-mono font-semibold">
                        {formatInr(BigInt(h.lineTotalPaise))}
                      </span>
                    ) : null}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {h.supplierName}
                    {h.poNumber ? ` · ${h.poNumber}` : ""}
                    {h.supplierInvoiceRef ? ` · Inv ${h.supplierInvoiceRef}` : ""}
                    {h.expiryDate ? ` · Exp ${h.expiryDate}` : ""}
                    {canViewCost && h.unitCostBasePaise !== undefined
                      ? ` · ${h.unitCostBasePaise} paise/${h.baseUnit}`
                      : ""}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>
      ) : null}
    </main>
  );
}
