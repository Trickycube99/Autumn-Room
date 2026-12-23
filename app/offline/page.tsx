import Link from "next/link";
import { OfflineRetryButton } from "@/components/pwa/offline-retry-button";
import { Button } from "@/components/ui/button";

export const dynamic = "force-static";

/**
 * Static app-shell fallback precached by Serwist (WP-18 / D6).
 * Contains ZERO business data, orders, payments, or customer PII.
 */
export default function OfflinePage() {
  return (
    <main
      data-testid="offline-app-shell"
      className="mx-auto flex min-h-screen w-full max-w-xl flex-col justify-center gap-5 px-4 py-12 sm:px-8"
    >
      <p className="text-sm font-semibold uppercase tracking-wide text-primary">Autumn Room</p>
      <h1 className="text-3xl font-semibold tracking-tight">You are not connected</h1>
      <p className="text-sm leading-relaxed text-muted-foreground">
        The Autumn Room app shell loaded from cache, but live orders, payments, and kitchen updates
        require an internet connection. Offline order entry is not part of MVP (D6), and writes are
        never queued silently. Any unsaved form drafts remain safely stored in this browser for up
        to 24 hours.
      </p>
      <div className="flex flex-wrap gap-3">
        <OfflineRetryButton />
        <Button asChild variant="outline">
          <Link href="/install">Install guidance</Link>
        </Button>
      </div>
    </main>
  );
}
