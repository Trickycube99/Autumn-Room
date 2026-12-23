import { redirect } from "next/navigation";
import { PrintControls } from "@/components/print/print-controls";
import { formatIstDateTime } from "@/lib/ist";
import { formatInr } from "@/lib/money";
import { getCurrentUser } from "@/server/auth/session";

export const dynamic = "force-dynamic";

function SampleReceipt({ width }: { width: "58mm" | "80mm" }) {
  return (
    <article
      data-testid={`test-receipt-${width}`}
      style={{ width }}
      className={`border border-black bg-white font-mono text-black ${
        width === "58mm" ? "p-2 text-[10px] leading-tight" : "p-3 text-[12px] leading-snug"
      }`}
    >
      <header className="border-b border-dashed border-black pb-1.5 text-center">
        <p className="font-bold uppercase">Autumn Room POS</p>
        <p>PRINTER TEST — {width.toUpperCase()}</p>
        <p>{formatIstDateTime(new Date())}</p>
      </header>
      <section className="space-y-1 border-b border-dashed border-black py-2">
        <div className="flex justify-between">
          <span>1x Sample Masala Chai</span>
          <span>{formatInr(12000n)}</span>
        </div>
        <div className="flex justify-between">
          <span>2x Long Wrapped Item Name Test</span>
          <span>{formatInr(12345600n)}</span>
        </div>
      </section>
      <section className="space-y-0.5 border-b border-dashed border-black py-2">
        <div className="flex justify-between">
          <span>CGST (2.50%)</span>
          <span>{formatInr(3114n)}</span>
        </div>
        <div className="flex justify-between font-bold">
          <span>TOTAL</span>
          <span>{formatInr(12457600n)}</span>
        </div>
      </section>
      <footer className="pt-2 text-center text-[9px]">
        <p>|---- LEFT EDGE / RIGHT EDGE ----|</p>
        <p className="mt-1">Rupee glyph check: ₹1,23,456.00</p>
        <p className="mt-2 border-t border-dotted border-black pt-1">--- CUT HERE ({width}) ---</p>
      </footer>
    </article>
  );
}

export default async function PrintTestPage() {
  const { user, reason } = await getCurrentUser();
  if (!user) {
    redirect(reason ? `/sign-in?reason=${reason}` : "/sign-in");
  }

  return (
    <main className="mx-auto min-h-screen max-w-4xl space-y-6 p-6 print:p-0">
      <PrintControls
        width="80mm"
        backHref="/settings/printers"
        backLabel="Back to printer settings"
        showTillMeta={false}
      />
      <h1 className="text-2xl font-bold print:hidden">Printer Calibration Test Page</h1>
      <p className="text-sm text-muted-foreground print:hidden">
        Use this page during P0 / P4 hardware validation with docs/printer-validation.md. Verify
        margins, rupee glyph rendering, Indian grouping, line wrapping, and auto-cut alignment.
      </p>
      <div className="flex flex-wrap items-start gap-8">
        <div className="space-y-2">
          <h2 className="text-sm font-semibold print:hidden">58 mm sample</h2>
          <SampleReceipt width="58mm" />
        </div>
        <div className="space-y-2">
          <h2 className="text-sm font-semibold print:hidden">80 mm sample</h2>
          <SampleReceipt width="80mm" />
        </div>
      </div>
    </main>
  );
}
