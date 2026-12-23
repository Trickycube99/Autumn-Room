import Link from "next/link";
import { AccountPanel } from "@/components/auth/account-panel";
import { ShiftToggle } from "@/components/staff/shift-toggle";
import { Button } from "@/components/ui/button";
import { getAppVersion } from "@/lib/env";
import { canViewSettings } from "@/server/auth/policies";
import { getCurrentUser } from "@/server/auth/session";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const version = getAppVersion();
  const { user } = await getCurrentUser().catch(() => ({ user: null }));

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-3xl flex-col justify-center gap-6 px-4 py-12 sm:px-8">
      <header className="space-y-2">
        <p className="text-sm font-semibold uppercase tracking-wide text-primary">Autumn Room</p>
        <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
          Autumn Room POS Platform
        </h1>
        <p className="max-w-xl text-base text-muted-foreground">
          Autumn Room POS platform — manual order entry, catalog, customers, settings, and auth.
        </p>
      </header>

      <section
        aria-label="Build info"
        className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-card p-4 text-sm"
      >
        <span className="font-medium">Version</span>
        <code className="rounded bg-secondary px-2 py-0.5 font-mono text-secondary-foreground">
          {version}
        </code>
        <span className="text-muted-foreground">Local workspace</span>
      </section>

      {user ? (
        <div className="space-y-3">
          <AccountPanel fullName={user.fullName} email={user.email} roleName={user.roleName} />
          <ShiftToggle initialOnShift={user.onShift} />
        </div>
      ) : (
        <div className="flex flex-wrap gap-3">
          <Button asChild>
            <a href="/sign-in">Sign in</a>
          </Button>
          <Button asChild variant="outline">
            <Link href="/install">Install app</Link>
          </Button>
          <Button asChild variant="outline">
            <a href="/health">Inspect /health</a>
          </Button>
        </div>
      )}

      {user && user.permissions.has("order.create") ? (
        <section aria-label="Quick actions" className="space-y-2">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            New order quick actions
          </h2>
          <div className="flex flex-wrap gap-2">
            <Button asChild>
              <Link href="/orders/new?source=PHONE">New phone order</Link>
            </Button>
            <Button asChild variant="secondary">
              <Link href="/orders/new?source=WHATSAPP">New WhatsApp order</Link>
            </Button>
            <Button asChild variant="secondary">
              <Link href="/orders/new?source=WALK_IN">New walk-in order</Link>
            </Button>
            <Button asChild variant="outline">
              <Link href="/orders/new?source=ZOMATO">New Zomato order</Link>
            </Button>
            <Button asChild variant="outline">
              <Link href="/orders/new?source=SWIGGY">New Swiggy order</Link>
            </Button>
          </div>
        </section>
      ) : null}

      {user ? (
        <div className="flex flex-wrap gap-3">
          {user.permissions.has("report.view") ? (
            <Button asChild>
              <Link href="/dashboard">Dashboard</Link>
            </Button>
          ) : null}
          {user.permissions.has("report.view") ? (
            <Button asChild variant="secondary">
              <Link href="/reports">Reports</Link>
            </Button>
          ) : null}
          <Button asChild variant={user.permissions.has("report.view") ? "secondary" : "default"}>
            <Link href="/orders">Orders queue</Link>
          </Button>
          {user.permissions.has("kds.operate") ? (
            <Button asChild variant="secondary">
              <Link href="/kds">Kitchen display</Link>
            </Button>
          ) : null}
          {user.permissions.has("dispatch.operate") ? (
            <Button asChild variant="secondary">
              <Link href="/dispatch">Dispatch</Link>
            </Button>
          ) : null}
          {user.permissions.has("menu.view") ? (
            <Button asChild variant="secondary">
              <Link href="/menu">Menu</Link>
            </Button>
          ) : null}
          {user.permissions.has("inventory.view") ? (
            <Button asChild variant="secondary">
              <Link href="/inventory">Inventory</Link>
            </Button>
          ) : null}
          {user.permissions.has("recipe.manage") || user.permissions.has("inventory.view") ? (
            <Button asChild variant="secondary">
              <Link href="/recipes">Recipes</Link>
            </Button>
          ) : null}
          {user.permissions.has("purchase.manage") ||
          user.permissions.has("purchase.receive") ||
          user.permissions.has("inventory.view") ? (
            <Button asChild variant="secondary">
              <Link href="/purchasing">Purchasing</Link>
            </Button>
          ) : null}
          {user.permissions.has("customer.view_contact") ||
          user.permissions.has("customer.edit") ? (
            <Button asChild variant="secondary">
              <Link href="/customers">Customers</Link>
            </Button>
          ) : null}
          {user.permissions.has("cash.session") ||
          user.permissions.has("cash.paid_out") ||
          user.permissions.has("expense.manage") ? (
            <Button asChild variant="secondary">
              <Link href="/cash">Cash drawer</Link>
            </Button>
          ) : null}
          {user.permissions.has("report.view_financial") ? (
            <Button asChild variant="secondary">
              <Link href="/reports/cash">Daily close</Link>
            </Button>
          ) : null}
          {user.permissions.has("staff.manage") || user.roleKey === "manager" ? (
            <Button asChild variant="secondary">
              <Link href="/staff">Staff &amp; roles</Link>
            </Button>
          ) : null}
          {user.permissions.has("audit.view") ? (
            <Button asChild variant="secondary">
              <Link href="/audit">Audit log</Link>
            </Button>
          ) : null}
          {canViewSettings(user) ? (
            <Button asChild variant="secondary">
              <Link href="/settings">Settings & Tax</Link>
            </Button>
          ) : null}
          <Button asChild variant="outline">
            <Link href="/install">Install app</Link>
          </Button>
          <Button asChild variant="outline">
            <a href="/health">Inspect /health</a>
          </Button>
        </div>
      ) : null}
    </main>
  );
}
