import Link from "next/link";
import { redirect } from "next/navigation";
import { Button } from "@/components/ui/button";
import { formatIstDateTime } from "@/lib/ist";
import { formatInr } from "@/lib/money";
import { getCurrentUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getCashReconciliationReport } from "@/server/services/cash";

export const dynamic = "force-dynamic";

export default async function CashReportPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { user } = await getCurrentUser({ touchActivity: false });
  if (!user) redirect("/sign-in?next=/reports/cash");
  if (!user.permissions.has("report.view_financial")) redirect("/not-authorized");

  const sp = await searchParams;
  const sessionId = typeof sp.sessionId === "string" ? sp.sessionId : undefined;
  const report = await getCashReconciliationReport(getDb(), user, sessionId);
  const s = report.selectedSession;

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-5xl flex-col gap-6 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-primary">RPT-04</p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Daily Close &amp; Cash Reconciliation
          </h1>
        </div>
        <div className="flex flex-wrap gap-2">
          {s ? (
            <Button asChild variant="secondary">
              <Link href={`/print/cash-close/${s.id}`}>Print close</Link>
            </Button>
          ) : null}
          <Button asChild variant="outline">
            <Link href="/cash">Cash Drawer</Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/reports">Reports</Link>
          </Button>
        </div>
      </header>

      <section className="flex flex-wrap gap-2">
        {report.sessions.map((sess) => (
          <Button
            key={sess.id}
            asChild
            size="sm"
            variant={s?.id === sess.id ? "default" : "outline"}
          >
            <Link href={`/reports/cash?sessionId=${sess.id}`}>
              {sess.tillName} · {sess.closedAt ? "CLOSED" : "OPEN"}
            </Link>
          </Button>
        ))}
      </section>

      {!s ? (
        <p className="text-sm text-muted-foreground">No cash sessions recorded yet.</p>
      ) : (
        <>
          <section className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6 text-xs">
            <div className="rounded border border-border bg-card p-3">
              Opening
              <br />
              <strong className="text-base">{formatInr(BigInt(s.openingCashPaise))}</strong>
            </div>
            <div className="rounded border border-border bg-card p-3">
              Cash sales
              <br />
              <strong className="text-base">{formatInr(BigInt(s.cashSalesPaise ?? "0"))}</strong>
            </div>
            <div className="rounded border border-border bg-card p-3">
              Cash refunds
              <br />
              <strong className="text-base">{formatInr(BigInt(s.cashRefundsPaise ?? "0"))}</strong>
            </div>
            <div className="rounded border border-border bg-card p-3">
              Paid-outs
              <br />
              <strong className="text-base">{formatInr(BigInt(s.paidOutsPaise ?? "0"))}</strong>
            </div>
            <div className="rounded border border-border bg-card p-3">
              Expected
              <br />
              <strong className="text-base">
                {formatInr(BigInt(s.expectedClosingPaise ?? s.liveExpectedClosingPaise ?? "0"))}
              </strong>
            </div>
            <div className="rounded border border-border bg-card p-3">
              Variance
              <br />
              <strong className="text-base">
                {s.variancePaise !== null ? formatInr(BigInt(s.variancePaise)) : "OPEN"}
              </strong>
            </div>
          </section>

          <section className="rounded-md border border-border bg-card p-4">
            <h2 className="mb-2 text-sm font-semibold">Movements ({report.movements.length})</h2>
            {s.varianceReason ? (
              <p className="mb-2 text-xs text-muted-foreground">
                Variance reason: <strong>{s.varianceReason}</strong>
              </p>
            ) : null}
            <ul className="divide-y divide-border text-xs">
              {report.movements.map((m) => (
                <li key={m.id} className="flex flex-wrap justify-between gap-2 py-1.5">
                  <span>
                    <strong>{m.kind}</strong> · {formatIstDateTime(m.createdAt)}
                    {m.reason ? ` · ${m.reason}` : ""}
                  </span>
                  <span className="font-mono font-semibold">
                    {formatInr(BigInt(m.amountPaise))}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </main>
  );
}
