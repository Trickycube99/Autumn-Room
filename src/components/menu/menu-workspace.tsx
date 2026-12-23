"use client";

import { type FormEvent, useState } from "react";
import { DraftNotice } from "@/components/pwa/draft-notice";
import { useFormDraft } from "@/components/pwa/use-form-draft";
import { Button } from "@/components/ui/button";
import { getOfflineWriteError } from "@/lib/connectivity";
import { formatInr, parseRupeesToPaise } from "@/lib/money";
import type { ModifierKind, SerializedMenuSnapshot } from "@/server/services/menu";

type Feedback = { kind: "success" | "error"; message: string } | null;

function StatusBanner({ feedback }: { feedback: Feedback }) {
  if (!feedback) return null;
  if (feedback.kind === "success") {
    return (
      <div
        role="status"
        className="rounded-md border border-[#15803d]/30 bg-[#f0fdf4] px-3 py-2 text-sm text-[#166534]"
      >
        {feedback.message}
      </div>
    );
  }
  return (
    <div
      role="alert"
      className="rounded-md border border-[#b91c1c]/40 bg-[#fef2f2] px-3 py-2 text-sm text-[#991b1b]"
    >
      {feedback.message}
    </div>
  );
}

function parseSignedRupeesToPaise(input: string): bigint {
  const trimmed = input.trim().replace(/^₹\s*/, "");
  if (trimmed.startsWith("-")) {
    return -parseRupeesToPaise(trimmed.slice(1));
  }
  if (trimmed.startsWith("+")) {
    return parseRupeesToPaise(trimmed.slice(1));
  }
  return parseRupeesToPaise(trimmed);
}

function paiseToRupeeInput(paiseStr: string): string {
  const val = BigInt(paiseStr);
  const neg = val < 0n;
  const abs = neg ? -val : val;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, "0");
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

const inputCls =
  "block h-10 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60";

export interface MenuWorkspaceProps {
  initialData: SerializedMenuSnapshot;
  canManage: boolean;
  userId?: string;
}

export function MenuWorkspace({
  initialData,
  canManage,
  userId = "anonymous",
}: MenuWorkspaceProps) {
  const [data, setData] = useState<SerializedMenuSnapshot>(initialData);
  const [search, setSearch] = useState("");

  // Categories state
  const [newCatName, setNewCatName] = useState("");
  const [newCatSort, setNewCatSort] = useState("0");
  const [catFeedback, setCatFeedback] = useState<Feedback>(null);

  // Product create/edit state
  const [editingProductId, setEditingProductId] = useState<string | null>(null);
  const [prodName, setProdName] = useState("");
  const [prodSku, setProdSku] = useState("");
  const [prodCategoryId, setProdCategoryId] = useState(initialData.categories[0]?.id ?? "");
  const [prodTaxCategoryId, setProdTaxCategoryId] = useState(
    initialData.taxCategories[0]?.id ?? "",
  );
  const [prodPrice, setProdPrice] = useState("");
  const [prodDesc, setProdDesc] = useState("");
  const [prodHsn, setProdHsn] = useState("");
  const [prodStation, setProdStation] = useState("");
  const [prodImageUrl, setProdImageUrl] = useState("");
  const [prodRequiresCompletion, setProdRequiresCompletion] = useState(false);
  const [prodFeedback, setProdFeedback] = useState<Feedback>(null);

  // Variant form state
  const [variantProductId, setVariantProductId] = useState(initialData.products[0]?.id ?? "");
  const [variantName, setVariantName] = useState("");
  const [variantDelta, setVariantDelta] = useState("0.00");
  const [variantFeedback, setVariantFeedback] = useState<Feedback>(null);

  // Modifier group & modifier state
  const [groupName, setGroupName] = useState("");
  const [groupMin, setGroupMin] = useState("0");
  const [groupMax, setGroupMax] = useState("1");
  const [groupFeedback, setGroupFeedback] = useState<Feedback>(null);

  const [modGroupId, setModGroupId] = useState(initialData.modifierGroups[0]?.id ?? "");
  const [modName, setModName] = useState("");
  const [modKind, setModKind] = useState<ModifierKind>("ADD_ON");
  const [modDelta, setModDelta] = useState("0.00");
  const [modFeedback, setModFeedback] = useState<Feedback>(null);

  // Versioned modifier price change state
  const [priceEditModId, setPriceEditModId] = useState<string | null>(null);
  const [priceEditDelta, setPriceEditDelta] = useState("");
  const [priceEditEffectiveFrom, setPriceEditEffectiveFrom] = useState("");
  const [priceEditReason, setPriceEditReason] = useState("");
  const [expandedModProdId, setExpandedModProdId] = useState<string | null>(null);

  const productDraft = useFormDraft({
    formName: "product-editor",
    userId,
    disabled: !canManage,
    currentData: {
      prodName,
      prodSku,
      prodCategoryId,
      prodTaxCategoryId,
      prodPrice,
      prodDesc,
      prodHsn,
      prodStation,
      prodImageUrl,
      prodRequiresCompletion,
    },
    hasContent: (d) =>
      d.prodName.trim().length > 0 ||
      d.prodSku.trim().length > 0 ||
      d.prodPrice.trim().length > 0 ||
      d.prodDesc.trim().length > 0,
    onRestore: (d) => {
      setProdName(d.prodName);
      setProdSku(d.prodSku);
      setProdCategoryId(d.prodCategoryId);
      setProdTaxCategoryId(d.prodTaxCategoryId);
      setProdPrice(d.prodPrice);
      setProdDesc(d.prodDesc);
      setProdHsn(d.prodHsn);
      setProdStation(d.prodStation);
      setProdImageUrl(d.prodImageUrl);
      setProdRequiresCompletion(d.prodRequiresCompletion);
    },
  });

  async function refreshMenu(nextSearch = search) {
    const query = new URLSearchParams();
    if (nextSearch.trim()) query.set("search", nextSearch.trim());
    const res = await fetch(`/api/menu?${query.toString()}`);
    if (res.ok) {
      const fresh = (await res.json()) as SerializedMenuSnapshot;
      setData(fresh);
      if (!prodCategoryId && fresh.categories[0]) setProdCategoryId(fresh.categories[0].id);
      if (!prodTaxCategoryId && fresh.taxCategories[0]) {
        setProdTaxCategoryId(fresh.taxCategories[0].id);
      }
      if (!modGroupId && fresh.modifierGroups[0]) setModGroupId(fresh.modifierGroups[0].id);
      if (!variantProductId && fresh.products[0]) setVariantProductId(fresh.products[0].id);
    }
  }

  function resetProductForm() {
    setEditingProductId(null);
    setProdName("");
    setProdSku("");
    setProdPrice("");
    setProdDesc("");
    setProdHsn("");
    setProdStation("");
    setProdImageUrl("");
    setProdRequiresCompletion(false);
  }

  async function handleCreateCategory(e: FormEvent) {
    e.preventDefault();
    setCatFeedback(null);
    const res = await fetch("/api/menu/categories", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: newCatName, sortOrder: Number(newCatSort) || 0 }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      message?: string;
      category?: { id: string };
    };
    if (!res.ok) {
      setCatFeedback({ kind: "error", message: body.message || "Could not create category." });
      return;
    }
    setNewCatName("");
    setNewCatSort("0");
    if (body.category?.id && !prodCategoryId) setProdCategoryId(body.category.id);
    setCatFeedback({ kind: "success", message: "Category created." });
    await refreshMenu();
  }

  async function handleUpdateCategory(
    id: string,
    patch: { name?: string; sortOrder?: number; isActive?: boolean },
  ) {
    setCatFeedback(null);
    const res = await fetch(`/api/menu/categories/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    if (!res.ok) {
      setCatFeedback({ kind: "error", message: body.message || "Could not update category." });
      return;
    }
    await refreshMenu();
  }

  async function handleSaveProduct(e: FormEvent) {
    e.preventDefault();
    setProdFeedback(null);
    const offlineError = getOfflineWriteError();
    if (offlineError) {
      setProdFeedback({ kind: "error", message: offlineError });
      return;
    }
    let basePricePaise: bigint;
    try {
      basePricePaise = parseRupeesToPaise(prodPrice);
    } catch (err) {
      setProdFeedback({
        kind: "error",
        message: err instanceof Error ? err.message : "Invalid price.",
      });
      return;
    }

    const payload = {
      categoryId: prodCategoryId,
      taxCategoryId: prodTaxCategoryId,
      sku: prodSku,
      name: prodName,
      description: prodDesc || null,
      basePricePaise: basePricePaise.toString(),
      hsnCode: prodHsn || null,
      imageUrl: prodImageUrl || null,
      station: prodStation || null,
      requiresItemCompletion: prodRequiresCompletion,
    };

    const res = editingProductId
      ? await fetch(`/api/menu/products/${editingProductId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        })
      : await fetch("/api/menu/products", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });

    const body = (await res.json().catch(() => ({}))) as {
      message?: string;
      product?: { id: string };
    };
    if (!res.ok) {
      setProdFeedback({ kind: "error", message: body.message || "Could not save product." });
      return;
    }
    if (body.product?.id && !variantProductId) setVariantProductId(body.product.id);
    setProdFeedback({
      kind: "success",
      message: editingProductId ? "Product updated." : "Product created.",
    });
    await productDraft.clear();
    resetProductForm();
    await refreshMenu();
  }

  async function handleToggleProduct(
    id: string,
    patch: { isAvailable?: boolean; isActive?: boolean },
  ) {
    setProdFeedback(null);
    const res = await fetch(`/api/menu/products/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    if (!res.ok) {
      setProdFeedback({ kind: "error", message: body.message || "Update failed." });
      return;
    }
    await refreshMenu();
  }

  async function handleAddVariant(e: FormEvent) {
    e.preventDefault();
    setVariantFeedback(null);
    let delta: bigint;
    try {
      delta = parseSignedRupeesToPaise(variantDelta);
    } catch (err) {
      setVariantFeedback({
        kind: "error",
        message: err instanceof Error ? err.message : "Invalid price delta.",
      });
      return;
    }
    const res = await fetch("/api/menu/variants", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        productId: variantProductId,
        name: variantName,
        priceDeltaPaise: delta.toString(),
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    if (!res.ok) {
      setVariantFeedback({ kind: "error", message: body.message || "Could not add variant." });
      return;
    }
    setVariantName("");
    setVariantDelta("0.00");
    setVariantFeedback({ kind: "success", message: "Variant added." });
    await refreshMenu();
  }

  async function handleCreateGroup(e: FormEvent) {
    e.preventDefault();
    setGroupFeedback(null);
    const res = await fetch("/api/menu/modifier-groups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: groupName,
        minSelect: Number(groupMin),
        maxSelect: Number(groupMax),
      }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      message?: string;
      modifierGroup?: { id: string };
    };
    if (!res.ok) {
      setGroupFeedback({ kind: "error", message: body.message || "Could not create group." });
      return;
    }
    setGroupName("");
    await refreshMenu();
    if (body.modifierGroup?.id) setModGroupId(body.modifierGroup.id);
    setGroupFeedback({ kind: "success", message: "Modifier group created." });
  }

  async function handleCreateModifier(e: FormEvent) {
    e.preventDefault();
    setModFeedback(null);
    let delta: bigint;
    try {
      delta = parseSignedRupeesToPaise(modDelta);
    } catch (err) {
      setModFeedback({
        kind: "error",
        message: err instanceof Error ? err.message : "Invalid price delta.",
      });
      return;
    }
    const res = await fetch("/api/menu/modifiers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        modifierGroupId: modGroupId,
        name: modName,
        kind: modKind,
        priceDeltaPaise: delta.toString(),
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    if (!res.ok) {
      setModFeedback({ kind: "error", message: body.message || "Could not add modifier." });
      return;
    }
    setModName("");
    setModDelta("0.00");
    setModFeedback({ kind: "success", message: "Modifier added." });
    await refreshMenu();
  }

  async function handleModifierPriceChange(e: FormEvent) {
    e.preventDefault();
    if (!priceEditModId) return;
    setModFeedback(null);
    let delta: bigint;
    try {
      delta = parseSignedRupeesToPaise(priceEditDelta);
    } catch (err) {
      setModFeedback({
        kind: "error",
        message: err instanceof Error ? err.message : "Invalid price delta.",
      });
      return;
    }
    const res = await fetch(`/api/menu/modifiers/${priceEditModId}/price`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        priceDeltaPaise: delta.toString(),
        effectiveFrom: priceEditEffectiveFrom,
        reason: priceEditReason || null,
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    if (!res.ok) {
      setModFeedback({
        kind: "error",
        message: body.message || "Could not change modifier price.",
      });
      return;
    }
    setPriceEditModId(null);
    setPriceEditDelta("");
    setPriceEditEffectiveFrom("");
    setPriceEditReason("");
    setModFeedback({ kind: "success", message: "Modifier price version created." });
    await refreshMenu();
  }

  async function handleToggleModifierGroupLink(productId: string, groupId: string) {
    const product = data.products.find((p) => p.id === productId);
    if (!product) return;
    const exists = product.modifierGroupIds.includes(groupId);
    const next = exists
      ? product.modifierGroupIds.filter((id) => id !== groupId)
      : [...product.modifierGroupIds, groupId];
    await fetch(`/api/menu/products/${productId}/modifier-groups`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modifierGroupIds: next }),
    });
    await refreshMenu();
  }

  return (
    <div className="space-y-8">
      {productDraft.pendingDraft ? (
        <DraftNotice
          savedAt={productDraft.pendingDraft.savedAt}
          label="product editor draft"
          onRestore={productDraft.restore}
          onDiscard={() => void productDraft.discard()}
        />
      ) : null}
      {/* 1. Categories */}
      <section className="space-y-4 rounded-md border border-border bg-card p-5">
        <div>
          <h2 className="text-lg font-semibold">Categories</h2>
          <p className="text-sm text-muted-foreground">
            Deactivate categories instead of deleting them.
          </p>
        </div>
        <StatusBanner feedback={catFeedback} />
        {canManage ? (
          <form onSubmit={handleCreateCategory} className="flex flex-wrap items-end gap-3">
            <div className="min-w-44 flex-1 space-y-1">
              <label htmlFor="cat-name" className="block text-sm font-medium">
                Category name
              </label>
              <input
                id="cat-name"
                className={inputCls}
                value={newCatName}
                onChange={(e) => setNewCatName(e.target.value)}
                required
              />
            </div>
            <div className="w-24 space-y-1">
              <label htmlFor="cat-sort" className="block text-sm font-medium">
                Sort
              </label>
              <input
                id="cat-sort"
                type="number"
                className={inputCls}
                value={newCatSort}
                onChange={(e) => setNewCatSort(e.target.value)}
              />
            </div>
            <Button type="submit">Add category</Button>
          </form>
        ) : null}

        {data.categories.length === 0 ? (
          <p className="text-sm text-muted-foreground">No categories yet.</p>
        ) : (
          <ul className="space-y-2">
            {data.categories.map((cat) => (
              <li
                key={cat.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded border border-border px-3 py-2 text-sm [content-visibility:auto]"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs text-muted-foreground">#{cat.sortOrder}</span>
                  <span className="font-medium">{cat.name}</span>
                  <span className="rounded bg-secondary px-2 py-0.5 text-xs text-secondary-foreground">
                    {cat.isActive ? "Active" : "Inactive"}
                  </span>
                </div>
                {canManage ? (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        handleUpdateCategory(cat.id, { sortOrder: Math.max(0, cat.sortOrder - 1) })
                      }
                    >
                      Move up
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => handleUpdateCategory(cat.id, { sortOrder: cat.sortOrder + 1 })}
                    >
                      Move down
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => handleUpdateCategory(cat.id, { isActive: !cat.isActive })}
                    >
                      {cat.isActive ? "Deactivate" : "Reactivate"}
                    </Button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 2. Products */}
      <section className="space-y-5 rounded-md border border-border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Products</h2>
            <p className="text-sm text-muted-foreground">
              Prices are stored in integer paise. Products are deactivated, never deleted.
            </p>
          </div>
          <div className="flex gap-2">
            <input
              aria-label="Search products"
              className="h-10 w-52 rounded-md border border-border bg-background px-3 text-sm"
              placeholder="Search name or SKU..."
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                void refreshMenu(e.target.value);
              }}
            />
          </div>
        </div>

        <StatusBanner feedback={prodFeedback} />

        {canManage ? (
          <form
            onSubmit={handleSaveProduct}
            className="grid gap-3 rounded border p-4 sm:grid-cols-2"
          >
            <div className="sm:col-span-2">
              <h3 className="font-medium">
                {editingProductId ? "Edit product" : "Create product"}
              </h3>
            </div>
            <div className="space-y-1">
              <label htmlFor="prod-name" className="block text-sm font-medium">
                Product name
              </label>
              <input
                id="prod-name"
                className={inputCls}
                value={prodName}
                onChange={(e) => setProdName(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="prod-sku" className="block text-sm font-medium">
                SKU
              </label>
              <input
                id="prod-sku"
                className={inputCls}
                placeholder="BRG-001"
                value={prodSku}
                onChange={(e) => setProdSku(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="prod-cat" className="block text-sm font-medium">
                Category
              </label>
              <select
                id="prod-cat"
                className={inputCls}
                value={prodCategoryId}
                onChange={(e) => setProdCategoryId(e.target.value)}
                required
              >
                <option value="">Select category...</option>
                {data.categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label htmlFor="prod-tax" className="block text-sm font-medium">
                Tax category
              </label>
              <select
                id="prod-tax"
                className={inputCls}
                value={prodTaxCategoryId}
                onChange={(e) => setProdTaxCategoryId(e.target.value)}
                required
              >
                <option value="">Select tax category...</option>
                {data.taxCategories.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.code} — {t.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label htmlFor="prod-price" className="block text-sm font-medium">
                Base price (₹)
              </label>
              <input
                id="prod-price"
                className={inputCls}
                placeholder="249.00"
                value={prodPrice}
                onChange={(e) => setProdPrice(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="prod-hsn" className="block text-sm font-medium">
                HSN code (optional)
              </label>
              <input
                id="prod-hsn"
                className={inputCls}
                value={prodHsn}
                onChange={(e) => setProdHsn(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="prod-station" className="block text-sm font-medium">
                Kitchen station (optional)
              </label>
              <input
                id="prod-station"
                className={inputCls}
                placeholder="GRILL"
                value={prodStation}
                onChange={(e) => setProdStation(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="prod-image" className="block text-sm font-medium">
                Image URL (optional)
              </label>
              <input
                id="prod-image"
                className={inputCls}
                placeholder="https://..."
                value={prodImageUrl}
                onChange={(e) => setProdImageUrl(e.target.value)}
              />
            </div>
            <div className="space-y-1 sm:col-span-2">
              <label htmlFor="prod-desc" className="block text-sm font-medium">
                Description (optional)
              </label>
              <input
                id="prod-desc"
                className={inputCls}
                value={prodDesc}
                onChange={(e) => setProdDesc(e.target.value)}
              />
            </div>
            <div className="flex items-center gap-2 sm:col-span-2">
              <input
                id="prod-req-comp"
                type="checkbox"
                checked={prodRequiresCompletion}
                onChange={(e) => setProdRequiresCompletion(e.target.checked)}
                className="h-4 w-4 accent-primary"
              />
              <label htmlFor="prod-req-comp" className="text-sm font-medium">
                Requires item-level KDS completion
              </label>
            </div>
            <div className="flex flex-wrap gap-2 sm:col-span-2">
              <Button
                type="submit"
                disabled={data.categories.length === 0 || data.taxCategories.length === 0}
              >
                {editingProductId ? "Update product" : "Create product"}
              </Button>
              {editingProductId ? (
                <Button type="button" variant="outline" onClick={resetProductForm}>
                  Cancel edit
                </Button>
              ) : null}
            </div>
          </form>
        ) : null}

        {data.products.length === 0 ? (
          <p className="text-sm text-muted-foreground">No products found.</p>
        ) : (
          <div className="space-y-3">
            {data.products.map((prod) => (
              <article
                key={prod.id}
                className="space-y-3 rounded-md border border-border p-4 text-sm [content-visibility:auto]"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-semibold">
                      {prod.name}{" "}
                      <span className="font-mono text-xs text-muted-foreground">({prod.sku})</span>
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {prod.categoryName} · {prod.taxCategoryCode}
                      {prod.station ? ` · ${prod.station}` : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">{formatInr(BigInt(prod.basePricePaise))}</span>
                    <span className="rounded bg-secondary px-2 py-0.5 text-xs font-medium">
                      {prod.isAvailable ? "Available" : "Unavailable"}
                    </span>
                    <span className="rounded bg-secondary px-2 py-0.5 text-xs font-medium">
                      {prod.isActive ? "Active" : "Inactive"}
                    </span>
                  </div>
                </div>

                {prod.variants.length > 0 ? (
                  <p className="text-xs text-muted-foreground">
                    Variants:{" "}
                    {prod.variants
                      .map((v) => `${v.name} (${formatInr(BigInt(v.priceDeltaPaise))})`)
                      .join(", ")}
                  </p>
                ) : null}

                {canManage ? (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setEditingProductId(prod.id);
                        setProdName(prod.name);
                        setProdSku(prod.sku);
                        setProdCategoryId(prod.categoryId);
                        setProdTaxCategoryId(prod.taxCategoryId);
                        setProdPrice(paiseToRupeeInput(prod.basePricePaise));
                        setProdDesc(prod.description ?? "");
                        setProdHsn(prod.hsnCode ?? "");
                        setProdStation(prod.station ?? "");
                        setProdImageUrl(prod.imageUrl ?? "");
                        setProdRequiresCompletion(prod.requiresItemCompletion);
                      }}
                    >
                      Edit
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        handleToggleProduct(prod.id, { isAvailable: !prod.isAvailable })
                      }
                    >
                      {prod.isAvailable ? "Mark unavailable" : "Mark available"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => handleToggleProduct(prod.id, { isActive: !prod.isActive })}
                    >
                      {prod.isActive ? "Deactivate" : "Reactivate"}
                    </Button>
                  </div>
                ) : null}

                {canManage && data.modifierGroups.length > 0 ? (
                  <div className="pt-1 text-xs">
                    <button
                      type="button"
                      className="font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                      aria-expanded={expandedModProdId === prod.id}
                      onClick={() =>
                        setExpandedModProdId((prev) => (prev === prod.id ? null : prod.id))
                      }
                    >
                      {expandedModProdId === prod.id ? "Hide" : "Manage"} modifier groups (
                      {prod.modifierGroupIds.length} linked)
                    </button>
                    {expandedModProdId === prod.id ? (
                      <div className="mt-2 flex flex-wrap items-center gap-3">
                        {data.modifierGroups.map((g) => (
                          <label key={g.id} className="flex items-center gap-1.5">
                            <input
                              type="checkbox"
                              checked={prod.modifierGroupIds.includes(g.id)}
                              onChange={() => handleToggleModifierGroupLink(prod.id, g.id)}
                              className="h-3.5 w-3.5 accent-primary"
                            />
                            {g.name}
                          </label>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </article>
            ))}
          </div>
        )}

        {canManage && data.products.length > 0 ? (
          <form
            onSubmit={handleAddVariant}
            className="grid gap-3 rounded border p-4 sm:grid-cols-4"
          >
            <h3 className="font-medium sm:col-span-4">Add product variant</h3>
            <div className="sm:col-span-4">
              <StatusBanner feedback={variantFeedback} />
            </div>
            <div className="space-y-1">
              <label htmlFor="var-prod" className="block text-xs font-medium">
                Product
              </label>
              <select
                id="var-prod"
                className={inputCls}
                value={variantProductId}
                onChange={(e) => setVariantProductId(e.target.value)}
              >
                {data.products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label htmlFor="var-name" className="block text-xs font-medium">
                Variant name
              </label>
              <input
                id="var-name"
                className={inputCls}
                placeholder="Large"
                value={variantName}
                onChange={(e) => setVariantName(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="var-delta" className="block text-xs font-medium">
                Price delta (₹)
              </label>
              <input
                id="var-delta"
                className={inputCls}
                value={variantDelta}
                onChange={(e) => setVariantDelta(e.target.value)}
                required
              />
            </div>
            <div className="flex items-end">
              <Button type="submit">Add variant</Button>
            </div>
          </form>
        ) : null}
      </section>

      {/* 3. Modifier groups & versioned modifiers */}
      <section className="space-y-5 rounded-md border border-border bg-card p-5">
        <div>
          <h2 className="text-lg font-semibold">Modifier groups & modifiers</h2>
          <p className="text-sm text-muted-foreground">
            Price changes create a new effective-dated modifier version (MEN-03).
          </p>
        </div>

        {canManage ? (
          <div className="grid gap-4 lg:grid-cols-2">
            <form onSubmit={handleCreateGroup} className="space-y-3 rounded border p-4">
              <h3 className="font-medium">Create modifier group</h3>
              <StatusBanner feedback={groupFeedback} />
              <div className="space-y-1">
                <label htmlFor="mg-name" className="block text-sm font-medium">
                  Group name
                </label>
                <input
                  id="mg-name"
                  className={inputCls}
                  placeholder="Toppings"
                  value={groupName}
                  onChange={(e) => setGroupName(e.target.value)}
                  required
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label htmlFor="mg-min" className="block text-sm font-medium">
                    Min select
                  </label>
                  <input
                    id="mg-min"
                    type="number"
                    min={0}
                    className={inputCls}
                    value={groupMin}
                    onChange={(e) => setGroupMin(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="mg-max" className="block text-sm font-medium">
                    Max select
                  </label>
                  <input
                    id="mg-max"
                    type="number"
                    min={0}
                    className={inputCls}
                    value={groupMax}
                    onChange={(e) => setGroupMax(e.target.value)}
                  />
                </div>
              </div>
              <Button type="submit">Add group</Button>
            </form>

            <form onSubmit={handleCreateModifier} className="space-y-3 rounded border p-4">
              <h3 className="font-medium">Add modifier</h3>
              <StatusBanner feedback={modFeedback} />
              <div className="space-y-1">
                <label htmlFor="mod-group" className="block text-sm font-medium">
                  Modifier group
                </label>
                <select
                  id="mod-group"
                  className={inputCls}
                  value={modGroupId}
                  onChange={(e) => setModGroupId(e.target.value)}
                  required
                >
                  <option value="">Select group...</option>
                  {data.modifierGroups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="mod-name" className="block text-sm font-medium">
                    Modifier name
                  </label>
                  <input
                    id="mod-name"
                    className={inputCls}
                    placeholder="Extra cheese"
                    value={modName}
                    onChange={(e) => setModName(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="mod-kind" className="block text-sm font-medium">
                    Kind
                  </label>
                  <select
                    id="mod-kind"
                    className={inputCls}
                    value={modKind}
                    onChange={(e) => setModKind(e.target.value as ModifierKind)}
                  >
                    <option value="ADD_ON">ADD_ON</option>
                    <option value="REMOVE">REMOVE</option>
                    <option value="PREP_NOTE">PREP_NOTE</option>
                  </select>
                </div>
              </div>
              <div className="space-y-1">
                <label htmlFor="mod-delta" className="block text-sm font-medium">
                  Price delta (₹)
                </label>
                <input
                  id="mod-delta"
                  className={inputCls}
                  value={modDelta}
                  onChange={(e) => setModDelta(e.target.value)}
                  required
                />
              </div>
              <Button type="submit" disabled={data.modifierGroups.length === 0}>
                Add modifier
              </Button>
            </form>
          </div>
        ) : null}

        {priceEditModId ? (
          <form
            onSubmit={handleModifierPriceChange}
            className="grid gap-3 rounded border border-primary/40 bg-secondary/40 p-4 sm:grid-cols-4"
          >
            <h3 className="font-medium sm:col-span-4">New effective-dated modifier price</h3>
            <div className="space-y-1">
              <label htmlFor="mp-delta" className="block text-xs font-medium">
                New price delta (₹)
              </label>
              <input
                id="mp-delta"
                className={inputCls}
                value={priceEditDelta}
                onChange={(e) => setPriceEditDelta(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="mp-from" className="block text-xs font-medium">
                Effective from
              </label>
              <input
                id="mp-from"
                type="date"
                className={inputCls}
                value={priceEditEffectiveFrom}
                onChange={(e) => setPriceEditEffectiveFrom(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="mp-reason" className="block text-xs font-medium">
                Reason
              </label>
              <input
                id="mp-reason"
                className={inputCls}
                value={priceEditReason}
                onChange={(e) => setPriceEditReason(e.target.value)}
              />
            </div>
            <div className="flex items-end gap-2">
              <Button type="submit">Save version</Button>
              <Button type="button" variant="outline" onClick={() => setPriceEditModId(null)}>
                Cancel
              </Button>
            </div>
          </form>
        ) : null}

        <div className="space-y-3">
          {data.modifierGroups.length === 0 ? (
            <p className="text-sm text-muted-foreground">No modifier groups yet.</p>
          ) : (
            data.modifierGroups.map((g) => (
              <div key={g.id} className="space-y-2 rounded border border-border p-4 text-sm">
                <p className="font-medium">
                  {g.name}{" "}
                  <span className="text-xs text-muted-foreground">
                    (select {g.minSelect}–{g.maxSelect})
                  </span>
                </p>
                {g.modifiers.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No modifiers yet.</p>
                ) : (
                  <ul className="space-y-1.5">
                    {g.modifiers.map((m) => (
                      <li
                        key={m.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded bg-secondary px-3 py-1.5"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{m.name}</span>
                          <span className="font-mono text-xs">v{m.version}</span>
                          <span className="text-xs text-muted-foreground">{m.kind}</span>
                          <span className="font-medium">
                            {formatInr(BigInt(m.priceDeltaPaise))}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {m.effectiveFrom} → {m.effectiveTo ?? "open"}
                          </span>
                        </div>
                        {canManage && m.effectiveTo === null ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setPriceEditModId(m.id);
                              setPriceEditDelta(paiseToRupeeInput(m.priceDeltaPaise));
                              setPriceEditEffectiveFrom("");
                              setPriceEditReason("");
                            }}
                          >
                            Change price
                          </Button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
