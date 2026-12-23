"use client";

import Link from "next/link";
import { type FormEvent, useState } from "react";
import { DraftNotice } from "@/components/pwa/draft-notice";
import { useFormDraft } from "@/components/pwa/use-form-draft";
import { Button } from "@/components/ui/button";
import { getOfflineWriteError } from "@/lib/connectivity";
import { formatInr, parseRupeesToPaise } from "@/lib/money";
import type { SerializedCustomer } from "@/server/services/customers";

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

const inputCls =
  "block h-10 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60";

export interface DeliveryAreaItem {
  id: string;
  name: string;
  deliveryFeePaise: string;
  isActive: boolean;
}

export interface CustomersWorkspaceProps {
  initialCustomers: SerializedCustomer[];
  initialAreas: DeliveryAreaItem[];
  customerNoticeText: string | null;
  canEditCustomer: boolean;
  canManageAreas: boolean;
  userId?: string;
}

export function CustomersWorkspace({
  initialCustomers,
  initialAreas,
  customerNoticeText,
  canEditCustomer,
  canManageAreas,
  userId = "anonymous",
}: CustomersWorkspaceProps) {
  const [customers, setCustomers] = useState(initialCustomers);
  const [areas, setAreas] = useState(initialAreas);
  const [search, setSearch] = useState("");

  // Create customer
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [notes, setNotes] = useState("");
  const [custFeedback, setCustFeedback] = useState<Feedback>(null);

  // Delivery areas
  const [areaName, setAreaName] = useState("");
  const [areaFee, setAreaFee] = useState("0.00");
  const [areaFeedback, setAreaFeedback] = useState<Feedback>(null);

  const customerDraft = useFormDraft({
    formName: "customer-create",
    userId,
    disabled: !canEditCustomer,
    currentData: { name, phone, notes },
    hasContent: (d) =>
      d.name.trim().length > 0 || d.phone.trim().length > 0 || d.notes.trim().length > 0,
    onRestore: (d) => {
      setName(d.name);
      setPhone(d.phone);
      setNotes(d.notes);
    },
  });

  async function refreshCustomers(query = search) {
    const qs = new URLSearchParams();
    if (query.trim()) qs.set("q", query.trim());
    const res = await fetch(`/api/customers?${qs.toString()}`);
    if (res.ok) {
      const json = (await res.json()) as { customers: SerializedCustomer[] };
      setCustomers(json.customers);
    }
  }

  async function refreshAreas() {
    const res = await fetch("/api/delivery-areas");
    if (res.ok) {
      const json = (await res.json()) as { deliveryAreas: DeliveryAreaItem[] };
      setAreas(json.deliveryAreas);
    }
  }

  async function handleCreateCustomer(e: FormEvent) {
    e.preventDefault();
    setCustFeedback(null);
    const offlineError = getOfflineWriteError();
    if (offlineError) {
      setCustFeedback({ kind: "error", message: offlineError });
      return;
    }
    const res = await fetch("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: name || null,
        phone: phone || null,
        notes: notes || null,
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    if (!res.ok) {
      setCustFeedback({ kind: "error", message: body.message || "Could not create customer." });
      return;
    }
    setName("");
    setPhone("");
    setNotes("");
    await customerDraft.clear();
    setCustFeedback({ kind: "success", message: "Customer created." });
    await refreshCustomers();
  }

  async function handleCreateArea(e: FormEvent) {
    e.preventDefault();
    setAreaFeedback(null);
    let feePaise: bigint;
    try {
      feePaise = parseRupeesToPaise(areaFee);
    } catch (err) {
      setAreaFeedback({
        kind: "error",
        message: err instanceof Error ? err.message : "Invalid fee.",
      });
      return;
    }
    const res = await fetch("/api/delivery-areas", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: areaName, deliveryFeePaise: feePaise.toString() }),
    });
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    if (!res.ok) {
      setAreaFeedback({ kind: "error", message: body.message || "Could not create area." });
      return;
    }
    setAreaName("");
    setAreaFee("0.00");
    setAreaFeedback({ kind: "success", message: "Delivery area created." });
    await refreshAreas();
  }

  async function handleToggleArea(area: DeliveryAreaItem) {
    setAreaFeedback(null);
    const res = await fetch(`/api/delivery-areas/${area.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isActive: !area.isActive }),
    });
    if (res.ok) {
      await refreshAreas();
    }
  }

  return (
    <div className="space-y-8">
      {customerDraft.pendingDraft ? (
        <DraftNotice
          savedAt={customerDraft.pendingDraft.savedAt}
          label="customer form draft"
          onRestore={customerDraft.restore}
          onDiscard={() => void customerDraft.discard()}
        />
      ) : null}
      {customerNoticeText ? (
        <aside className="rounded-md border border-border bg-secondary px-4 py-3 text-sm text-secondary-foreground">
          <span className="font-medium">Privacy notice: </span>
          {customerNoticeText}
        </aside>
      ) : null}

      {/* Customers lookup & create */}
      <section className="space-y-5 rounded-md border border-border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Customers</h2>
            <p className="text-sm text-muted-foreground">
              Search by phone (normalized to +91 E.164) or partial name.
            </p>
          </div>
          <input
            aria-label="Search customers"
            className="h-10 w-60 max-w-full rounded-md border border-border bg-background px-3 text-sm"
            placeholder="Phone or name..."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              void refreshCustomers(e.target.value);
            }}
          />
        </div>

        <StatusBanner feedback={custFeedback} />

        {canEditCustomer ? (
          <form
            onSubmit={handleCreateCustomer}
            className="grid gap-3 rounded border p-4 sm:grid-cols-3"
          >
            <div className="space-y-1">
              <label htmlFor="cust-name" className="block text-sm font-medium">
                Customer name
              </label>
              <input
                id="cust-name"
                className={inputCls}
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="cust-phone" className="block text-sm font-medium">
                Phone (+91 default)
              </label>
              <input
                id="cust-phone"
                className={inputCls}
                placeholder="98765 43210"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="cust-notes" className="block text-sm font-medium">
                Notes (optional)
              </label>
              <input
                id="cust-notes"
                className={inputCls}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>
            <div className="sm:col-span-3">
              <Button type="submit">Add customer</Button>
            </div>
          </form>
        ) : null}

        {customers.length === 0 ? (
          <p className="text-sm text-muted-foreground">No matching customers.</p>
        ) : (
          <ul className="space-y-2">
            {customers.map((c) => (
              <li
                key={c.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded border border-border px-4 py-3 text-sm"
              >
                <div className="space-y-0.5">
                  <p className="font-medium">{c.name ?? "Unnamed customer"}</p>
                  <p className="font-mono text-xs text-muted-foreground">
                    {c.phone ?? "No phone"}
                    {c.phoneMasked ? " (masked)" : ""}
                  </p>
                </div>
                <Button asChild size="sm" variant="outline">
                  <Link href={`/customers/${c.id}`}>View profile</Link>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Delivery areas */}
      <section className="space-y-4 rounded-md border border-border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold">Delivery areas</h2>
            <p className="text-sm text-muted-foreground">
              Fees stored in integer paise. Deactivated areas are retained for history.
            </p>
          </div>
          {!canManageAreas ? (
            <span className="rounded bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground">
              Owner / Manager only
            </span>
          ) : null}
        </div>

        <StatusBanner feedback={areaFeedback} />

        {canManageAreas ? (
          <form onSubmit={handleCreateArea} className="flex flex-wrap items-end gap-3">
            <div className="min-w-44 flex-1 space-y-1">
              <label htmlFor="area-name" className="block text-sm font-medium">
                Area name
              </label>
              <input
                id="area-name"
                className={inputCls}
                value={areaName}
                onChange={(e) => setAreaName(e.target.value)}
                required
              />
            </div>
            <div className="w-36 space-y-1">
              <label htmlFor="area-fee" className="block text-sm font-medium">
                Delivery fee (₹)
              </label>
              <input
                id="area-fee"
                className={inputCls}
                value={areaFee}
                onChange={(e) => setAreaFee(e.target.value)}
                required
              />
            </div>
            <Button type="submit">Add area</Button>
          </form>
        ) : null}

        {areas.length === 0 ? (
          <p className="text-sm text-muted-foreground">No delivery areas configured yet.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {areas.map((a) => (
              <li
                key={a.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded border border-border px-3 py-2"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{a.name}</span>
                  <span>{formatInr(BigInt(a.deliveryFeePaise))}</span>
                  <span className="rounded bg-secondary px-2 py-0.5 text-xs">
                    {a.isActive ? "Active" : "Inactive"}
                  </span>
                </div>
                {canManageAreas ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => handleToggleArea(a)}
                  >
                    {a.isActive ? "Deactivate" : "Reactivate"}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
