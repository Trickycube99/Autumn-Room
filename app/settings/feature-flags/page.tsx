import Link from "next/link";
import { redirect } from "next/navigation";
import { FeatureFlagsPanel } from "@/components/settings/feature-flags-panel";
import { SettingsNav } from "@/components/settings/settings-nav";
import { Button } from "@/components/ui/button";
import { canViewSettings } from "@/server/auth/policies";
import { getCurrentUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getIntegrationsStatus } from "@/server/services/settings-hub";

export const dynamic = "force-dynamic";

export default async function FeatureFlagsSettingsPage() {
  const { user, reason } = await getCurrentUser();
  if (!user) {
    redirect(reason ? `/sign-in?reason=${reason}` : "/sign-in");
  }
  if (!canViewSettings(user)) {
    redirect("/not-authorized");
  }

  const data = await getIntegrationsStatus(getDb(), user);
  const isOwner = user.permissions.has("settings.manage");

  return (
    <main className="mx-auto w-full max-w-4xl space-y-6 px-4 py-8 sm:px-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <p className="text-sm font-semibold uppercase tracking-wide text-primary">Settings</p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Feature Flags</h1>
        </div>
        <Button asChild variant="outline">
          <Link href="/">Back home</Link>
        </Button>
      </header>

      <SettingsNav active="feature-flags" />
      <FeatureFlagsPanel initialFlags={data.flags} isOwner={isOwner} />
    </main>
  );
}
