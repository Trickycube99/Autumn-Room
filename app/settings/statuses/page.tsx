import Link from "next/link";
import { redirect } from "next/navigation";
import { SettingsNav } from "@/components/settings/settings-nav";
import { Button } from "@/components/ui/button";
import { canViewSettings } from "@/server/auth/policies";
import { getCurrentUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getOrderStatusesAndTargets } from "@/server/services/settings-hub";

export const dynamic = "force-dynamic";

export default async function OrderStatusesSettingsPage() {
  const { user, reason } = await getCurrentUser();
  if (!user) {
    redirect(reason ? `/sign-in?reason=${reason}` : "/sign-in");
  }
  if (!canViewSettings(user)) {
    redirect("/not-authorized");
  }

  const data = await getOrderStatusesAndTargets(getDb(), user);

  return (
    <main className="mx-auto w-full max-w-4xl space-y-6 px-4 py-8 sm:px-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <p className="text-sm font-semibold uppercase tracking-wide text-primary">Settings</p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Order Statuses &amp; Targets
          </h1>
        </div>
        <Button asChild variant="outline">
          <Link href="/">Back home</Link>
        </Button>
      </header>

      <SettingsNav active="statuses" />

      <section className="space-y-3 rounded-md border border-border bg-card p-5">
        <div>
          <h2 className="text-lg font-semibold">Canonical order statuses (read-only)</h2>
          <p className="text-sm text-muted-foreground">
            The seven statuses and transitions are fixed by PRD section 5.1 and enforced by the
            database state-machine trigger.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-border text-xs uppercase text-muted-foreground">
                <th className="py-2 pr-3 font-semibold">Status</th>
                <th className="py-2 pr-3 font-semibold">Meaning</th>
                <th className="py-2 font-semibold">Allowed next</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {data.statuses.map((st) => (
                <tr key={st.key}>
                  <td className="py-2.5 pr-3 align-top">
                    <code className="rounded bg-secondary px-1.5 py-0.5 font-mono text-xs font-semibold">
                      {st.key}
                    </code>
                    <p className="mt-0.5 text-xs text-muted-foreground">{st.label}</p>
                  </td>
                  <td className="py-2.5 pr-3 align-top">{st.meaning}</td>
                  <td className="py-2.5 align-top font-mono text-xs text-muted-foreground">
                    {st.allowedNext.length > 0 ? st.allowedNext.join(", ") : "Terminal"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-3 rounded-md border border-border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold">KDS target minutes per category</h2>
            <p className="text-sm text-muted-foreground">
              Managed in the WP-02 settings editor to avoid duplicating configuration forms.
            </p>
          </div>
          <Button asChild size="sm">
            <Link href="/settings#order-targets">Edit targets</Link>
          </Button>
        </div>

        {data.targets.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No custom target rows saved yet. Default kitchen target applies.
          </p>
        ) : (
          <ul className="divide-y divide-border text-sm">
            {data.targets.map((target) => (
              <li key={target.id} className="flex items-center justify-between gap-3 py-2">
                <span className="font-medium">{target.categoryName}</span>
                <span className="font-mono">{target.targetMinutes} min</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
