import { redirect } from "next/navigation";
import { PrintControls } from "@/components/print/print-controls";
import { formatIstDateTime } from "@/lib/ist";
import { formatInr } from "@/lib/money";
import { getCurrentUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getCashReconciliationReport } from "@/server/services/cash";

export const dynamic = "force-dynamic";

export default async function PrintCashClosePage({
  params,
}: {
  params: Promise<{ sessionId: string }>;
}) {
  const { user } = await getCurrentUser({ touchActivity: false });
  if (!user) redirect("/sign-in");
  if (!user.permissions.has("report.view_financial")) {
    return (
      <main data-testid="print-forbidden" className="mx-auto max-w-xl p-6 text-sm">
        Not authorized (403)
      </main>
    );
  }

  const { sessionId } = await params;
  const report = await getCashReconciliationReport(getDb(), user, sessionId);
  const s = report.selectedSession;
  if (!s) {
    return <main className="mx-auto max-w-xl p-6 text-sm">Cash session not found.</main>;
  }

  return (
    <main className="mx-auto max-w-2xl space-y-4 bg-white p-6 text-black">
      <div className="print:hidden">
        <PrintControls
          width="80mm"
          backHref={`/reports/cash?sessionId=${s.id}`}
          backLabel="Back to daily close"
          allowWidthSwitch={false}
        />
      </div>
      <header className="border-b border-black pb-2">
        <h1 className="text-lg font-bold">Autumn Room — Cash Daily Close ({s.tillName})</h1>
        <p className="text-xs">
          Opened: {formatIstDateTime(s.openedAt)} ·{" "}
          {s.closedAt ? `Closed: ${formatIstDateTime(s.closedAt)}` : "OPEN"}
        </p>
      </header>
      <div className="grid grid-cols-2 gap-2 text-xs">
        <div>Opening: {formatInr(BigInt(s.openingCashPaise))}</div>
        <div>Cash sales: {formatInr(BigInt(s.cashSalesPaise ?? "0"))}</div>
        <div>Cash refunds: {formatInr(BigInt(s.cashRefundsPaise ?? "0"))}</div>
        <div>Paid-outs: {formatInr(BigInt(s.paidOutsPaise ?? "0"))}</div>
        <div className="font-bold">
          Expected: {formatInr(BigInt(s.expectedClosingPaise ?? s.liveExpectedClosingPaise ?? "0"))}
        </div>
        <div className="font-bold">
          Counted: {s.countedClosingPaise !== null ? formatInr(BigInt(s.countedClosingPaise)) : "—"}
        </div>
        <div className="font-bold col-span-2">
          Variance: {s.variancePaise !== null ? formatInr(BigInt(s.variancePaise)) : "—"}
          {s.varianceReason ? ` (${s.varianceReason})` : ""}
        </div>
      </div>
      <table className="w-full border-collapse text-xs">
        <thead>
          <tr className="border-b border-black text-left">
            <th className="py-1">Kind</th>
            <th className="py-1">Reason</th>
            <th className="py-1 text-right">Amount</th>
          </tr>
        </thead>
        <tbody>
          {report.movements.map((m) => (
            <tr key={m.id} className="border-b border-gray-300">
              <td className="py-1">{m.kind}</td>
              <td className="py-1">{m.reason ?? "—"}</td>
              <td className="py-1 text-right font-mono">{formatInr(BigInt(m.amountPaise))}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}
