"use client";

import { Button } from "@/components/ui/button";
import { formatIstTime } from "@/lib/ist";

export function DraftNotice({
  savedAt,
  label = "unsaved draft",
  onRestore,
  onDiscard,
}: {
  savedAt: number;
  label?: string;
  onRestore: () => void;
  onDiscard: () => void;
}) {
  const timeText = formatIstTime(new Date(savedAt).toISOString());
  return (
    <div
      role="status"
      data-testid="draft-recovery-notice"
      className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2.5 text-sm text-amber-950"
    >
      <span>
        Found an {label} saved at <strong>{timeText}</strong>. Drafts expire after 24 hours.
      </span>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" onClick={onRestore}>
          Restore draft
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onDiscard}>
          Discard draft
        </Button>
      </div>
    </div>
  );
}
