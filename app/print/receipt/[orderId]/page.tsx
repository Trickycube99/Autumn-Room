import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { PrintControls } from "@/components/print/print-controls";
import { formatIstDateTime } from "@/lib/ist";
import { formatBpsPercent, formatInr } from "@/lib/money";
import { ORDER_CHANNEL_LABELS } from "@/lib/order-state";
import { AppError, AuthError } from "@/server/auth/errors";
import { canViewSettings } from "@/server/auth/policies";
import { getCurrentUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getReceiptPrintData } from "@/server/services/printing";
import { getEffectiveTillPrinterSetting } from "@/server/services/settings-hub";

export const dynamic = "force-dynamic";

const idSchema = z.string().uuid();

export default async function PrintReceiptPage({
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

  let receipt;
  let printerSetting;
  try {
    const db = getDb();
    receipt = await getReceiptPrintData(db, user, rawParams.orderId);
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
            Your role does not have permission to view or print financial receipts.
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
          backHref={`/orders/${receipt.orderId}`}
          backLabel="Back to order"
          autoPrint={autoPrint}
        />

        <article
          data-testid="printable-receipt"
          data-paper-width={width}
          style={{ width: widthCss }}
          className={`mx-auto bg-white font-mono text-black shadow-sm print:mx-0 print:shadow-none ${
            width === "58mm" ? "p-2 text-[10px] leading-tight" : "p-3 text-[12px] leading-snug"
          }`}
        >
          {/* Business identity */}
          <header className="space-y-0.5 border-b border-dashed border-black pb-2 text-center">
            <h1
              className={
                width === "58mm" ? "text-xs font-bold uppercase" : "text-sm font-bold uppercase"
              }
            >
              {receipt.business.name}
            </h1>
            {receipt.business.legalName && receipt.business.legalName !== receipt.business.name ? (
              <p>{receipt.business.legalName}</p>
            ) : null}
            {receipt.business.address ? (
              <p className="whitespace-pre-line">{receipt.business.address}</p>
            ) : null}
            {receipt.business.phone ? <p>Tel: {receipt.business.phone}</p> : null}
            {receipt.business.gstin ? (
              <p className="font-semibold">GSTIN: {receipt.business.gstin}</p>
            ) : null}
          </header>

          {/* Order metadata */}
          <section className="space-y-0.5 border-b border-dashed border-black py-2">
            <div className="flex justify-between gap-2">
              <span className="font-bold">Order: {receipt.orderNumber}</span>
              <span>{ORDER_CHANNEL_LABELS[receipt.channel]}</span>
            </div>
            <p>{formatIstDateTime(receipt.receivedAt)}</p>
            <p>Fulfilment: {receipt.fulfilment}</p>
            {receipt.aggregatorRef ? <p>Ref: {receipt.aggregatorRef}</p> : null}
            {receipt.invoiceNumber ? (
              <p className="font-bold" data-testid="receipt-invoice-number">
                Invoice: {receipt.invoiceNumber}
              </p>
            ) : null}
            {receipt.customerName ? <p>Customer: {receipt.customerName}</p> : null}
            {receipt.customerPhone ? (
              <p data-testid="receipt-customer-phone">Phone: {receipt.customerPhone}</p>
            ) : null}
          </section>

          {/* Line items */}
          <section className="border-b border-dashed border-black py-2">
            <table className="w-full border-collapse">
              <thead>
                <tr className="border-b border-dotted border-black text-left">
                  <th className="pb-1 font-semibold">Item</th>
                  <th className="pb-1 text-right font-semibold">Amt</th>
                </tr>
              </thead>
              <tbody>
                {receipt.items.map((item, idx) => (
                  <tr key={`${item.productName}-${idx}`} className="align-top">
                    <td className="py-1 pr-2">
                      <p className="font-semibold">
                        {item.quantity}x {item.productName}
                        {item.variantName ? ` (${item.variantName})` : ""}
                      </p>
                      <p className="opacity-80">@ {formatInr(BigInt(item.unitPricePaise))}</p>
                      {item.modifiers.map((m, midx) => (
                        <p key={`${m.name}-${midx}`} className="pl-2 opacity-80">
                          + {m.name}
                          {BigInt(m.priceDeltaPaise) !== 0n
                            ? ` (${formatInr(BigInt(m.priceDeltaPaise))})`
                            : ""}
                        </p>
                      ))}
                    </td>
                    <td className="py-1 text-right font-semibold whitespace-nowrap">
                      {formatInr(BigInt(item.lineSubtotalPaise))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {/* Totals & tax breakdown (from invoice snapshot or stored order tax) */}
          <section className="space-y-0.5 border-b border-dashed border-black py-2">
            <div className="flex justify-between">
              <span>Subtotal</span>
              <span>{formatInr(BigInt(receipt.subtotalPaise))}</span>
            </div>
            {BigInt(receipt.discountPaise) > 0n ? (
              <div className="flex justify-between">
                <span>Discount</span>
                <span>-{formatInr(BigInt(receipt.discountPaise))}</span>
              </div>
            ) : null}
            {BigInt(receipt.deliveryFeePaise) > 0n ? (
              <div className="flex justify-between">
                <span>Delivery fee</span>
                <span>{formatInr(BigInt(receipt.deliveryFeePaise))}</span>
              </div>
            ) : null}
            {receipt.taxBreakdown.map((t, idx) => (
              <div
                key={`${t.component}-${t.rateBps}-${idx}`}
                className="flex justify-between"
                data-testid="receipt-tax-line"
              >
                <span>
                  {t.component}
                  {t.rateBps > 0 ? ` (${formatBpsPercent(t.rateBps)})` : ""}
                </span>
                <span>{formatInr(BigInt(t.taxPaise))}</span>
              </div>
            ))}
            <div className="flex justify-between border-t border-dotted border-black pt-1 font-bold">
              <span>TOTAL</span>
              <span data-testid="receipt-total">{formatInr(BigInt(receipt.totalPaise))}</span>
            </div>
          </section>

          {/* Payment state & methods */}
          <section className="space-y-0.5 border-b border-dashed border-black py-2">
            <div className="flex justify-between font-bold">
              <span>Payment Status</span>
              <span data-testid="receipt-payment-state">{receipt.paymentState}</span>
            </div>
            {receipt.payments.map((p, idx) => (
              <div key={`${p.method}-${idx}`} className="flex justify-between">
                <span>
                  {p.method}
                  {p.reference ? ` (${p.reference})` : ""}
                </span>
                <span>{formatInr(BigInt(p.amountPaise))}</span>
              </div>
            ))}
          </section>

          {/* Customer notice footer */}
          <footer className="space-y-1 pt-2 text-center">
            {receipt.business.customerNoticeText ? (
              <p className="text-[9px] leading-snug opacity-90">
                {receipt.business.customerNoticeText}
              </p>
            ) : null}
            <p className="font-semibold">Thank you!</p>
          </footer>
        </article>
      </div>
    </div>
  );
}
