"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { DraftNotice } from "@/components/pwa/draft-notice";
import { Button } from "@/components/ui/button";
import { getOfflineWriteError } from "@/lib/connectivity";
import { DRAFT_SAVE_INTERVAL_MS } from "@/lib/draft-store";
import {
  formatBpsPercent,
  formatInr,
  multiplyPaiseByBpsHalfUp,
  parseRupeesToPaise,
} from "@/lib/money";
import {
  clearOrderDraft,
  hasDraftContent,
  loadOrderDraft,
  saveOrderDraft,
  type DirectOrderSource,
  type DraftCartLine,
  type NewOrderDraftData,
  type StoredOrderDraft,
} from "@/lib/order-draft";
import { calculateOrderSummary, parsePercentStringToBps } from "@/lib/order-pricing";
import type { OrderEntryCatalog, OrderEntryProduct } from "@/server/services/order-entry";

const DIRECT_SOURCES: Array<{ value: DirectOrderSource; label: string }> = [
  { value: "PHONE", label: "Phone" },
  { value: "WHATSAPP", label: "WhatsApp" },
  { value: "WALK_IN", label: "Walk-in" },
  { value: "ZOMATO", label: "Zomato" },
  { value: "SWIGGY", label: "Swiggy" },
  { value: "OTHER", label: "Other" },
];

const SETTLEMENT_STATUSES = ["PENDING", "SETTLED", "DISPUTED"] as const;
const COMMISSION_PCT_RE = /^\d+(?:\.\d{1,2})?$/;

const PAYMENT_METHODS = ["CASH", "UPI", "CARD", "ONLINE_AGGREGATOR", "OTHER"] as const;

const inputCls =
  "block h-10 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60";

function newIdempotencyKey(): string {
  return typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `order-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

interface ConfirmedOrder {
  id: string;
  orderNumber: string;
  channel: string;
  fulfilment: string;
  paymentState: string;
  totalPaise: string;
}

export interface NewOrderClientProps {
  catalog: OrderEntryCatalog;
  initialSource: DirectOrderSource;
  userId?: string;
}

export function NewOrderClient({
  catalog,
  initialSource,
  userId = "anonymous",
}: NewOrderClientProps) {
  const [channel, setChannel] = useState<DirectOrderSource>(initialSource);
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [createCustomerIfMissing, setCreateCustomerIfMissing] = useState(true);
  const [lookupMessage, setLookupMessage] = useState<string | null>(null);

  const [fulfilment, setFulfilment] = useState<"PICKUP" | "DELIVERY">("PICKUP");
  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [deliveryAreaId, setDeliveryAreaId] = useState("");

  const [selectedCategoryId, setSelectedCategoryId] = useState<string>("ALL");
  const [productSearch, setProductSearch] = useState("");
  const [cart, setCart] = useState<DraftCartLine[]>([]);

  // Per-product inline customization state
  const [variantSelection, setVariantSelection] = useState<Record<string, string>>({});
  const [modifierSelection, setModifierSelection] = useState<Record<string, string[]>>({});
  const [itemNoteSelection, setItemNoteSelection] = useState<Record<string, string>>({});

  const [discountRupees, setDiscountRupees] = useState("0");
  const [paymentState, setPaymentState] = useState<"UNPAID" | "PARTIAL" | "PAID">("UNPAID");
  const [paymentMethod, setPaymentMethod] = useState<
    "CASH" | "UPI" | "CARD" | "ONLINE_AGGREGATOR" | "OTHER" | ""
  >("UPI");
  const [notes, setNotes] = useState("");

  // WP-08 aggregator-specific fields (ZOMATO / SWIGGY)
  const [aggregatorOrderRef, setAggregatorOrderRef] = useState("");
  const [aggregatorReportedTotalRupees, setAggregatorReportedTotalRupees] = useState("");
  const [commissionMode, setCommissionMode] = useState<"PERCENT" | "AMOUNT">("PERCENT");
  const [commissionInput, setCommissionInput] = useState("");
  const [settlementStatus, setSettlementStatus] = useState<"PENDING" | "SETTLED" | "DISPUTED">(
    "PENDING",
  );
  const [duplicateOrderLink, setDuplicateOrderLink] = useState<{
    id: string;
    orderNumber: string;
  } | null>(null);

  const [pendingDraft, setPendingDraft] = useState<StoredOrderDraft | null>(null);
  const [draftNotice, setDraftNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [confirmedOrder, setConfirmedOrder] = useState<ConfirmedOrder | null>(null);

  const idempotencyKeyRef = useRef<string>(newIdempotencyKey());
  const submitLockRef = useRef(false);
  const draftLoadedRef = useRef(false);

  const productsById = useMemo(
    () => new Map(catalog.products.map((p) => [p.id, p])),
    [catalog.products],
  );
  const groupsById = useMemo(
    () => new Map(catalog.modifierGroups.map((g) => [g.id, g])),
    [catalog.modifierGroups],
  );
  const taxCatsById = useMemo(
    () => new Map(catalog.taxCategories.map((c) => [c.id, c])),
    [catalog.taxCategories],
  );
  const areasById = useMemo(
    () => new Map(catalog.deliveryAreas.map((a) => [a.id, a])),
    [catalog.deliveryAreas],
  );

  // Check IndexedDB for an unsaved draft on mount — OFFER Restore/Discard, never restore silently (WP-18).
  useEffect(() => {
    let active = true;
    void loadOrderDraft(userId)
      .then((stored) => {
        if (!active || !stored) return;
        if (!hasDraftContent(stored.data)) {
          void clearOrderDraft(userId);
          return;
        }
        setPendingDraft(stored);
      })
      .finally(() => {
        draftLoadedRef.current = true;
      });
    return () => {
      active = false;
    };
  }, [userId]);

  const currentDraftData: NewOrderDraftData = useMemo(
    () => ({
      channel,
      customerId,
      customerName,
      customerPhone,
      createCustomerIfMissing,
      fulfilment,
      deliveryAddress,
      deliveryAreaId,
      discountRupees,
      paymentState,
      paymentMethod,
      notes,
      cart,
      aggregatorOrderRef,
      aggregatorReportedTotalRupees,
      commissionMode,
      commissionInput,
      settlementStatus,
    }),
    [
      channel,
      customerId,
      customerName,
      customerPhone,
      createCustomerIfMissing,
      fulfilment,
      deliveryAddress,
      deliveryAreaId,
      discountRupees,
      paymentState,
      paymentMethod,
      notes,
      cart,
      aggregatorOrderRef,
      aggregatorReportedTotalRupees,
      commissionMode,
      commissionInput,
      settlementStatus,
    ],
  );

  const latestDraftRef = useRef(currentDraftData);
  latestDraftRef.current = currentDraftData;

  // Save draft to IndexedDB every 3 seconds + on pagehide (skip while an unacted pendingDraft exists)
  const pendingDraftRef = useRef<StoredOrderDraft | null>(null);
  pendingDraftRef.current = pendingDraft;

  useEffect(() => {
    if (confirmedOrder) return;

    const persist = () => {
      if (!draftLoadedRef.current) return;
      if (pendingDraftRef.current && !hasDraftContent(latestDraftRef.current)) return;
      if (hasDraftContent(latestDraftRef.current)) {
        void saveOrderDraft(latestDraftRef.current, userId);
      }
    };

    const interval = window.setInterval(persist, DRAFT_SAVE_INTERVAL_MS);
    window.addEventListener("pagehide", persist);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("pagehide", persist);
    };
  }, [confirmedOrder, userId]);

  function handleRestoreDraft() {
    if (!pendingDraft) return;
    const d = pendingDraft.data;
    setChannel(d.channel);
    setCustomerId(d.customerId);
    setCustomerName(d.customerName);
    setCustomerPhone(d.customerPhone);
    setCreateCustomerIfMissing(d.createCustomerIfMissing);
    setFulfilment(d.fulfilment);
    setDeliveryAddress(d.deliveryAddress);
    setDeliveryAreaId(d.deliveryAreaId);
    setDiscountRupees(d.discountRupees);
    setPaymentState(d.paymentState);
    setPaymentMethod(d.paymentMethod);
    setNotes(d.notes);
    setCart(d.cart);
    if (d.aggregatorOrderRef !== undefined) setAggregatorOrderRef(d.aggregatorOrderRef);
    if (d.aggregatorReportedTotalRupees !== undefined) {
      setAggregatorReportedTotalRupees(d.aggregatorReportedTotalRupees);
    }
    if (d.commissionMode !== undefined) setCommissionMode(d.commissionMode);
    if (d.commissionInput !== undefined) setCommissionInput(d.commissionInput);
    if (d.settlementStatus !== undefined) setSettlementStatus(d.settlementStatus);
    const restoredAt = new Date(pendingDraft.savedAt).toLocaleTimeString("en-IN", {
      hour: "2-digit",
      minute: "2-digit",
    });
    setPendingDraft(null);
    setDraftNotice(`Draft restored from ${restoredAt}.`);
  }

  async function handleDiscardDraft() {
    await clearOrderDraft(userId);
    setPendingDraft(null);
    setDraftNotice(null);
    setChannel(initialSource);
    setCustomerId(null);
    setCustomerName("");
    setCustomerPhone("");
    setCreateCustomerIfMissing(true);
    setFulfilment("PICKUP");
    setDeliveryAddress("");
    setDeliveryAreaId("");
    setDiscountRupees("0");
    setPaymentState("UNPAID");
    setPaymentMethod("UPI");
    setNotes("");
    setCart([]);
    setAggregatorOrderRef("");
    setAggregatorReportedTotalRupees("");
    setCommissionMode("PERCENT");
    setCommissionInput("");
    setSettlementStatus("PENDING");
    setDuplicateOrderLink(null);
    setLookupMessage(null);
  }

  async function handleCustomerLookup() {
    const trimmed = customerPhone.trim();
    if (!trimmed) {
      setLookupMessage(null);
      setCustomerId(null);
      return;
    }
    setLookupMessage("Looking up...");
    try {
      const res = await fetch(`/api/customers?phone=${encodeURIComponent(trimmed)}`);
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string };
        setLookupMessage(body.message || "Could not validate phone number.");
        setCustomerId(null);
        return;
      }
      const json = (await res.json()) as {
        customers: Array<{
          id: string;
          name: string | null;
          phone: string | null;
          addresses: Array<{ line1: string; deliveryAreaId: string | null }>;
        }>;
      };
      const match = json.customers[0];
      if (match) {
        setCustomerId(match.id);
        if (match.name) setCustomerName(match.name);
        if (match.addresses[0]) {
          if (!deliveryAddress) setDeliveryAddress(match.addresses[0].line1);
          if (!deliveryAreaId && match.addresses[0].deliveryAreaId) {
            setDeliveryAreaId(match.addresses[0].deliveryAreaId);
          }
        }
        setLookupMessage(`Existing customer matched: ${match.name ?? match.phone ?? "Customer"}`);
      } else {
        setCustomerId(null);
        setLookupMessage("No existing customer found. Will create on save.");
      }
    } catch {
      setLookupMessage("Network error during lookup.");
    }
  }

  const visibleProducts = useMemo(() => {
    const query = productSearch.trim().toLowerCase();
    return catalog.products.filter((p) => {
      if (selectedCategoryId !== "ALL" && p.categoryId !== selectedCategoryId) return false;
      if (!query) return true;
      return (
        p.name.toLowerCase().includes(query) ||
        p.sku.toLowerCase().includes(query) ||
        p.categoryName.toLowerCase().includes(query)
      );
    });
  }, [catalog.products, selectedCategoryId, productSearch]);

  function addToCart(product: OrderEntryProduct) {
    const variantId = variantSelection[product.id] || null;
    const modIds = modifierSelection[product.id] ?? [];
    const itemNote = itemNoteSelection[product.id]?.trim() || "";
    const sortedModKey = [...modIds].sort().join(",");

    setCart((prev) => {
      const matchIdx = prev.findIndex(
        (line) =>
          line.productId === product.id &&
          line.variantId === variantId &&
          [...line.modifierIds].sort().join(",") === sortedModKey &&
          line.notes === itemNote,
      );
      if (matchIdx >= 0) {
        return prev.map((line, i) =>
          i === matchIdx ? { ...line, quantity: line.quantity + 1 } : line,
        );
      }
      return [
        ...prev,
        {
          localId: newIdempotencyKey(),
          productId: product.id,
          variantId,
          modifierIds: modIds,
          quantity: 1,
          notes: itemNote,
        },
      ];
    });
    setItemNoteSelection((prev) => ({ ...prev, [product.id]: "" }));
  }

  function updateQty(localId: string, delta: number) {
    setCart((prev) =>
      prev
        .map((line) =>
          line.localId === localId ? { ...line, quantity: line.quantity + delta } : line,
        )
        .filter((line) => line.quantity > 0),
    );
  }

  function toggleModifier(productId: string, modifierId: string) {
    setModifierSelection((prev) => {
      const current = prev[productId] ?? [];
      const exists = current.includes(modifierId);
      return {
        ...prev,
        [productId]: exists ? current.filter((id) => id !== modifierId) : [...current, modifierId],
      };
    });
  }

  const discountParse = useMemo(() => {
    const trimmed = discountRupees.trim();
    if (!trimmed) return { paise: 0n, error: null as string | null };
    try {
      return { paise: parseRupeesToPaise(trimmed), error: null as string | null };
    } catch {
      return { paise: 0n, error: "Enter a valid discount amount (up to 2 decimals)." };
    }
  }, [discountRupees]);

  const deliveryFeePaise = useMemo(() => {
    if (fulfilment !== "DELIVERY" || !deliveryAreaId) return 0n;
    const area = areasById.get(deliveryAreaId);
    return area ? BigInt(area.deliveryFeePaise) : 0n;
  }, [fulfilment, deliveryAreaId, areasById]);

  const summary = useMemo(() => {
    const pricingLines = cart
      .map((line) => {
        const prod = productsById.get(line.productId);
        if (!prod) return null;
        const taxCat = taxCatsById.get(prod.taxCategoryId);
        if (!taxCat) return null;
        const variant = line.variantId
          ? prod.variants.find((v) => v.id === line.variantId)
          : undefined;
        let modSum = 0n;
        for (const mid of line.modifierIds) {
          for (const gid of prod.modifierGroupIds) {
            const mod = groupsById.get(gid)?.modifiers.find((m) => m.id === mid);
            if (mod) modSum += BigInt(mod.priceDeltaPaise);
          }
        }
        const unitTotalPaise =
          BigInt(prod.basePricePaise) + (variant ? BigInt(variant.priceDeltaPaise) : 0n) + modSum;
        return {
          unitTotalPaise,
          quantity: line.quantity,
          taxCategory: { code: taxCat.code, name: taxCat.name, rates: taxCat.rates },
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    return calculateOrderSummary({
      lines: pricingLines,
      discountPaise: discountParse.paise,
      deliveryFeePaise,
      orderDate: catalog.orderDateIst,
    });
  }, [
    cart,
    productsById,
    taxCatsById,
    groupsById,
    discountParse.paise,
    deliveryFeePaise,
    catalog.orderDateIst,
  ]);

  const isAggregatorChannel = channel === "ZOMATO" || channel === "SWIGGY";

  const aggregatorReportedParse = useMemo(() => {
    const raw = aggregatorReportedTotalRupees.trim();
    if (!raw) return { paise: null as bigint | null, error: null as string | null };
    try {
      return { paise: parseRupeesToPaise(raw), error: null };
    } catch (err) {
      return {
        paise: null,
        error: err instanceof Error ? err.message : "Invalid reported total.",
      };
    }
  }, [aggregatorReportedTotalRupees]);

  const commissionPreview = useMemo(() => {
    const raw = commissionInput.trim();
    if (!raw)
      return {
        bps: null as number | null,
        paise: null as bigint | null,
        error: null as string | null,
      };
    const base = aggregatorReportedParse.paise ?? summary.totalPaise;
    if (commissionMode === "PERCENT") {
      if (!COMMISSION_PCT_RE.test(raw)) {
        return {
          bps: null,
          paise: null,
          error: "Enter a valid commission percent (up to 2 decimals).",
        };
      }
      const bps = parsePercentStringToBps(raw);
      if (bps < 0 || bps > 10000) {
        return { bps: null, paise: null, error: "Commission percent must be 0 to 100." };
      }
      return { bps, paise: multiplyPaiseByBpsHalfUp(base, bps), error: null };
    }
    try {
      return { bps: null, paise: parseRupeesToPaise(raw), error: null };
    } catch (err) {
      return {
        bps: null,
        paise: null,
        error: err instanceof Error ? err.message : "Invalid commission amount.",
      };
    }
  }, [commissionInput, commissionMode, aggregatorReportedParse.paise, summary.totalPaise]);

  async function handleSubmitOrder() {
    if (submitLockRef.current || submitting) return;
    setError(null);
    setDuplicateOrderLink(null);

    // WP-18 / D6: Never send or queue a write while offline; keep form data in draft.
    const offlineError = getOfflineWriteError();
    if (offlineError) {
      if (hasDraftContent(latestDraftRef.current)) {
        void saveOrderDraft(latestDraftRef.current, userId);
      }
      setError(offlineError);
      return;
    }

    if (cart.length === 0) {
      setError("Add at least one item before creating the order.");
      return;
    }
    if (discountParse.error) {
      setError(discountParse.error);
      return;
    }
    if (isAggregatorChannel) {
      if (!aggregatorOrderRef.trim()) {
        setError(`Aggregator order reference is required for ${channel} orders.`);
        return;
      }
      if (aggregatorReportedParse.error) {
        setError(aggregatorReportedParse.error);
        return;
      }
      if (commissionPreview.error) {
        setError(commissionPreview.error);
        return;
      }
    }
    if (fulfilment === "DELIVERY" && !deliveryAddress.trim() && !deliveryAreaId) {
      setError("Delivery orders require an address or delivery area.");
      return;
    }

    submitLockRef.current = true;
    setSubmitting(true);

    try {
      const response = await fetch("/api/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKeyRef.current,
        },
        body: JSON.stringify({
          channel,
          externalReference: isAggregatorChannel ? aggregatorOrderRef.trim() : null,
          aggregator: isAggregatorChannel
            ? {
                aggregatorOrderRef: aggregatorOrderRef.trim(),
                aggregatorReportedTotalPaise:
                  aggregatorReportedParse.paise !== null
                    ? aggregatorReportedParse.paise.toString()
                    : null,
                commissionPercent:
                  commissionMode === "PERCENT" && commissionInput.trim()
                    ? commissionInput.trim()
                    : null,
                commissionPaise:
                  commissionMode === "AMOUNT" && commissionPreview.paise !== null
                    ? commissionPreview.paise.toString()
                    : null,
                settlementStatus,
              }
            : null,
          customerId,
          customerName: customerName.trim() || null,
          customerPhone: customerPhone.trim() || null,
          createCustomerIfMissing: isAggregatorChannel ? false : createCustomerIfMissing,
          fulfilment,
          deliveryAddress: fulfilment === "DELIVERY" ? deliveryAddress.trim() || null : null,
          deliveryAreaId: fulfilment === "DELIVERY" ? deliveryAreaId || null : null,
          discountPaise: discountParse.paise.toString(),
          paymentState,
          paymentMethod: paymentState === "UNPAID" ? null : paymentMethod || null,
          notes: notes.trim() || null,
          items: cart.map((line) => ({
            productId: line.productId,
            variantId: line.variantId,
            modifierIds: line.modifierIds,
            quantity: line.quantity,
            notes: line.notes || null,
          })),
        }),
      });

      const body = (await response.json().catch(() => ({}))) as {
        message?: string;
        order?: ConfirmedOrder;
        existingOrder?: { id: string; orderNumber: string };
      };

      if (!response.ok || !body.order) {
        setError(body.message || "Could not create order.");
        if (body.existingOrder) {
          setDuplicateOrderLink(body.existingOrder);
        }
        submitLockRef.current = false;
        setSubmitting(false);
        return;
      }

      await clearOrderDraft(userId);
      setConfirmedOrder(body.order);
    } catch {
      setError("Network error. Your draft is saved — retry safely.");
      submitLockRef.current = false;
      setSubmitting(false);
    }
  }

  function handleStartNewOrder() {
    idempotencyKeyRef.current = newIdempotencyKey();
    submitLockRef.current = false;
    setSubmitting(false);
    setConfirmedOrder(null);
    setError(null);
    setDraftNotice(null);
    setChannel(initialSource);
    setCustomerId(null);
    setCustomerName("");
    setCustomerPhone("");
    setFulfilment("PICKUP");
    setDeliveryAddress("");
    setDeliveryAreaId("");
    setDiscountRupees("0");
    setPaymentState("UNPAID");
    setPaymentMethod("UPI");
    setNotes("");
    setCart([]);
    setAggregatorOrderRef("");
    setAggregatorReportedTotalRupees("");
    setCommissionMode("PERCENT");
    setCommissionInput("");
    setSettlementStatus("PENDING");
    setDuplicateOrderLink(null);
    setLookupMessage(null);
  }

  if (confirmedOrder) {
    return (
      <section
        aria-label="Order confirmation"
        className="mx-auto max-w-lg space-y-6 rounded-md border border-border bg-card p-6 text-center"
      >
        <p className="text-sm font-semibold uppercase tracking-wide text-primary">Order created</p>
        <p className="font-mono text-5xl font-bold tracking-tight">{confirmedOrder.orderNumber}</p>
        <div className="space-y-1 text-sm text-muted-foreground">
          <p>
            {confirmedOrder.channel} · {confirmedOrder.fulfilment} · {confirmedOrder.paymentState}
          </p>
          <p className="text-lg font-semibold text-foreground">
            {formatInr(BigInt(confirmedOrder.totalPaise))}
          </p>
        </div>
        <div className="flex flex-wrap justify-center gap-3">
          <Button asChild variant="outline">
            <Link
              href={`/print/receipt/${confirmedOrder.id}`}
              data-testid="confirmation-print-receipt"
            >
              Print receipt
            </Link>
          </Button>
          <Button type="button" onClick={handleStartNewOrder}>
            New order
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Browser print dialog opens on the receipt page (D8).{" "}
          <Link href="/" className="underline">
            Return home
          </Link>
        </p>
      </section>
    );
  }

  return (
    <div className="space-y-4">
      {pendingDraft ? (
        <DraftNotice
          savedAt={pendingDraft.savedAt}
          label="order draft"
          onRestore={handleRestoreDraft}
          onDiscard={handleDiscardDraft}
        />
      ) : null}

      {draftNotice ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-secondary px-4 py-2.5 text-sm"
        >
          <span>{draftNotice}</span>
          <Button type="button" size="sm" variant="outline" onClick={handleDiscardDraft}>
            Discard draft
          </Button>
        </div>
      ) : null}

      {error ? (
        <div
          role="alert"
          className="space-y-1.5 rounded-md border border-[#b91c1c]/40 bg-[#fef2f2] px-4 py-2.5 text-sm text-[#991b1b]"
        >
          <p>{error}</p>
          {duplicateOrderLink ? (
            <p>
              <Link
                href={`/orders/${duplicateOrderLink.id}`}
                className="font-semibold underline"
                data-testid="duplicate-existing-order-link"
              >
                View existing order {duplicateOrderLink.orderNumber}
              </Link>
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_24rem]">
        {/* Left column: Source, Customer, Fulfilment, Menu picker */}
        <div className="min-w-0 space-y-6">
          {/* Source selector */}
          <section className="space-y-3 rounded-md border border-border bg-card p-4">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
              Order source
            </h2>
            <div className="flex flex-wrap gap-2">
              {DIRECT_SOURCES.map((s) => (
                <Button
                  key={s.value}
                  type="button"
                  variant={channel === s.value ? "default" : "outline"}
                  onClick={() => {
                    setChannel(s.value);
                    setDuplicateOrderLink(null);
                    if (s.value === "ZOMATO" || s.value === "SWIGGY") {
                      // D10 / DEC-23: Aggregator rider picks up from kitchen by default
                      setFulfilment("PICKUP");
                    }
                  }}
                  className="min-w-20"
                >
                  {s.label}
                </Button>
              ))}
            </div>
          </section>

          {/* Aggregator manual-entry details (WP-08) */}
          {isAggregatorChannel ? (
            <section
              aria-label="Aggregator order details"
              className="space-y-4 rounded-md border border-border bg-card p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                  {channel} manual entry
                </h2>
                <span className="text-xs text-muted-foreground">
                  Manual fallback &middot; rider pickup by default
                </span>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="agg-ref" className="block text-sm font-medium">
                    Aggregator order reference *
                  </label>
                  <input
                    id="agg-ref"
                    className={inputCls}
                    placeholder={channel === "ZOMATO" ? "ZOM-123456" : "SWG-123456"}
                    value={aggregatorOrderRef}
                    onChange={(e) => {
                      setAggregatorOrderRef(e.target.value);
                      setDuplicateOrderLink(null);
                    }}
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="agg-reported-total" className="block text-sm font-medium">
                    Aggregator-reported total (₹)
                  </label>
                  <input
                    id="agg-reported-total"
                    className={inputCls}
                    inputMode="decimal"
                    placeholder="420.00"
                    value={aggregatorReportedTotalRupees}
                    onChange={(e) => setAggregatorReportedTotalRupees(e.target.value)}
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="agg-commission" className="block text-sm font-medium">
                      Commission ({commissionMode === "PERCENT" ? "%" : "₹"})
                    </label>
                    <div className="flex gap-1">
                      <Button
                        type="button"
                        size="sm"
                        variant={commissionMode === "PERCENT" ? "default" : "outline"}
                        onClick={() => setCommissionMode("PERCENT")}
                      >
                        %
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant={commissionMode === "AMOUNT" ? "default" : "outline"}
                        onClick={() => setCommissionMode("AMOUNT")}
                      >
                        ₹
                      </Button>
                    </div>
                  </div>
                  <input
                    id="agg-commission"
                    className={inputCls}
                    inputMode="decimal"
                    placeholder={commissionMode === "PERCENT" ? "18" : "75.60"}
                    value={commissionInput}
                    onChange={(e) => setCommissionInput(e.target.value)}
                  />
                  {commissionPreview.paise !== null ? (
                    <p className="text-xs text-muted-foreground" data-testid="commission-preview">
                      Stored commission:{" "}
                      <span className="font-mono font-semibold text-foreground">
                        {formatInr(commissionPreview.paise)}
                      </span>
                      {commissionPreview.bps !== null
                        ? ` (${formatBpsPercent(commissionPreview.bps)})`
                        : ""}
                    </p>
                  ) : null}
                  {commissionPreview.error ? (
                    <p className="text-xs text-destructive">{commissionPreview.error}</p>
                  ) : null}
                </div>

                <div className="space-y-1">
                  <label htmlFor="agg-settlement-status" className="block text-sm font-medium">
                    Settlement status
                  </label>
                  <select
                    id="agg-settlement-status"
                    className={inputCls}
                    value={settlementStatus}
                    onChange={(e) =>
                      setSettlementStatus(e.target.value as "PENDING" | "SETTLED" | "DISPUTED")
                    }
                  >
                    {SETTLEMENT_STATUSES.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </section>
          ) : null}

          {/* Customer & Fulfilment */}
          <section className="space-y-4 rounded-md border border-border bg-card p-4">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
              Customer & fulfilment
            </h2>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="ord-phone" className="block text-sm font-medium">
                  Phone (+91 default)
                </label>
                <div className="flex gap-2">
                  <input
                    id="ord-phone"
                    className={inputCls}
                    placeholder="98765 43210"
                    value={customerPhone}
                    onChange={(e) => {
                      setCustomerPhone(e.target.value);
                      setCustomerId(null);
                    }}
                    onBlur={() => void handleCustomerLookup()}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void handleCustomerLookup()}
                  >
                    Look up
                  </Button>
                </div>
              </div>
              <div className="space-y-1">
                <label htmlFor="ord-name" className="block text-sm font-medium">
                  Customer name
                </label>
                <input
                  id="ord-name"
                  className={inputCls}
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                />
              </div>
            </div>

            {lookupMessage ? (
              <p className="text-xs text-muted-foreground">{lookupMessage}</p>
            ) : null}

            {!customerId ? (
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={createCustomerIfMissing}
                  onChange={(e) => setCreateCustomerIfMissing(e.target.checked)}
                  className="h-4 w-4 accent-primary"
                />
                Save as new customer on create
              </label>
            ) : null}

            <div className="flex flex-wrap gap-2 pt-1">
              <Button
                type="button"
                variant={fulfilment === "PICKUP" ? "default" : "outline"}
                onClick={() => setFulfilment("PICKUP")}
              >
                Pickup
              </Button>
              <Button
                type="button"
                variant={fulfilment === "DELIVERY" ? "default" : "outline"}
                onClick={() => setFulfilment("DELIVERY")}
              >
                Delivery
              </Button>
            </div>

            {fulfilment === "DELIVERY" ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="ord-area" className="block text-sm font-medium">
                    Delivery area
                  </label>
                  <select
                    id="ord-area"
                    className={inputCls}
                    value={deliveryAreaId}
                    onChange={(e) => setDeliveryAreaId(e.target.value)}
                  >
                    <option value="">Select area...</option>
                    {catalog.deliveryAreas.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({formatInr(BigInt(a.deliveryFeePaise))})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label htmlFor="ord-addr" className="block text-sm font-medium">
                    Delivery address
                  </label>
                  <input
                    id="ord-addr"
                    className={inputCls}
                    placeholder="House/flat, street, landmark"
                    value={deliveryAddress}
                    onChange={(e) => setDeliveryAddress(e.target.value)}
                  />
                </div>
              </div>
            ) : null}
          </section>

          {/* Menu picker */}
          <section className="space-y-4 rounded-md border border-border bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                Menu (available items)
              </h2>
              <input
                aria-label="Search menu items"
                className="h-10 w-52 max-w-full rounded-md border border-border bg-background px-3 text-sm"
                placeholder="Search menu..."
                value={productSearch}
                onChange={(e) => setProductSearch(e.target.value)}
              />
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant={selectedCategoryId === "ALL" ? "default" : "outline"}
                onClick={() => setSelectedCategoryId("ALL")}
              >
                All
              </Button>
              {catalog.categories.map((cat) => (
                <Button
                  key={cat.id}
                  type="button"
                  size="sm"
                  variant={selectedCategoryId === cat.id ? "default" : "outline"}
                  onClick={() => setSelectedCategoryId(cat.id)}
                >
                  {cat.name}
                </Button>
              ))}
            </div>

            {visibleProducts.length === 0 ? (
              <p className="text-sm text-muted-foreground">No available products match.</p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                {visibleProducts.map((prod) => {
                  const linkedGroups = prod.modifierGroupIds
                    .map((gid) => groupsById.get(gid))
                    .filter((g): g is NonNullable<typeof g> => Boolean(g));

                  return (
                    <article
                      key={prod.id}
                      data-testid={`picker-product-${prod.sku}`}
                      className="flex flex-col justify-between gap-3 rounded-md border border-border p-3 text-sm"
                    >
                      <div className="space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <p className="font-semibold">{prod.name}</p>
                            <p className="text-xs text-muted-foreground">{prod.categoryName}</p>
                          </div>
                          <span className="font-semibold">
                            {formatInr(BigInt(prod.basePricePaise))}
                          </span>
                        </div>

                        {prod.variants.length > 0 ? (
                          <select
                            aria-label={`Variant for ${prod.name}`}
                            className="h-9 w-full rounded border border-border bg-background px-2 text-xs"
                            value={variantSelection[prod.id] ?? ""}
                            onChange={(e) =>
                              setVariantSelection((prev) => ({
                                ...prev,
                                [prod.id]: e.target.value,
                              }))
                            }
                          >
                            <option value="">Standard</option>
                            {prod.variants.map((v) => (
                              <option key={v.id} value={v.id}>
                                {v.name} (+{formatInr(BigInt(v.priceDeltaPaise))})
                              </option>
                            ))}
                          </select>
                        ) : null}

                        {linkedGroups.map((g) => (
                          <div key={g.id} className="space-y-1 text-xs">
                            <p className="font-medium text-muted-foreground">{g.name}</p>
                            {g.modifiers.map((m) => (
                              <label key={m.id} className="flex items-center gap-1.5">
                                <input
                                  type="checkbox"
                                  checked={(modifierSelection[prod.id] ?? []).includes(m.id)}
                                  onChange={() => toggleModifier(prod.id, m.id)}
                                  className="h-3.5 w-3.5 accent-primary"
                                />
                                <span>
                                  {m.name}
                                  {BigInt(m.priceDeltaPaise) !== 0n
                                    ? ` (${formatInr(BigInt(m.priceDeltaPaise))})`
                                    : ""}
                                </span>
                              </label>
                            ))}
                          </div>
                        ))}

                        <input
                          aria-label={`Item notes for ${prod.name}`}
                          className="h-9 w-full rounded border border-border bg-background px-2 text-xs"
                          placeholder="Item note (optional)"
                          value={itemNoteSelection[prod.id] ?? ""}
                          onChange={(e) =>
                            setItemNoteSelection((prev) => ({
                              ...prev,
                              [prod.id]: e.target.value,
                            }))
                          }
                        />
                      </div>

                      <Button
                        type="button"
                        size="sm"
                        onClick={() => addToCart(prod)}
                        className="w-full"
                      >
                        Add {prod.name}
                      </Button>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* Right column: Summary panel */}
        <aside className="min-w-0 space-y-4 rounded-md border border-border bg-card p-4 lg:sticky lg:top-6 lg:self-start">
          <h2 className="text-base font-semibold">Order summary</h2>

          {cart.length === 0 ? (
            <p className="text-sm text-muted-foreground">No items added yet.</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {cart.map((line) => {
                const prod = productsById.get(line.productId);
                if (!prod) return null;
                const variant = line.variantId
                  ? prod.variants.find((v) => v.id === line.variantId)
                  : undefined;
                return (
                  <li
                    key={line.localId}
                    className="flex items-start justify-between gap-2 rounded border border-border p-2.5"
                  >
                    <div className="min-w-0">
                      <p className="font-medium">
                        {prod.name}
                        {variant ? ` · ${variant.name}` : ""}
                      </p>
                      {line.notes ? (
                        <p className="text-xs text-muted-foreground">Note: {line.notes}</p>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        aria-label={`Decrease quantity for ${prod.name}`}
                        onClick={() => updateQty(line.localId, -1)}
                      >
                        −
                      </Button>
                      <span className="w-6 text-center font-mono">{line.quantity}</span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        aria-label={`Increase quantity for ${prod.name}`}
                        onClick={() => updateQty(line.localId, 1)}
                      >
                        +
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="space-y-1">
            <label htmlFor="ord-discount" className="block text-xs font-medium">
              Discount (₹, max {catalog.settings.maxDiscountPercent}% without override)
            </label>
            <input
              id="ord-discount"
              className={inputCls}
              value={discountRupees}
              onChange={(e) => setDiscountRupees(e.target.value)}
            />
          </div>

          <dl className="space-y-1.5 border-t border-border pt-3 text-sm">
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Subtotal</dt>
              <dd className="font-mono">{formatInr(summary.subtotalPaise)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Discount</dt>
              <dd className="font-mono">-{formatInr(summary.discountPaise)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Delivery fee</dt>
              <dd className="font-mono">{formatInr(summary.deliveryFeePaise)}</dd>
            </div>
            {summary.taxComponents.map((c) => (
              <div key={`${c.component}-${c.rateBps}`} className="flex justify-between">
                <dt className="text-muted-foreground">
                  {c.component} ({formatBpsPercent(c.rateBps)})
                </dt>
                <dd className="font-mono">{formatInr(c.taxPaise)}</dd>
              </div>
            ))}
            <div className="flex justify-between border-t border-border pt-2 text-base font-semibold">
              <dt>Total</dt>
              <dd data-testid="order-summary-total" className="font-mono">
                {formatInr(summary.totalPaise)}
              </dd>
            </div>
          </dl>

          <div className="space-y-2 border-t border-border pt-3">
            <label htmlFor="ord-pay-state" className="block text-xs font-medium">
              Payment state
            </label>
            <select
              id="ord-pay-state"
              className={inputCls}
              value={paymentState}
              onChange={(e) => setPaymentState(e.target.value as "UNPAID" | "PARTIAL" | "PAID")}
            >
              <option value="UNPAID">UNPAID</option>
              <option value="PARTIAL">PARTIAL</option>
              <option value="PAID">PAID</option>
            </select>

            {paymentState !== "UNPAID" ? (
              <div className="space-y-1">
                <label htmlFor="ord-pay-method" className="block text-xs font-medium">
                  Payment method (ledger in WP-10)
                </label>
                <select
                  id="ord-pay-method"
                  className={inputCls}
                  value={paymentMethod}
                  onChange={(e) =>
                    setPaymentMethod(
                      e.target.value as
                        "CASH" | "UPI" | "CARD" | "ONLINE_AGGREGATOR" | "OTHER" | "",
                    )
                  }
                >
                  {PAYMENT_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            <div className="space-y-1">
              <label htmlFor="ord-notes" className="block text-xs font-medium">
                Order notes
              </label>
              <textarea
                id="ord-notes"
                rows={2}
                className="block w-full rounded-md border border-border bg-background p-2.5 text-sm"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>
          </div>

          <Button
            type="button"
            size="lg"
            className="w-full"
            disabled={submitting || cart.length === 0}
            onClick={() => void handleSubmitOrder()}
          >
            {submitting ? "Creating order..." : "Create order"}
          </Button>
        </aside>
      </div>
    </div>
  );
}
