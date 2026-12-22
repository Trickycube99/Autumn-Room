"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ReauthDialog } from "./reauth-dialog";
import { SignOutButton } from "./sign-out-button";

export interface AccountPanelProps {
  fullName: string;
  email: string | null;
  roleName: string;
}

export function AccountPanel({ fullName, email, roleName }: AccountPanelProps) {
  const [reauthOpen, setReauthOpen] = useState(false);
  const [confirmedAt, setConfirmedAt] = useState<string | null>(null);

  return (
    <section
      aria-label="Signed-in account"
      className="space-y-4 rounded-md border border-border bg-card p-4 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="font-semibold text-foreground">{fullName}</p>
          <p className="truncate text-muted-foreground">{email ?? "No email"}</p>
        </div>
        <span className="rounded bg-secondary px-2 py-0.5 font-medium text-secondary-foreground">
          {roleName}
        </span>
      </div>

      {confirmedAt ? (
        <p role="status" className="text-xs text-muted-foreground">
          Password re-confirmed.
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" onClick={() => setReauthOpen(true)}>
          Verify password
        </Button>
        <SignOutButton />
      </div>

      <ReauthDialog
        open={reauthOpen}
        onClose={() => setReauthOpen(false)}
        onConfirmed={(ts) => {
          setConfirmedAt(ts);
          setReauthOpen(false);
        }}
      />
    </section>
  );
}
