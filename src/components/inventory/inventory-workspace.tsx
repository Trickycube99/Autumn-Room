"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatInr } from "@/lib/money";
import {
  BASE_UNITS,
  ENTRY_UNITS,
  formatQtyDisplay,
  MANUAL_MOVEMENT_TYPES,
  type BaseUnit,
  type ManualMovementType,
  type StockStatus,
} from "@/lib/quantity";

interface IngredientRow {
  id: string;
  sku: string;
  name: string;
  baseUnit: BaseUnit;
  reorderLevelBase: string;
  onHandBase: string;
  stockStatus: StockStatus;
  earliestExpiryDate: string | null;
  hasExpiringBatch: boolean;
  isPerishable: boolean;
  isActive: boolean;
  unitCostPaise?: string;
  defaultUnitCostPaise?: string | null;
}

interface IngredientDetail {
  ingredient: IngredientRow;
  batches: Array<{
    id: string;
    batchCode: string | null;
    receivedQtyBase: string;
    remainingQtyBase: string;
    expiryDate: string | null;
    createdAt: string;
    unitCostPaise?: string | null;
  }>;
  movements: Array<{
    id: string;
    batchId: string | null;
    movementType: string;
    quantityDeltaBase: string;
    reason: string | null;
    overrideBy: string | null;
    createdAt: string;
    unitCostPaise?: string | null;
  }>;
}

const STATUS_BADGE_CLASS: Record<StockStatus, string> = {
  OUT: "border-red-300 bg-red-50 text-red-900",
  LOW: "border-amber-300 bg-amber-50 text-amber-900",
  EXPIRING: "border-orange-300 bg-orange-50 text-orange-900",
  HEALTHY: "border-emerald-300 bg-emerald-50 text-emerald-900",
};

function getCompatibleUnits(baseUnit: BaseUnit): string[] {
  if (baseUnit === "g") return ["g", "kg"];
  if (baseUnit === "ml") return ["ml", "litre"];
  return ["pcs", "dozen"];
}

export function InventoryWorkspace({
  canAdjust,
  canViewCost,
  canNegativeOverride,
}: {
  canAdjust: boolean;
  canViewCost: boolean;
  canNegativeOverride: boolean;
}) {
  const [ingredients, setIngredients] = useState<IngredientRow[]>([]);
  const [includeInactive, setIncludeInactive] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create ingredient state
  const [sku, setSku] = useState("");
  const [name, setName] = useState("");
  const [baseUnit, setBaseUnit] = useState<BaseUnit>("g");
  const [reorderLevel, setReorderLevel] = useState("0");
  const [defaultCostPaise, setDefaultCostPaise] = useState("");
  const [isPerishable, setIsPerishable] = useState(false);

  // Selected detail drawer
  const [selectedDetail, setSelectedDetail] = useState<IngredientDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Opening stock form state
  const [openQty, setOpenQty] = useState("");
  const [openUnit, setOpenUnit] = useState("g");
  const [openCostPaise, setOpenCostPaise] = useState("");
  const [openBatchCode, setOpenBatchCode] = useState("");
  const [openExpiryDate, setOpenExpiryDate] = useState("");

  // Manual movement form state
  const [mvType, setMvType] = useState<ManualMovementType>("WASTAGE");
  const [mvQty, setMvQty] = useState("");
  const [mvUnit, setMvUnit] = useState("g");
  const [mvDirection, setMvDirection] = useState<"IN" | "OUT">("OUT");
  const [mvReason, setMvReason] = useState("");
  const [mvOverride, setMvOverride] = useState(false);

  const loadIngredients = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (includeInactive) params.set("includeInactive", "true");
      if (statusFilter !== "ALL") params.set("status", statusFilter);
      const res = await fetch(`/api/inventory/ingredients?${params.toString()}`);
      const json = (await res.json()) as { ingredients?: IngredientRow[]; message?: string };
      if (!res.ok) {
        setError(json.message ?? "Could not load inventory.");
        return;
      }
      setIngredients(json.ingredients ?? []);
    } catch {
      setError("Network error while loading inventory.");
    } finally {
      setLoading(false);
    }
  }, [includeInactive, statusFilter]);

  useEffect(() => {
    void loadIngredients();
  }, [loadIngredients]);

  const loadDetail = useCallback(async (ingredientId: string) => {
    setDetailLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/inventory/ingredients/${ingredientId}`);
      const json = (await res.json()) as IngredientDetail & { message?: string };
      if (!res.ok) {
        setError(json.message ?? "Could not load ingredient details.");
        return;
      }
      setSelectedDetail(json);
      setOpenUnit(json.ingredient.baseUnit);
      setMvUnit(json.ingredient.baseUnit);
    } catch {
      setError("Network error loading ingredient detail.");
    } finally {
      setDetailLoading(false);
    }
  }, []);

  async function handleCreateIngredient(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const res = await fetch("/api/inventory/ingredients", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sku,
        name,
        baseUnit,
        reorderLevelBase: reorderLevel || "0",
        isPerishable,
        defaultUnitCostPaise:
          canViewCost && defaultCostPaise.trim() ? defaultCostPaise.trim() : null,
      }),
    });
    const json = (await res.json()) as { ingredient?: IngredientRow; message?: string };
    if (!res.ok) {
      setError(json.message ?? "Failed to create ingredient.");
      return;
    }
    setSku("");
    setName("");
    setReorderLevel("0");
    setDefaultCostPaise("");
    setIsPerishable(false);
    setNotice(`Created ingredient ${json.ingredient?.name ?? ""}.`);
    await loadIngredients();
  }

  async function handleToggleActive(row: IngredientRow) {
    setError(null);
    setNotice(null);
    const res = await fetch(`/api/inventory/ingredients/${row.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isActive: !row.isActive }),
    });
    const json = (await res.json()) as { message?: string };
    if (!res.ok) {
      setError(json.message ?? "Failed to update ingredient status.");
      return;
    }
    setNotice(row.isActive ? `Deactivated ${row.name}.` : `Reactivated ${row.name}.`);
    await loadIngredients();
    if (selectedDetail?.ingredient.id === row.id) {
      await loadDetail(row.id);
    }
  }

  async function handleOpeningStock(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedDetail) return;
    setError(null);
    setNotice(null);
    const res = await fetch("/api/inventory/opening-stock", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ingredientId: selectedDetail.ingredient.id,
        quantity: openQty,
        unit: openUnit,
        unitCostPaise: canViewCost && openCostPaise.trim() ? openCostPaise.trim() : null,
        batchCode: openBatchCode.trim() || null,
        expiryDate: openExpiryDate.trim() || null,
      }),
    });
    const json = (await res.json()) as { message?: string };
    if (!res.ok) {
      setError(json.message ?? "Failed to record opening stock.");
      return;
    }
    setOpenQty("");
    setOpenCostPaise("");
    setOpenBatchCode("");
    setOpenExpiryDate("");
    setNotice("Opening stock recorded.");
    await loadIngredients();
    await loadDetail(selectedDetail.ingredient.id);
  }

  async function handleManualMovement(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedDetail) return;
    setError(null);
    setNotice(null);
    const res = await fetch("/api/inventory/movements", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ingredientId: selectedDetail.ingredient.id,
        movementType: mvType,
        quantity: mvQty,
        unit: mvUnit,
        direction: mvType === "ADJUSTMENT" ? mvDirection : undefined,
        reason: mvReason,
        allowNegativeOverride: mvOverride,
      }),
    });
    const json = (await res.json()) as { message?: string };
    if (!res.ok) {
      setError(json.message ?? "Failed to record movement.");
      return;
    }
    setMvQty("");
    setMvReason("");
    setMvOverride(false);
    setNotice(`Recorded ${mvType} movement.`);
    await loadIngredients();
    await loadDetail(selectedDetail.ingredient.id);
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-7xl flex-col gap-6 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-primary">Inventory</p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Ingredients &amp; Stock Ledger
          </h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="secondary">
            <Link href="/recipes">Recipes</Link>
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

      {canAdjust ? (
        <section
          aria-label="Add ingredient"
          className="rounded-md border border-border bg-card p-4"
        >
          <h2 className="mb-3 text-sm font-semibold">Add ingredient</h2>
          <form
            onSubmit={handleCreateIngredient}
            className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6"
          >
            <label className="flex flex-col gap-1 text-xs font-medium">
              SKU
              <input
                required
                value={sku}
                onChange={(e) => setSku(e.target.value)}
                placeholder="ING-FLOUR"
                className="rounded border border-input bg-background px-2 py-1.5 text-sm"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium lg:col-span-2">
              Name
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Bread Flour"
                className="rounded border border-input bg-background px-2 py-1.5 text-sm"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium">
              Base unit
              <select
                value={baseUnit}
                onChange={(e) => setBaseUnit(e.target.value as BaseUnit)}
                className="rounded border border-input bg-background px-2 py-1.5 text-sm"
              >
                {BASE_UNITS.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium">
              Reorder level ({baseUnit})
              <input
                type="number"
                min="0"
                step="0.001"
                value={reorderLevel}
                onChange={(e) => setReorderLevel(e.target.value)}
                className="rounded border border-input bg-background px-2 py-1.5 text-sm"
              />
            </label>
            {canViewCost ? (
              <label className="flex flex-col gap-1 text-xs font-medium">
                Default cost (paise/{baseUnit})
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={defaultCostPaise}
                  onChange={(e) => setDefaultCostPaise(e.target.value)}
                  placeholder="Optional"
                  className="rounded border border-input bg-background px-2 py-1.5 text-sm"
                />
              </label>
            ) : null}
            <div className="flex flex-wrap items-end gap-3 sm:col-span-2 lg:col-span-6">
              <label className="flex items-center gap-2 text-xs font-medium">
                <input
                  type="checkbox"
                  checked={isPerishable}
                  onChange={(e) => setIsPerishable(e.target.checked)}
                />
                Perishable (expiry batches required)
              </label>
              <Button type="submit" size="sm">
                Create ingredient
              </Button>
            </div>
          </form>
        </section>
      ) : null}

      <section aria-label="Ingredient filters" className="flex flex-wrap items-center gap-3">
        <div className="flex flex-wrap gap-1.5">
          {(["ALL", "OUT", "LOW", "EXPIRING", "HEALTHY"] as const).map((st) => (
            <Button
              key={st}
              type="button"
              size="sm"
              variant={statusFilter === st ? "default" : "outline"}
              onClick={() => setStatusFilter(st)}
            >
              {st}
            </Button>
          ))}
        </div>
        <label className="flex items-center gap-2 text-xs font-medium">
          <input
            type="checkbox"
            checked={includeInactive}
            onChange={(e) => setIncludeInactive(e.target.checked)}
          />
          Show deactivated
        </label>
      </section>

      <div className="grid gap-6 lg:grid-cols-3">
        <section className="space-y-3 lg:col-span-2" aria-label="Ingredients list">
          {loading ? (
            <p className="text-sm text-muted-foreground">Loading ingredients…</p>
          ) : ingredients.length === 0 ? (
            <p className="rounded-md border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
              No ingredients found.
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              {ingredients.map((row) => (
                <div
                  key={row.id}
                  data-testid={`ingredient-row-${row.sku}`}
                  className="flex flex-col gap-3 rounded-md border border-border bg-card p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium break-words">{row.name}</span>
                      <code className="rounded bg-secondary px-1.5 py-0.5 text-xs">{row.sku}</code>
                      <span
                        data-testid={`stock-status-${row.sku}`}
                        className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold ${STATUS_BADGE_CLASS[row.stockStatus]}`}
                      >
                        {row.stockStatus}
                      </span>
                      {!row.isActive ? (
                        <span className="rounded border border-slate-300 bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-700">
                          Inactive
                        </span>
                      ) : null}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      On hand:{" "}
                      <strong className="text-foreground">
                        {formatQtyDisplay(row.onHandBase)} {row.baseUnit}
                      </strong>{" "}
                      · Reorder: {formatQtyDisplay(row.reorderLevelBase)} {row.baseUnit}
                      {row.earliestExpiryDate ? ` · Next expiry: ${row.earliestExpiryDate}` : ""}
                      {canViewCost && row.unitCostPaise !== undefined
                        ? ` · Cost: ${formatInr(BigInt(row.unitCostPaise))}/${row.baseUnit}`
                        : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void loadDetail(row.id)}
                    >
                      Ledger &amp; actions
                    </Button>
                    {canAdjust ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => void handleToggleActive(row)}
                      >
                        {row.isActive ? "Deactivate" : "Reactivate"}
                      </Button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <aside
          className="space-y-4 rounded-md border border-border bg-card p-4"
          aria-label="Ingredient detail"
        >
          {detailLoading ? (
            <p className="text-sm text-muted-foreground">Loading detail…</p>
          ) : !selectedDetail ? (
            <p className="text-sm text-muted-foreground">
              Select an ingredient to inspect batches, movement ledger, or record stock changes.
            </p>
          ) : (
            <>
              <div className="space-y-1 border-b border-border pb-3">
                <h2 className="text-base font-semibold">{selectedDetail.ingredient.name}</h2>
                <p className="text-xs text-muted-foreground">
                  {selectedDetail.ingredient.sku} · Base unit:{" "}
                  <strong>{selectedDetail.ingredient.baseUnit}</strong> · On hand:{" "}
                  <strong>
                    {formatQtyDisplay(selectedDetail.ingredient.onHandBase)}{" "}
                    {selectedDetail.ingredient.baseUnit}
                  </strong>
                </p>
              </div>

              {canAdjust ? (
                <form
                  onSubmit={handleOpeningStock}
                  className="space-y-2 border-b border-border pb-3"
                >
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Opening stock
                  </h3>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      required
                      type="number"
                      min="0.001"
                      step="0.001"
                      placeholder="Qty"
                      aria-label="Opening stock quantity"
                      value={openQty}
                      onChange={(e) => setOpenQty(e.target.value)}
                      className="rounded border border-input bg-background px-2 py-1 text-sm"
                    />
                    <select
                      aria-label="Opening stock unit"
                      value={openUnit}
                      onChange={(e) => setOpenUnit(e.target.value)}
                      className="rounded border border-input bg-background px-2 py-1 text-sm"
                    >
                      {getCompatibleUnits(selectedDetail.ingredient.baseUnit).map((u) => (
                        <option key={u} value={u}>
                          {u}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      placeholder="Batch code"
                      aria-label="Batch code"
                      value={openBatchCode}
                      onChange={(e) => setOpenBatchCode(e.target.value)}
                      className="rounded border border-input bg-background px-2 py-1 text-sm"
                    />
                    <input
                      type="date"
                      aria-label="Expiry date"
                      required={selectedDetail.ingredient.isPerishable}
                      value={openExpiryDate}
                      onChange={(e) => setOpenExpiryDate(e.target.value)}
                      className="rounded border border-input bg-background px-2 py-1 text-sm"
                    />
                  </div>
                  {canViewCost ? (
                    <input
                      type="number"
                      min="0"
                      step="1"
                      placeholder={`Unit cost (paise/${selectedDetail.ingredient.baseUnit})`}
                      aria-label="Opening unit cost paise"
                      value={openCostPaise}
                      onChange={(e) => setOpenCostPaise(e.target.value)}
                      className="w-full rounded border border-input bg-background px-2 py-1 text-sm"
                    />
                  ) : null}
                  <Button type="submit" size="sm" className="w-full">
                    Record opening stock
                  </Button>
                </form>
              ) : null}

              {canAdjust ? (
                <form
                  onSubmit={handleManualMovement}
                  className="space-y-2 border-b border-border pb-3"
                >
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Record movement
                  </h3>
                  <select
                    aria-label="Movement type"
                    value={mvType}
                    onChange={(e) => setMvType(e.target.value as ManualMovementType)}
                    className="w-full rounded border border-input bg-background px-2 py-1 text-sm"
                  >
                    {MANUAL_MOVEMENT_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                  {mvType === "ADJUSTMENT" ? (
                    <select
                      aria-label="Adjustment direction"
                      value={mvDirection}
                      onChange={(e) => setMvDirection(e.target.value as "IN" | "OUT")}
                      className="w-full rounded border border-input bg-background px-2 py-1 text-sm"
                    >
                      <option value="OUT">OUT (decrease)</option>
                      <option value="IN">IN (increase)</option>
                    </select>
                  ) : null}
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      required
                      type="number"
                      min="0.001"
                      step="0.001"
                      placeholder="Qty"
                      aria-label="Movement quantity"
                      value={mvQty}
                      onChange={(e) => setMvQty(e.target.value)}
                      className="rounded border border-input bg-background px-2 py-1 text-sm"
                    />
                    <select
                      aria-label="Movement unit"
                      value={mvUnit}
                      onChange={(e) => setMvUnit(e.target.value)}
                      className="rounded border border-input bg-background px-2 py-1 text-sm"
                    >
                      {ENTRY_UNITS.map((u) => (
                        <option key={u} value={u}>
                          {u}
                        </option>
                      ))}
                    </select>
                  </div>
                  <input
                    required
                    placeholder="Reason (required)"
                    aria-label="Movement reason"
                    value={mvReason}
                    onChange={(e) => setMvReason(e.target.value)}
                    className="w-full rounded border border-input bg-background px-2 py-1 text-sm"
                  />
                  {canNegativeOverride ? (
                    <label className="flex items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={mvOverride}
                        onChange={(e) => setMvOverride(e.target.checked)}
                      />
                      Allow negative stock override (D3)
                    </label>
                  ) : null}
                  <Button type="submit" size="sm" variant="secondary" className="w-full">
                    Post movement
                  </Button>
                </form>
              ) : null}

              <div className="space-y-2 border-b border-border pb-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Batches ({selectedDetail.batches.length})
                </h3>
                {selectedDetail.batches.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No batches recorded.</p>
                ) : (
                  <ul className="space-y-1 text-xs">
                    {selectedDetail.batches.map((b) => (
                      <li key={b.id} className="rounded bg-secondary/50 px-2 py-1">
                        {b.batchCode ?? "Batch"} · Remaining{" "}
                        <strong>
                          {formatQtyDisplay(b.remainingQtyBase)} /{" "}
                          {formatQtyDisplay(b.receivedQtyBase)}
                        </strong>
                        {b.expiryDate ? ` · Exp ${b.expiryDate}` : ""}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Recent movements ({selectedDetail.movements.length})
                </h3>
                {selectedDetail.movements.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No movements yet.</p>
                ) : (
                  <ul className="max-h-72 space-y-1.5 overflow-y-auto text-xs">
                    {selectedDetail.movements.map((m) => (
                      <li key={m.id} className="rounded border border-border px-2 py-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold">{m.movementType}</span>
                          <span className="font-mono">
                            {m.quantityDeltaBase.startsWith("-") ? "" : "+"}
                            {formatQtyDisplay(m.quantityDeltaBase)}
                          </span>
                        </div>
                        {m.reason ? <p className="text-muted-foreground">{m.reason}</p> : null}
                        {m.overrideBy ? (
                          <p className="text-[11px] font-medium text-amber-800">
                            Negative override logged
                          </p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </aside>
      </div>
    </main>
  );
}
