"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatIstDateTime } from "@/lib/ist";

interface AuditRow {
  id: string;
  actorName: string | null;
  actorEmail: string | null;
  action: string;
  entityType: string;
  entityId: string;
  beforeJson: unknown;
  afterJson: unknown;
  reason: string | null;
  createdAt: string;
}

export function AuditLogViewer() {
  const [logs, setLogs] = useState<AuditRow[]>([]);
  const [action, setAction] = useState("");
  const [entityType, setEntityType] = useState("");
  const [fromIst, setFromIst] = useState("");
  const [toIst, setToIst] = useState("");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    const p = new URLSearchParams();
    if (action.trim()) p.set("action", action.trim());
    if (entityType.trim()) p.set("entityType", entityType.trim());
    if (fromIst) p.set("from", fromIst);
    if (toIst) p.set("to", toIst);
    const res = await fetch(`/api/audit-logs?${p.toString()}`);
    const json = (await res.json()) as { logs?: AuditRow[]; message?: string };
    if (!res.ok) {
      setError(json.message ?? "Could not load audit log.");
      return;
    }
    setLogs(json.logs ?? []);
  }, [action, entityType, fromIst, toIst]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-7xl flex-col gap-6 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-primary">Read Only</p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Audit Log (IST)</h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="secondary">
            <Link href="/staff">Staff</Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/">Home</Link>
          </Button>
        </div>
      </header>

      <section className="grid gap-2 rounded-md border border-border bg-card p-3 sm:grid-cols-4">
        <input
          placeholder="Filter action (e.g. staff.)"
          aria-label="Filter action"
          value={action}
          onChange={(e) => setAction(e.target.value)}
          className="rounded border border-input bg-background px-2 py-1.5 text-sm"
        />
        <input
          placeholder="Entity type (e.g. user, order)"
          aria-label="Filter entity type"
          value={entityType}
          onChange={(e) => setEntityType(e.target.value)}
          className="rounded border border-input bg-background px-2 py-1.5 text-sm"
        />
        <input
          type="date"
          aria-label="From date IST"
          value={fromIst}
          onChange={(e) => setFromIst(e.target.value)}
          className="rounded border border-input bg-background px-2 py-1.5 text-sm"
        />
        <input
          type="date"
          aria-label="To date IST"
          value={toIst}
          onChange={(e) => setToIst(e.target.value)}
          className="rounded border border-input bg-background px-2 py-1.5 text-sm"
        />
      </section>

      {error ? (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-900"
        >
          {error}
        </div>
      ) : null}

      <div className="flex flex-col gap-2">
        {logs.map((row) => (
          <div key={row.id} className="rounded-md border border-border bg-card p-3 text-xs">
            <div className="flex flex-wrap justify-between gap-2">
              <span>
                <strong className="font-mono">{row.action}</strong> · {row.entityType}:{" "}
                <code className="break-all">{row.entityId}</code>
              </span>
              <span className="text-muted-foreground">{formatIstDateTime(row.createdAt)}</span>
            </div>
            <p className="mt-1 text-muted-foreground">
              Actor: {row.actorName ?? "System"} ({row.actorEmail ?? "—"})
              {row.reason ? ` · Reason: ${row.reason}` : ""}
            </p>
          </div>
        ))}
      </div>
    </main>
  );
}
