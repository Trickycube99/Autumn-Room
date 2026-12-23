"use client";

import { type FormEvent, useState } from "react";
import { DraftNotice } from "@/components/pwa/draft-notice";
import { useFormDraft } from "@/components/pwa/use-form-draft";
import { Button } from "@/components/ui/button";
import { getOfflineWriteError } from "@/lib/connectivity";
import { formatBpsPercent, formatInr, parseRupeesToPaise } from "@/lib/money";
import type { SerializedSettingsSnapshot } from "@/server/services/settings";

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const SOURCES = ["WALK_IN", "PHONE", "WHATSAPP", "ZOMATO", "SWIGGY", "OTHER"];

function parsePercentToBps(input: string): number {
  const trimmed = input.trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) {
    throw new Error("Enter a valid rate percent with up to 2 decimal places (e.g. 2.50).");
  }
  const [whole = "0", frac = ""] = trimmed.split(".");
  const bps = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  if (bps < 0 || bps > 10000) {
    throw new Error("Rate percent must be between 0 and 100.");
  }
  return bps;
}

function paiseToRupeeInput(paiseStr: string): string {
  const paise = BigInt(paiseStr);
  const whole = paise / 100n;
  const frac = (paise % 100n).toString().padStart(2, "0");
  return `${whole}.${frac}`;
}

export interface SettingsWorkspaceProps {
  initialData: SerializedSettingsSnapshot;
  isOwner: boolean;
  userId?: string;
}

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

export function SettingsWorkspace({
  initialData,
  isOwner,
  userId = "anonymous",
}: SettingsWorkspaceProps) {
  const [data, setData] = useState<SerializedSettingsSnapshot>(initialData);

  // Business profile
  const [profileName, setProfileName] = useState(initialData.business.name);
  const [legalName, setLegalName] = useState(initialData.business.legalName ?? "");
  const [gstin, setGstin] = useState(initialData.business.gstin ?? "");
  const [phone, setPhone] = useState(initialData.business.phone ?? "");
  const [email, setEmail] = useState(initialData.business.email ?? "");
  const [address, setAddress] = useState(initialData.business.address ?? "");
  const [invoicePrefix, setInvoicePrefix] = useState(initialData.business.invoicePrefix);
  const [profileFeedback, setProfileFeedback] = useState<Feedback>(null);

  // Operational + refund limit
  const [defaultSource, setDefaultSource] = useState(initialData.settings.defaultSource);
  const [kdsSoundEnabled, setKdsSoundEnabled] = useState(initialData.settings.kdsSoundEnabled);
  const [maxDiscountPercent, setMaxDiscountPercent] = useState(
    initialData.settings.maxDiscountPercent,
  );
  const [customerNoticeText, setCustomerNoticeText] = useState(
    initialData.settings.customerNoticeText ?? "",
  );
  const [refundLimitRupees, setRefundLimitRupees] = useState(
    paiseToRupeeInput(initialData.settings.managerRefundLimitPaise),
  );
  const [opsFeedback, setOpsFeedback] = useState<Feedback>(null);

  // Operating hours
  const [hours, setHours] = useState(
    initialData.operatingHours.length > 0
      ? initialData.operatingHours.map((h) => ({
          weekday: h.weekday,
          opensAt: h.opensAt,
          closesAt: h.closesAt,
        }))
      : [],
  );
  const [hoursFeedback, setHoursFeedback] = useState<Feedback>(null);

  // Order target (default kitchen target)
  const existingDefaultTarget = initialData.orderTargets.find((t) => t.categoryId === null);
  const [defaultTargetMinutes, setDefaultTargetMinutes] = useState(
    existingDefaultTarget ? String(existingDefaultTarget.targetMinutes) : "15",
  );
  const [targetFeedback, setTargetFeedback] = useState<Feedback>(null);

  // Tax categories & rates
  const [newTaxCode, setNewTaxCode] = useState("");
  const [newTaxName, setNewTaxName] = useState("");
  const [taxCategoryFeedback, setTaxCategoryFeedback] = useState<Feedback>(null);

  const [rateCategoryId, setRateCategoryId] = useState(initialData.taxCategories[0]?.id ?? "");
  const [rateComponent, setRateComponent] = useState("CGST");
  const [ratePercent, setRatePercent] = useState("2.50");
  const [effectiveFrom, setEffectiveFrom] = useState("2026-04-01");
  const [effectiveTo, setEffectiveTo] = useState("");
  const [taxRateFeedback, setTaxRateFeedback] = useState<Feedback>(null);

  const settingsDraft = useFormDraft({
    formName: "settings-workspace",
    userId,
    currentData: {
      profileName,
      legalName,
      gstin,
      phone,
      email,
      address,
      invoicePrefix,
      maxDiscountPercent,
      customerNoticeText,
    },
    hasContent: (d) =>
      d.profileName !== initialData.business.name ||
      d.gstin !== (initialData.business.gstin ?? "") ||
      d.customerNoticeText !== (initialData.settings.customerNoticeText ?? "") ||
      d.maxDiscountPercent !== initialData.settings.maxDiscountPercent ||
      d.address !== (initialData.business.address ?? ""),
    onRestore: (d) => {
      setProfileName(d.profileName);
      setLegalName(d.legalName);
      setGstin(d.gstin);
      setPhone(d.phone);
      setEmail(d.email);
      setAddress(d.address);
      setInvoicePrefix(d.invoicePrefix);
      setMaxDiscountPercent(d.maxDiscountPercent);
      setCustomerNoticeText(d.customerNoticeText);
    },
  });

  async function refreshSettings() {
    const res = await fetch("/api/settings");
    if (res.ok) {
      const fresh = (await res.json()) as SerializedSettingsSnapshot;
      setData(fresh);
      if (!rateCategoryId && fresh.taxCategories[0]) {
        setRateCategoryId(fresh.taxCategories[0].id);
      }
    }
  }

  async function handleSaveProfile(e: FormEvent) {
    e.preventDefault();
    setProfileFeedback(null);
    const offlineError = getOfflineWriteError();
    if (offlineError) {
      setProfileFeedback({ kind: "error", message: offlineError });
      return;
    }
    const res = await fetch("/api/settings/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: profileName,
        legalName: legalName || null,
        gstin: gstin || null,
        phone: phone || null,
        email: email || null,
        address: address || null,
        invoicePrefix,
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    if (!res.ok) {
      setProfileFeedback({ kind: "error", message: body.message || "Could not save profile." });
      return;
    }
    setProfileFeedback({ kind: "success", message: "Business profile saved." });
    await settingsDraft.clear();
    await refreshSettings();
  }

  async function handleSaveOperational(e: FormEvent) {
    e.preventDefault();
    setOpsFeedback(null);
    const offlineError = getOfflineWriteError();
    if (offlineError) {
      setOpsFeedback({ kind: "error", message: offlineError });
      return;
    }

    const payload: Record<string, unknown> = {
      defaultSource,
      kdsSoundEnabled,
      maxDiscountPercent,
      customerNoticeText: customerNoticeText || null,
    };

    if (isOwner) {
      try {
        payload.managerRefundLimitPaise = parseRupeesToPaise(refundLimitRupees).toString();
      } catch (err) {
        setOpsFeedback({
          kind: "error",
          message: err instanceof Error ? err.message : "Invalid refund limit.",
        });
        return;
      }
    }

    const res = await fetch("/api/settings/operational", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    if (!res.ok) {
      setOpsFeedback({ kind: "error", message: body.message || "Could not save settings." });
      return;
    }
    setOpsFeedback({ kind: "success", message: "Operational settings saved." });
    await refreshSettings();
  }

  async function handleSaveHours(e: FormEvent) {
    e.preventDefault();
    setHoursFeedback(null);

    for (const row of hours) {
      if (row.closesAt <= row.opensAt) {
        setHoursFeedback({
          kind: "error",
          message: `${WEEKDAYS[row.weekday] ?? "Day"}: closing time must be later than opening time.`,
        });
        return;
      }
    }

    const res = await fetch("/api/settings/hours", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hours }),
    });
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    if (!res.ok) {
      setHoursFeedback({ kind: "error", message: body.message || "Could not save hours." });
      return;
    }
    setHoursFeedback({ kind: "success", message: "Operating hours saved." });
    await refreshSettings();
  }

  async function handleSaveTarget(e: FormEvent) {
    e.preventDefault();
    setTargetFeedback(null);
    const parsed = Number(defaultTargetMinutes);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      setTargetFeedback({ kind: "error", message: "Target minutes must be a positive integer." });
      return;
    }
    const res = await fetch("/api/settings/targets", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ categoryId: null, targetMinutes: parsed }),
    });
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    if (!res.ok) {
      setTargetFeedback({ kind: "error", message: body.message || "Could not save target." });
      return;
    }
    setTargetFeedback({ kind: "success", message: "Default KDS target saved." });
    await refreshSettings();
  }

  async function handleCreateTaxCategory(e: FormEvent) {
    e.preventDefault();
    setTaxCategoryFeedback(null);
    const res = await fetch("/api/tax/categories", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: newTaxCode, name: newTaxName }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      message?: string;
      taxCategory?: { id: string };
    };
    if (!res.ok) {
      setTaxCategoryFeedback({
        kind: "error",
        message: body.message || "Could not create tax category.",
      });
      return;
    }
    setNewTaxCode("");
    setNewTaxName("");
    if (body.taxCategory?.id) {
      setRateCategoryId(body.taxCategory.id);
    }
    setTaxCategoryFeedback({ kind: "success", message: "Tax category created." });
    await refreshSettings();
  }

  async function handleAddTaxRate(e: FormEvent) {
    e.preventDefault();
    setTaxRateFeedback(null);

    let rateBps: number;
    try {
      rateBps = parsePercentToBps(ratePercent);
    } catch (err) {
      setTaxRateFeedback({
        kind: "error",
        message: err instanceof Error ? err.message : "Invalid tax rate.",
      });
      return;
    }

    const res = await fetch("/api/tax/rates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        taxCategoryId: rateCategoryId,
        component: rateComponent,
        rateBps,
        effectiveFrom,
        effectiveTo: effectiveTo || null,
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    if (!res.ok) {
      setTaxRateFeedback({ kind: "error", message: body.message || "Could not add tax rate." });
      return;
    }
    setTaxRateFeedback({ kind: "success", message: "Tax rate added." });
    await refreshSettings();
  }

  return (
    <div className="space-y-8">
      {settingsDraft.pendingDraft ? (
        <DraftNotice
          savedAt={settingsDraft.pendingDraft.savedAt}
          label="settings draft"
          onRestore={settingsDraft.restore}
          onDiscard={() => void settingsDraft.discard()}
        />
      ) : null}
      {/* 1. Business profile & invoice identity */}
      <section
        id="business-profile"
        className="space-y-4 rounded-md border border-border bg-card p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold">Business profile & invoice identity</h2>
            <p className="text-sm text-muted-foreground">
              Shown on receipts and invoices (INR, Asia/Kolkata).
            </p>
          </div>
          {!isOwner ? (
            <span className="rounded bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground">
              Owner only
            </span>
          ) : null}
        </div>

        <StatusBanner feedback={profileFeedback} />

        <form onSubmit={handleSaveProfile} className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor="biz-name" className="block text-sm font-medium">
              Business name
            </label>
            <input
              id="biz-name"
              className={inputCls}
              value={profileName}
              onChange={(e) => setProfileName(e.target.value)}
              disabled={!isOwner}
              required
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="biz-prefix" className="block text-sm font-medium">
              Invoice prefix
            </label>
            <input
              id="biz-prefix"
              className={inputCls}
              value={invoicePrefix}
              onChange={(e) => setInvoicePrefix(e.target.value)}
              disabled={!isOwner}
              required
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="biz-legal" className="block text-sm font-medium">
              Legal name
            </label>
            <input
              id="biz-legal"
              className={inputCls}
              value={legalName}
              onChange={(e) => setLegalName(e.target.value)}
              disabled={!isOwner}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="biz-gstin" className="block text-sm font-medium">
              GSTIN (optional)
            </label>
            <input
              id="biz-gstin"
              className={inputCls}
              value={gstin}
              onChange={(e) => setGstin(e.target.value)}
              disabled={!isOwner}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="biz-phone" className="block text-sm font-medium">
              Phone
            </label>
            <input
              id="biz-phone"
              className={inputCls}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              disabled={!isOwner}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="biz-email" className="block text-sm font-medium">
              Email
            </label>
            <input
              id="biz-email"
              type="email"
              className={inputCls}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={!isOwner}
            />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <label htmlFor="biz-address" className="block text-sm font-medium">
              Address
            </label>
            <input
              id="biz-address"
              className={inputCls}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              disabled={!isOwner}
            />
          </div>
          {isOwner ? (
            <div className="sm:col-span-2">
              <Button type="submit">Save business profile</Button>
            </div>
          ) : null}
        </form>
      </section>

      {/* 2. Operational settings & manager refund limit */}
      <section
        id="operational-settings"
        className="space-y-4 rounded-md border border-border bg-card p-5"
      >
        <div>
          <h2 className="text-lg font-semibold">Operational settings</h2>
          <p className="text-sm text-muted-foreground">
            Default source, discounts, KDS alert, and customer privacy notice.
          </p>
        </div>

        <StatusBanner feedback={opsFeedback} />

        <form onSubmit={handleSaveOperational} className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor="ops-source" className="block text-sm font-medium">
              Default order source
            </label>
            <select
              id="ops-source"
              className={inputCls}
              value={defaultSource}
              onChange={(e) => setDefaultSource(e.target.value)}
            >
              {SOURCES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="ops-discount" className="block text-sm font-medium">
              Max discount percent (%)
            </label>
            <input
              id="ops-discount"
              className={inputCls}
              value={maxDiscountPercent}
              onChange={(e) => setMaxDiscountPercent(e.target.value)}
              required
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="ops-refund" className="block text-sm font-medium">
              Manager refund limit (₹){" "}
              {!isOwner ? (
                <span className="text-xs text-muted-foreground">(Owner only)</span>
              ) : null}
            </label>
            {isOwner ? (
              <input
                id="ops-refund"
                className={inputCls}
                value={refundLimitRupees}
                onChange={(e) => setRefundLimitRupees(e.target.value)}
                required
              />
            ) : (
              <p className="flex h-10 items-center rounded-md border border-border bg-secondary px-3 text-sm font-medium">
                {formatInr(BigInt(data.settings.managerRefundLimitPaise))}
              </p>
            )}
          </div>
          <div className="flex items-end pb-2">
            <label className="flex items-center gap-2 text-sm font-medium">
              <input
                type="checkbox"
                checked={kdsSoundEnabled}
                onChange={(e) => setKdsSoundEnabled(e.target.checked)}
                className="h-4 w-4 accent-primary"
              />
              Enable KDS new-order sound
            </label>
          </div>
          <div className="space-y-1 sm:col-span-2">
            <label htmlFor="ops-notice" className="block text-sm font-medium">
              Customer privacy notice text
            </label>
            <textarea
              id="ops-notice"
              rows={3}
              className="block w-full rounded-md border border-border bg-background p-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              value={customerNoticeText}
              onChange={(e) => setCustomerNoticeText(e.target.value)}
            />
          </div>
          <div className="sm:col-span-2">
            <Button type="submit">Save operational settings</Button>
          </div>
        </form>
      </section>

      {/* 3. Operating hours */}
      <section
        id="operating-hours"
        className="space-y-4 rounded-md border border-border bg-card p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold">Operating hours (IST)</h2>
            <p className="text-sm text-muted-foreground">
              Closing time must be later than opening time.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              setHours((prev) => [...prev, { weekday: 1, opensAt: "11:00", closesAt: "23:00" }])
            }
          >
            Add hours row
          </Button>
        </div>

        <StatusBanner feedback={hoursFeedback} />

        <form onSubmit={handleSaveHours} className="space-y-3">
          {hours.length === 0 ? (
            <p className="text-sm text-muted-foreground">No operating hours configured yet.</p>
          ) : (
            hours.map((row, idx) => (
              <div
                key={`${idx}-${row.weekday}`}
                className="grid gap-3 rounded-md border border-border p-3 sm:grid-cols-4 sm:items-end"
              >
                <div className="space-y-1">
                  <label htmlFor={`weekday-${idx}`} className="block text-xs font-medium">
                    Weekday
                  </label>
                  <select
                    id={`weekday-${idx}`}
                    className={inputCls}
                    value={row.weekday}
                    onChange={(e) =>
                      setHours((prev) =>
                        prev.map((h, i) =>
                          i === idx ? { ...h, weekday: Number(e.target.value) } : h,
                        ),
                      )
                    }
                  >
                    {WEEKDAYS.map((name, dayIdx) => (
                      <option key={name} value={dayIdx}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label htmlFor={`opens-${idx}`} className="block text-xs font-medium">
                    Opens at
                  </label>
                  <input
                    id={`opens-${idx}`}
                    type="time"
                    className={inputCls}
                    value={row.opensAt}
                    onChange={(e) =>
                      setHours((prev) =>
                        prev.map((h, i) => (i === idx ? { ...h, opensAt: e.target.value } : h)),
                      )
                    }
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor={`closes-${idx}`} className="block text-xs font-medium">
                    Closes at
                  </label>
                  <input
                    id={`closes-${idx}`}
                    type="time"
                    className={inputCls}
                    value={row.closesAt}
                    onChange={(e) =>
                      setHours((prev) =>
                        prev.map((h, i) => (i === idx ? { ...h, closesAt: e.target.value } : h)),
                      )
                    }
                    required
                  />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setHours((prev) => prev.filter((_, i) => i !== idx))}
                >
                  Remove
                </Button>
              </div>
            ))
          )}
          <Button type="submit">Save operating hours</Button>
        </form>
      </section>

      {/* 4. KDS target minutes */}
      <section id="order-targets" className="space-y-4 rounded-md border border-border bg-card p-5">
        <div>
          <h2 className="text-lg font-semibold">KDS target minutes</h2>
          <p className="text-sm text-muted-foreground">
            Default preparation time target used to flag overdue kitchen tickets.
          </p>
        </div>

        <StatusBanner feedback={targetFeedback} />

        <form onSubmit={handleSaveTarget} className="flex flex-wrap items-end gap-3">
          <div className="w-48 space-y-1">
            <label htmlFor="target-default" className="block text-sm font-medium">
              Default target (minutes)
            </label>
            <input
              id="target-default"
              type="number"
              min={1}
              max={240}
              className={inputCls}
              value={defaultTargetMinutes}
              onChange={(e) => setDefaultTargetMinutes(e.target.value)}
              required
            />
          </div>
          <Button type="submit">Save target</Button>
        </form>
      </section>

      {/* 5. Tax categories & effective-dated rates */}
      <section
        id="tax-configuration"
        className="space-y-5 rounded-md border border-border bg-card p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold">Tax categories & effective-dated rates</h2>
            <p className="text-sm text-muted-foreground">
              No rates are hard-coded (D5). Overlapping effective date ranges for the same component
              are rejected by the database.
            </p>
          </div>
          {!isOwner ? (
            <span className="rounded bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground">
              Owner only
            </span>
          ) : null}
        </div>

        {isOwner ? (
          <div className="grid gap-6 lg:grid-cols-2">
            <form onSubmit={handleCreateTaxCategory} className="space-y-3 rounded border p-4">
              <h3 className="font-medium">Create tax category</h3>
              <StatusBanner feedback={taxCategoryFeedback} />
              <div className="space-y-1">
                <label htmlFor="tax-cat-code" className="block text-sm font-medium">
                  Category code
                </label>
                <input
                  id="tax-cat-code"
                  className={inputCls}
                  placeholder="FOOD_STD"
                  value={newTaxCode}
                  onChange={(e) => setNewTaxCode(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="tax-cat-name" className="block text-sm font-medium">
                  Category name
                </label>
                <input
                  id="tax-cat-name"
                  className={inputCls}
                  placeholder="Standard Restaurant Food"
                  value={newTaxName}
                  onChange={(e) => setNewTaxName(e.target.value)}
                  required
                />
              </div>
              <Button type="submit">Create category</Button>
            </form>

            <form onSubmit={handleAddTaxRate} className="space-y-3 rounded border p-4">
              <h3 className="font-medium">Add effective-dated rate</h3>
              <StatusBanner feedback={taxRateFeedback} />
              <div className="space-y-1">
                <label htmlFor="rate-cat" className="block text-sm font-medium">
                  Tax category
                </label>
                <select
                  id="rate-cat"
                  className={inputCls}
                  value={rateCategoryId}
                  onChange={(e) => setRateCategoryId(e.target.value)}
                  required
                >
                  <option value="">Select category...</option>
                  {data.taxCategories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.code} — {cat.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="rate-component" className="block text-sm font-medium">
                    Component
                  </label>
                  <input
                    id="rate-component"
                    className={inputCls}
                    placeholder="CGST"
                    value={rateComponent}
                    onChange={(e) => setRateComponent(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="rate-percent" className="block text-sm font-medium">
                    Rate (%)
                  </label>
                  <input
                    id="rate-percent"
                    className={inputCls}
                    placeholder="2.50"
                    value={ratePercent}
                    onChange={(e) => setRatePercent(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="rate-from" className="block text-sm font-medium">
                    Effective from
                  </label>
                  <input
                    id="rate-from"
                    type="date"
                    className={inputCls}
                    value={effectiveFrom}
                    onChange={(e) => setEffectiveFrom(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="rate-to" className="block text-sm font-medium">
                    Effective to (optional)
                  </label>
                  <input
                    id="rate-to"
                    type="date"
                    className={inputCls}
                    value={effectiveTo}
                    onChange={(e) => setEffectiveTo(e.target.value)}
                  />
                </div>
              </div>
              <Button type="submit" disabled={data.taxCategories.length === 0}>
                Add tax rate
              </Button>
            </form>
          </div>
        ) : null}

        <div className="space-y-3">
          <h3 className="font-medium">Configured tax categories</h3>
          {data.taxCategories.length === 0 ? (
            <p className="text-sm text-muted-foreground">No tax categories created yet.</p>
          ) : (
            data.taxCategories.map((cat) => (
              <div key={cat.id} className="space-y-2 rounded border border-border p-4">
                <p className="font-medium">
                  <span className="font-mono text-sm text-primary">{cat.code}</span> — {cat.name}
                </p>
                {cat.rates.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No rates configured yet.</p>
                ) : (
                  <ul className="space-y-1 text-sm">
                    {cat.rates.map((r) => (
                      <li
                        key={r.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded bg-secondary px-3 py-1.5"
                      >
                        <span className="font-medium">
                          {r.component}: {formatBpsPercent(r.rateBps)}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {r.effectiveFrom} → {r.effectiveTo ?? "open-ended"}
                        </span>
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
