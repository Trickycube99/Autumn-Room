"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ReceiptPaperWidth } from "@/lib/print";

export function PrintControls({
  width,
  tillName,
  printerLabel,
  backHref,
  backLabel = "Back",
  showTillMeta = true,
  settingsHref,
  autoPrint = false,
}: {
  width: ReceiptPaperWidth;
  tillName?: string;
  printerLabel?: string | null;
  backHref: string;
  backLabel?: string;
  showTillMeta?: boolean;
  settingsHref?: string;
  autoPrint?: boolean;
}) {
  useEffect(() => {
    if (!autoPrint) return;
    const timer = window.setTimeout(() => {
      window.print();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [autoPrint]);

  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-card p-3 print:hidden">
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild variant="outline" size="sm">
          <Link href={backHref}>{backLabel}</Link>
        </Button>
        {showTillMeta ? (
          <span
            className="text-xs text-muted-foreground"
            data-testid="print-till-meta"
          >
            Till: <strong className="text-foreground">{tillName ?? "Main"}</strong> &middot;{" "}
            <strong className="text-foreground">{width}</strong>
            {printerLabel ? ` · ${printerLabel}` : ""}
          </span>
        ) : null}
        {settingsHref ? (
          <Link href={settingsHref} className="text-xs font-medium text-primary underline">
            Printer settings
          </Link>
        ) : null}
      </div>
      <Button type="button" size="sm" onClick={() => window.print()}>
        <Printer className="mr-1.5 h-4 w-4" aria-hidden="true" />
        Print
      </Button>
    </div>
  );
}
