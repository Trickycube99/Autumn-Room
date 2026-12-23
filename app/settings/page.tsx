import Link from "next/link";
import { redirect } from "next/navigation";
import { SettingsNav } from "@/components/settings/settings-nav";
import { SettingsWorkspace } from "@/components/settings/settings-workspace";
import { Button } from "@/components/ui/button";
import { canViewSettings } from "@/server/auth/policies";
import { getCurrentUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getSettingsSnapshot } from "@/server/services/settings";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const { user, reason } = await getCurrentUser();
  if (!user) {
    redirect(reason ? `/sign-in?reason=${reason}` : "/sign-in");
  }
  if (!canViewSettings(user)) {
    redirect("/not-authorized");
  }

  const snapshot = await getSettingsSnapshot(getDb(), user);
  const isOwner = user.permissions.has("settings.manage");

  return (
    <main className="mx-auto w-full max-w-4xl space-y-6 px-4 py-8 sm:px-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <p className="text-sm font-semibold uppercase tracking-wide text-primary">Autumn Room</p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Settings & Tax</h1>
        </div>
        <Button asChild variant="outline">
          <Link href="/">Back home</Link>
        </Button>
      </header>

      <SettingsNav active="overview" />
      <SettingsWorkspace initialData={snapshot} isOwner={isOwner} userId={user.id} />
    </main>
  );
}
