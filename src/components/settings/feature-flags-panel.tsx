"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { FeatureFlagDto } from "@/server/services/settings-hub";

export function FeatureFlagsPanel({
  initialFlags,
  isOwner,
}: {
  initialFlags: FeatureFlagDto[];
  isOwner: boolean;
}) {
  const [flags, setFlags] = useState<FeatureFlagDto[]>(initialFlags);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function toggleFlag(flag: FeatureFlagDto) {
    setBusyKey(flag.key);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/settings/feature-flags", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          key: flag.key,
          enabled: !flag.enabled,
          reason: reason.trim() || undefined,
        }),
      });
      const json = (await res.json()) as { flag?: FeatureFlagDto; message?: string };
      if (!res.ok || !json.flag) {
        setError(json.message ?? "Could not update feature flag.");
        return;
      }
      setFlags((prev) => prev.map((item) => (item.key === json.flag!.key ? json.flag! : item)));
      setReason("");
      setNotice(
        `${json.flag.key} set to ${json.flag.enabled ? "true" : "false"} (audited).`,
      );
    } catch {
      setError("Network error while updating feature flag.");
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="space-y-4">
      {!isOwner ? (
        <div
          role="note"
          className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
        >
          <strong>Owner only:</strong> Managers may view current flag values, but only the Owner can
          change feature flags.
        </div>
      ) : null}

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

      {isOwner ? (
        <div className="space-y-1">
          <label htmlFor="flag-reason" className="text-sm font-medium">
            Change reason (optional, recorded in audit log)
          </label>
          <input
            id="flag-reason"
            type="text"
            maxLength={300}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Testing flag audit entry"
            className="block h-10 w-full max-w-md rounded-md border border-border bg-background px-3 text-sm text-foreground"
          />
        </div>
      ) : null}

      <div className="space-y-3">
        {flags.map((flag) => (
          <section
            key={flag.key}
            data-testid={`feature-flag-${flag.key}`}
            className="flex flex-wrap items-center justify-between gap-4 rounded-md border border-border bg-card p-5"
          >
            <div className="max-w-xl space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <code className="rounded bg-secondary px-2 py-0.5 font-mono text-sm font-semibold">
                  {flag.key}
                </code>
                <span
                  data-testid={`feature-flag-value-${flag.key}`}
                  className={`rounded px-2 py-0.5 text-xs font-semibold ${
                    flag.enabled
                      ? "bg-amber-100 text-amber-900"
                      : "bg-secondary text-secondary-foreground"
                  }`}
                >
                  {flag.enabled ? "Enabled (true)" : "Disabled (false)"}
                </span>
                <span className="text-xs text-muted-foreground">
                  Source: {flag.source === "db_override" ? "Database override" : "Env default"}
                </span>
              </div>
              <p className="text-sm text-muted-foreground">{flag.description}</p>
            </div>
            <Button
              type="button"
              variant={flag.enabled ? "outline" : "default"}
              disabled={!isOwner || busyKey === flag.key}
              onClick={() => void toggleFlag(flag)}
            >
              {busyKey === flag.key
                ? "Updating..."
                : flag.enabled
                  ? "Disable flag"
                  : "Enable flag"}
            </Button>
          </section>
        ))}
      </div>
    </div>
  );
}
