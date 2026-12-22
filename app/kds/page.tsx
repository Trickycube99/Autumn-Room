import { redirect } from "next/navigation";
import { KdsBoardClient } from "@/components/kds/kds-board-client";
import { getCurrentUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getKdsTickets } from "@/server/services/kds";

export const dynamic = "force-dynamic";

export default async function KdsPage() {
  const { user, reason } = await getCurrentUser();
  if (!user) {
    redirect(reason ? `/sign-in?reason=${reason}` : "/sign-in");
  }
  if (!user.permissions.has("kds.operate")) {
    redirect("/not-authorized");
  }

  const initialData = await getKdsTickets(getDb(), user);
  return <KdsBoardClient initialData={initialData} />;
}
