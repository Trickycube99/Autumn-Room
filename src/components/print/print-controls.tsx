"use client";

import { useEffect } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PRINT_WIDTH_STORAGE_KEY, type ReceiptPaperWidth } from "@/lib/print";

export function PrintControls({
  width,
  backHref,
  backLabel = "Back",
  allowWidthSwitch = true,
  autoPrint = false,
}: {
  width: ReceiptPaperWidth;
  backHref: string;
  backLabel?: string;
  allowWidthSwitch?: boolean;
  autoPrint?: boolean;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();

  useEffect(() => {
    try {
      window.localStorage.setItem(PRINT_WIDTH_STORAGE_KEY, width);
    } catch {
      // Ignore storage errors
    }
  }, [width]);

  useEffect(() => {
    if (!autoPrint) return;
    const timer = window.setTimeout(() => {
      window.print();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [autoPrint]);

  function switchWidth(next: ReceiptPaperWidth) {
    try {
      window.localStorage.setItem(PRINT_WIDTH_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
    const params = new URLSearchParams(searchParams.toString());
    params.set("width", next === "58mm" ? "58" : "80");
    params.delete("autoprint");
    router.replace(`?${params.toString()}`);
  }

  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-card p-3 print:hidden">
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild variant="outline" size="sm">
          <Link href={backHref}>{backLabel}</Link>
        </Button>
        {allowWidthSwitch ? (
          <div className="flex items-center gap-1" role="group" aria-label="Paper width">
            <Button
              type="button"
              size="sm"
              variant={width === "58mm" ? "default" : "outline"}
              onClick={() => switchWidth("58mm")}
            >
              58 mm
            </Button>
            <Button
              type="button"
              size="sm"
              variant={width === "80mm" ? "default" : "outline"}
              onClick={() => switchWidth("80mm")}
            >
              80 mm
            </Button>
          </div>
        ) : null}
      </div>
      <Button type="button" size="sm" onClick={() => window.print()}>
        <Printer className="mr-1.5 h-4 w-4" aria-hidden="true" />
        Print
      </Button>
    </div>
  );
}
