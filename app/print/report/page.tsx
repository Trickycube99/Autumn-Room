import { redirect } from "next/navigation";
import { formatInr } from "@/lib/money";
import {
  DATE_PRESETS,
  REPORT_GRANULARITIES,
  resolveIstDateRange,
  type DatePreset,
  type ReportGranularity,
} from "@/lib/reporting";
import { getCurrentUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getFinancialReports, getOperationalReports } from "@/server/services/reporting";
import { PrintControls } from "@/components/print/print-controls";

export const dynamic = "force-dynamic";

export default async function PrintReportPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { user } = await getCurrentUser({ touchActivity: false });
  if (!user) redirect("/sign-in?next=/print/report");
  if (!user.permissions.has("report.view")) {
    return (
      <main data-testid="print-forbidden" className="mx-auto max-w-2xl p-6 text-sm">
        Not authorized (403)
      </main>
    );
  }

  const sp = await searchParams;
  const rawPreset = typeof sp.preset === "string" ? sp.preset : "today";
  const preset: DatePreset = (DATE_PRESETS as readonly string[]).includes(rawPreset)
    ? (rawPreset as DatePreset)
    : "today";
  const rawGran = typeof sp.granularity === "string" ? sp.granularity : "daily";
  const granularity: ReportGranularity = (REPORT_GRANULARITIES as readonly string[]).includes(
    rawGran,
  )
    ? (rawGran as ReportGranularity)
    : "daily";

  const range = resolveIstDateRange(preset, {
    from: typeof sp.from === "string" ? sp.from : undefined,
    to: typeof sp.to === "string" ? sp.to : undefined,
  });

  const db = getDb();
  const ops = await getOperationalReports(db, user, range);
  const fin = user.permissions.has("report.view_financial")
    ? await getFinancialReports(db, user, { ...range, granularity })
    : null;

  return (
    <main className="mx-auto max-w-3xl space-y-6 bg-white p-6 text-black">
      <div className="print:hidden">
        <PrintControls
          width="80mm"
          backHref="/reports"
          backLabel="Back to reports"
          allowWidthSwitch={false}
        />
      </div>
      <header className="border-b border-black pb-3">
        <h1 className="text-xl font-bold">Autumn Room — Operations Report</h1>
        <p className="text-xs">
          Range (IST): {range.fromIst} to {range.toIst} · Granularity: {granularity}
        </p>
      </header>

      {fin ? (
        <section className="space-y-2">
          <h2 className="text-sm font-bold uppercase">Financial Summary</h2>
          <p className="text-sm">
            Gross sales: <strong>{formatInr(BigInt(fin.totals.grossSalesPaise))}</strong> · Refunds:{" "}
            {formatInr(BigInt(fin.totals.refundsPaise))} · Net sales:{" "}
            <strong>{formatInr(BigInt(fin.totals.netSalesPaise))}</strong> · Cancelled:{" "}
            {fin.totals.cancelledCount} ({formatInr(BigInt(fin.totals.cancelledTotalPaise))})
          </p>
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="border-b border-black text-left">
                <th className="py-1">Channel</th>
                <th className="py-1">Orders</th>
                <th className="py-1 text-right">Gross</th>
                <th className="py-1 text-right">Commission</th>
              </tr>
            </thead>
            <tbody>
              {fin.channelMix.map((c) => (
                <tr key={c.channel} className="border-b border-gray-300">
                  <td className="py-1">
                    {c.channel} ({c.group})
                  </td>
                  <td className="py-1">{c.orderCount}</td>
                  <td className="py-1 text-right font-mono">
                    {formatInr(BigInt(c.grossSalesPaise))}
                  </td>
                  <td className="py-1 text-right font-mono">
                    {c.commissionPaise !== undefined ? formatInr(BigInt(c.commissionPaise)) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}

      <section className="space-y-1 text-xs">
        <h2 className="text-sm font-bold uppercase">Operational Counts</h2>
        {ops.orderCountsByChannel.map((c) => (
          <p key={c.channel}>
            {c.channel}: {c.orderCount} completed/active, {c.cancelledCount} cancelled
          </p>
        ))}
      </section>
    </main>
  );
}
