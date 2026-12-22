"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

export interface ReauthDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirmed: (reauthenticatedAt: string) => void;
  title?: string;
  description?: string;
}

export function ReauthDialog({
  open,
  onClose,
  onConfirmed,
  title = "Confirm your password",
  description = "Re-enter your password to continue with this sensitive action.",
}: ReauthDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      setPassword("");
      setError(null);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const response = await fetch("/api/auth/reauth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        message?: string;
        reauthenticatedAt?: string;
      };

      if (!response.ok || !payload.reauthenticatedAt) {
        setError(payload.message || "Incorrect password.");
        return;
      }

      setPassword("");
      onConfirmed(payload.reauthenticatedAt);
    } catch {
      setError("Network error. Try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      onCancel={onClose}
      aria-labelledby="reauth-dialog-title"
      className="m-auto w-[min(92vw,26rem)] rounded-md border border-border bg-card p-6 text-foreground shadow-lg backdrop:bg-black/40"
    >
      <div className="space-y-4">
        <div className="space-y-1">
          <h2 id="reauth-dialog-title" className="text-lg font-semibold">
            {title}
          </h2>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {error ? (
            <div
              role="alert"
              className="rounded-md border border-[#b91c1c]/40 bg-[#fef2f2] px-3 py-2 text-sm text-[#991b1b]"
            >
              {error}
            </div>
          ) : null}

          <div className="space-y-1.5">
            <label htmlFor="reauth-password" className="block text-sm font-medium">
              Password
            </label>
            <input
              id="reauth-password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="block h-11 w-full rounded-md border border-border bg-background px-3 text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            />
          </div>

          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? "Verifying..." : "Verify password"}
            </Button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
