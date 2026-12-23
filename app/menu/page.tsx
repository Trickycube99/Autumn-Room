import Link from "next/link";
import { redirect } from "next/navigation";
import { MenuWorkspace } from "@/components/menu/menu-workspace";
import { Button } from "@/components/ui/button";
import { getCurrentUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getMenuSnapshot } from "@/server/services/menu";

export const dynamic = "force-dynamic";

export default async function MenuPage() {
  const { user, reason } = await getCurrentUser();
  if (!user) {
    redirect(reason ? `/sign-in?reason=${reason}` : "/sign-in");
  }
  if (!user.permissions.has("menu.view")) {
    redirect("/not-authorized");
  }

  const snapshot = await getMenuSnapshot(getDb(), user);
  const canManage = user.permissions.has("menu.manage");

  return (
    <main className="mx-auto w-full max-w-5xl space-y-6 px-4 py-8 sm:px-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <p className="text-sm font-semibold uppercase tracking-wide text-primary">Autumn Room</p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Menu catalog</h1>
        </div>
        <Button asChild variant="outline">
          <Link href="/">Back home</Link>
        </Button>
      </header>

      <MenuWorkspace initialData={snapshot} canManage={canManage} userId={user.id} />
    </main>
  );
}
