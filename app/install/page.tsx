import Link from "next/link";
import { Button } from "@/components/ui/button";

export const dynamic = "force-static";

export default function InstallPage() {
  return (
    <main className="mx-auto w-full max-w-3xl space-y-6 px-4 py-8 sm:px-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <p className="text-sm font-semibold uppercase tracking-wide text-primary">Autumn Room</p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Install Autumn Room on your device
          </h1>
        </div>
        <Button asChild variant="outline">
          <Link href="/">Back home</Link>
        </Button>
      </header>

      <p className="text-sm text-muted-foreground">
        Installing Autumn Room opens the POS in its own window without browser address bars. Some
        browsers do not show an automatic install banner, so follow the manual steps below for your
        device.
      </p>

      <section className="space-y-3 rounded-md border border-border bg-card p-5">
        <h2 className="text-lg font-semibold">Android (Google Chrome)</h2>
        <ol className="list-decimal space-y-2 pl-5 text-sm leading-relaxed">
          <li>Open Autumn Room in Google Chrome and sign in with your staff account.</li>
          <li>
            Tap the three-dot menu icon (<strong>⋮</strong>) in the top-right corner of Chrome.
          </li>
          <li>
            Tap <strong>Install app</strong> (or <strong>Add to Home screen</strong> on older
            versions).
          </li>
          <li>
            Confirm by tapping <strong>Install</strong>. The <strong>Autumn Room</strong> icon will
            appear on your home screen and app drawer.
          </li>
          <li>Launch Autumn Room from the new icon to run in standalone mode.</li>
        </ol>
      </section>

      <section className="space-y-3 rounded-md border border-border bg-card p-5">
        <h2 className="text-lg font-semibold">Windows (Microsoft Edge)</h2>
        <ol className="list-decimal space-y-2 pl-5 text-sm leading-relaxed">
          <li>Open Autumn Room in Microsoft Edge.</li>
          <li>
            Click the three-dot menu (<strong>⋯</strong>) in the top-right corner.
          </li>
          <li>
            Select <strong>Apps</strong> &rarr; <strong>Install this site as an app</strong>.
          </li>
          <li>
            Confirm the name <strong>Autumn Room</strong> and click <strong>Install</strong>.
          </li>
          <li>Pin Autumn Room to the taskbar or Start menu for quick counter access.</li>
        </ol>
      </section>

      <section className="space-y-3 rounded-md border border-border bg-card p-5">
        <h2 className="text-lg font-semibold">Windows (Google Chrome)</h2>
        <ol className="list-decimal space-y-2 pl-5 text-sm leading-relaxed">
          <li>Open Autumn Room in Google Chrome.</li>
          <li>
            Click the install icon in the right side of the address bar, or open the three-dot menu
            (<strong>⋮</strong>) &rarr; <strong>Cast, save, and share</strong> &rarr;{" "}
            <strong>Install page as app…</strong>.
          </li>
          <li>
            Click <strong>Install</strong> to create a standalone desktop window and shortcut.
          </li>
        </ol>
      </section>

      <section className="rounded-md border border-border bg-secondary/50 p-4 text-sm text-muted-foreground">
        <strong>What works offline?</strong> Only the app shell and static assets are cached. Live
        orders, payments, refunds, cash sessions, reports, and customer contact records are never
        cached (D6). Unsaved form drafts remain in this browser for up to 24 hours.
      </section>
    </main>
  );
}
