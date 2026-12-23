"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatInr } from "@/lib/money";
import { ENTRY_UNITS, formatQtyDisplay, type BaseUnit } from "@/lib/quantity";

interface IngredientOption {
  id: string;
  sku: string;
  name: string;
  baseUnit: BaseUnit;
}

interface RecipeSummaryLine {
  id: string;
  ingredientId: string;
  ingredientName: string;
  ingredientSku: string;
  baseUnit: string;
  quantity: string;
  unit: string;
  quantityBase: string;
  wasteFactorPct: string;
  unitCostPaise?: string;
  lineCostPaise?: string;
}

interface ProductRecipeRow {
  productId: string;
  sku: string;
  name: string;
  isActive: boolean;
  activeRecipe: {
    id: string;
    version: number;
    yieldQuantity: string;
    effectiveFrom: string;
    items: RecipeSummaryLine[];
    estimatedCostPaise?: string;
  } | null;
}

interface DraftLine {
  ingredientId: string;
  quantity: string;
  unit: string;
  wasteFactorPct: string;
}

export function RecipesWorkspace({
  canManage,
  canViewCost,
}: {
  canManage: boolean;
  canViewCost: boolean;
}) {
  const [rows, setRows] = useState<ProductRecipeRow[]>([]);
  const [ingredients, setIngredients] = useState<IngredientOption[]>([]);
  const [selectedProductId, setSelectedProductId] = useState<string>("");
  const [yieldQty, setYieldQty] = useState("1");
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [recRes, ingRes] = await Promise.all([
        fetch("/api/recipes"),
        fetch("/api/inventory/ingredients"),
      ]);
      const recJson = (await recRes.json()) as { recipes?: ProductRecipeRow[]; message?: string };
      const ingJson = (await ingRes.json()) as {
        ingredients?: IngredientOption[];
        message?: string;
      };
      if (!recRes.ok) {
        setError(recJson.message ?? "Could not load recipes.");
        return;
      }
      setRows(recJson.recipes ?? []);
      setIngredients(ingJson.ingredients ?? []);
    } catch {
      setError("Network error while loading recipes.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  function selectProduct(row: ProductRecipeRow) {
    setSelectedProductId(row.productId);
    setError(null);
    setNotice(null);
    if (row.activeRecipe) {
      setYieldQty(row.activeRecipe.yieldQuantity);
      setLines(
        row.activeRecipe.items.map((i) => ({
          ingredientId: i.ingredientId,
          quantity: i.quantity,
          unit: i.unit,
          wasteFactorPct: i.wasteFactorPct,
        })),
      );
    } else {
      setYieldQty("1");
      setLines(
        ingredients[0]
          ? [
              {
                ingredientId: ingredients[0].id,
                quantity: "1",
                unit: ingredients[0].baseUnit,
                wasteFactorPct: "0",
              },
            ]
          : [],
      );
    }
  }

  function addLine() {
    if (!ingredients[0]) return;
    setLines((prev) => [
      ...prev,
      {
        ingredientId: ingredients[0]!.id,
        quantity: "1",
        unit: ingredients[0]!.baseUnit,
        wasteFactorPct: "0",
      },
    ]);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedProductId) return;
    setError(null);
    setNotice(null);
    const res = await fetch("/api/recipes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        productId: selectedProductId,
        yieldQuantity: yieldQty || "1",
        items: lines,
      }),
    });
    const json = (await res.json()) as {
      recipe?: { version: number };
      message?: string;
    };
    if (!res.ok) {
      setError(json.message ?? "Could not save recipe.");
      return;
    }
    setNotice(`Saved recipe version v${json.recipe?.version ?? ""}.`);
    await loadAll();
  }

  const selectedRow = rows.find((r) => r.productId === selectedProductId) ?? null;

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-primary">Recipes</p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Product Recipes &amp; Versions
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

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="space-y-2" aria-label="Products with recipes">
          {loading ? (
            <p className="text-sm text-muted-foreground">Loading recipes…</p>
          ) : (
            rows.map((row) => (
              <div
                key={row.productId}
                data-testid={`recipe-product-${row.sku}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-card p-3"
              >
                <div className="min-w-0 space-y-0.5">
                  <p className="font-medium break-words">{row.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {row.sku} ·{" "}
                    {row.activeRecipe ? (
                      <>
                        v{row.activeRecipe.version} ({row.activeRecipe.items.length} lines)
                        {canViewCost && row.activeRecipe.estimatedCostPaise !== undefined
                          ? ` · Est. cost: ${formatInr(BigInt(row.activeRecipe.estimatedCostPaise))}`
                          : ""}
                      </>
                    ) : (
                      "No active recipe"
                    )}
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant={selectedProductId === row.productId ? "default" : "outline"}
                  onClick={() => selectProduct(row)}
                >
                  {canManage ? "Edit recipe" : "View"}
                </Button>
              </div>
            ))
          )}
        </section>

        <section className="rounded-md border border-border bg-card p-4" aria-label="Recipe editor">
          {!selectedRow ? (
            <p className="text-sm text-muted-foreground">
              Select a product to view or edit its recipe.
            </p>
          ) : (
            <form onSubmit={handleSave} className="space-y-4">
              <div>
                <h2 className="text-base font-semibold">{selectedRow.name}</h2>
                <p className="text-xs text-muted-foreground">
                  {selectedRow.activeRecipe
                    ? `Current active version: v${selectedRow.activeRecipe.version}. Saving creates v${selectedRow.activeRecipe.version + 1} (past orders keep their snapshot).`
                    : "No recipe yet. Saving creates v1."}
                </p>
              </div>

              {selectedRow.activeRecipe &&
              canViewCost &&
              selectedRow.activeRecipe.estimatedCostPaise !== undefined ? (
                <p className="rounded bg-secondary/60 px-3 py-1.5 text-sm">
                  Estimated cost per yield:{" "}
                  <strong>{formatInr(BigInt(selectedRow.activeRecipe.estimatedCostPaise))}</strong>
                </p>
              ) : null}

              <label className="flex flex-col gap-1 text-xs font-medium max-w-[180px]">
                Yield quantity
                <input
                  type="number"
                  min="0.001"
                  step="0.001"
                  disabled={!canManage}
                  value={yieldQty}
                  onChange={(e) => setYieldQty(e.target.value)}
                  className="rounded border border-input bg-background px-2 py-1 text-sm"
                />
              </label>

              <div className="space-y-2">
                {lines.map((line, idx) => (
                  <div
                    key={idx}
                    className="grid grid-cols-1 gap-2 rounded border border-border p-2 sm:grid-cols-12"
                  >
                    <select
                      disabled={!canManage}
                      aria-label={`Line ${idx + 1} ingredient`}
                      value={line.ingredientId}
                      onChange={(e) =>
                        setLines((prev) =>
                          prev.map((l, i) =>
                            i === idx ? { ...l, ingredientId: e.target.value } : l,
                          ),
                        )
                      }
                      className="rounded border border-input bg-background px-2 py-1 text-sm sm:col-span-5"
                    >
                      {ingredients.map((ing) => (
                        <option key={ing.id} value={ing.id}>
                          {ing.name} ({ing.baseUnit})
                        </option>
                      ))}
                    </select>
                    <input
                      disabled={!canManage}
                      aria-label={`Line ${idx + 1} quantity`}
                      type="number"
                      min="0.001"
                      step="0.001"
                      value={line.quantity}
                      onChange={(e) =>
                        setLines((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, quantity: e.target.value } : l)),
                        )
                      }
                      className="rounded border border-input bg-background px-2 py-1 text-sm sm:col-span-2"
                    />
                    <select
                      disabled={!canManage}
                      aria-label={`Line ${idx + 1} unit`}
                      value={line.unit}
                      onChange={(e) =>
                        setLines((prev) =>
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
                      disabled={!canManage}
                      aria-label={`Line ${idx + 1} waste percent`}
                      type="number"
                      min="0"
                      max="100"
                      step="0.01"
                      placeholder="Waste %"
                      value={line.wasteFactorPct}
                      onChange={(e) =>
                        setLines((prev) =>
                          prev.map((l, i) =>
                            i === idx ? { ...l, wasteFactorPct: e.target.value } : l,
                          ),
                        )
                      }
                      className="rounded border border-input bg-background px-2 py-1 text-sm sm:col-span-2"
                    />
                    {canManage ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="sm:col-span-1"
                        onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        ×
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>

              {selectedRow.activeRecipe ? (
                <div className="text-xs text-muted-foreground">
                  Saved base quantities:{" "}
                  {selectedRow.activeRecipe.items
                    .map(
                      (i) =>
                        `${i.ingredientName} ${formatQtyDisplay(i.quantityBase)} ${i.baseUnit}`,
                    )
                    .join(", ")}
                </div>
              ) : null}

              {canManage ? (
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={addLine}>
                    Add line
                  </Button>
                  <Button type="submit" size="sm" disabled={lines.length === 0}>
                    Save new recipe version
                  </Button>
                </div>
              ) : null}
            </form>
          )}
        </section>
      </div>
    </main>
  );
}
