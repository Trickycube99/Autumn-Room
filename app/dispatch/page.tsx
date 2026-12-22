import { redirect } from "next/navigation";
import { DispatchClient } from "@/components/dispatch/dispatch-client";
import { getCurrentUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getDispatchOrders } from "@/server/services/dispatch";

export const dynamic = "force-dynamic";

export default async function DispatchPage() {
  const { user, reason } = await getCurrentUser();
  if (!user) {
    redirect(reason ? `/sign-in?reason=${reason}` : "/sign-in");
  }
  if (!user.permissions.has("dispatch.operate")) {
    redirect("/not-authorized");
  }

  const initialData = await getDispatchOrders(getDb(), user);
  return <DispatchClient initialData={initialData} />;
}
