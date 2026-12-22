"use client";

import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatInr } from "@/lib/money";
import type { CustomerOrderHistoryItem, SerializedCustomer } from "@/server/services/customers";
import type { DeliveryAreaItem } from "./customers-workspace";

type Feedback = { kind: "success" | "error"; message: string } | null;

const inputCls =
  "block h-10 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60";

export interface CustomerProfileClientProps {
  initialCustomer: SerializedCustomer;
  orderHistory: CustomerOrderHistoryItem[];
  customerNoticeText: string | null;
  deliveryAreas: DeliveryAreaItem[];
  canEdit: boolean;
}

export function CustomerProfileClient({
  initialCustomer,
  orderHistory,
  customerNoticeText,
  deliveryAreas,
  canEdit,
}: CustomerProfileClientProps) {
  const [customer, setCustomer] = useState(initialCustomer);
  const [name, setName] = useState(initialCustomer.name ?? "");
  const [phone, setPhone] = useState(
    initialCustomer.phoneMasked ? "" : (initialCustomer.phone ?? ""),
  );
  const [notes, setNotes] = useState(initialCustomer.notes ?? "");
  const [editFeedback, setEditFeedback] = useState<Feedback>(null);

  const [line1, setLine1] = useState("");
  const [line2, setLine2] = useState("");
  const [landmark, setLandmark] = useState("");
  const [deliveryAreaId, setDeliveryAreaId] = useState("");
  const [addrFeedback, setAddrFeedback] = useState<Feedback>(null);

  async function refresh() {
    const res = await fetch(`/api/customers/${customer.id}`);
    if (res.ok) {
      const json = (await res.json()) as { customer: SerializedCustomer };
      setCustomer(json.customer);
    }
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setEditFeedback(null);
    const res = await fetch(`/api/customers/${customer.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: name || null,
        phone: phone || null,
        notes: notes || null,
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    if (!res.ok) {
      setEditFeedback({ kind: "error", message: body.message || "Could not update customer." });
      return;
    }
    setEditFeedback({ kind: "success", message: "Customer profile updated." });
    await refresh();
  }

  async function handleAddAddress(e: FormEvent) {
    e.preventDefault();
    setAddrFeedback(null);
    const res = await fetch(`/api/customers/${customer.id}/addresses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        line1,
        line2: line2 || null,
        landmark: landmark || null,
        deliveryAreaId: deliveryAreaId || null,
        isDefault: customer.addresses.length === 0,
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    if (!res.ok) {
      setAddrFeedback({ kind: "error", message: body.message || "Could not add address." });
      return;
    }
    setLine1("");
    setLine2("");
    setLandmark("");
    setDeliveryAreaId("");
    setAddrFeedback({ kind: "success", message: "Address added." });
    await refresh();
  }

  return (
    <div className="space-y-6">
      {customerNoticeText ? (
        <aside className="rounded-md border border-border bg-secondary px-4 py-3 text-sm text-secondary-foreground">
          <span className="font-medium">Privacy notice: </span>
          {customerNoticeText}
        </aside>
      ) : null}

      <section className="space-y-4 rounded-md border border-border bg-card p-5">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold">{customer.name ?? "Unnamed customer"}</h2>
          <p className="font-mono text-sm text-muted-foreground">
            {customer.phone ?? "No phone"}
            {customer.phoneMasked ? " (masked)" : ""}
          </p>
        </div>

        {editFeedback ? (
          <div
            role={editFeedback.kind === "error" ? "alert" : "status"}
            className="rounded-md border border-border bg-secondary px-3 py-2 text-sm"
          >
            {editFeedback.message}
          </div>
        ) : null}

        {canEdit ? (
          <form onSubmit={handleSave} className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor="prof-name" className="block text-sm font-medium">
                Name
              </label>
              <input
                id="prof-name"
                className={inputCls}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="prof-phone" className="block text-sm font-medium">
                Phone (+91 default)
              </label>
              <input
                id="prof-phone"
                className={inputCls}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
              />
            </div>
            <div className="space-y-1 sm:col-span-2">
              <label htmlFor="prof-notes" className="block text-sm font-medium">
                Notes
              </label>
              <textarea
                id="prof-notes"
                rows={2}
                className="block w-full rounded-md border border-border bg-background p-3 text-sm"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>
            <div className="sm:col-span-2">
              <Button type="submit">Save profile</Button>
            </div>
          </form>
        ) : null}
      </section>

      <section className="space-y-4 rounded-md border border-border bg-card p-5">
        <h2 className="text-lg font-semibold">Saved addresses</h2>
        {customer.addresses.length === 0 ? (
          <p className="text-sm text-muted-foreground">No addresses saved yet.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {customer.addresses.map((addr) => (
              <li key={addr.id} className="rounded border border-border px-3 py-2">
                <p className="font-medium">{addr.line1}</p>
                {addr.line2 ? <p className="text-muted-foreground">{addr.line2}</p> : null}
                {addr.landmark ? (
                  <p className="text-xs text-muted-foreground">Landmark: {addr.landmark}</p>
                ) : null}
                {addr.deliveryAreaName ? (
                  <p className="text-xs text-muted-foreground">Area: {addr.deliveryAreaName}</p>
                ) : null}
              </li>
            ))}
          </ul>
        )}

        {addrFeedback ? (
          <div
            role={addrFeedback.kind === "error" ? "alert" : "status"}
            className="rounded-md border border-border bg-secondary px-3 py-2 text-sm"
          >
            {addrFeedback.message}
          </div>
        ) : null}

        {canEdit ? (
          <form
            onSubmit={handleAddAddress}
            className="grid gap-3 rounded border p-4 sm:grid-cols-2"
          >
            <div className="space-y-1 sm:col-span-2">
              <label htmlFor="addr-line1" className="block text-sm font-medium">
                Address line 1
              </label>
              <input
                id="addr-line1"
                className={inputCls}
                value={line1}
                onChange={(e) => setLine1(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="addr-line2" className="block text-sm font-medium">
                Line 2 (optional)
              </label>
              <input
                id="addr-line2"
                className={inputCls}
                value={line2}
                onChange={(e) => setLine2(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="addr-landmark" className="block text-sm font-medium">
                Landmark (optional)
              </label>
              <input
                id="addr-landmark"
                className={inputCls}
                value={landmark}
                onChange={(e) => setLandmark(e.target.value)}
              />
            </div>
            <div className="space-y-1 sm:col-span-2">
              <label htmlFor="addr-area" className="block text-sm font-medium">
                Delivery area (optional)
              </label>
              <select
                id="addr-area"
                className={inputCls}
                value={deliveryAreaId}
                onChange={(e) => setDeliveryAreaId(e.target.value)}
              >
                <option value="">None</option>
                {deliveryAreas
                  .filter((a) => a.isActive)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <Button type="submit">Add address</Button>
            </div>
          </form>
        ) : null}
      </section>

      <section className="space-y-3 rounded-md border border-border bg-card p-5">
        <h2 className="text-lg font-semibold">Order history</h2>
        {orderHistory.length === 0 ? (
          <p className="text-sm text-muted-foreground">No orders recorded yet.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {orderHistory.map((item) => (
              <li
                key={item.orderId}
                className="flex flex-wrap items-center justify-between gap-2 rounded border border-border px-3 py-2"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono font-medium">{item.orderNumber}</span>
                  <span className="rounded bg-secondary px-2 py-0.5 text-xs">
                    {item.channel}
                    {item.isAggregator ? " (Aggregator)" : ""}
                  </span>
                  <span className="text-xs text-muted-foreground">{item.status}</span>
                </div>
                <span className="font-medium">{formatInr(BigInt(item.totalPaise))}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
