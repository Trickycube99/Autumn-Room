import Link from "next/link";
import { redirect } from "next/navigation";
import { SettingsNav } from "@/components/settings/settings-nav";
import { Button } from "@/components/ui/button";
import { canViewSettings } from "@/server/auth/policies";
import { getCurrentUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getIntegrationsStatus } from "@/server/services/settings-hub";

export const dynamic = "force-dynamic";

export default async function IntegrationsSettingsPage() {
  const { user, reason } = await getCurrentUser();
  if (!user) {
    redirect(reason ? `/sign-in?reason=${reason}` : "/sign-in");
  }
  if (!canViewSettings(user)) {
    redirect("/not-authorized");
  }

  const data = await getIntegrationsStatus(getDb(), user);

  return (
    <main className="mx-auto w-full max-w-4xl space-y-6 px-4 py-8 sm:px-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <p className="text-sm font-semibold uppercase tracking-wide text-primary">Settings</p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Integrations Status
          </h1>
        </div>
        <Button asChild variant="outline">
          <Link href="/">Back home</Link>
        </Button>
      </header>

      <SettingsNav active="integrations" />

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-card p-4 text-sm">
        <p className="text-muted-foreground">
          Status rows are read-only. Official partner integrations are not active in MVP.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" size="sm">
            <Link href="/settings/feature-flags">Manage feature flags</Link>
          </Button>
          <Button asChild variant="outline" size="sm">
            <Link href="/settings/printers">Printer settings</Link>
          </Button>
        </div>
      </div>

      <section className="space-y-3" aria-label="Integration status list">
        {data.integrations.map((item) => (
          <article
            key={item.id}
            data-testid={`integration-${item.id}`}
            className="space-y-2 rounded-md border border-border bg-card p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-semibold">{item.name}</h2>
              <span className="rounded bg-secondary px-2.5 py-0.5 text-xs font-semibold text-secondary-foreground">
                {item.statusLabel}
              </span>
            </div>
            <p className="text-sm text-muted-foreground">{item.staffNote}</p>
            {item.flagKey ? (
              <p className="text-xs text-muted-foreground">
                Feature flag{" "}
                <code className="rounded bg-secondary px-1.5 py-0.5 font-mono">{item.flagKey}</code>
                :{" "}
                <strong data-testid={`integration-flag-${item.id}`}>
                  {item.flagEnabled ? "true" : "false"}
                </strong>
              </p>
            ) : null}
          </article>
        ))}
      </section>
    </main>
  );
}
