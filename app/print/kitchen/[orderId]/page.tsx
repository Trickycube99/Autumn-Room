import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { PrintControls } from "@/components/print/print-controls";
import { formatIstDateTime } from "@/lib/ist";
import { ORDER_CHANNEL_LABELS } from "@/lib/order-state";
import { AppError, AuthError } from "@/server/auth/errors";
import { canViewSettings } from "@/server/auth/policies";
import { getCurrentUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getKitchenTicketPrintData } from "@/server/services/printing";
import { getEffectiveTillPrinterSetting } from "@/server/services/settings-hub";

export const dynamic = "force-dynamic";

const idSchema = z.string().uuid();

export default async function PrintKitchenTicketPage({
  params,
  searchParams,
}: {
  params: Promise<{ orderId: string }>;
  searchParams: Promise<{ till?: string; autoprint?: string }>;
}) {
  const { user, reason } = await getCurrentUser();
  if (!user) {
    redirect(reason ? `/sign-in?reason=${reason}` : "/sign-in");
  }

  const rawParams = await params;
  if (!idSchema.safeParse(rawParams.orderId).success) {
    notFound();
  }

  const rawSearch = await searchParams;
  const autoPrint = rawSearch.autoprint === "1";

  let ticket;
  let printerSetting;
  try {
    const db = getDb();
    ticket = await getKitchenTicketPrintData(db, user, rawParams.orderId);
    printerSetting = await getEffectiveTillPrinterSetting(db, user.businessId, rawSearch.till);
  } catch (err) {
    if (err instanceof AuthError && err.status === 403) {
      return (
        <main
          className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-3 p-6 text-center"
          data-testid="print-forbidden"
        >
          <h1 className="text-xl font-bold">Not authorized (403)</h1>
          <p className="text-sm text-muted-foreground">
            Your role does not have permission to print kitchen tickets.
          </p>
          <Link href="/" className="text-sm underline">
            Return home
          </Link>
        </main>
      );
    }
    if (err instanceof AppError && err.status === 404) {
      notFound();
    }
    throw err;
  }

  const width = printerSetting.paperWidth;
  const widthCss = width === "58mm" ? "58mm" : "80mm";
  const pageMargin = width === "58mm" ? "2mm" : "3mm";

  return (
    <div className="min-h-screen bg-secondary/40 p-4 print:bg-white print:p-0">
      <style>{`
        @media print {
          @page {
            size: ${widthCss} auto;
            margin: ${pageMargin};
          }
          body {
            background: #ffffff !important;
            color: #000000 !important;
          }
        }
      `}</style>

      <div className="mx-auto max-w-md print:mx-0 print:max-w-none">
        <PrintControls
          width={width}
          tillName={printerSetting.tillName}
          printerLabel={printerSetting.printerLabel}
          settingsHref={canViewSettings(user) ? "/settings/printers" : undefined}
          backHref="/kds"
          backLabel="Back to KDS"
          autoPrint={autoPrint}
        />

        {/* Kitchen ticket: ZERO prices, ZERO totals, ZERO phone, ZERO address (PRD 4.1) */}
        <article
          data-testid="printable-kitchen-ticket"
          data-paper-width={width}
          style={{ width: widthCss }}
          className="mx-auto bg-white p-3 font-mono text-black shadow-sm print:mx-0 print:shadow-none"
        >
          <header className="space-y-1 border-b-2 border-black pb-2 text-center">
            <p className="text-xs font-bold uppercase tracking-widest">KITCHEN TICKET</p>
            <h1 className="text-3xl font-bold leading-none">{ticket.orderNumber}</h1>
            <p className="text-sm font-bold">
              {ORDER_CHANNEL_LABELS[ticket.channel]} &middot; {ticket.fulfilment}
            </p>
            {ticket.aggregatorRef ? (
              <p className="text-xs font-semibold">Ref: {ticket.aggregatorRef}</p>
            ) : null}
            <p className="text-xs">{formatIstDateTime(ticket.receivedAt)}</p>
            {ticket.promisedAt ? (
              <p className="text-xs font-bold">Promised: {formatIstDateTime(ticket.promisedAt)}</p>
            ) : null}
          </header>

          <section className="divide-y divide-dashed divide-black py-2">
            {ticket.items.map((item, idx) => (
              <div key={`${item.productName}-${idx}`} className="py-2">
                <p className="text-lg font-bold leading-tight">
                  {item.quantity}x {item.productName}
                  {item.variantName ? ` (${item.variantName})` : ""}
                </p>
                {item.station ? (
                  <p className="text-xs font-semibold uppercase">Station: {item.station}</p>
                ) : null}
                {item.modifiers.map((m, midx) => (
                  <p key={`${m.name}-${midx}`} className="pl-3 text-sm font-bold">
                    [{m.kind}] {m.name}
                    {m.quantity > 1 ? ` x${m.quantity}` : ""}
                  </p>
                ))}
                {item.notes ? (
                  <p className="mt-1 pl-3 text-sm font-semibold italic">Note: {item.notes}</p>
                ) : null}
              </div>
            ))}
          </section>

          {ticket.notes ? (
            <footer className="border-t-2 border-black pt-2 text-sm font-bold">
              Order note: {ticket.notes}
            </footer>
          ) : null}
        </article>
      </div>
    </div>
  );
}
