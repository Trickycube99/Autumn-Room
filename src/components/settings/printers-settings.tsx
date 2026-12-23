"use client";

import { type FormEvent, useState } from "react";
import Link from "next/link";
import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { TillPrinterSettingDto } from "@/server/services/settings-hub";

const inputCls =
  "block h-10 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60";

export function PrintersSettings({
  initialPrinters,
}: {
  initialPrinters: TillPrinterSettingDto[];
}) {
  const [printers, setPrinters] = useState<TillPrinterSettingDto[]>(initialPrinters);
  const [tillName, setTillName] = useState(initialPrinters[0]?.tillName ?? "Main");
  const [paperWidth, setPaperWidth] = useState<"58mm" | "80mm">(
    initialPrinters[0]?.paperWidth ?? "80mm",
  );
  const [printerLabel, setPrinterLabel] = useState(initialPrinters[0]?.printerLabel ?? "");
  const [kitchenTicketEnabled, setKitchenTicketEnabled] = useState(
    initialPrinters[0]?.kitchenTicketEnabled ?? false,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function loadIntoForm(row: TillPrinterSettingDto) {
    setTillName(row.tillName);
    setPaperWidth(row.paperWidth);
    setPrinterLabel(row.printerLabel ?? "");
    setKitchenTicketEnabled(row.kitchenTicketEnabled);
    setError(null);
    setNotice(null);
  }

  function startNewTill() {
    setTillName("");
    setPaperWidth("80mm");
    setPrinterLabel("");
    setKitchenTicketEnabled(false);
    setError(null);
    setNotice(null);
  }

  async function handleSave(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/settings/printers", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tillName: tillName.trim(),
          paperWidth,
          printerLabel: printerLabel.trim() || null,
          kitchenTicketEnabled,
        }),
      });
      const json = (await res.json()) as {
        printer?: TillPrinterSettingDto;
        message?: string;
      };
      if (!res.ok || !json.printer) {
        setError(json.message ?? "Could not save printer settings.");
        return;
      }
      const saved = json.printer;
      setPrinters((prev) => {
        const next = prev.filter((p) => p.tillName !== saved.tillName);
        next.push(saved);
        next.sort((a, b) => a.tillName.localeCompare(b.tillName));
        return next;
      });
      setNotice(`Saved printer settings for till "${saved.tillName}" (${saved.paperWidth}).`);
    } catch {
      setError("Network error while saving printer settings.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <section className="space-y-3 rounded-md border border-border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold">Saved tills</h2>
            <p className="text-sm text-muted-foreground">
              Paper width is applied automatically when printing receipts or kitchen tickets for a
              till. The browser print dialog selects the actual physical printer.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={startNewTill}>
              Add till
            </Button>
            <Button asChild variant="secondary" size="sm">
              <Link href="/print/test">
                <Printer className="mr-1.5 h-4 w-4" aria-hidden="true" />
                Print test page
              </Link>
            </Button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[480px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-border text-xs uppercase text-muted-foreground">
                <th className="py-2 pr-3 font-semibold">Till</th>
                <th className="py-2 pr-3 font-semibold">Paper width</th>
                <th className="py-2 pr-3 font-semibold">Default printer label</th>
                <th className="py-2 pr-3 font-semibold">Kitchen ticket</th>
                <th className="py-2 font-semibold">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {printers.map((row) => (
                <tr key={row.tillName}>
                  <td className="py-2.5 pr-3 font-medium">
                    {row.tillName}
                    {!row.configured ? (
                      <span className="ml-2 rounded bg-secondary px-1.5 py-0.5 text-xs text-muted-foreground">
                        Default
                      </span>
                    ) : null}
                  </td>
                  <td className="py-2.5 pr-3 font-mono">{row.paperWidth}</td>
                  <td className="py-2.5 pr-3 text-muted-foreground">
                    {row.printerLabel ?? "Not set"}
                  </td>
                  <td className="py-2.5 pr-3">{row.kitchenTicketEnabled ? "On" : "Off"}</td>
                  <td className="py-2.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => loadIntoForm(row)}
                    >
                      Edit
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-4 rounded-md border border-border bg-card p-5">
        <h2 className="text-lg font-semibold">Edit till printer setting</h2>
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

        <form onSubmit={handleSave} className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor="till-name" className="text-sm font-medium">
              Till name
            </label>
            <input
              id="till-name"
              name="tillName"
              type="text"
              required
              maxLength={60}
              value={tillName}
              onChange={(e) => setTillName(e.target.value)}
              placeholder="e.g. Main or Dispatch"
              className={inputCls}
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="paper-width" className="text-sm font-medium">
              Paper width
            </label>
            <select
              id="paper-width"
              name="paperWidth"
              value={paperWidth}
              onChange={(e) => setPaperWidth(e.target.value === "58mm" ? "58mm" : "80mm")}
              className={inputCls}
            >
              <option value="80mm">80 mm (standard thermal)</option>
              <option value="58mm">58 mm (compact thermal)</option>
            </select>
          </div>

          <div className="space-y-1 sm:col-span-2">
            <label htmlFor="printer-label" className="text-sm font-medium">
              Default printer label (display only)
            </label>
            <input
              id="printer-label"
              name="printerLabel"
              type="text"
              maxLength={120}
              value={printerLabel}
              onChange={(e) => setPrinterLabel(e.target.value)}
              placeholder="e.g. Epson TM-T82X Counter"
              className={inputCls}
            />
            <p className="text-xs text-muted-foreground">
              Display reminder for staff only. Browser print (D8) lets the Windows device select the
              actual printer.
            </p>
          </div>

          <div className="flex items-center gap-2 sm:col-span-2">
            <input
              id="kitchen-ticket-enabled"
              name="kitchenTicketEnabled"
              type="checkbox"
              checked={kitchenTicketEnabled}
              onChange={(e) => setKitchenTicketEnabled(e.target.checked)}
              className="h-4 w-4 rounded border-border"
            />
            <label htmlFor="kitchen-ticket-enabled" className="text-sm font-medium">
              Enable kitchen ticket printing for this till
            </label>
          </div>

          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <Button type="submit" disabled={busy}>
              {busy ? "Saving..." : "Save printer settings"}
            </Button>
          </div>
        </form>
      </section>
    </div>
  );
}
