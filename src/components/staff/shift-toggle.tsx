"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

export function ShiftToggle({ initialOnShift }: { initialOnShift: boolean }) {
  const [onShift, setOnShift] = useState(initialOnShift);
  const [busy, setBusy] = useState(false);

  async function toggle() {
    setBusy(true);
    try {
      const res = await fetch("/api/staff/shift", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ onShift: !onShift }),
      });
      if (res.ok) {
        const json = (await res.json()) as { shift?: { onShift: boolean } };
        if (json.shift) setOnShift(json.shift.onShift);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-card px-4 py-2.5 text-sm">
      <span>
        Your shift status:{" "}
        <strong className={onShift ? "text-emerald-800" : "text-muted-foreground"}>
          {onShift ? "ON SHIFT" : "OFF SHIFT"}
        </strong>
      </span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() => void toggle()}
      >
        {onShift ? "Go off shift" : "Start shift"}
      </Button>
    </div>
  );
}
